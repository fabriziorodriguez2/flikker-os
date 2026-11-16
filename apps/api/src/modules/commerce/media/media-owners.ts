import { CommerceMediaOwnerType, CommerceStatus } from '@prisma/client';
import type { PrismaService } from '../../../prisma/prisma.service';
import { publicProductWhere } from '../catalog/catalog-rules';

/**
 * A qué se puede asociar una foto. Cada tipo de dueño dice cómo se valida,
 * cuántas fotos admite y cuándo sus fotos pueden ser públicas. C2.1
 * registra logo y portada de la tienda; C2.2 suma productos sin tocar el
 * servicio de fotos.
 */
export interface MediaOwnerResolver {
  type: CommerceMediaOwnerType;
  maxItems: number;
  /** Tira si el dueño no existe o no es de este negocio. */
  assertOwner(
    prisma: PrismaService,
    businessId: string,
    ownerId: string,
  ): Promise<void>;
  /** ¿Sus fotos pueden estar en el bucket público? */
  canPublish(
    prisma: PrismaService,
    businessId: string,
    ownerId: string,
  ): Promise<boolean>;
}

export const MEDIA_OWNER_RESOLVERS = Symbol('COMMERCE_MEDIA_OWNER_RESOLVERS');

export class MediaOwnerNotFoundError extends Error {}

const storeResolver = (type: CommerceMediaOwnerType): MediaOwnerResolver => ({
  type,
  maxItems: 1,
  async assertOwner(prisma, businessId, ownerId) {
    const store = await prisma.commerceStore.findFirst({
      where: { id: ownerId, businessId },
      select: { id: true },
    });
    if (!store) throw new MediaOwnerNotFoundError();
  },
  // Público solo con la tienda publicada (en C2 nunca).
  async canPublish(prisma, businessId, ownerId) {
    const store = await prisma.commerceStore.findFirst({
      where: { id: ownerId, businessId },
      select: { status: true },
    });
    return store?.status === CommerceStatus.ACTIVE;
  },
});

export const DEFAULT_MEDIA_OWNER_RESOLVERS: MediaOwnerResolver[] = [
  storeResolver(CommerceMediaOwnerType.STORE_LOGO),
  storeResolver(CommerceMediaOwnerType.STORE_COVER),
];

/**
 * Productos (C2.2): hasta `maxItems` fotos. No se suben fotos a un producto
 * archivado. Públicas solo si el producto está activo y la tienda publicada.
 */
export function productMediaResolver(maxItems: number): MediaOwnerResolver {
  return {
    type: CommerceMediaOwnerType.PRODUCT,
    maxItems,
    async assertOwner(prisma, businessId, ownerId) {
      const product = await prisma.commerceProduct.findFirst({
        where: { id: ownerId, businessId, archivedAt: null },
        select: { id: true },
      });
      if (!product) throw new MediaOwnerNotFoundError();
    },
    // La misma regla que la tienda pública (`publicProductWhere`): un
    // producto pausado o de una categoría oculta no se ve, y sus fotos
    // tampoco pueden ser públicas.
    async canPublish(prisma, businessId, ownerId) {
      const product = await prisma.commerceProduct.findFirst({
        where: { id: ownerId, businessId },
        select: { storeId: true, store: { select: { status: true } } },
      });
      if (product?.store.status !== CommerceStatus.ACTIVE) return false;
      const visible = await prisma.commerceProduct.count({
        where: { ...publicProductWhere(product.storeId), id: ownerId },
      });
      return visible === 1;
    },
  };
}

/** Categorías (C2.2): una imagen opcional. */
export const categoryMediaResolver: MediaOwnerResolver = {
  type: CommerceMediaOwnerType.CATEGORY,
  maxItems: 1,
  async assertOwner(prisma, businessId, ownerId) {
    const category = await prisma.commerceCategory.findFirst({
      where: { id: ownerId, businessId, archivedAt: null },
      select: { id: true },
    });
    if (!category) throw new MediaOwnerNotFoundError();
  },
  async canPublish(prisma, businessId, ownerId) {
    const category = await prisma.commerceCategory.findFirst({
      where: { id: ownerId, businessId, archivedAt: null },
      select: { visible: true, store: { select: { status: true } } },
    });
    return (
      Boolean(category?.visible) &&
      category?.store.status === CommerceStatus.ACTIVE
    );
  },
};
