import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CommerceProductVariant, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  CATALOG_LIMITS,
  type CatalogLimits,
  endOfLocalDay,
  moneyString,
} from './catalog-rules';
import { variantView } from './catalog-views';
import type {
  EnableVariantsDto,
  UpdateVariantDto,
  VariantInputDto,
} from './catalog.dto';
import { CommerceCatalogService } from './commerce-catalog.service';
import { nameKey } from './pricing';

const CONCURRENT_EDIT =
  'Alguien más modificó esto mientras lo editabas. Recargá para ver los cambios.';
const SKU_PATTERN = /^[A-Za-z0-9._-]{1,60}$/;

/**
 * Variantes (C2.3): un eje por producto, precio final propio por variante y
 * stock independiente. Activar o desactivar variantes nunca borra nada: el
 * precio y el stock del producto se conservan y vuelven al desactivarlas, y
 * las variantes quedan guardadas para cuando se vuelvan a activar.
 */
@Injectable()
export class CommerceVariantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CommerceCatalogService,
    @Inject(CATALOG_LIMITS) private readonly limits: CatalogLimits,
  ) {}

  private async editableProduct(businessId: string, productId: string) {
    const store = await this.catalog.store(businessId);
    const product = await this.catalog.requireProduct(
      store.id,
      businessId,
      productId,
    );
    if (product.archivedAt)
      throw new ConflictException('Restaurá el producto para editarlo.');
    return { store, product };
  }

  async enable(
    businessId: string,
    userId: string,
    productId: string,
    dto: EnableVariantsDto,
  ) {
    const { store, product } = await this.editableProduct(
      businessId,
      productId,
    );
    if (product.hasVariants)
      return this.catalog.getProduct(businessId, productId);
    const [axis, live] = await Promise.all([
      this.prisma.commerceVariantAxis.findFirst({
        where: { productId, businessId },
        orderBy: { position: 'asc' },
      }),
      this.prisma.commerceProductVariant.count({
        where: { productId, businessId, archivedAt: null },
      }),
    ]);
    const axisName =
      dto.axisName !== undefined
        ? this.catalog.cleanName(dto.axisName, 40)
        : axis?.name;
    if (!axisName)
      throw new BadRequestException(
        'Poné un nombre para la variante (por ejemplo "Tamaño").',
      );
    const incoming = dto.variants ?? [];
    if (live + incoming.length === 0) {
      throw new BadRequestException(
        'Agregá al menos una variante con su precio.',
      );
    }
    if (live + incoming.length > this.limits.maxVariantsPerProduct) {
      throw new ConflictException(
        `Cada producto admite hasta ${this.limits.maxVariantsPerProduct} variantes.`,
      );
    }
    const prepared = incoming.map((v) => this.prepare(v));
    this.assertNoDuplicates(prepared.map((v) => v.nameKey));
    await this.assertSkusFree(
      store.id,
      prepared.map((v) => v.sku).filter((x): x is string => Boolean(x)),
    );

    await this.prisma.$transaction(async (tx) => {
      const flipped = await tx.commerceProduct.updateMany({
        where: {
          id: productId,
          businessId,
          version: dto.version,
          archivedAt: null,
          hasVariants: false,
        },
        data: {
          hasVariants: true,
          version: { increment: 1 },
          updatedById: userId,
        },
      });
      if (flipped.count === 0) throw new ConflictException(CONCURRENT_EDIT);
      const axisRow = axis
        ? await tx.commerceVariantAxis.update({
            where: { id: axis.id },
            data: { name: axisName },
          })
        : await tx.commerceVariantAxis.create({
            data: { businessId, productId, name: axisName },
          });
      const start = await this.nextPosition(tx, productId);
      for (const [i, v] of prepared.entries()) {
        await this.createRow(
          tx,
          businessId,
          store.id,
          productId,
          axisRow.id,
          v,
          start + i,
        );
      }
    });
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_PRODUCT_VARIANTS_ENABLED',
      'CommerceProduct',
      productId,
      {
        axis: axisName,
        created: prepared.length,
        // Lo del producto no se toca: queda guardado para cuando se desactiven.
        preserved: {
          price: moneyString(product.price),
          trackStock: product.trackStock,
          stockQuantity: product.stockQuantity,
        },
      },
    );
    return this.catalog.getProduct(businessId, productId);
  }

  async disable(
    businessId: string,
    userId: string,
    productId: string,
    version: number,
  ) {
    const { product } = await this.editableProduct(businessId, productId);
    if (!product.hasVariants)
      return this.catalog.getProduct(businessId, productId);
    const updated = await this.prisma.commerceProduct.updateMany({
      where: { id: productId, businessId, version, hasVariants: true },
      data: {
        hasVariants: false,
        version: { increment: 1 },
        updatedById: userId,
      },
    });
    if (updated.count === 0) throw new ConflictException(CONCURRENT_EDIT);
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_PRODUCT_VARIANTS_DISABLED',
      'CommerceProduct',
      productId,
      {
        // Vuelve a regir el precio propio; las variantes quedan guardadas.
        price: moneyString(product.price),
      },
    );
    return this.catalog.getProduct(businessId, productId);
  }

  async renameAxis(
    businessId: string,
    userId: string,
    productId: string,
    version: number,
    name: string,
  ) {
    await this.editableProduct(businessId, productId);
    const clean = this.catalog.cleanName(name, 40);
    await this.prisma.$transaction(async (tx) => {
      const bumped = await tx.commerceProduct.updateMany({
        where: { id: productId, businessId, version },
        data: { version: { increment: 1 }, updatedById: userId },
      });
      if (bumped.count === 0) throw new ConflictException(CONCURRENT_EDIT);
      const axis = await tx.commerceVariantAxis.findFirst({
        where: { productId, businessId },
      });
      if (axis)
        await tx.commerceVariantAxis.update({
          where: { id: axis.id },
          data: { name: clean },
        });
      else
        await tx.commerceVariantAxis.create({
          data: { businessId, productId, name: clean },
        });
    });
    return this.catalog.getProduct(businessId, productId);
  }

  async create(
    businessId: string,
    userId: string,
    productId: string,
    dto: VariantInputDto,
  ) {
    const { store, product } = await this.editableProduct(
      businessId,
      productId,
    );
    if (!product.hasVariants)
      throw new ConflictException('Activá las variantes del producto primero.');
    const live = await this.prisma.commerceProductVariant.count({
      where: { productId, businessId, archivedAt: null },
    });
    if (live >= this.limits.maxVariantsPerProduct) {
      throw new ConflictException(
        `Cada producto admite hasta ${this.limits.maxVariantsPerProduct} variantes.`,
      );
    }
    const v = this.prepare(dto);
    if (v.sku) await this.assertSkusFree(store.id, [v.sku]);
    const axis = await this.prisma.commerceVariantAxis.findFirst({
      where: { productId, businessId },
    });
    const row = await this.prisma.$transaction(async (tx) =>
      this.createRow(
        tx,
        businessId,
        store.id,
        productId,
        axis?.id ?? null,
        v,
        await this.nextPosition(tx, productId),
      ),
    );
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_VARIANT_CREATED',
      'CommerceProductVariant',
      row.id,
      {
        productId,
        name: v.name,
        price: v.price,
      },
    );
    return variantView(row);
  }

  async update(
    businessId: string,
    userId: string,
    productId: string,
    variantId: string,
    dto: UpdateVariantDto,
  ) {
    const { store } = await this.editableProduct(businessId, productId);
    const current = await this.requireVariant(businessId, productId, variantId);
    if (current.archivedAt)
      throw new ConflictException('Restaurá la variante para editarla.');
    const data: Prisma.CommerceProductVariantUpdateManyMutationInput = {
      version: { increment: 1 },
    };
    if (dto.name !== undefined) {
      data.name = this.catalog.cleanName(dto.name, 60);
      data.nameKey = nameKey(data.name);
      const values = (current.axisValues ?? []) as {
        axisId: string;
        value: string;
      }[];
      data.axisValues = values.map((x) => ({
        ...x,
        value: data.name as string,
      }));
    }
    if (dto.price !== undefined)
      data.price = this.catalog.requireMoney(dto.price, 'El precio');
    if (dto.sku !== undefined) {
      const sku = this.cleanSku(dto.sku);
      if (sku && sku !== current.sku)
        await this.assertSkusFree(store.id, [sku], variantId);
      data.sku = sku;
    }
    if (dto.enabled !== undefined) data.enabled = dto.enabled;
    if (dto.trackStock !== undefined || dto.stockQuantity !== undefined) {
      Object.assign(
        data,
        this.stock(
          dto.trackStock ?? current.trackStock,
          dto.stockQuantity !== undefined
            ? dto.stockQuantity
            : current.stockQuantity,
        ),
      );
    }
    const updated = await this.withNameConflict(() =>
      this.prisma.commerceProductVariant.updateMany({
        where: {
          id: variantId,
          productId,
          businessId,
          version: dto.version,
          archivedAt: null,
        },
        data,
      }),
    );
    if (updated.count === 0) throw new ConflictException(CONCURRENT_EDIT);
    const after = await this.requireVariant(businessId, productId, variantId);
    if (dto.price !== undefined && !after.price.equals(current.price)) {
      await this.catalog.log(
        businessId,
        userId,
        'COMMERCE_VARIANT_PRICE_CHANGED',
        'CommerceProductVariant',
        variantId,
        {
          productId,
          from: moneyString(current.price),
          to: moneyString(after.price),
        },
      );
    }
    if (
      (dto.enabled !== undefined && dto.enabled !== current.enabled) ||
      after.trackStock !== current.trackStock ||
      after.stockQuantity !== current.stockQuantity
    ) {
      await this.catalog.log(
        businessId,
        userId,
        'COMMERCE_VARIANT_AVAILABILITY_CHANGED',
        'CommerceProductVariant',
        variantId,
        {
          productId,
          enabled: after.enabled,
          trackStock: after.trackStock,
          stockQuantity: after.stockQuantity,
        },
      );
    }
    return variantView(after);
  }

  async setSoldOut(
    businessId: string,
    userId: string,
    productId: string,
    variantId: string,
    soldOut: boolean,
  ) {
    const { store } = await this.editableProduct(businessId, productId);
    const current = await this.requireVariant(businessId, productId, variantId);
    if (current.archivedAt)
      throw new ConflictException('Restaurá la variante primero.');
    const row = await this.prisma.commerceProductVariant.update({
      where: { id: variantId },
      data: {
        soldOutUntil: soldOut
          ? endOfLocalDay(new Date(), store.timezone)
          : null,
        version: { increment: 1 },
      },
    });
    await this.catalog.log(
      businessId,
      userId,
      soldOut
        ? 'COMMERCE_VARIANT_SOLD_OUT_TODAY'
        : 'COMMERCE_VARIANT_BACK_IN_STOCK',
      'CommerceProductVariant',
      variantId,
      { productId },
    );
    return variantView(row);
  }

  /** Archivar (nunca borrar: un pedido futuro puede referenciarla). */
  async archive(
    businessId: string,
    userId: string,
    productId: string,
    variantId: string,
  ) {
    const { product } = await this.editableProduct(businessId, productId);
    const current = await this.requireVariant(businessId, productId, variantId);
    if (current.archivedAt) return variantView(current);
    if (product.hasVariants) {
      const live = await this.prisma.commerceProductVariant.count({
        where: { productId, businessId, archivedAt: null },
      });
      if (live <= 1) {
        throw new ConflictException(
          'Tiene que quedar al menos una variante. Si no las querés, desactivá las variantes.',
        );
      }
    }
    const row = await this.prisma.commerceProductVariant.update({
      where: { id: variantId },
      data: { archivedAt: new Date(), version: { increment: 1 } },
    });
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_VARIANT_ARCHIVED',
      'CommerceProductVariant',
      variantId,
      { productId },
    );
    return variantView(row);
  }

  async restore(
    businessId: string,
    userId: string,
    productId: string,
    variantId: string,
  ) {
    await this.editableProduct(businessId, productId);
    const current = await this.requireVariant(businessId, productId, variantId);
    if (!current.archivedAt) return variantView(current);
    const live = await this.prisma.commerceProductVariant.count({
      where: { productId, businessId, archivedAt: null },
    });
    if (live >= this.limits.maxVariantsPerProduct) {
      throw new ConflictException(
        `Cada producto admite hasta ${this.limits.maxVariantsPerProduct} variantes.`,
      );
    }
    if (current.sku) {
      const store = await this.catalog.store(businessId);
      await this.assertSkusFree(store.id, [current.sku], variantId);
    }
    const row = await this.prisma.$transaction(async (tx) =>
      tx.commerceProductVariant.update({
        where: { id: variantId },
        data: {
          archivedAt: null,
          position: await this.nextPosition(tx, productId),
          version: { increment: 1 },
        },
      }),
    );
    await this.catalog.log(
      businessId,
      userId,
      'COMMERCE_VARIANT_RESTORED',
      'CommerceProductVariant',
      variantId,
      { productId },
    );
    return variantView(row);
  }

  async reorder(businessId: string, productId: string, ids: string[]) {
    await this.editableProduct(businessId, productId);
    const current = await this.prisma.commerceProductVariant.findMany({
      where: { productId, businessId, archivedAt: null },
      select: { id: true },
    });
    this.catalog.assertSamePermutation(
      current.map((v) => v.id),
      ids,
      'variantes',
    );
    await this.prisma.$transaction(
      ids.map((id, position) =>
        this.prisma.commerceProductVariant.update({
          where: { id },
          data: { position, version: { increment: 1 } },
        }),
      ),
    );
    return this.catalog.getProduct(businessId, productId);
  }

  // ── Helpers ──

  private async requireVariant(
    businessId: string,
    productId: string,
    id: string,
  ) {
    const v = await this.prisma.commerceProductVariant.findFirst({
      where: { id, productId, businessId },
    });
    if (!v) throw new NotFoundException('Variante no encontrada');
    return v;
  }

  private prepare(dto: VariantInputDto) {
    const name = this.catalog.cleanName(dto.name, 60);
    return {
      name,
      nameKey: nameKey(name),
      price: this.catalog.requireMoney(dto.price, 'El precio'),
      sku: dto.sku === undefined ? null : this.cleanSku(dto.sku),
      enabled: dto.enabled ?? true,
      ...this.stock(dto.trackStock ?? false, dto.stockQuantity ?? null),
    };
  }

  private stock(track: boolean, quantity: number | null) {
    if (!track) return { trackStock: false, stockQuantity: null };
    if (
      quantity === null ||
      !Number.isInteger(quantity) ||
      quantity < 0 ||
      quantity > 1_000_000
    ) {
      throw new BadRequestException(
        'Indicá un stock entero entre 0 y 1.000.000.',
      );
    }
    return { trackStock: true, stockQuantity: quantity };
  }

  private cleanSku(value: string | null): string | null {
    if (value === null) return null;
    const sku = value.trim();
    if (!sku) return null;
    if (!SKU_PATTERN.test(sku)) {
      throw new BadRequestException(
        'El SKU admite letras, números, punto, guion y guion bajo (hasta 60).',
      );
    }
    return sku;
  }

  private assertNoDuplicates(keys: string[]) {
    if (new Set(keys).size !== keys.length)
      throw new BadRequestException('Hay dos variantes con el mismo nombre.');
  }

  /** SKU único entre las variantes vivas de la tienda. */
  private async assertSkusFree(
    storeId: string,
    skus: string[],
    exceptId?: string,
  ) {
    if (skus.length === 0) return;
    if (new Set(skus).size !== skus.length)
      throw new BadRequestException('Hay dos variantes con el mismo SKU.');
    const taken = await this.prisma.commerceProductVariant.findFirst({
      where: {
        storeId,
        sku: { in: skus },
        archivedAt: null,
        ...(exceptId ? { NOT: { id: exceptId } } : {}),
      },
      select: { sku: true },
    });
    if (taken)
      throw new ConflictException(
        `El SKU "${taken.sku}" ya lo usa otra variante.`,
      );
  }

  private async nextPosition(tx: Prisma.TransactionClient, productId: string) {
    const max = await tx.commerceProductVariant.aggregate({
      where: { productId, archivedAt: null },
      _max: { position: true },
    });
    return (max._max.position ?? -1) + 1;
  }

  private async createRow(
    tx: Prisma.TransactionClient,
    businessId: string,
    storeId: string,
    productId: string,
    axisId: string | null,
    v: ReturnType<CommerceVariantsService['prepare']>,
    position: number,
  ): Promise<CommerceProductVariant> {
    try {
      return await tx.commerceProductVariant.create({
        data: {
          businessId,
          storeId,
          productId,
          name: v.name,
          nameKey: v.nameKey,
          axisValues: axisId ? [{ axisId, value: v.name }] : [],
          price: v.price,
          sku: v.sku,
          enabled: v.enabled,
          trackStock: v.trackStock,
          stockQuantity: v.stockQuantity,
          position,
        },
      });
    } catch (error) {
      throw this.nameConflict(error, v.name);
    }
  }

  private async withNameConflict<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw this.nameConflict(error);
    }
  }

  private nameConflict(error: unknown, name?: string) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return new ConflictException(
        `Ya existe una variante ${name ? `"${name}"` : 'con ese nombre'} en este producto (puede estar archivada: restaurala).`,
      );
    }
    return error;
  }
}
