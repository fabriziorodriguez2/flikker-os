import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CommerceCategory,
  CommerceMediaOwnerType,
  CommerceProduct,
  CommerceProductStatus,
  CommerceStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../../common/services/audit.service';
import { CommerceMediaService } from '../media/commerce-media.service';
import { groupIssue, isAvailableNow, type PricingGroup } from './pricing';
import { modifierGroupView, variantView } from './catalog-views';
import {
  availabilityOf,
  availableVariantWhere,
  CATALOG_LIMITS,
  type CatalogLimits,
  endOfLocalDay,
  moneyString,
  parseMoney,
  SLUG_PATTERN,
  slugify,
  uniqueSlug,
} from './catalog-rules';
import type {
  CreateCategoryDto,
  CreateProductDto,
  ListProductsQuery,
  UpdateCategoryDto,
  UpdateProductDto,
} from './catalog.dto';

export interface AvailabilityContext {
  anyVariantAvailable?: boolean;
  blockedByGroup: boolean;
  variantCount: number;
  priceFrom: string | null;
  priceTo: string | null;
  groupCount: number;
  issues: string[];
}

export type ProductWithCategory = CommerceProduct & {
  category: CommerceCategory | null;
};

const CONCURRENT_EDIT =
  'Alguien más modificó esto mientras lo editabas. Recargá para ver los cambios.';

/**
 * Catálogo de Commerce (C2.2). Todo se busca por `{ id, businessId }` (un id
 * de otro negocio da 404) y solo con Commerce activo. Los importes llegan
 * como texto y se validan acá; nunca se usa un precio calculado en el
 * navegador. Lo que pudo venderse no se borra: se archiva.
 */
@Injectable()
export class CommerceCatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: CommerceMediaService,
    @Inject(CATALOG_LIMITS) private readonly limits: CatalogLimits,
  ) {}

  // ── Tienda ────────────────────────────────────────────────────────────

  async store(businessId: string) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      select: {
        id: true,
        status: true,
        currency: true,
        timezone: true,
        business: { select: { currency: true, timezone: true } },
      },
    });
    if (!store || store.status === CommerceStatus.DISABLED) {
      throw new ConflictException(
        'Activá Flikker Commerce para cargar tu catálogo.',
      );
    }
    return {
      id: store.id,
      currency: store.currency ?? store.business.currency,
      timezone: store.timezone ?? store.business.timezone,
    };
  }

  // ── Categorías ────────────────────────────────────────────────────────

  async listCategories(businessId: string, includeArchived = false) {
    const store = await this.store(businessId);
    const categories = await this.prisma.commerceCategory.findMany({
      where: {
        storeId: store.id,
        ...(includeArchived ? {} : { archivedAt: null }),
      },
      orderBy: [
        { archivedAt: 'asc' },
        { position: 'asc' },
        { createdAt: 'asc' },
      ],
    });
    const counts = await this.prisma.commerceProduct.groupBy({
      by: ['categoryId'],
      where: {
        storeId: store.id,
        archivedAt: null,
        categoryId: { in: categories.map((c) => c.id) },
      },
      _count: { _all: true },
    });
    const countBy = new Map(counts.map((c) => [c.categoryId, c._count._all]));
    const images = await this.media.primaryThumbnails(
      businessId,
      CommerceMediaOwnerType.CATEGORY,
      categories.map((c) => c.id),
    );
    return categories.map((c) => ({
      ...this.categoryView(c),
      productCount: countBy.get(c.id) ?? 0,
      imageUrl: images.get(c.id)?.url ?? null,
      imageMediaId: images.get(c.id)?.mediaId ?? null,
    }));
  }

  async createCategory(
    businessId: string,
    userId: string,
    dto: CreateCategoryDto,
  ) {
    const store = await this.store(businessId);
    const live = await this.prisma.commerceCategory.count({
      where: { storeId: store.id, archivedAt: null },
    });
    if (live >= this.limits.maxCategoriesPerStore) {
      throw new ConflictException(
        `Podés tener hasta ${this.limits.maxCategoriesPerStore} categorías.`,
      );
    }
    const name = this.cleanName(dto.name, 60);
    const slug = await this.freeCategorySlug(store.id, slugify(name));
    const position = await this.nextCategoryPosition(store.id);
    const category = await this.withSlugRetry(() =>
      this.prisma.commerceCategory.create({
        data: {
          businessId,
          storeId: store.id,
          name,
          slug,
          description: this.cleanText(dto.description, 500),
          visible: dto.visible ?? true,
          position,
        },
      }),
    );
    await this.log(
      businessId,
      userId,
      'COMMERCE_CATEGORY_CREATED',
      'CommerceCategory',
      category.id,
      { name },
    );
    return this.categoryView(category);
  }

  async updateCategory(
    businessId: string,
    userId: string,
    id: string,
    dto: UpdateCategoryDto,
  ) {
    const store = await this.store(businessId);
    const current = await this.requireCategory(store.id, businessId, id);
    if (current.archivedAt)
      throw new ConflictException('Restaurá la categoría para editarla.');
    const data: Prisma.CommerceCategoryUpdateManyMutationInput = {
      version: { increment: 1 },
    };
    if (dto.name !== undefined) data.name = this.cleanName(dto.name, 60);
    if (dto.description !== undefined)
      data.description = this.cleanText(dto.description, 500);
    if (dto.visible !== undefined) data.visible = dto.visible;
    const updated = await this.prisma.commerceCategory.updateMany({
      where: { id, businessId, version: dto.version },
      data,
    });
    if (updated.count === 0) throw new ConflictException(CONCURRENT_EDIT);
    if (dto.visible !== undefined && dto.visible !== current.visible) {
      await this.log(
        businessId,
        userId,
        dto.visible ? 'COMMERCE_CATEGORY_SHOWN' : 'COMMERCE_CATEGORY_HIDDEN',
        'CommerceCategory',
        id,
      );
      if (!dto.visible) await this.withdrawPhotos(businessId);
    }
    return this.categoryView(
      await this.requireCategory(store.id, businessId, id),
    );
  }

  async reorderCategories(businessId: string, ids: string[]) {
    const store = await this.store(businessId);
    const current = await this.prisma.commerceCategory.findMany({
      where: { storeId: store.id, archivedAt: null },
      select: { id: true },
    });
    this.assertSamePermutation(
      current.map((c) => c.id),
      ids,
      'categorías',
    );
    await this.prisma.$transaction(
      ids.map((id, position) =>
        this.prisma.commerceCategory.update({
          where: { id },
          data: { position, version: { increment: 1 } },
        }),
      ),
    );
    return this.listCategories(businessId);
  }

  /** Archivar: deja de verse (y sus productos tampoco en la tienda pública). */
  async archiveCategory(businessId: string, userId: string, id: string) {
    const store = await this.store(businessId);
    const category = await this.requireCategory(store.id, businessId, id);
    if (category.archivedAt) return this.categoryView(category);
    const updated = await this.prisma.commerceCategory.update({
      where: { id },
      data: { archivedAt: new Date(), version: { increment: 1 } },
    });
    await this.log(
      businessId,
      userId,
      'COMMERCE_CATEGORY_ARCHIVED',
      'CommerceCategory',
      id,
    );
    await this.withdrawPhotos(businessId);
    return this.categoryView(updated);
  }

  async restoreCategory(businessId: string, userId: string, id: string) {
    const store = await this.store(businessId);
    const category = await this.requireCategory(store.id, businessId, id);
    if (!category.archivedAt) return this.categoryView(category);
    const live = await this.prisma.commerceCategory.count({
      where: { storeId: store.id, archivedAt: null },
    });
    if (live >= this.limits.maxCategoriesPerStore) {
      throw new ConflictException(
        `Podés tener hasta ${this.limits.maxCategoriesPerStore} categorías.`,
      );
    }
    const updated = await this.prisma.commerceCategory.update({
      where: { id },
      data: {
        archivedAt: null,
        position: await this.nextCategoryPosition(store.id),
        version: { increment: 1 },
      },
    });
    await this.log(
      businessId,
      userId,
      'COMMERCE_CATEGORY_RESTORED',
      'CommerceCategory',
      id,
    );
    return this.categoryView(updated);
  }

  private categoryView(c: CommerceCategory) {
    return {
      id: c.id,
      name: c.name,
      slug: c.slug,
      description: c.description,
      visible: c.visible,
      archived: Boolean(c.archivedAt),
      position: c.position,
      version: c.version,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  // ── Productos ─────────────────────────────────────────────────────────

  async listProducts(businessId: string, query: ListProductsQuery) {
    const store = await this.store(businessId);
    const now = new Date();
    const where: Prisma.CommerceProductWhereInput = { storeId: store.id };
    // Un grupo obligatorio imposible de completar agota a todos sus productos.
    const blocked = await this.blockedGroupIds(store.id, now);
    // Con variantes, "agotado" = ninguna variante vendible (el stock propio no cuenta).
    const soldOut: Prisma.CommerceProductWhereInput = {
      OR: [
        { soldOutUntil: { gt: now } },
        { hasVariants: false, trackStock: true, stockQuantity: { lte: 0 } },
        { hasVariants: true, variants: { none: availableVariantWhere(now) } },
        ...(blocked.length
          ? [{ modifierGroups: { some: { groupId: { in: blocked } } } }]
          : []),
      ],
    };
    switch (query.status ?? 'ALL') {
      case 'ALL':
        where.archivedAt = null;
        break;
      case 'ARCHIVED':
        where.status = CommerceProductStatus.ARCHIVED;
        break;
      case 'DRAFT':
      case 'INACTIVE':
      case 'ACTIVE':
        where.status = query.status as CommerceProductStatus;
        break;
      case 'SOLD_OUT':
        where.status = CommerceProductStatus.ACTIVE;
        where.AND = [soldOut];
        break;
      case 'AVAILABLE':
        // En positivo: un NOT sobre columnas NULL (sold_out_until) en SQL
        // descarta filas que sí están disponibles.
        where.status = CommerceProductStatus.ACTIVE;
        where.AND = [
          { OR: [{ soldOutUntil: null }, { soldOutUntil: { lte: now } }] },
          {
            OR: [
              { hasVariants: false, trackStock: false },
              { hasVariants: false, stockQuantity: { gt: 0 } },
              {
                hasVariants: true,
                variants: { some: availableVariantWhere(now) },
              },
            ],
          },
          ...(blocked.length
            ? [{ modifierGroups: { none: { groupId: { in: blocked } } } }]
            : []),
        ];
        break;
    }
    if (query.categoryId === 'none') where.categoryId = null;
    else if (query.categoryId) where.categoryId = query.categoryId;
    if (query.q?.trim())
      where.name = { contains: query.q.trim(), mode: 'insensitive' };

    const dir: Prisma.SortOrder = query.dir === 'desc' ? 'desc' : 'asc';
    const orderBy: Prisma.CommerceProductOrderByWithRelationInput[] =
      query.sort === 'name'
        ? [{ name: dir }]
        : query.sort === 'price'
          ? [{ price: dir }, { name: 'asc' }]
          : query.sort === 'updated'
            ? [{ updatedAt: query.dir === 'asc' ? 'asc' : 'desc' }]
            : [{ position: dir }, { createdAt: 'asc' }];
    const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 100);
    const page = Math.max(query.page ?? 1, 1);
    const [items, total] = await Promise.all([
      this.prisma.commerceProduct.findMany({
        where,
        orderBy: [...orderBy, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { category: true },
      }),
      this.prisma.commerceProduct.count({ where }),
    ]);
    const thumbs = await this.media.primaryThumbnails(
      businessId,
      CommerceMediaOwnerType.PRODUCT,
      items.map((p) => p.id),
    );
    const photoCounts = await this.prisma.commerceMedia.groupBy({
      by: ['ownerId'],
      where: {
        businessId,
        ownerType: CommerceMediaOwnerType.PRODUCT,
        ownerId: { in: items.map((p) => p.id) },
        archivedAt: null,
      },
      _count: { _all: true },
    });
    const countBy = new Map(photoCounts.map((c) => [c.ownerId, c._count._all]));
    const ctx = await this.availabilityContext(items, now);
    return {
      items: items.map((p) => ({
        ...this.productView(p, now, ctx.get(p.id)),
        thumbnailUrl: thumbs.get(p.id)?.url ?? null,
        photoCount: countBy.get(p.id) ?? 0,
      })),
      total,
      page,
      pageSize,
      limits: {
        maxProducts: this.limits.maxProductsPerStore,
        maxPhotos: this.limits.maxPhotosPerProduct,
      },
    };
  }

  async getProduct(businessId: string, id: string) {
    const store = await this.store(businessId);
    const product = await this.requireProduct(store.id, businessId, id);
    const photos = await this.media.list(
      businessId,
      CommerceMediaOwnerType.PRODUCT,
      id,
    );
    const now = new Date();
    const ctx = await this.availabilityContext([product], now);
    const [axes, variants, attachments] = await Promise.all([
      this.prisma.commerceVariantAxis.findMany({
        where: { productId: id, businessId },
        orderBy: { position: 'asc' },
      }),
      this.prisma.commerceProductVariant.findMany({
        where: { productId: id, businessId },
        orderBy: [
          { archivedAt: 'asc' },
          { position: 'asc' },
          { createdAt: 'asc' },
        ],
      }),
      this.prisma.commerceProductModifierGroup.findMany({
        where: { productId: id, businessId },
        orderBy: { position: 'asc' },
        include: {
          group: {
            include: {
              options: {
                where: { archivedAt: null },
                orderBy: { position: 'asc' },
              },
              _count: { select: { products: true } },
            },
          },
        },
      }),
    ]);
    return {
      ...this.productView(product, now, ctx.get(id)),
      photos,
      maxPhotos: this.limits.maxPhotosPerProduct,
      variantAxis: axes[0] ? { id: axes[0].id, name: axes[0].name } : null,
      variants: variants.map((v) => variantView(v, now)),
      modifierGroups: attachments.map((a) => ({
        ...modifierGroupView(a.group, now),
        usedByCount: a.group._count.products,
      })),
      limits: {
        maxVariants: this.limits.maxVariantsPerProduct,
        maxGroups: this.limits.maxGroupsPerProduct,
        maxOptions: this.limits.maxOptionsPerGroup,
      },
    };
  }

  async createProduct(
    businessId: string,
    userId: string,
    dto: CreateProductDto,
  ) {
    const store = await this.store(businessId);
    const live = await this.prisma.commerceProduct.count({
      where: { storeId: store.id, archivedAt: null },
    });
    if (live >= this.limits.maxProductsPerStore) {
      throw new ConflictException(
        `Podés tener hasta ${this.limits.maxProductsPerStore} productos.`,
      );
    }
    const name = this.cleanName(dto.name, 120);
    const price = this.requireMoney(dto.price, 'El precio');
    const compareAtPrice = this.optionalCompareAt(dto.compareAtPrice, price);
    const categoryId = await this.resolveCategory(
      store.id,
      businessId,
      dto.categoryId,
    );
    const stock = this.stockFields(
      dto.trackStock,
      dto.stockQuantity,
      false,
      null,
    );
    const status =
      dto.status === 'ACTIVE'
        ? CommerceProductStatus.ACTIVE
        : CommerceProductStatus.DRAFT;
    const slug = await this.freeProductSlug(store.id, slugify(name));
    const position = await this.nextProductPosition(store.id);
    const product = await this.withSlugRetry(() =>
      this.prisma.commerceProduct.create({
        data: {
          businessId,
          storeId: store.id,
          categoryId,
          name,
          slug,
          description: this.cleanText(dto.description, 2000),
          price,
          compareAtPrice,
          currency: store.currency,
          status,
          firstActivatedAt:
            status === CommerceProductStatus.ACTIVE ? new Date() : null,
          ...stock,
          position,
          createdById: userId,
          updatedById: userId,
        },
        include: { category: true },
      }),
    );
    await this.log(
      businessId,
      userId,
      'COMMERCE_PRODUCT_CREATED',
      'CommerceProduct',
      product.id,
      {
        name,
        price,
        status,
      },
    );
    return await this.viewOne(businessId, product);
  }

  async updateProduct(
    businessId: string,
    userId: string,
    id: string,
    dto: UpdateProductDto,
  ) {
    const store = await this.store(businessId);
    const current = await this.requireProduct(store.id, businessId, id);
    if (current.archivedAt)
      throw new ConflictException('Restaurá el producto para editarlo.');

    const data: Prisma.CommerceProductUncheckedUpdateManyInput = {
      version: { increment: 1 },
      updatedById: userId,
    };
    if (dto.name !== undefined) data.name = this.cleanName(dto.name, 120);
    if (dto.description !== undefined)
      data.description = this.cleanText(dto.description, 2000);
    const price =
      dto.price !== undefined
        ? this.requireMoney(dto.price, 'El precio')
        : moneyString(current.price)!;
    if (dto.price !== undefined) data.price = price;
    if (dto.compareAtPrice !== undefined) {
      data.compareAtPrice = this.optionalCompareAt(dto.compareAtPrice, price);
    } else if (dto.price !== undefined && current.compareAtPrice) {
      // El precio nuevo no puede quedar por encima del "antes".
      this.optionalCompareAt(moneyString(current.compareAtPrice), price);
    }
    if (dto.categoryId !== undefined) {
      data.categoryId = await this.resolveCategory(
        store.id,
        businessId,
        dto.categoryId,
      );
    }
    if (dto.trackStock !== undefined || dto.stockQuantity !== undefined) {
      if (current.hasVariants) {
        throw new BadRequestException(
          'Este producto tiene variantes: el stock se controla en cada una.',
        );
      }
      Object.assign(
        data,
        this.stockFields(
          dto.trackStock,
          dto.stockQuantity,
          current.trackStock,
          current.stockQuantity,
        ),
      );
    }
    if (dto.slug !== undefined) {
      const slug = dto.slug.trim().toLowerCase();
      if (!SLUG_PATTERN.test(slug)) {
        throw new BadRequestException(
          'La dirección del producto solo admite minúsculas, números y guiones.',
        );
      }
      const taken = await this.prisma.commerceProduct.findFirst({
        where: { storeId: store.id, slug, NOT: { id } },
        select: { id: true },
      });
      if (taken)
        throw new ConflictException(
          'Ya tenés otro producto con esa dirección.',
        );
      data.slug = slug;
    }

    const updated = await this.withSlugRetry(() =>
      this.prisma.commerceProduct.updateMany({
        where: { id, businessId, version: dto.version, archivedAt: null },
        data,
      }),
    );
    if (updated.count === 0) throw new ConflictException(CONCURRENT_EDIT);
    if (dto.price !== undefined && price !== moneyString(current.price)) {
      await this.log(
        businessId,
        userId,
        'COMMERCE_PRODUCT_PRICE_CHANGED',
        'CommerceProduct',
        id,
        {
          from: moneyString(current.price),
          to: price,
          currency: current.currency,
        },
      );
    }
    return this.getProduct(businessId, id);
  }

  /** Activar, pausar o volver a borrador (acción rápida). */
  async setStatus(
    businessId: string,
    userId: string,
    id: string,
    status: CommerceProductStatus,
  ) {
    if (status === CommerceProductStatus.ARCHIVED) {
      throw new BadRequestException('Para archivar usá "Archivar".');
    }
    const store = await this.store(businessId);
    const current = await this.requireProduct(store.id, businessId, id);
    if (current.archivedAt)
      throw new ConflictException('Restaurá el producto primero.');
    if (current.status === status)
      return await this.viewOne(businessId, current);
    const updated = await this.prisma.commerceProduct.update({
      where: { id },
      data: {
        status,
        version: { increment: 1 },
        updatedById: userId,
        ...(status === CommerceProductStatus.ACTIVE && !current.firstActivatedAt
          ? { firstActivatedAt: new Date() }
          : {}),
      },
      include: { category: true },
    });
    await this.log(
      businessId,
      userId,
      'COMMERCE_PRODUCT_STATUS_CHANGED',
      'CommerceProduct',
      id,
      {
        from: current.status,
        to: status,
      },
    );
    if (status !== CommerceProductStatus.ACTIVE)
      await this.withdrawPhotos(businessId);
    return await this.viewOne(businessId, updated);
  }

  /** "Agotado hoy": hasta la medianoche de la tienda. */
  async setSoldOutToday(
    businessId: string,
    userId: string,
    id: string,
    soldOut: boolean,
  ) {
    const store = await this.store(businessId);
    const current = await this.requireProduct(store.id, businessId, id);
    if (current.archivedAt)
      throw new ConflictException('Restaurá el producto primero.');
    const updated = await this.prisma.commerceProduct.update({
      where: { id },
      data: {
        soldOutUntil: soldOut
          ? endOfLocalDay(new Date(), store.timezone)
          : null,
        version: { increment: 1 },
        updatedById: userId,
      },
      include: { category: true },
    });
    await this.log(
      businessId,
      userId,
      soldOut
        ? 'COMMERCE_PRODUCT_SOLD_OUT_TODAY'
        : 'COMMERCE_PRODUCT_BACK_IN_STOCK',
      'CommerceProduct',
      id,
    );
    return await this.viewOne(businessId, updated);
  }

  async archiveProduct(businessId: string, userId: string, id: string) {
    const store = await this.store(businessId);
    const current = await this.requireProduct(store.id, businessId, id);
    if (current.archivedAt) return await this.viewOne(businessId, current);
    const updated = await this.prisma.commerceProduct.update({
      where: { id },
      data: {
        status: CommerceProductStatus.ARCHIVED,
        statusBeforeArchive: current.status,
        archivedAt: new Date(),
        version: { increment: 1 },
        updatedById: userId,
      },
      include: { category: true },
    });
    await this.log(
      businessId,
      userId,
      'COMMERCE_PRODUCT_ARCHIVED',
      'CommerceProduct',
      id,
    );
    await this.withdrawPhotos(businessId);
    return await this.viewOne(businessId, updated);
  }

  /**
   * Restaurar nunca publica por sorpresa: un producto que estaba activo
   * vuelve pausado y el dueño lo activa cuando quiera.
   */
  async restoreProduct(businessId: string, userId: string, id: string) {
    const store = await this.store(businessId);
    const current = await this.requireProduct(store.id, businessId, id);
    if (!current.archivedAt) return await this.viewOne(businessId, current);
    const live = await this.prisma.commerceProduct.count({
      where: { storeId: store.id, archivedAt: null },
    });
    if (live >= this.limits.maxProductsPerStore) {
      throw new ConflictException(
        `Podés tener hasta ${this.limits.maxProductsPerStore} productos.`,
      );
    }
    const before = current.statusBeforeArchive ?? CommerceProductStatus.DRAFT;
    const status =
      before === CommerceProductStatus.ACTIVE
        ? CommerceProductStatus.INACTIVE
        : before;
    const updated = await this.prisma.commerceProduct.update({
      where: { id },
      data: {
        status,
        statusBeforeArchive: null,
        archivedAt: null,
        position: await this.nextProductPosition(store.id),
        version: { increment: 1 },
        updatedById: userId,
      },
      include: { category: true },
    });
    await this.log(
      businessId,
      userId,
      'COMMERCE_PRODUCT_RESTORED',
      'CommerceProduct',
      id,
      { status },
    );
    return await this.viewOne(businessId, updated);
  }

  /**
   * Duplicar: misma información y fotos (copias nuevas), como borrador. Si
   * el almacenamiento falla a mitad, el producto queda creado y se informa
   * cuántas fotos se copiaron.
   */
  async duplicateProduct(businessId: string, userId: string, id: string) {
    const store = await this.store(businessId);
    const source = await this.requireProduct(store.id, businessId, id);
    const live = await this.prisma.commerceProduct.count({
      where: { storeId: store.id, archivedAt: null },
    });
    if (live >= this.limits.maxProductsPerStore) {
      throw new ConflictException(
        `Podés tener hasta ${this.limits.maxProductsPerStore} productos.`,
      );
    }
    const name = `${source.name} (copia)`.slice(0, 120);
    const copy = await this.withSlugRetry(async () =>
      this.prisma.commerceProduct.create({
        data: {
          businessId,
          storeId: store.id,
          categoryId:
            source.category && !source.category.archivedAt
              ? source.categoryId
              : null,
          name,
          slug: await this.freeProductSlug(store.id, slugify(name)),
          description: source.description,
          price: source.price,
          compareAtPrice: source.compareAtPrice,
          currency: source.currency,
          status: CommerceProductStatus.DRAFT,
          trackStock: source.trackStock,
          stockQuantity: source.stockQuantity,
          position: await this.nextProductPosition(store.id),
          createdById: userId,
          updatedById: userId,
        },
        include: { category: true },
      }),
    );
    await this.copyOptions(
      businessId,
      store.id,
      source.id,
      copy.id,
      source.hasVariants,
    );
    const photos = await this.media.copyAll(
      businessId,
      { type: CommerceMediaOwnerType.PRODUCT, id: source.id },
      { type: CommerceMediaOwnerType.PRODUCT, id: copy.id },
    );
    await this.log(
      businessId,
      userId,
      'COMMERCE_PRODUCT_DUPLICATED',
      'CommerceProduct',
      copy.id,
      {
        from: source.id,
        photosCopied: photos.copied,
      },
    );
    return {
      product: await this.viewOne(businessId, copy),
      photosCopied: photos.copied,
      photosFailed: photos.failed,
    };
  }

  /**
   * Borrar de verdad SOLO un borrador que nunca estuvo a la venta (no puede
   * estar en ningún pedido). Todo lo demás se archiva.
   */
  async deleteProduct(businessId: string, userId: string, id: string) {
    const store = await this.store(businessId);
    const current = await this.requireProduct(store.id, businessId, id);
    if (
      current.firstActivatedAt ||
      current.status !== CommerceProductStatus.DRAFT
    ) {
      throw new ConflictException(
        'Este producto estuvo a la venta: archivalo en lugar de borrarlo.',
      );
    }
    await this.media.archiveAllFor(
      businessId,
      CommerceMediaOwnerType.PRODUCT,
      id,
    );
    const deleted = await this.prisma.commerceProduct.deleteMany({
      where: {
        id,
        businessId,
        status: CommerceProductStatus.DRAFT,
        firstActivatedAt: null,
      },
    });
    if (deleted.count === 0) throw new ConflictException(CONCURRENT_EDIT);
    await this.log(
      businessId,
      userId,
      'COMMERCE_PRODUCT_DELETED',
      'CommerceProduct',
      id,
      { name: current.name },
    );
    return { deleted: true };
  }

  async reorderProducts(businessId: string, ids: string[]) {
    const store = await this.store(businessId);
    const current = await this.prisma.commerceProduct.findMany({
      where: { storeId: store.id, archivedAt: null },
      select: { id: true },
    });
    this.assertSamePermutation(
      current.map((p) => p.id),
      ids,
      'productos',
    );
    await this.prisma.$transaction(
      ids.map((id, position) =>
        this.prisma.commerceProduct.update({
          where: { id },
          data: { position, version: { increment: 1 } },
        }),
      ),
    );
    return { reordered: ids.length };
  }

  async setPrimaryPhoto(
    businessId: string,
    productId: string,
    mediaId: string,
  ) {
    const store = await this.store(businessId);
    await this.requireProduct(store.id, businessId, productId);
    return this.media.setPrimary(
      businessId,
      CommerceMediaOwnerType.PRODUCT,
      productId,
      mediaId,
    );
  }

  /**
   * Vista del producto para el panel. Los importes salen como texto
   * decimal ("250.00"), nunca como float.
   */
  private productView(
    p: ProductWithCategory,
    now = new Date(),
    ctx?: AvailabilityContext,
  ) {
    return {
      hasVariants: p.hasVariants,
      variantCount: ctx?.variantCount ?? 0,
      priceFrom: p.hasVariants ? (ctx?.priceFrom ?? null) : null,
      priceTo: p.hasVariants ? (ctx?.priceTo ?? null) : null,
      modifierGroupCount: ctx?.groupCount ?? 0,
      issues: ctx?.issues ?? [],
      id: p.id,
      name: p.name,
      slug: p.slug,
      description: p.description,
      price: moneyString(p.price)!,
      compareAtPrice: moneyString(p.compareAtPrice),
      currency: p.currency,
      status: p.status,
      availability: availabilityOf(p, now, {
        anyVariantAvailable: ctx?.anyVariantAvailable,
        blockedByGroup: ctx?.blockedByGroup,
      }),
      soldOutToday: Boolean(p.soldOutUntil && p.soldOutUntil > now),
      soldOutUntil:
        p.soldOutUntil && p.soldOutUntil > now ? p.soldOutUntil : null,
      trackStock: p.trackStock,
      stockQuantity: p.trackStock ? p.stockQuantity : null,
      category: p.category
        ? {
            id: p.category.id,
            name: p.category.name,
            visible: p.category.visible,
            archived: Boolean(p.category.archivedAt),
          }
        : null,
      position: p.position,
      version: p.version,
      archived: Boolean(p.archivedAt),
      canDelete:
        !p.firstActivatedAt && p.status === CommerceProductStatus.DRAFT,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }

  async viewOne(businessId: string, p: ProductWithCategory) {
    const now = new Date();
    const ctx = await this.availabilityContext([p], now);
    return this.productView(p, now, ctx.get(p.id));
  }

  /**
   * Lo que define si se puede vender hoy, más allá del producto: variantes
   * disponibles y grupos obligatorios imposibles de completar.
   */
  async availabilityContext(
    products: { id: string; hasVariants: boolean }[],
    now: Date,
  ): Promise<Map<string, AvailabilityContext>> {
    const result = new Map<string, AvailabilityContext>();
    if (products.length === 0) return result;
    const ids = products.map((p) => p.id);
    const [variants, attachments] = await Promise.all([
      this.prisma.commerceProductVariant.findMany({
        where: { productId: { in: ids }, archivedAt: null },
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
        where: { productId: { in: ids } },
        include: {
          group: { include: { options: { where: { archivedAt: null } } } },
        },
      }),
    ]);
    for (const p of products) {
      const vs = variants.filter((v) => v.productId === p.id);
      const groups = attachments
        .filter((a) => a.productId === p.id && !a.group.archivedAt)
        .map((a) => a.group as unknown as PricingGroup);
      const groupProblems = groups
        .map((g) => groupIssue(g, now))
        .filter((x): x is string => Boolean(x));
      const issues = [...groupProblems];
      if (p.hasVariants && vs.length === 0) {
        issues.unshift(
          'Activaste variantes pero no hay ninguna: agregá al menos una.',
        );
      }
      let min: Prisma.Decimal | null = null;
      let max: Prisma.Decimal | null = null;
      for (const v of vs) {
        if (!min || v.price.lessThan(min)) min = v.price;
        if (!max || v.price.greaterThan(max)) max = v.price;
      }
      result.set(p.id, {
        anyVariantAvailable: p.hasVariants
          ? vs.some((v) => isAvailableNow(v, now))
          : undefined,
        blockedByGroup: groupProblems.length > 0,
        variantCount: vs.length,
        priceFrom: min ? min.toFixed(2) : null,
        priceTo: max ? max.toFixed(2) : null,
        groupCount: groups.length,
        issues,
      });
    }
    return result;
  }

  /**
   * Grupos (no archivados) de la tienda que hoy no se pueden completar: un
   * obligatorio sin opciones disponibles suficientes, o una configuración
   * imposible. Los productos que los usan no se pueden vender. Se calcula
   * con las mismas reglas que la cotización (`groupIssue`), no con SQL aparte.
   */
  async blockedGroupIds(storeId: string, now: Date): Promise<string[]> {
    const groups = await this.prisma.commerceModifierGroup.findMany({
      where: { storeId, archivedAt: null, products: { some: {} } },
      include: { options: { where: { archivedAt: null } } },
    });
    return groups
      .filter((g) => groupIssue(g as unknown as PricingGroup, now))
      .map((g) => g.id);
  }

  /** Duplicar: variantes (con su eje) y grupos asociados; las variantes con IDs nuevos. */
  private async copyOptions(
    businessId: string,
    storeId: string,
    fromId: string,
    toId: string,
    hasVariants: boolean,
  ) {
    const [axes, variants, attachments] = await Promise.all([
      this.prisma.commerceVariantAxis.findMany({
        where: { productId: fromId, businessId },
      }),
      this.prisma.commerceProductVariant.findMany({
        where: { productId: fromId, businessId, archivedAt: null },
      }),
      this.prisma.commerceProductModifierGroup.findMany({
        where: { productId: fromId, businessId },
      }),
    ]);
    await this.prisma.$transaction(async (tx) => {
      const axisMap = new Map<string, string>();
      for (const a of axes) {
        const created = await tx.commerceVariantAxis.create({
          data: {
            businessId,
            productId: toId,
            name: a.name,
            position: a.position,
          },
        });
        axisMap.set(a.id, created.id);
      }
      for (const v of variants) {
        const values = (
          (v.axisValues ?? []) as { axisId: string; value: string }[]
        ).map((x) => ({
          axisId: axisMap.get(x.axisId) ?? x.axisId,
          value: x.value,
        }));
        await tx.commerceProductVariant.create({
          data: {
            businessId,
            storeId,
            productId: toId,
            name: v.name,
            nameKey: v.nameKey,
            axisValues: values,
            price: v.price,
            // El SKU identifica una sola variante: la copia arranca sin SKU.
            sku: null,
            enabled: v.enabled,
            trackStock: v.trackStock,
            stockQuantity: v.stockQuantity,
            position: v.position,
          },
        });
      }
      if (attachments.length) {
        await tx.commerceProductModifierGroup.createMany({
          data: attachments.map((a) => ({
            productId: toId,
            groupId: a.groupId,
            businessId,
            position: a.position,
          })),
        });
      }
      if (hasVariants) {
        await tx.commerceProduct.update({
          where: { id: toId },
          data: { hasVariants: true },
        });
      }
    });
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  async requireProduct(
    storeId: string,
    businessId: string,
    id: string,
  ): Promise<ProductWithCategory> {
    const product = await this.prisma.commerceProduct.findFirst({
      where: { id, businessId, storeId },
      include: { category: true },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');
    return product;
  }

  private async requireCategory(
    storeId: string,
    businessId: string,
    id: string,
  ) {
    const category = await this.prisma.commerceCategory.findFirst({
      where: { id, businessId, storeId },
    });
    if (!category) throw new NotFoundException('Categoría no encontrada');
    return category;
  }

  /** Nunca confiar en el id: tiene que ser una categoría viva de ESTA tienda. */
  private async resolveCategory(
    storeId: string,
    businessId: string,
    categoryId: string | null | undefined,
  ) {
    if (categoryId === undefined || categoryId === null || categoryId === '')
      return null;
    const category = await this.prisma.commerceCategory.findFirst({
      where: { id: categoryId, businessId, storeId, archivedAt: null },
      select: { id: true },
    });
    if (!category) throw new NotFoundException('Categoría no encontrada');
    return category.id;
  }

  requireMoney(value: unknown, label: string): string {
    const money = parseMoney(value);
    if (money === null) {
      throw new BadRequestException(
        `${label} tiene que ser un número positivo con hasta 2 decimales.`,
      );
    }
    return money;
  }

  private optionalCompareAt(value: unknown, price: string): string | null {
    if (value === null || value === undefined || value === '') return null;
    const money = this.requireMoney(value, 'El precio anterior');
    if (!new Prisma.Decimal(money).greaterThan(price)) {
      throw new BadRequestException(
        'El precio anterior tiene que ser mayor que el precio actual.',
      );
    }
    return money;
  }

  private stockFields(
    trackStock: boolean | undefined,
    quantity: number | null | undefined,
    currentTrack: boolean,
    currentQuantity: number | null,
  ) {
    const track = trackStock ?? currentTrack;
    if (!track) return { trackStock: false, stockQuantity: null };
    const q = quantity !== undefined ? quantity : currentQuantity;
    if (
      q === null ||
      q === undefined ||
      !Number.isInteger(q) ||
      q < 0 ||
      q > 1_000_000
    ) {
      throw new BadRequestException(
        'Indicá un stock entero entre 0 y 1.000.000.',
      );
    }
    return { trackStock: true, stockQuantity: q };
  }

  cleanName(value: string, max: number) {
    const name = value.trim().replace(/\s+/g, ' ');
    if (name.length < 1 || name.length > max) {
      throw new BadRequestException(
        `El nombre tiene que tener entre 1 y ${max} caracteres.`,
      );
    }
    return name;
  }

  cleanText(value: string | null | undefined, max: number) {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const text = value.trim();
    if (text.length > max)
      throw new BadRequestException(`El texto admite hasta ${max} caracteres.`);
    return text || null;
  }

  assertSamePermutation(current: string[], ids: string[], label: string) {
    const set = new Set(current);
    if (
      ids.length !== set.size ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => set.has(id))
    ) {
      throw new BadRequestException(
        `El orden tiene que incluir todos los ${label}, una vez cada uno.`,
      );
    }
  }

  private async freeProductSlug(storeId: string, base: string) {
    const taken = await this.prisma.commerceProduct.findMany({
      where: { storeId, slug: { startsWith: base } },
      select: { slug: true },
    });
    return uniqueSlug(base, new Set(taken.map((t) => t.slug)));
  }

  private async freeCategorySlug(storeId: string, base: string) {
    const taken = await this.prisma.commerceCategory.findMany({
      where: { storeId, slug: { startsWith: base } },
      select: { slug: true },
    });
    return uniqueSlug(base, new Set(taken.map((t) => t.slug)));
  }

  private async nextProductPosition(storeId: string) {
    const max = await this.prisma.commerceProduct.aggregate({
      where: { storeId, archivedAt: null },
      _max: { position: true },
    });
    return (max._max.position ?? -1) + 1;
  }

  private async nextCategoryPosition(storeId: string) {
    const max = await this.prisma.commerceCategory.aggregate({
      where: { storeId, archivedAt: null },
      _max: { position: true },
    });
    return (max._max.position ?? -1) + 1;
  }

  /** Dos altas simultáneas con el mismo nombre: un reintento con slug nuevo. */
  private async withSlugRetry<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        try {
          return await task();
        } catch (retryError) {
          if (
            retryError instanceof Prisma.PrismaClientKnownRequestError &&
            retryError.code === 'P2002'
          ) {
            throw new ConflictException(
              'Ya existe otro con ese nombre. Probá con otro.',
            );
          }
          throw retryError;
        }
      }
      throw error;
    }
  }

  /**
   * Después de algo que quita productos o categorías de la vista pública:
   * sus fotos salen del bucket público en el acto. Si el almacenamiento
   * falla, la marca queda y la reconciliación horaria lo termina; el cambio
   * del catálogo nunca se revierte por eso.
   */
  private async withdrawPhotos(businessId: string) {
    try {
      await this.media.withdrawUnpublishable(businessId);
    } catch {
      // La limpieza periódica lo reintenta (ver CommerceMediaService.cleanup).
    }
  }

  log(
    businessId: string,
    userId: string,
    action: string,
    entityType: string,
    entityId: string,
    metadata?: object,
  ) {
    return this.audit.log({
      businessId,
      userId,
      action,
      entityType,
      entityId,
      metadata,
    });
  }
}
