import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CommerceMediaOwnerType,
  CommerceProductStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../../common/services/audit.service';
import { CommerceMediaService } from '../media/commerce-media.service';
import { isModuleEnabled } from '../commerce-status';
import { MAX_COVER_BYTES, validateImage } from '../setup-rules';
import {
  BACKGROUNDS,
  CARD_STYLES,
  CATALOG_DENSITIES,
  CATALOG_LAYOUTS,
  colorProblem,
  HERO_ALIGNS,
  HERO_LAYOUTS,
  LOCKED_SECTIONS,
  MAX_FEATURED,
  normalizeHex,
  OPTIONAL_SECTIONS,
  TYPOGRAPHY_KEYS,
  validateSettings,
} from './design-rules';
import {
  availableThemes,
  findTheme,
  resolveTheme,
  THEME_CATALOG,
} from './theme-catalog';

export interface SaveDesignInput {
  version: number;
  themeKey: string;
  settings: unknown;
  /** Solo lo que cambió (la identidad también se edita en la configuración inicial). */
  identity?: {
    publicName?: string | null;
    description?: string | null;
    primaryColor?: string | null;
    secondaryColor?: string | null;
    coverImageUrl?: string | null;
  };
}

/**
 * C2.5 — Commerce → Diseño.
 *
 * Guarda en UNA escritura (botón "Guardar", nunca por cada cambio) el tema,
 * las opciones de diseño y, si cambiaron, los campos de identidad que ya
 * existían desde C1 (título, descripción, colores, portada): no hay copias.
 * Bloqueo optimista con `designVersion`. Nunca cambia el estado de la
 * tienda: guardar el diseño no la publica.
 */
@Injectable()
export class CommerceDesignService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: CommerceMediaService,
  ) {}

  private async store(businessId: string) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      include: {
        business: {
          select: {
            name: true,
            shortBio: true,
            description: true,
            primaryColor: true,
            secondaryColor: true,
          },
        },
      },
    });
    if (!store || !isModuleEnabled(store.status)) {
      throw new ConflictException(
        'Activá Flikker Commerce para diseñar tu tienda.',
      );
    }
    return store;
  }

  /** Temas a medida vigentes para el negocio. */
  async grantedThemeKeys(businessId: string): Promise<string[]> {
    const grants = await this.prisma.commerceThemeGrant.findMany({
      where: { businessId, revokedAt: null },
      select: { themeKey: true },
    });
    return grants.map((g) => g.themeKey);
  }

  async get(businessId: string) {
    const store = await this.store(businessId);
    const granted = await this.grantedThemeKeys(businessId);
    const { theme, settings, fallback } = resolveTheme(store, granted);
    return {
      version: store.designVersion,
      updatedAt: store.designUpdatedAt,
      theme: { key: theme.key, name: theme.name, version: theme.version },
      /** El tema elegido ya no está habilitado: se muestra el estándar. */
      themeFallback: fallback,
      availableThemes: availableThemes(granted).map((t) => ({
        key: t.key,
        name: t.name,
        description: t.description,
        version: t.version,
        custom: t.access === 'granted',
        defaults: t.defaults,
      })),
      settings,
      identity: {
        publicName: store.publicName,
        description: store.description,
        primaryColor: store.primaryColor,
        secondaryColor: store.secondaryColor,
        coverImageUrl: store.coverImageUrl,
        // Para mostrar lo que se usa cuando la tienda no definió uno propio.
        fallbackName: store.business.name,
        fallbackDescription:
          store.business.shortBio ?? store.business.description ?? null,
      },
      options: {
        typography: TYPOGRAPHY_KEYS,
        backgrounds: BACKGROUNDS,
        heroLayouts: HERO_LAYOUTS,
        heroAligns: HERO_ALIGNS,
        cards: CARD_STYLES,
        catalogLayouts: CATALOG_LAYOUTS,
        catalogDensities: CATALOG_DENSITIES,
        optionalSections: OPTIONAL_SECTIONS,
        lockedSections: LOCKED_SECTIONS,
      },
      featured: await this.featured(businessId, store.id),
      limits: { maxFeatured: MAX_FEATURED, maxCoverBytes: MAX_COVER_BYTES },
    };
  }

  async save(businessId: string, userId: string, input: SaveDesignInput) {
    const store = await this.store(businessId);
    const granted = await this.grantedThemeKeys(businessId);
    const theme = findTheme(input.themeKey);
    if (!theme || !availableThemes(granted).some((t) => t.key === theme.key)) {
      throw new BadRequestException(
        'Ese tema no está disponible para tu tienda.',
      );
    }
    const checked = validateSettings(input.settings);
    if (!checked.ok) throw new BadRequestException(checked.message);
    const settings = checked.value;

    const data: Prisma.CommerceStoreUpdateManyMutationInput = {
      themeKey: theme.key,
      themeVersion: theme.version,
      themeSettings: settings as unknown as Prisma.InputJsonValue,
      designVersion: { increment: 1 },
      designUpdatedAt: new Date(),
    };
    const id = input.identity ?? {};
    const text = (v: string | null | undefined, max: number, label: string) => {
      if (v === undefined) return undefined;
      const t = v?.trim() ?? '';
      if (t.length > max)
        throw new BadRequestException(`${label}: hasta ${max} caracteres.`);
      return t || null;
    };
    const publicName = text(id.publicName, 80, 'El título');
    if (publicName !== undefined) data.publicName = publicName;
    const description = text(id.description, 400, 'La descripción');
    if (description !== undefined) data.description = description;

    // Colores: los efectivos (lo nuevo o lo guardado) tienen que ser legibles.
    const color = (v: string | null | undefined, label: string) => {
      if (v === undefined) return undefined;
      if (v === null || v === '') return null;
      const hex = normalizeHex(v);
      if (!hex)
        throw new BadRequestException(`${label} no es un color válido.`);
      return hex;
    };
    const primary = color(id.primaryColor, 'El color principal');
    const secondary = color(id.secondaryColor, 'El color secundario');
    if (primary !== undefined) data.primaryColor = primary;
    if (secondary !== undefined) data.secondaryColor = secondary;
    const effPrimary = normalizeHex(
      primary !== undefined
        ? primary
        : (store.primaryColor ?? store.business.primaryColor),
    );
    const effSecondary = normalizeHex(
      secondary !== undefined
        ? secondary
        : (store.secondaryColor ?? store.business.secondaryColor),
    );
    const primaryIssue =
      effPrimary && colorProblem(effPrimary, 'primary', settings.background);
    if (primaryIssue) throw new BadRequestException(primaryIssue);
    const secondaryIssue =
      effSecondary &&
      colorProblem(effSecondary, 'secondary', settings.background);
    if (secondaryIssue) throw new BadRequestException(secondaryIssue);

    if (id.coverImageUrl !== undefined) {
      if (id.coverImageUrl === null || id.coverImageUrl === '') {
        data.coverImageUrl = null;
      } else {
        // La misma validación (y el mismo campo) que la portada de C1.
        const check = validateImage(id.coverImageUrl, MAX_COVER_BYTES);
        if (!check.ok) throw new BadRequestException(check.message);
        data.coverImageUrl = id.coverImageUrl;
      }
    }

    const updated = await this.prisma.commerceStore.updateMany({
      where: { id: store.id, designVersion: input.version },
      data,
    });
    if (updated.count === 0) {
      throw new ConflictException(
        'El diseño cambió en otra pestaña o por otra persona. Recargá para ver la última versión.',
      );
    }
    await this.audit.log({
      businessId,
      userId,
      action: 'COMMERCE_DESIGN_UPDATED',
      entityType: 'CommerceStore',
      entityId: store.id,
      metadata: {
        themeKey: theme.key,
        themeVersion: theme.version,
        identityFields: Object.keys(id).filter(
          (k) => (id as Record<string, unknown>)[k] !== undefined,
        ),
      },
    });
    return this.get(businessId);
  }

  // ── Destacados ──

  private async featured(businessId: string, storeId: string) {
    const products = await this.prisma.commerceProduct.findMany({
      where: { storeId, businessId, featuredPosition: { not: null } },
      orderBy: [{ featuredPosition: 'asc' }, { id: 'asc' }],
      include: { category: { select: { visible: true, archivedAt: true } } },
    });
    const thumbs = await this.media.primaryThumbnails(
      businessId,
      CommerceMediaOwnerType.PRODUCT,
      products.map((p) => p.id),
    );
    return products.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      // Lo que el público NO va a ver, para avisarle al dueño.
      hiddenReason:
        p.status !== CommerceProductStatus.ACTIVE || p.archivedAt
          ? 'No está a la venta: no aparece en la tienda.'
          : p.category && (!p.category.visible || p.category.archivedAt)
            ? 'Su categoría está oculta: no aparece en la tienda.'
            : null,
      thumbnailUrl: thumbs.get(p.id)?.url ?? null,
    }));
  }

  /**
   * Lista completa y ordenada de destacados (hasta 8). Reemplaza la
   * anterior en una transacción: posiciones estables 0..n-1.
   */
  async setFeatured(businessId: string, userId: string, productIds: string[]) {
    const store = await this.store(businessId);
    if (productIds.length > MAX_FEATURED) {
      throw new BadRequestException(
        `Podés destacar hasta ${MAX_FEATURED} productos.`,
      );
    }
    if (new Set(productIds).size !== productIds.length) {
      throw new BadRequestException('Hay productos repetidos.');
    }
    const found = await this.prisma.commerceProduct.findMany({
      where: { id: { in: productIds }, storeId: store.id, businessId },
      select: { id: true, archivedAt: true },
    });
    if (found.length !== productIds.length) {
      throw new NotFoundException('Producto no encontrado');
    }
    if (found.some((p) => p.archivedAt)) {
      throw new BadRequestException(
        'Un producto archivado no se puede destacar.',
      );
    }
    await this.prisma.$transaction([
      this.prisma.commerceProduct.updateMany({
        where: {
          storeId: store.id,
          businessId,
          featuredPosition: { not: null },
          id: { notIn: productIds },
        },
        data: { featuredPosition: null },
      }),
      ...productIds.map((id, index) =>
        this.prisma.commerceProduct.update({
          where: { id },
          data: { featuredPosition: index },
        }),
      ),
    ]);
    await this.audit.log({
      businessId,
      userId,
      action: 'COMMERCE_FEATURED_UPDATED',
      entityType: 'CommerceStore',
      entityId: store.id,
      metadata: { productIds },
    });
    return this.featured(businessId, store.id);
  }

  // ── Temas a medida (solo administradores de Flikker) ──

  async listThemeGrants() {
    const grants = await this.prisma.commerceThemeGrant.findMany({
      orderBy: { createdAt: 'desc' },
      include: { business: { select: { id: true, name: true } } },
    });
    return THEME_CATALOG.map((t) => ({
      key: t.key,
      name: t.name,
      version: t.version,
      access: t.access,
      grants: grants
        .filter((g) => g.themeKey === t.key)
        .map((g) => ({
          businessId: g.businessId,
          businessName: g.business.name,
          note: g.note,
          createdAt: g.createdAt,
          revokedAt: g.revokedAt,
        })),
    }));
  }

  async grantTheme(
    themeKey: string,
    businessId: string,
    adminId: string,
    note?: string,
  ) {
    const theme = findTheme(themeKey);
    if (!theme || theme.access !== 'granted') {
      throw new NotFoundException('Tema a medida no encontrado');
    }
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true },
    });
    if (!business) throw new NotFoundException('Negocio no encontrado');
    const grant = await this.prisma.commerceThemeGrant.upsert({
      where: { themeKey_businessId: { themeKey, businessId } },
      create: { themeKey, businessId, grantedById: adminId, note },
      update: { revokedAt: null, grantedById: adminId, note },
    });
    await this.audit.log({
      businessId,
      userId: adminId,
      action: 'COMMERCE_THEME_GRANTED',
      entityType: 'CommerceThemeGrant',
      entityId: grant.id,
      metadata: { themeKey },
    });
    return grant;
  }

  /** Revocar: la tienda vuelve sola al estándar (sus opciones se conservan). */
  async revokeTheme(themeKey: string, businessId: string, adminId: string) {
    const grant = await this.prisma.commerceThemeGrant.findUnique({
      where: { themeKey_businessId: { themeKey, businessId } },
    });
    if (!grant) throw new NotFoundException('Permiso no encontrado');
    const updated = await this.prisma.commerceThemeGrant.update({
      where: { id: grant.id },
      data: { revokedAt: grant.revokedAt ?? new Date() },
    });
    await this.audit.log({
      businessId,
      userId: adminId,
      action: 'COMMERCE_THEME_REVOKED',
      entityType: 'CommerceThemeGrant',
      entityId: grant.id,
      metadata: { themeKey },
    });
    return updated;
  }
}
