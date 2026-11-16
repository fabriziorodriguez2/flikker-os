import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  CommerceMedia,
  CommerceMediaOwnerType,
  CommerceMediaStatus,
  CommerceStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  mediaPaths,
  OBJECT_STORAGE,
  type ObjectStorage,
  StorageError,
} from '../storage/object-storage';
import {
  ALLOWED_IMAGE_TYPES,
  ImageRejectedError,
  processImage,
  type RenditionSpec,
  RENDITIONS,
} from './image-processing';
import { MEDIA_LIMITS, type MediaLimits } from './media-limits';
import {
  MEDIA_OWNER_RESOLVERS,
  MediaOwnerNotFoundError,
  type MediaOwnerResolver,
} from './media-owners';

type RenditionKey = RenditionSpec['key'];
interface StoredRendition {
  path: string;
  width: number;
  height: number;
  bytes: number;
}
type Renditions = Partial<Record<RenditionKey, StoredRendition>>;

/** Foto lista para la tienda: tamaños con su ancho (para `srcset`). Nunca una ruta cruda. */
export interface StorefrontImage {
  id: string;
  alt: string | null;
  width: number | null;
  height: number | null;
  thumbUrl: string | null;
  sizes: { url: string; width: number; height: number }[];
}

/** En el orden de RENDITIONS (Postgres no conserva el orden de las claves JSON). */
function orderedRenditions(
  renditions: Renditions,
): [RenditionKey, StoredRendition][] {
  return RENDITIONS.flatMap((spec) => {
    const r = renditions[spec.key];
    return r ? [[spec.key, r] as [RenditionKey, StoredRendition]] : [];
  });
}

function renditionPaths(media: { renditions: unknown }): string[] {
  return Object.values((media.renditions ?? {}) as Renditions)
    .filter((r): r is StoredRendition => Boolean(r))
    .map((r) => r.path);
}

const LIVE = [
  CommerceMediaStatus.UPLOADING,
  CommerceMediaStatus.PROCESSING,
  CommerceMediaStatus.READY,
];
/** Un procesamiento "colgado" más que esto se puede reintentar. */
const STALE_PROCESSING_MS = 5 * 60_000;

/**
 * Fotos de Commerce (C2.1). Flujo:
 *   1. `createUpload`: permisos y cuotas → URL firmada al bucket PRIVADO
 *      (cuarentena). Nada público, nada asociado.
 *   2. `complete`: el backend descarga, valida los bytes reales, procesa con
 *      sharp (sin metadatos, 4 tamaños) y recién ahí la foto queda READY.
 *   3. `attach` / `reorder` / `replace` / `remove`: solo fotos READY del
 *      mismo negocio; el dueño (logo, portada, producto) lo valida su
 *      resolver.
 *   4. `publish` / `unpublish`: copia explícita y reversible al bucket
 *      público, solo si el dueño lo permite (tienda publicada).
 * Todo se busca por `{ id, businessId }`: un id de otro negocio da 404.
 */
@Injectable()
export class CommerceMediaService {
  private readonly logger = new Logger(CommerceMediaService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(MEDIA_LIMITS) private readonly limits: MediaLimits,
    @Inject(MEDIA_OWNER_RESOLVERS)
    private readonly resolvers: MediaOwnerResolver[],
  ) {}

  // ── 1. Subida ─────────────────────────────────────────────────────────

  async createUpload(
    businessId: string,
    dto: { contentType: string; sizeBytes: number },
  ) {
    const store = await this.requireStore(businessId);
    if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(dto.contentType)) {
      throw new BadRequestException('Subí una imagen JPG, PNG o WebP.');
    }
    if (dto.sizeBytes > this.limits.maxUploadBytes) {
      throw new PayloadTooLargeException(
        `La imagen pesa más de ${Math.round(this.limits.maxUploadBytes / 1_048_576)} MB.`,
      );
    }
    await this.assertQuotas(businessId, dto.sizeBytes);

    const id = randomUUID();
    const quarantinePath = mediaPaths.quarantine(businessId, id);
    const upload = await this.storageCall(() =>
      this.storage.createSignedUpload(
        this.storage.privateBucket,
        quarantinePath,
        {
          contentType: dto.contentType,
          maxBytes: this.limits.maxUploadBytes,
          expiresInSeconds: this.limits.uploadTtlSeconds,
        },
      ),
    );
    await this.prisma.commerceMedia.create({
      data: {
        id,
        businessId,
        storeId: store.id,
        quarantinePath,
        declaredContentType: dto.contentType,
        declaredBytes: dto.sizeBytes,
        uploadExpiresAt: upload.expiresAt,
      },
    });
    return { mediaId: id, upload };
  }

  private async assertQuotas(businessId: string, incomingBytes: number) {
    const now = new Date();
    const [pending, live, stored] = await Promise.all([
      this.prisma.commerceMedia.count({
        where: {
          businessId,
          status: CommerceMediaStatus.UPLOADING,
          uploadExpiresAt: { gt: now },
        },
      }),
      this.prisma.commerceMedia.count({
        where: { businessId, status: { in: LIVE }, purgedAt: null },
      }),
      this.prisma.commerceMedia.aggregate({
        where: { businessId, purgedAt: null },
        _sum: { storedBytes: true },
      }),
    ]);
    if (pending >= this.limits.maxPendingUploadsPerBusiness) {
      throw new HttpException(
        'Hay muchas fotos subiéndose a la vez. Esperá a que terminen.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (live >= this.limits.maxMediaPerBusiness) {
      throw new ConflictException(
        `Llegaste al máximo de ${this.limits.maxMediaPerBusiness} fotos. Borrá alguna para subir otra.`,
      );
    }
    // Estimación prudente: las versiones procesadas pesan menos que el original.
    if (
      (stored._sum.storedBytes ?? 0) + incomingBytes >
      this.limits.maxStoredBytesPerBusiness
    ) {
      throw new ConflictException(
        'Llegaste al espacio máximo para fotos. Borrá alguna para subir otra.',
      );
    }
  }

  // ── 2. Validación y procesamiento ─────────────────────────────────────

  /**
   * Idempotente: repetirlo devuelve el mismo resultado; si quedó a mitad de
   * camino por un error del proveedor, lo retoma.
   */
  async complete(businessId: string, mediaId: string) {
    const media = await this.requireMedia(businessId, mediaId);
    if (
      media.status === CommerceMediaStatus.READY ||
      media.status === CommerceMediaStatus.REJECTED
    ) {
      return this.view(media);
    }
    const now = Date.now();
    if (
      media.status === CommerceMediaStatus.PROCESSING &&
      now - media.updatedAt.getTime() < STALE_PROCESSING_MS
    ) {
      return this.view(media);
    }
    if (
      media.status === CommerceMediaStatus.UPLOADING &&
      media.uploadExpiresAt.getTime() < now
    ) {
      return this.view(
        await this.reject(
          media,
          'EXPIRED',
          'La subida venció. Volvé a subir la foto.',
        ),
      );
    }

    // Reclamo atómico: si dos pedidos llegan juntos, procesa uno solo.
    const claimed = await this.prisma.commerceMedia.updateMany({
      where: {
        id: media.id,
        status: media.status,
        updatedAt: media.updatedAt,
      },
      data: {
        status: CommerceMediaStatus.PROCESSING,
        processingAttempts: { increment: 1 },
      },
    });
    if (claimed.count === 0)
      return this.view(await this.requireMedia(businessId, mediaId));
    const attempts = media.processingAttempts + 1;

    try {
      const bytes = await this.storage.download(
        this.storage.privateBucket,
        media.quarantinePath,
      );
      if (!bytes) {
        await this.prisma.commerceMedia.update({
          where: { id: media.id },
          data: { status: CommerceMediaStatus.UPLOADING },
        });
        throw new ConflictException(
          'Todavía no recibimos el archivo. Terminá de subirlo y volvé a intentar.',
        );
      }
      if (bytes.length > this.limits.maxUploadBytes) {
        return this.view(
          await this.reject(
            media,
            'TOO_LARGE',
            'La imagen supera el tamaño máximo.',
          ),
        );
      }
      const processed = await processImage(bytes, media.declaredContentType);
      const renditions: Renditions = {};
      for (const r of processed.renditions) {
        const path = mediaPaths.rendition(
          media.businessId,
          media.storeId,
          media.id,
          r.key,
        );
        // upsert: un reintento después de un corte escribe lo mismo, sin error.
        await this.storage.put(this.storage.privateBucket, path, r.bytes, {
          contentType: 'image/webp',
          cacheSeconds: this.limits.signedReadTtlSeconds,
          upsert: true,
        });
        renditions[r.key] = {
          path,
          width: r.width,
          height: r.height,
          bytes: r.bytes.length,
        };
      }
      await this.safeRemove(this.storage.privateBucket, [media.quarantinePath]);
      const updated = await this.prisma.commerceMedia.update({
        where: { id: media.id },
        data: {
          status: CommerceMediaStatus.READY,
          mimeType: processed.mimeType,
          originalBytes: bytes.length,
          width: processed.width,
          height: processed.height,
          checksum: processed.checksum,
          renditions: renditions as Prisma.InputJsonValue,
          storedBytes: processed.renditions.reduce(
            (n, r) => n + r.bytes.length,
            0,
          ),
          rejectionReason: null,
        },
      });
      return this.view(updated);
    } catch (error) {
      if (error instanceof ImageRejectedError) {
        return this.view(await this.reject(media, error.code, error.message));
      }
      if (error instanceof StorageError) {
        if (error.retryable && attempts < this.limits.maxProcessingAttempts) {
          await this.prisma.commerceMedia.update({
            where: { id: media.id },
            data: { status: CommerceMediaStatus.UPLOADING },
          });
          throw new ServiceUnavailableException(
            'No pudimos guardar la foto ahora. Probá de nuevo.',
          );
        }
        return this.view(
          await this.reject(
            media,
            'STORAGE_ERROR',
            'No pudimos guardar la foto. Volvé a subirla.',
          ),
        );
      }
      throw error;
    }
  }

  private async reject(media: CommerceMedia, code: string, message: string) {
    await this.safeRemove(this.storage.privateBucket, [media.quarantinePath]);
    return this.prisma.commerceMedia.update({
      where: { id: media.id },
      data: {
        status: CommerceMediaStatus.REJECTED,
        rejectionReason: `${code}: ${message}`,
        storedBytes: 0,
      },
    });
  }

  // ── Lectura ───────────────────────────────────────────────────────────

  async get(businessId: string, mediaId: string) {
    return this.view(await this.requireMedia(businessId, mediaId));
  }

  async list(
    businessId: string,
    ownerType: CommerceMediaOwnerType,
    ownerId: string,
  ) {
    const items = await this.prisma.commerceMedia.findMany({
      where: { businessId, ownerType, ownerId, archivedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
    return Promise.all(items.map((m) => this.view(m)));
  }

  /**
   * Miniatura de la foto principal (posición 0) de cada dueño, para
   * listados. Una sola firma en lote, no una por producto.
   */
  async primaryThumbnails(
    businessId: string,
    ownerType: CommerceMediaOwnerType,
    ownerIds: string[],
  ): Promise<Map<string, { mediaId: string; url: string }>> {
    const result = new Map<string, { mediaId: string; url: string }>();
    if (ownerIds.length === 0) return result;
    const media = await this.prisma.commerceMedia.findMany({
      where: {
        businessId,
        ownerType,
        ownerId: { in: ownerIds },
        archivedAt: null,
        status: CommerceMediaStatus.READY,
      },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, ownerId: true, renditions: true },
    });
    const first = new Map<string, (typeof media)[number]>();
    for (const m of media)
      if (m.ownerId && !first.has(m.ownerId)) first.set(m.ownerId, m);
    const entries = [...first.entries()].flatMap(([ownerId, m]) => {
      const thumb = ((m.renditions ?? {}) as Renditions).thumb;
      return thumb ? [{ ownerId, mediaId: m.id, path: thumb.path }] : [];
    });
    if (entries.length === 0) return result;
    const urls = await this.storageCall(() =>
      this.storage.signedReadUrls(
        this.storage.privateBucket,
        entries.map((e) => e.path),
        this.limits.signedReadTtlSeconds,
      ),
    );
    entries.forEach((e, i) =>
      result.set(e.ownerId, { mediaId: e.mediaId, url: urls[i] }),
    );
    return result;
  }

  /**
   * Fotos para la tienda (C2.4), de muchos dueños a la vez.
   *  - `public`: SOLO fotos copiadas al bucket público (`publishedAt`). Una
   *    foto privada nunca sale por la tienda pública, aunque exista.
   *  - `preview`: el dueño mirando su tienda sin publicar. URLs firmadas del
   *    bucket privado, de vida corta, todas en UNA sola firma en lote.
   * `firstOnly` = solo la principal de cada dueño (listados).
   */
  async storefrontImages(
    businessId: string,
    ownerType: CommerceMediaOwnerType,
    ownerIds: string[],
    mode: 'public' | 'preview',
    opts: { firstOnly?: boolean } = {},
  ): Promise<Map<string, StorefrontImage[]>> {
    const result = new Map<string, StorefrontImage[]>();
    if (ownerIds.length === 0) return result;
    const media = await this.prisma.commerceMedia.findMany({
      where: {
        businessId,
        ownerType,
        ownerId: { in: ownerIds },
        archivedAt: null,
        status: CommerceMediaStatus.READY,
        ...(mode === 'public' ? { publishedAt: { not: null } } : {}),
      },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        ownerId: true,
        renditions: true,
        width: true,
        height: true,
        alt: true,
      },
    });
    const chosen = new Map<string, (typeof media)[number][]>();
    for (const m of media) {
      if (!m.ownerId) continue;
      const list = chosen.get(m.ownerId) ?? [];
      if (opts.firstOnly && list.length > 0) continue;
      list.push(m);
      chosen.set(m.ownerId, list);
    }
    const all = [...chosen.values()].flat();
    const paths = all.flatMap((m) =>
      orderedRenditions((m.renditions ?? {}) as Renditions).map(
        ([, r]) => r.path,
      ),
    );
    if (paths.length === 0) return result;
    const urls =
      mode === 'public'
        ? paths.map((path) =>
            this.storage.publicUrl(this.storage.publicBucket, path),
          )
        : await this.storageCall(() =>
            this.storage.signedReadUrls(
              this.storage.privateBucket,
              paths,
              this.limits.signedReadTtlSeconds,
            ),
          );
    const urlByPath = new Map(paths.map((path, i) => [path, urls[i]]));
    for (const [ownerId, list] of chosen) {
      result.set(
        ownerId,
        list.flatMap((m) => {
          const ordered = orderedRenditions((m.renditions ?? {}) as Renditions);
          const sizes = ordered
            .filter(([key]) => key !== 'thumb')
            .map(([, r]) => ({
              url: urlByPath.get(r.path)!,
              width: r.width,
              height: r.height,
            }));
          const thumb = ordered.find(([key]) => key === 'thumb')?.[1];
          if (sizes.length === 0 && !thumb) return [];
          const largest = sizes[sizes.length - 1];
          return [
            {
              id: m.id,
              alt: m.alt,
              width: largest?.width ?? m.width ?? null,
              height: largest?.height ?? m.height ?? null,
              thumbUrl: thumb ? urlByPath.get(thumb.path)! : null,
              sizes,
            },
          ];
        }),
      );
    }
    return result;
  }

  /** "Foto principal" = la primera. Mueve esa foto al frente. */
  async setPrimary(
    businessId: string,
    ownerType: CommerceMediaOwnerType,
    ownerId: string,
    mediaId: string,
  ) {
    const current = await this.prisma.commerceMedia.findMany({
      where: { businessId, ownerType, ownerId, archivedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true },
    });
    if (!current.some((m) => m.id === mediaId)) {
      throw new NotFoundException('Foto no encontrada');
    }
    return this.reorder(businessId, ownerType, ownerId, [
      mediaId,
      ...current.map((m) => m.id).filter((id) => id !== mediaId),
    ]);
  }

  /**
   * Copia las fotos listas de un dueño a otro (duplicar producto). Archivos
   * nuevos en rutas nuevas: borrar o reemplazar una no afecta a la otra.
   * Devuelve cuántas se copiaron; un error del proveedor corta la copia y
   * se informa (lo copiado hasta ahí queda bien asociado).
   */
  async copyAll(
    businessId: string,
    from: { type: CommerceMediaOwnerType; id: string },
    to: { type: CommerceMediaOwnerType; id: string },
  ): Promise<{ copied: number; failed: boolean }> {
    const source = await this.prisma.commerceMedia.findMany({
      where: {
        businessId,
        ownerType: from.type,
        ownerId: from.id,
        archivedAt: null,
        status: CommerceMediaStatus.READY,
      },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
    let copied = 0;
    for (const m of source) {
      const id = randomUUID();
      const renditions: Renditions = {};
      try {
        for (const [key, r] of orderedRenditions(
          (m.renditions ?? {}) as Renditions,
        )) {
          const target = mediaPaths.rendition(m.businessId, m.storeId, id, key);
          await this.storage.copy(
            this.storage.privateBucket,
            r.path,
            this.storage.privateBucket,
            target,
            {
              contentType: 'image/webp',
              cacheSeconds: this.limits.signedReadTtlSeconds,
            },
          );
          renditions[key] = { ...r, path: target };
        }
      } catch (error) {
        if (error instanceof StorageError) {
          const partial = Object.values(renditions)
            .filter((r): r is StoredRendition => Boolean(r))
            .map((r) => r.path);
          await this.safeRemove(this.storage.privateBucket, partial);
          return { copied, failed: true };
        }
        throw error;
      }
      await this.prisma.commerceMedia.create({
        data: {
          id,
          businessId: m.businessId,
          storeId: m.storeId,
          status: CommerceMediaStatus.READY,
          ownerType: to.type,
          ownerId: to.id,
          position: m.position,
          quarantinePath: mediaPaths.quarantine(m.businessId, id),
          declaredContentType: m.declaredContentType,
          declaredBytes: m.declaredBytes,
          uploadExpiresAt: new Date(),
          mimeType: m.mimeType,
          originalBytes: m.originalBytes,
          width: m.width,
          height: m.height,
          checksum: m.checksum,
          renditions: renditions as Prisma.InputJsonValue,
          storedBytes: m.storedBytes,
          alt: m.alt,
        },
      });
      copied++;
    }
    return { copied, failed: false };
  }

  /** Archiva todas las fotos de un dueño (p. ej. al borrar un borrador). */
  async archiveAllFor(
    businessId: string,
    ownerType: CommerceMediaOwnerType,
    ownerId: string,
  ) {
    const items = await this.prisma.commerceMedia.findMany({
      where: { businessId, ownerType, ownerId, archivedAt: null },
      select: { id: true },
    });
    for (const m of items) await this.remove(businessId, m.id);
    return items.length;
  }

  async usage(businessId: string) {
    const [live, stored] = await Promise.all([
      this.prisma.commerceMedia.count({
        where: { businessId, status: { in: LIVE }, purgedAt: null },
      }),
      this.prisma.commerceMedia.aggregate({
        where: { businessId, purgedAt: null },
        _sum: { storedBytes: true },
      }),
    ]);
    return {
      provider: this.storage.name,
      media: live,
      maxMedia: this.limits.maxMediaPerBusiness,
      storedBytes: stored._sum.storedBytes ?? 0,
      maxStoredBytes: this.limits.maxStoredBytesPerBusiness,
      maxUploadBytes: this.limits.maxUploadBytes,
    };
  }

  /**
   * Lo que ve el panel. Las URLs privadas son firmadas y de vida corta; las
   * públicas existen solo si la foto está publicada. Nunca una ruta cruda.
   */
  private async view(media: CommerceMedia) {
    const renditions = (media.renditions ?? {}) as Renditions;
    const ready =
      media.status === CommerceMediaStatus.READY && !media.archivedAt;
    let urls: Partial<Record<RenditionKey, string>> | null = null;
    let publicUrls: Partial<Record<RenditionKey, string>> | null = null;
    if (ready) {
      urls = {};
      const ordered = orderedRenditions(renditions);
      // Una sola firma en lote por foto (no una por tamaño).
      const signed = await this.storageCall(() =>
        this.storage.signedReadUrls(
          this.storage.privateBucket,
          ordered.map(([, r]) => r.path),
          this.limits.signedReadTtlSeconds,
        ),
      );
      ordered.forEach(([key], i) => {
        urls![key] = signed[i];
      });
      if (media.publishedAt) {
        publicUrls = {};
        for (const [key, r] of orderedRenditions(renditions)) {
          publicUrls[key] = this.storage.publicUrl(
            this.storage.publicBucket,
            r.path,
          );
        }
      }
    }
    return {
      id: media.id,
      status: media.status,
      ownerType: media.ownerType,
      ownerId: media.ownerId,
      position: media.position,
      width: media.width,
      height: media.height,
      mimeType: media.mimeType,
      alt: media.alt,
      rejectionReason: media.rejectionReason?.replace(/^[A-Z_]+: /, '') ?? null,
      rejectionCode: media.rejectionReason?.match(/^([A-Z_]+):/)?.[1] ?? null,
      published: Boolean(media.publishedAt) && !media.archivedAt,
      renditions: Object.fromEntries(
        orderedRenditions(renditions).map(([k, r]) => [
          k,
          { width: r.width, height: r.height, bytes: r.bytes },
        ]),
      ),
      urls,
      publicUrls,
      expiresInSeconds: urls ? this.limits.signedReadTtlSeconds : null,
    };
  }

  // ── 3. Asociar, ordenar, reemplazar, borrar ───────────────────────────

  async attach(
    businessId: string,
    mediaId: string,
    ownerType: CommerceMediaOwnerType,
    ownerId: string,
  ) {
    const resolver = this.resolver(ownerType);
    const media = await this.requireMedia(businessId, mediaId);
    if (media.status !== CommerceMediaStatus.READY || media.archivedAt) {
      throw new ConflictException('La foto todavía no está lista.');
    }
    if (media.ownerType === ownerType && media.ownerId === ownerId)
      return this.view(media);
    if (media.ownerType)
      throw new ConflictException('Esa foto ya está asociada a otra cosa.');
    await this.assertOwner(resolver, businessId, ownerId);
    const siblings = await this.prisma.commerceMedia.findMany({
      where: { businessId, ownerType, ownerId, archivedAt: null },
      select: { position: true },
    });
    if (siblings.length >= resolver.maxItems) {
      throw new ConflictException(
        resolver.maxItems === 1
          ? 'Ya hay una foto acá: reemplazala.'
          : `Se admiten hasta ${resolver.maxItems} fotos.`,
      );
    }
    const position =
      siblings.reduce((max, s) => Math.max(max, s.position), -1) + 1;
    const updated = await this.prisma.commerceMedia.update({
      where: { id: media.id },
      data: { ownerType, ownerId, position },
    });
    return this.view(updated);
  }

  async reorder(
    businessId: string,
    ownerType: CommerceMediaOwnerType,
    ownerId: string,
    mediaIds: string[],
  ) {
    await this.assertOwner(this.resolver(ownerType), businessId, ownerId);
    const current = await this.prisma.commerceMedia.findMany({
      where: { businessId, ownerType, ownerId, archivedAt: null },
      select: { id: true },
    });
    const ids = new Set(current.map((m) => m.id));
    if (
      mediaIds.length !== ids.size ||
      new Set(mediaIds).size !== mediaIds.length ||
      !mediaIds.every((id) => ids.has(id))
    ) {
      throw new BadRequestException(
        'El orden tiene que incluir todas las fotos, una vez cada una.',
      );
    }
    await this.prisma.$transaction(
      mediaIds.map((id, position) =>
        this.prisma.commerceMedia.update({ where: { id }, data: { position } }),
      ),
    );
    return this.list(businessId, ownerType, ownerId);
  }

  /**
   * Reemplazo seguro: la foto nueva (otra id = otra URL, sin problemas de
   * caché) toma el lugar de la vieja; la vieja se archiva y sus archivos
   * privados se conservan el período de gracia (referencias históricas).
   */
  async replace(businessId: string, oldId: string, newId: string) {
    const old = await this.requireMedia(businessId, oldId);
    const next = await this.requireMedia(businessId, newId);
    if (!old.ownerType || !old.ownerId || old.archivedAt) {
      throw new ConflictException('La foto a reemplazar no está asociada.');
    }
    if (next.status !== CommerceMediaStatus.READY || next.archivedAt) {
      throw new ConflictException('La foto nueva todavía no está lista.');
    }
    if (next.ownerType)
      throw new ConflictException(
        'La foto nueva ya está asociada a otra cosa.',
      );
    const resolver = this.resolver(old.ownerType);
    const graceUntil = this.purgeDate();
    const [, updated] = await this.prisma.$transaction([
      this.prisma.commerceMedia.update({
        where: { id: old.id },
        data: { archivedAt: new Date(), purgeAfter: graceUntil },
      }),
      this.prisma.commerceMedia.update({
        where: { id: next.id },
        data: {
          ownerType: old.ownerType,
          ownerId: old.ownerId,
          position: old.position,
        },
      }),
    ]);
    if (old.publishedAt) {
      await this.unpublishFiles(old);
      if (await resolver.canPublish(this.prisma, businessId, old.ownerId)) {
        return this.publish(businessId, updated.id);
      }
    }
    return this.view(updated);
  }

  /**
   * Borrar: deja de servirse YA (se quita del bucket público). Los archivos
   * privados se purgan después del período de gracia. Idempotente.
   */
  async remove(businessId: string, mediaId: string) {
    const media = await this.requireMedia(businessId, mediaId, true);
    if (media.archivedAt) return { removed: true };
    await this.prisma.commerceMedia.update({
      where: { id: media.id },
      data: { archivedAt: new Date(), purgeAfter: this.purgeDate() },
    });
    if (media.publishedAt) await this.unpublishFiles(media);
    return { removed: true };
  }

  // ── 4. Publicación explícita y reversible ─────────────────────────────

  async publish(businessId: string, mediaId: string) {
    const media = await this.requireMedia(businessId, mediaId);
    if (media.status !== CommerceMediaStatus.READY || media.archivedAt) {
      throw new ConflictException('La foto todavía no está lista.');
    }
    if (!media.ownerType || !media.ownerId) {
      throw new ConflictException(
        'Una foto suelta no se publica: asociala primero.',
      );
    }
    const allowed = await this.resolver(media.ownerType).canPublish(
      this.prisma,
      businessId,
      media.ownerId,
    );
    if (!allowed) {
      throw new ConflictException(
        'Esta foto no puede ser pública todavía: su tienda o producto no está publicado.',
      );
    }
    if (media.publishedAt) return this.view(media);
    // Todo o nada: la marca queda ANTES de tocar el bucket público. Si algo
    // falla a mitad, se deshace lo copiado; si tampoco se puede, la marca
    // sigue y la reconciliación lo borra. `publishedAt` (lo que la tienda
    // muestra) recién se escribe con todas las versiones copiadas.
    await this.prisma.commerceMedia.update({
      where: { id: media.id },
      data: { publicSyncPendingAt: new Date() },
    });
    try {
      for (const r of Object.values((media.renditions ?? {}) as Renditions)) {
        if (!r) continue;
        await this.storageCall(() =>
          this.storage.copy(
            this.storage.privateBucket,
            r.path,
            this.storage.publicBucket,
            r.path,
            {
              contentType: 'image/webp',
              cacheSeconds: this.limits.publicCacheSeconds,
            },
          ),
        );
      }
    } catch (error) {
      await this.clearPublicFiles(media).catch(() => {
        this.logger.warn(
          `Foto ${media.id}: publicación a medias; queda para la reconciliación.`,
        );
      });
      throw error;
    }
    return this.view(
      await this.prisma.commerceMedia.update({
        where: { id: media.id },
        data: { publishedAt: new Date(), publicSyncPendingAt: null },
      }),
    );
  }

  async unpublish(businessId: string, mediaId: string) {
    const media = await this.requireMedia(businessId, mediaId);
    if (!media.publishedAt) return this.view(media);
    return this.view(await this.unpublishFiles(media));
  }

  /**
   * Primero deja de figurar como pública (la tienda deja de usarla en el
   * acto) y queda marcada; después se borra del bucket. Si el proveedor
   * falla, la reconciliación termina el borrado.
   */
  private async unpublishFiles(media: CommerceMedia) {
    const updated = await this.prisma.commerceMedia.update({
      where: { id: media.id },
      data: { publishedAt: null, publicSyncPendingAt: new Date() },
    });
    try {
      return await this.clearPublicFiles(updated);
    } catch {
      this.logger.warn(
        `Foto ${media.id}: no se pudo borrar del bucket público; queda para la reconciliación.`,
      );
      return updated;
    }
  }

  /** Borra todas las versiones del bucket público y limpia la marca. */
  private async clearPublicFiles(media: CommerceMedia) {
    const paths = renditionPaths(media);
    if (paths.length > 0) {
      await this.storageCall(() =>
        this.storage.remove(this.storage.publicBucket, paths),
      );
    }
    return this.prisma.commerceMedia.update({
      where: { id: media.id },
      data: { publicSyncPendingAt: null },
    });
  }

  /**
   * Retira del bucket público toda foto que ya no puede ser pública (producto
   * pausado o archivado, categoría oculta, tienda sin publicar). El catálogo
   * la llama después de cada cambio que quita algo de la vista pública; la
   * reconciliación periódica la repite para todos los negocios. Nunca
   * publica nada por su cuenta: publicar es siempre explícito.
   */
  async withdrawUnpublishable(businessId?: string, batch = 500) {
    const published = await this.prisma.commerceMedia.findMany({
      where: {
        ...(businessId ? { businessId } : {}),
        publishedAt: { not: null },
      },
      take: batch,
      orderBy: { publishedAt: 'asc' },
    });
    const verdicts = new Map<string, boolean>();
    let withdrawn = 0;
    for (const m of published) {
      let allowed = false;
      if (!m.archivedAt && m.ownerType && m.ownerId) {
        const key = `${m.businessId}:${m.ownerType}:${m.ownerId}`;
        if (!verdicts.has(key)) {
          verdicts.set(
            key,
            await this.resolver(m.ownerType).canPublish(
              this.prisma,
              m.businessId,
              m.ownerId,
            ),
          );
        }
        allowed = verdicts.get(key)!;
      }
      if (!allowed) {
        await this.unpublishFiles(m);
        withdrawn++;
      }
    }
    return withdrawn;
  }

  /**
   * Bucket público igual a la base (corre cada hora, después de la limpieza):
   * primero termina lo que quedó a medias, después retira lo que dejó de
   * poder ser público (producto pausado, categoría oculta, tienda sin
   * publicar). Idempotente.
   */
  async syncPublicBucket(now = new Date(), batch = 100) {
    const sync = await this.reconcilePublicFiles(now, batch);
    let withdrawn = 0;
    let failed = sync.failed;
    try {
      withdrawn = await this.withdrawUnpublishable(undefined, batch * 5);
    } catch {
      failed++;
    }
    if (failed > 0) {
      this.logger.warn(
        `Bucket público: ${failed} pendientes para la próxima corrida.`,
      );
    }
    return { reconciled: sync.fixed, withdrawn, failed };
  }

  /**
   * Termina lo que quedó a medias en el bucket público. Solo toca marcas con
   * más de un minuto, para no pisar una publicación en curso.
   */
  async reconcilePublicFiles(
    now = new Date(),
    batch = 100,
    businessId?: string,
  ) {
    const pending = await this.prisma.commerceMedia.findMany({
      where: {
        ...(businessId ? { businessId } : {}),
        publicSyncPendingAt: { lt: new Date(now.getTime() - 60_000) },
      },
      take: batch,
    });
    let fixed = 0;
    let failed = 0;
    for (const m of pending) {
      try {
        if (m.publishedAt) {
          // Estado viejo: figura pública con la marca puesta. Se retira; si
          // corresponde, el dueño (o la publicación de la tienda) la vuelve a
          // publicar de forma explícita.
          await this.prisma.commerceMedia.update({
            where: { id: m.id },
            data: { publishedAt: null },
          });
        }
        await this.clearPublicFiles(m);
        fixed++;
      } catch {
        failed++;
      }
    }
    return { fixed, failed };
  }

  // ── Limpieza (huérfanos y purga) ──────────────────────────────────────

  /**
   * Idempotente y tolerante a fallos: lo que no se pudo borrar queda para
   * la próxima corrida. Corre cada hora (cola) y también se puede invocar.
   */
  async cleanup(now = new Date(), batch = 100, businessIds?: string[]) {
    // Alcance opcional (tests en paralelo); en producción, todos los negocios.
    const scope = businessIds ? { businessId: { in: businessIds } } : {};
    const result = {
      expired: 0,
      lateSwept: 0,
      unstuck: 0,
      orphaned: 0,
      purged: 0,
      failed: 0,
    };

    const expired = await this.prisma.commerceMedia.findMany({
      where: {
        ...scope,
        status: CommerceMediaStatus.UPLOADING,
        uploadExpiresAt: { lt: new Date(now.getTime() - 60_000) },
      },
      take: batch,
    });
    for (const m of expired) {
      try {
        await this.storage.remove(this.storage.privateBucket, [
          m.quarantinePath,
        ]);
        await this.prisma.commerceMedia.update({
          where: { id: m.id },
          data: {
            status: CommerceMediaStatus.REJECTED,
            rejectionReason: 'EXPIRED: La subida venció sin completarse.',
            purgedAt: now,
          },
        });
        result.expired++;
      } catch {
        result.failed++;
      }
    }

    // Barrido tardío: una URL firmada del proveedor puede seguir sirviendo
    // después de que Flikker rechazó la subida (Supabase: 2 h). Si alguien
    // sube igual, ese archivo nunca se procesa ni se asocia (la foto está
    // REJECTED); acá se borra mientras dure la ventana del proveedor.
    const window =
      Math.max(
        this.storage.signedUploadValiditySeconds ?? 0,
        this.limits.uploadTtlSeconds,
      ) + 3600;
    const recentRejected = await this.prisma.commerceMedia.findMany({
      where: {
        ...scope,
        status: CommerceMediaStatus.REJECTED,
        createdAt: { gte: new Date(now.getTime() - window * 1000) },
      },
      select: { id: true, quarantinePath: true },
      take: batch * 5,
    });
    if (recentRejected.length > 0) {
      try {
        await this.storage.remove(
          this.storage.privateBucket,
          recentRejected.map((m) => m.quarantinePath),
        );
        result.lateSwept = recentRejected.length;
      } catch {
        result.failed++;
      }
    }

    const stuck = await this.prisma.commerceMedia.updateMany({
      where: {
        ...scope,
        status: CommerceMediaStatus.PROCESSING,
        updatedAt: { lt: new Date(now.getTime() - STALE_PROCESSING_MS * 3) },
      },
      data: { status: CommerceMediaStatus.UPLOADING },
    });
    result.unstuck = stuck.count;

    const orphaned = await this.prisma.commerceMedia.updateMany({
      where: {
        ...scope,
        status: CommerceMediaStatus.READY,
        ownerType: null,
        archivedAt: null,
        createdAt: {
          lt: new Date(
            now.getTime() - this.limits.unattachedTtlHours * 3_600_000,
          ),
        },
      },
      data: { archivedAt: now, purgeAfter: now },
    });
    result.orphaned = orphaned.count;

    const toPurge = await this.prisma.commerceMedia.findMany({
      where: {
        ...scope,
        archivedAt: { not: null },
        purgeAfter: { lte: now },
        purgedAt: null,
      },
      take: batch,
    });
    for (const m of toPurge) {
      const paths = Object.values((m.renditions ?? {}) as Renditions)
        .filter((r): r is StoredRendition => Boolean(r))
        .map((r) => r.path);
      try {
        await this.storage.remove(this.storage.publicBucket, paths);
        await this.storage.remove(this.storage.privateBucket, [
          ...paths,
          m.quarantinePath,
        ]);
        await this.prisma.commerceMedia.update({
          where: { id: m.id },
          data: { purgedAt: now, publishedAt: null, storedBytes: 0 },
        });
        result.purged++;
      } catch {
        result.failed++;
      }
    }
    if (result.failed > 0) {
      this.logger.warn(
        `Limpieza de fotos: ${result.failed} pendientes para la próxima corrida.`,
      );
    }
    return result;
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  private async requireStore(businessId: string) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      select: { id: true, status: true },
    });
    if (!store || store.status === CommerceStatus.DISABLED) {
      throw new ConflictException('Activá Flikker Commerce para subir fotos.');
    }
    return store;
  }

  private async requireMedia(
    businessId: string,
    mediaId: string,
    includeArchived = false,
  ) {
    const media = await this.prisma.commerceMedia.findFirst({
      where: {
        id: mediaId,
        businessId,
        ...(includeArchived ? {} : { archivedAt: null }),
      },
    });
    if (!media) throw new NotFoundException('Foto no encontrada');
    return media;
  }

  private resolver(type: CommerceMediaOwnerType) {
    const resolver = this.resolvers.find((r) => r.type === type);
    if (!resolver)
      throw new BadRequestException(
        'Todavía no se pueden asociar fotos a eso.',
      );
    return resolver;
  }

  private async assertOwner(
    resolver: MediaOwnerResolver,
    businessId: string,
    ownerId: string,
  ) {
    try {
      await resolver.assertOwner(this.prisma, businessId, ownerId);
    } catch (error) {
      if (error instanceof MediaOwnerNotFoundError)
        throw new NotFoundException('No encontrado');
      throw error;
    }
  }

  private purgeDate() {
    return new Date(Date.now() + this.limits.purgeGraceDays * 86_400_000);
  }

  private async safeRemove(bucket: string, paths: string[]) {
    try {
      await this.storage.remove(bucket, paths);
    } catch (error) {
      // La limpieza periódica lo reintenta; no frena la operación.
      this.logger.warn(
        `No se pudo borrar un archivo: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /** Traduce errores del proveedor a respuestas claras (sin detalles internos). */
  private async storageCall<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      if (error instanceof StorageError) {
        throw new ServiceUnavailableException(
          error.status === 503 && !error.retryable
            ? 'El almacenamiento de fotos no está configurado.'
            : 'No pudimos acceder al almacenamiento de fotos. Probá de nuevo.',
        );
      }
      throw error;
    }
  }
}
