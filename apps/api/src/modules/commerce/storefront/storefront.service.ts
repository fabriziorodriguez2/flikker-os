import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BusinessStatus,
  CommerceMediaOwnerType,
  CommerceProductStatus,
  CommerceStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CommerceMediaService } from '../media/commerce-media.service';
import { CommerceCatalogService } from '../catalog/commerce-catalog.service';
import { CommerceDesignService } from '../design/commerce-design.service';
import { resolveTheme } from '../design/theme-catalog';
import {
  availabilityOf,
  publicProductWhere,
  SLUG_PATTERN,
} from '../catalog/catalog-rules';
import {
  groupIssue,
  isAvailableNow,
  quoteSelection,
  type PricingGroup,
  type Selection,
} from '../catalog/pricing';
import { commerceStoreDomain } from '../commerce.service';
import {
  CART_MAX_UNITS,
  quoteCart,
  type CartLineInput,
  type CartLineQuote,
  type CartProduct,
  type CartQuote,
} from './cart-quote';
import type { StorefrontImage } from '../media/commerce-media.service';

/** Cotización del carrito con la foto principal de cada línea. */
export interface StorefrontCartQuote extends Omit<CartQuote, 'lines'> {
  /** Vista previa del dueño: carrito de demostración (los pedidos son de prueba). */
  demo: boolean;
  lines: (CartLineQuote & { image: StorefrontImage | null })[];
}

/** Lectura de la base: el cliente normal o el de una transacción (C3.3). */
export type DbClient = Prisma.TransactionClient | PrismaService;

export interface CartQuoteOptions {
  /** Dentro de la transacción del pedido: lee con ese cliente. */
  client?: DbClient;
  /** Conserva `snapshot` y `stock` de cada línea (uso interno del pedido). */
  internal?: boolean;
  /** Fotos de las líneas (no hacen falta para crear un pedido). */
  images?: boolean;
}
import { isModuleEnabled, isPublished } from '../commerce-status';
import { normalizeSubdomain, subdomainProblem } from '../subdomain';
import {
  clip,
  contentVersion,
  orderingFor,
  type StorefrontOrdering,
  decodeImageDataUri,
  publicGroups,
  publicQuote,
  publicVariants,
  storeView,
  type PublicQuote,
  type StorefrontData,
  type StorefrontMode,
  type StorefrontProductCard,
  type StorefrontProductDetail,
} from './storefront-views';

/** El mismo mensaje para "no existe" y "no publicada": no se puede averiguar qué tiendas hay. */
export const STORE_NOT_AVAILABLE = 'Esta tienda no está disponible.';

/** Un negocio dado de baja o suspendido no tiene tienda pública, esté como esté la tienda. */
/** C3.5 — Negocio suspendido o inactivo: el seguimiento queda en solo lectura. */
export function trackingReadOnly(store: StoreWithBusiness): boolean {
  return (
    !store.business.isActive || BUSINESS_OFFLINE.includes(store.business.status)
  );
}

export const BUSINESS_OFFLINE: BusinessStatus[] = [
  BusinessStatus.INACTIVE,
  BusinessStatus.SUSPENDED,
  BusinessStatus.ARCHIVED,
];

export const BUSINESS_FIELDS = {
  name: true,
  legalName: true,
  shortBio: true,
  description: true,
  logoUrl: true,
  primaryColor: true,
  secondaryColor: true,
  currency: true,
  timezone: true,
  isActive: true,
  status: true,
} satisfies Prisma.BusinessSelect;

export type StoreWithBusiness = Prisma.CommerceStoreGetPayload<{
  include: { business: { select: typeof BUSINESS_FIELDS } };
}>;

/**
 * C2.4 — Tienda online. Dos entradas y una sola forma de armar los datos:
 *
 *  - Pública (`/public/stores/:subdomain`): la tienda se resuelve SOLO por
 *    subdominio validado; tiene que estar publicada (`ACTIVE`) y su negocio
 *    activo. Si no, 404 idéntico al de una tienda inexistente. Fotos: solo
 *    las copiadas al bucket público.
 *  - Vista previa (`/commerce/storefront/preview`): el negocio sale de
 *    `TenantGuard` (sesión del panel), nunca de un parámetro. Muestra lo
 *    mismo que vería el público, con fotos firmadas del bucket privado.
 *
 * En los dos casos los productos pasan por `publicProductWhere()` y la
 * disponibilidad por las mismas reglas que la cotización. Nunca hay compra.
 */
@Injectable()
export class StorefrontService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: CommerceMediaService,
    private readonly catalog: CommerceCatalogService,
    private readonly designs: CommerceDesignService,
  ) {}

  /** Tema efectivo (con permisos vigentes) y opciones normalizadas. */
  private async design(store: StoreWithBusiness) {
    const granted = await this.designs.grantedThemeKeys(store.businessId);
    const { theme, settings } = resolveTheme(store, granted);
    return { theme: { key: theme.key, version: theme.version }, settings };
  }

  // ── Resolución de la tienda ──

  /** Subdominio → tienda publicada. Cualquier otra cosa: 404 sin detalles. */
  async resolvePublic(subdomainRaw: string): Promise<StoreWithBusiness> {
    const subdomain = normalizeSubdomain(String(subdomainRaw ?? ''));
    if (subdomainProblem(subdomain)) {
      throw new NotFoundException(STORE_NOT_AVAILABLE);
    }
    const store = await this.prisma.commerceStore.findUnique({
      where: { subdomain },
      include: { business: { select: BUSINESS_FIELDS } },
    });
    if (
      !store ||
      store.status !== CommerceStatus.ACTIVE ||
      !store.business.isActive ||
      BUSINESS_OFFLINE.includes(store.business.status)
    ) {
      throw new NotFoundException(STORE_NOT_AVAILABLE);
    }
    return store;
  }

  /**
   * C3.4 — Seguimiento de un pedido: la tienda por subdominio con el módulo
   * encendido aunque ya no esté publicada (un comprador sigue su pedido
   * aunque la tienda se pause o despublique). Negocio dado de baja: 404.
   */
  async resolveForTracking(subdomainRaw: string): Promise<StoreWithBusiness> {
    const subdomain = normalizeSubdomain(String(subdomainRaw ?? ''));
    if (subdomainProblem(subdomain))
      throw new NotFoundException(STORE_NOT_AVAILABLE);
    const store = await this.prisma.commerceStore.findUnique({
      where: { subdomain },
      include: { business: { select: BUSINESS_FIELDS } },
    });
    // C3.5 — El seguimiento NO depende de la publicación ni de que Commerce
    // siga encendido: un comprador consulta su pedido igual. Si el negocio
    // está suspendido o inactivo, el servicio lo muestra en solo lectura
    // (`trackingReadOnly`). Un negocio eliminado borra sus pedidos (404).
    if (!store) throw new NotFoundException(STORE_NOT_AVAILABLE);
    return store;
  }

  /** Tienda del negocio activo del panel (cualquier estado con el módulo encendido). */
  async resolvePreview(businessId: string): Promise<StoreWithBusiness> {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      include: { business: { select: BUSINESS_FIELDS } },
    });
    if (!store || !isModuleEnabled(store.status)) {
      throw new ConflictException(
        'Activá Flikker Commerce para ver la vista previa de tu tienda.',
      );
    }
    return store;
  }

  // ── Inicio ──

  async publicHome(subdomain: string): Promise<StorefrontData> {
    return this.home(await this.resolvePublic(subdomain), 'public');
  }

  async previewHome(businessId: string): Promise<StorefrontData> {
    return this.home(await this.resolvePreview(businessId), 'preview');
  }

  private async home(
    store: StoreWithBusiness,
    mode: StorefrontMode,
    now = new Date(),
  ): Promise<StorefrontData> {
    const [zones, categories, products] = await Promise.all([
      store.deliveryEnabled
        ? this.prisma.commerceDeliveryZone.findMany({
            where: { storeId: store.id, archivedAt: null, active: true },
            orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
            select: {
              name: true,
              fee: true,
              etaMinMinutes: true,
              etaMaxMinutes: true,
            },
          })
        : Promise.resolve([]),
      this.prisma.commerceCategory.findMany({
        where: { storeId: store.id, visible: true, archivedAt: null },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, slug: true, name: true, description: true },
      }),
      this.prisma.commerceProduct.findMany({
        where: publicProductWhere(store.id),
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        take: 1000,
      }),
    ]);

    const ids = products.map((p) => p.id);
    const [variants, links, blocked, images] = await Promise.all([
      this.prisma.commerceProductVariant.findMany({
        where: { productId: { in: ids }, archivedAt: null, enabled: true },
        select: {
          productId: true,
          price: true,
          enabled: true,
          soldOutUntil: true,
          trackStock: true,
          stockQuantity: true,
          archivedAt: true,
        },
      }),
      this.prisma.commerceProductModifierGroup.findMany({
        where: { productId: { in: ids }, group: { archivedAt: null } },
        select: { productId: true, groupId: true },
      }),
      this.catalog.blockedGroupIds(store.id, now),
      this.media.storefrontImages(
        store.businessId,
        CommerceMediaOwnerType.PRODUCT,
        ids,
        mode,
        { firstOnly: true },
      ),
    ]);
    const blockedSet = new Set(blocked);

    const cards: StorefrontProductCard[] = products.map((p) => {
      const vs = variants.filter((v) => v.productId === p.id);
      const groupIds = links
        .filter((l) => l.productId === p.id)
        .map((l) => l.groupId);
      let min: Prisma.Decimal | null = null;
      let max: Prisma.Decimal | null = null;
      for (const v of vs) {
        if (!min || v.price.lessThan(min)) min = v.price;
        if (!max || v.price.greaterThan(max)) max = v.price;
      }
      const availability = availabilityOf(p, now, {
        anyVariantAvailable: p.hasVariants
          ? vs.some((v) => isAvailableNow(v, now))
          : undefined,
        blockedByGroup: groupIds.some((id) => blockedSet.has(id)),
      });
      const price = p.hasVariants ? (min ?? p.price) : p.price;
      return {
        id: p.id,
        slug: p.slug,
        name: p.name,
        description: clip(p.description, 220),
        categoryId: p.categoryId,
        currency: p.currency,
        price: price.toFixed(2),
        priceTo:
          p.hasVariants && max && min && !max.equals(min)
            ? max.toFixed(2)
            : null,
        compareAtPrice:
          !p.hasVariants && p.compareAtPrice
            ? p.compareAtPrice.toFixed(2)
            : null,
        hasVariants: p.hasVariants,
        customizable: p.hasVariants || groupIds.length > 0,
        // Con variantes y sin ninguna ofrecida no hay nada que cotizar.
        available:
          availability === 'AVAILABLE' && (!p.hasVariants || vs.length > 0),
        image: images.get(p.id)?.[0] ?? null,
      };
    });

    const used = new Set(cards.map((c) => c.categoryId));
    const position = new Map(
      products
        .filter((p) => p.featuredPosition !== null)
        .map((p) => [p.id, p.featuredPosition as number]),
    );
    // Solo productos que ya pasaron el filtro público (activos, categoría
    // visible); los agotados quedan marcados como no disponibles.
    const featured = cards
      .filter((c) => position.has(c.id))
      .sort(
        (a, b) =>
          position.get(a.id)! - position.get(b.id)! || a.id.localeCompare(b.id),
      )
      .slice(0, 8);
    return {
      mode,
      store: storeView(store, store.business, zones, mode, now),
      design: await this.design(store),
      categories: categories.filter((c) => used.has(c.id)),
      products: cards,
      featured,
      preview: mode === 'preview' ? await this.previewInfo(store) : null,
      ordering: orderingFor(store.id, mode),
    };
  }

  private async previewInfo(store: StoreWithBusiness) {
    const counts = await this.prisma.commerceProduct.groupBy({
      by: ['status'],
      where: {
        storeId: store.id,
        archivedAt: null,
        status: {
          in: [CommerceProductStatus.DRAFT, CommerceProductStatus.INACTIVE],
        },
      },
      _count: { _all: true },
    });
    const count = (s: CommerceProductStatus) =>
      counts.find((c) => c.status === s)?._count._all ?? 0;
    return {
      status: store.status,
      published: isPublished(store.status),
      publicHost: store.subdomain
        ? `${store.subdomain}.${commerceStoreDomain()}`
        : null,
      hiddenProducts: {
        draft: count(CommerceProductStatus.DRAFT),
        inactive: count(CommerceProductStatus.INACTIVE),
      },
    };
  }

  // ── Detalle de producto ──

  async publicProduct(subdomain: string, slug: string) {
    return this.product(await this.resolvePublic(subdomain), slug, 'public');
  }

  async previewProduct(businessId: string, slug: string) {
    return this.product(await this.resolvePreview(businessId), slug, 'preview');
  }

  private async loadProduct(store: StoreWithBusiness, slug: string) {
    if (!SLUG_PATTERN.test(slug ?? '')) {
      throw new NotFoundException('Producto no encontrado');
    }
    const product = await this.prisma.commerceProduct.findFirst({
      where: { ...publicProductWhere(store.id), slug },
      include: {
        variantAxes: { orderBy: { position: 'asc' }, take: 1 },
        variants: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] },
        modifierGroups: {
          orderBy: { position: 'asc' },
          include: {
            group: {
              include: {
                options: {
                  where: { archivedAt: null },
                  orderBy: { position: 'asc' },
                },
              },
            },
          },
        },
      },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');
    return product;
  }

  private async product(
    store: StoreWithBusiness,
    slug: string,
    mode: StorefrontMode,
    now = new Date(),
  ): Promise<{
    store: StorefrontData['store'];
    design: StorefrontData['design'];
    product: StorefrontProductDetail;
    category: { slug: string; name: string } | null;
    preview: StorefrontData['preview'];
    ordering: StorefrontOrdering;
  }> {
    const p = await this.loadProduct(store, slug);
    const [images, category, zones] = await Promise.all([
      this.media.storefrontImages(
        store.businessId,
        CommerceMediaOwnerType.PRODUCT,
        [p.id],
        mode,
      ),
      p.categoryId
        ? this.prisma.commerceCategory.findFirst({
            where: { id: p.categoryId, storeId: store.id },
            select: { slug: true, name: true },
          })
        : Promise.resolve(null),
      store.deliveryEnabled
        ? this.prisma.commerceDeliveryZone.findMany({
            where: { storeId: store.id, archivedAt: null, active: true },
            orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
            select: {
              name: true,
              fee: true,
              etaMinMinutes: true,
              etaMaxMinutes: true,
            },
          })
        : Promise.resolve([]),
    ]);
    const variants = publicVariants(p.variants, now);
    const groups = p.modifierGroups.map((a) => a.group);
    const blockedByGroup = groups.some(
      (g) => !g.archivedAt && groupIssue(g as unknown as PricingGroup, now),
    );
    const availability = availabilityOf(p, now, {
      anyVariantAvailable: p.hasVariants
        ? variants.some((v) => v.available)
        : undefined,
      blockedByGroup,
    });
    const prices = variants.map((v) => new Prisma.Decimal(v.price));
    const min = prices.reduce<Prisma.Decimal | null>(
      (m, v) => (!m || v.lessThan(m) ? v : m),
      null,
    );
    const max = prices.reduce<Prisma.Decimal | null>(
      (m, v) => (!m || v.greaterThan(m) ? v : m),
      null,
    );
    const modifierGroups = publicGroups(groups, now);
    return {
      store: storeView(store, store.business, zones, mode, now),
      design: await this.design(store),
      category,
      preview: mode === 'preview' ? await this.previewInfo(store) : null,
      ordering: orderingFor(store.id, mode),
      product: {
        id: p.id,
        slug: p.slug,
        name: p.name,
        description: p.description?.trim() || null,
        categoryId: p.categoryId,
        currency: p.currency,
        price: (p.hasVariants ? (min ?? p.price) : p.price).toFixed(2),
        priceTo:
          p.hasVariants && min && max && !max.equals(min)
            ? max.toFixed(2)
            : null,
        compareAtPrice:
          !p.hasVariants && p.compareAtPrice
            ? p.compareAtPrice.toFixed(2)
            : null,
        hasVariants: p.hasVariants,
        customizable: p.hasVariants || modifierGroups.length > 0,
        available:
          availability === 'AVAILABLE' &&
          (!p.hasVariants || variants.length > 0),
        images: images.get(p.id) ?? [],
        variantAxis: p.hasVariants ? (p.variantAxes[0]?.name ?? null) : null,
        variants: p.hasVariants ? variants : [],
        modifierGroups,
      },
    };
  }

  // ── Cotización (la misma función que usará el checkout de C3) ──

  async publicQuote(
    subdomain: string,
    slug: string,
    selection: Selection,
  ): Promise<PublicQuote> {
    return this.quote(await this.resolvePublic(subdomain), slug, selection);
  }

  async previewQuote(
    businessId: string,
    slug: string,
    selection: Selection,
  ): Promise<PublicQuote> {
    return this.quote(await this.resolvePreview(businessId), slug, selection);
  }

  private async quote(
    store: StoreWithBusiness,
    slug: string,
    selection: Selection,
  ): Promise<PublicQuote> {
    const p = await this.loadProduct(store, slug);
    const result = quoteSelection(
      p,
      p.variants,
      p.modifierGroups.map((a) => a.group),
      selection,
    );
    return publicQuote(
      result,
      p.hasVariants ? (p.variantAxes[0]?.name ?? null) : null,
    );
  }

  // ── Carrito (C3.1): solo cotiza; nunca reserva ni crea pedidos ──

  async publicCartQuote(
    subdomain: string,
    lines: CartLineInput[],
  ): Promise<StorefrontCartQuote> {
    return this.cartQuote(await this.resolvePublic(subdomain), lines, 'public');
  }

  async previewCartQuote(
    businessId: string,
    lines: CartLineInput[],
  ): Promise<StorefrontCartQuote> {
    return this.cartQuote(
      await this.resolvePreview(businessId),
      lines,
      'preview',
    );
  }

  /** También la usa el checkout (C3.2): mismas reglas, mismos datos. */
  async cartQuote(
    store: StoreWithBusiness,
    lines: CartLineInput[],
    mode: StorefrontMode,
    opts: CartQuoteOptions = {},
  ): Promise<StorefrontCartQuote> {
    const db = opts.client ?? this.prisma;
    const units = lines.reduce((n, l) => n + l.quantity, 0);
    if (units > CART_MAX_UNITS) {
      throw new BadRequestException(
        `El carrito admite hasta ${CART_MAX_UNITS} unidades.`,
      );
    }
    const ids = [...new Set(lines.map((l) => l.productId))];
    // Solo productos que el público puede ver EN ESTA tienda: uno de otra
    // tienda, archivado, pausado o de una categoría oculta queda "REMOVED".
    const rows = ids.length
      ? await db.commerceProduct.findMany({
          where: { ...publicProductWhere(store.id), id: { in: ids } },
          include: {
            variants: true,
            modifierGroups: {
              orderBy: { position: 'asc' },
              include: {
                group: {
                  include: {
                    options: {
                      where: { archivedAt: null },
                      orderBy: { position: 'asc' },
                    },
                  },
                },
              },
            },
          },
        })
      : [];
    const products = new Map<string, CartProduct>(
      rows.map((p) => [
        p.id,
        {
          ...p,
          variants: p.variants,
          groups: p.modifierGroups.map((a) => a.group),
        },
      ]),
    );
    const currency =
      store.currency ?? store.business.currency ?? rows[0]?.currency ?? 'UYU';
    const quote = quoteCart(lines, products, currency, new Date(), {
      internal: opts.internal,
    });
    const images =
      opts.images === false
        ? new Map<string, StorefrontImage[]>()
        : await this.media.storefrontImages(
            store.businessId,
            CommerceMediaOwnerType.PRODUCT,
            rows.map((p) => p.id),
            mode,
            { firstOnly: true },
          );
    return {
      ...quote,
      demo: mode === 'preview',
      lines: quote.lines.map((l) => ({
        ...l,
        image: l.slug ? (images.get(l.productId)?.[0] ?? null) : null,
      })),
    };
  }

  // ── Logo y portada guardados en la base (C1) ──

  /**
   * Bytes del logo o la portada de una tienda publicada. Se sirven aparte
   * (con caché larga por versión) para no meter megas de base64 en el HTML.
   */
  async publicBrandAsset(subdomain: string, kind: 'logo' | 'cover') {
    const store = await this.resolvePublic(subdomain);
    const raw =
      kind === 'logo'
        ? (store.logoUrl ?? store.business.logoUrl)
        : store.coverImageUrl;
    const decoded = decodeImageDataUri(raw);
    if (!raw || !decoded) throw new NotFoundException('Imagen no encontrada');
    return { ...decoded, version: contentVersion(raw.trim()) };
  }
}
