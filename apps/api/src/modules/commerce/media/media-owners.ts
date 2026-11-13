import { CommerceMediaOwnerType, CommerceStatus } from '@prisma/client';
import type { PrismaService } from '../../../prisma/prisma.service';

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
