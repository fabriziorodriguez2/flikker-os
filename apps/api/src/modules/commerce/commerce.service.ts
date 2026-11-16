import { ordersPaused, readPaymentMethods } from './storefront/checkout-rules';
import { ConflictException, Injectable } from '@nestjs/common';
import { CommerceStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import { PlansService } from '../plans/plans.service';
import {
  isModuleEnabled,
  PUBLICATION_BLOCKER_MESSAGES,
  publicationBlockers,
  statusOnDisable,
  statusOnEnable,
} from './commerce-status';
import { SETUP_STEP_TITLES, stepProblems } from './setup-rules';
import { suggestSubdomain } from './subdomain';
import { overlapsOf, zoneView } from './commerce-setup.service';

/** Dominio base de las tiendas: `mitienda.<dominio>`. */
export function commerceStoreDomain(): string {
  return process.env.COMMERCE_STORE_DOMAIN?.trim() || 'flikker.uy';
}

export type CommerceActivationSource = 'PANEL' | 'ONBOARDING' | 'SETTINGS';

/**
 * Flikker Commerce — activación y estado del módulo.
 *
 * Todo se scopea por el `businessId` que resolvió `TenantGuard`: ningún
 * método recibe un id de tienda del cliente. La fila se crea recién la
 * primera vez que alguien activa el módulo; antes de eso el negocio "tiene"
 * Commerce desactivado sin ocupar nada en la base.
 */
@Injectable()
export class CommerceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlansService,
    private readonly audit: AuditService,
  ) {}

  /** Lo mínimo que necesita el sidebar. Barato: una lectura por clave única. */
  async navState(businessId: string) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      select: { status: true, introSeenAt: true, setupStep: true },
    });
    return {
      status: store?.status ?? CommerceStatus.DISABLED,
      introSeen: Boolean(store?.introSeenAt),
      setupStep: store?.setupStep ?? 1,
    };
  }

  async view(businessId: string) {
    const [store, business, branches, entitlement] = await Promise.all([
      this.prisma.commerceStore.findUnique({ where: { businessId } }),
      this.prisma.business.findUniqueOrThrow({
        where: { id: businessId },
        select: {
          name: true,
          shortBio: true,
          description: true,
          logoUrl: true,
          primaryColor: true,
          secondaryColor: true,
          phone: true,
          email: true,
          country: true,
          currency: true,
          timezone: true,
        },
      }),
      this.prisma.branch.findMany({
        where: { businessId, isActive: true },
        select: {
          id: true,
          name: true,
          address: true,
          city: true,
          state: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.plans.getCommerceEntitlement(businessId),
    ]);

    const status = store?.status ?? CommerceStatus.DISABLED;
    const zones = store
      ? await this.prisma.commerceDeliveryZone.findMany({
          where: { storeId: store.id, archivedAt: null },
          orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        })
      : [];
    const activeZones = zones.filter((z) => z.active).length;
    return {
      status,
      enabled: isModuleEnabled(status),
      setupStep: store?.setupStep ?? 1,
      introSeen: Boolean(store?.introSeenAt),
      configuredAt: store?.configuredAt ?? null,
      entitlement,
      publication: {
        canPublish: false,
        blockers: publicationBlockers(status).map((code) => ({
          code,
          message: PUBLICATION_BLOCKER_MESSAGES[code],
        })),
      },
      /** Datos que Flikker ya conoce, para precargar el onboarding. */
      prefill: {
        publicName: business.name,
        description: business.shortBio ?? business.description ?? null,
        logoUrl: business.logoUrl,
        primaryColor: business.primaryColor,
        secondaryColor: business.secondaryColor,
        phone: business.phone,
        email: business.email,
        country: business.country,
        currency: business.currency,
        timezone: business.timezone,
        branches,
      },
      store: store ? this.storeFields(store) : null,
      zones: zones.map(zoneView),
      overlaps: overlapsOf(zones),
      /** Qué falta en cada paso, calculado con lo guardado. */
      steps: SETUP_STEP_TITLES.map((title, index) => {
        const step = index + 1;
        const problems = store ? stepProblems(step, store, activeZones) : [];
        return {
          step,
          title,
          complete: Boolean(store) && problems.length === 0,
          problems,
        };
      }),
      storeDomain: commerceStoreDomain(),
      suggestedSubdomain: suggestSubdomain(business.name),
    };
  }

  /**
   * Activa el módulo. Si ya existía configuración (se había desactivado),
   * se retoma tal cual: nada se reinicia.
   */
  async enable(
    businessId: string,
    userId: string | null,
    source: CommerceActivationSource,
  ) {
    const existing = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      select: { status: true, statusBeforeDisable: true },
    });
    const next = statusOnEnable(
      existing ?? {
        status: CommerceStatus.DISABLED,
        statusBeforeDisable: null,
      },
    );
    if (existing && existing.status === next) return this.navState(businessId);

    const now = new Date();
    if (!existing) {
      await this.prisma.commerceStore
        .create({
          data: { businessId, status: next, enabledAt: now },
        })
        .catch((error: unknown) => {
          // Dos activaciones a la vez: la otra ya creó la fila. Mismo resultado.
          if (!isUniqueViolation(error)) throw error;
        });
    } else {
      await this.prisma.commerceStore.updateMany({
        where: { businessId, status: existing.status },
        data: { status: next, statusBeforeDisable: null, enabledAt: now },
      });
    }

    await this.audit.log({
      action: 'COMMERCE_ENABLED',
      entityType: 'CommerceStore',
      entityId: businessId,
      userId,
      businessId,
      metadata: { source, from: existing?.status ?? null, to: next },
    });
    return this.navState(businessId);
  }

  /**
   * Desactiva el módulo sin borrar nada: configuración, zonas y datos quedan
   * guardados para retomar. No toca ningún otro módulo de Flikker.
   */
  async disable(
    businessId: string,
    userId: string | null,
    source: CommerceActivationSource,
  ) {
    const existing = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      select: { status: true, statusBeforeDisable: true },
    });
    if (!existing || existing.status === CommerceStatus.DISABLED) {
      return this.navState(businessId);
    }
    const next = statusOnDisable(existing);
    await this.prisma.commerceStore.updateMany({
      where: { businessId, status: existing.status },
      data: {
        status: next.status,
        statusBeforeDisable: next.statusBeforeDisable,
        disabledAt: new Date(),
      },
    });
    await this.audit.log({
      action: 'COMMERCE_DISABLED',
      entityType: 'CommerceStore',
      entityId: businessId,
      userId,
      businessId,
      metadata: { source, from: existing.status },
    });
    return this.navState(businessId);
  }

  /** El dueño ya vio la presentación: el sidebar deja de destacarla. */
  async markIntroSeen(businessId: string) {
    await this.prisma.commerceStore.upsert({
      where: { businessId },
      create: { businessId, introSeenAt: new Date() },
      update: { introSeenAt: new Date() },
    });
    return this.navState(businessId);
  }

  /**
   * Publicar. En C1 siempre se rechaza con los motivos: no existe todavía la
   * venta online ni un medio de pago verificado.
   */
  async publish(businessId: string): Promise<never> {
    const { status } = await this.navState(businessId);
    const blockers = publicationBlockers(status);
    // El filtro global solo devuelve `message`: los motivos van en el texto.
    // Los códigos están en `GET /commerce` → `publication.blockers`.
    throw new ConflictException(
      `La tienda todavía no se puede publicar. ${blockers
        .map((code) => PUBLICATION_BLOCKER_MESSAGES[code])
        .join(' ')}`,
    );
  }

  private storeFields(store: Prisma.CommerceStoreGetPayload<object>) {
    return {
      publicName: store.publicName,
      description: store.description,
      logoUrl: store.logoUrl,
      coverImageUrl: store.coverImageUrl,
      primaryColor: store.primaryColor,
      secondaryColor: store.secondaryColor,
      phone: store.phone,
      email: store.email,
      branchId: store.branchId,
      addressLine: store.addressLine,
      city: store.city,
      region: store.region,
      country: store.country,
      latitude: store.latitude,
      longitude: store.longitude,
      locationConfirmedAt: store.locationConfirmedAt,
      currency: store.currency,
      timezone: store.timezone,
      subdomain: store.subdomain,
      pickupEnabled: store.pickupEnabled,
      deliveryEnabled: store.deliveryEnabled,
      orderHours: store.orderHours,
      pickupHours: store.pickupHours,
      deliveryHours: store.deliveryHours,
      closedDates: store.closedDates,
      prepTimeMinutes: store.prepTimeMinutes,
      scheduledOrdersEnabled: store.scheduledOrdersEnabled,
      minOrderAmount:
        store.minOrderAmount === null ? null : Number(store.minOrderAmount),
      buyerInstructions: store.buyerInstructions,
      operationalContact: store.operationalContact,
      cancellationPolicy: store.cancellationPolicy,
      maxConcurrentOrders: store.maxConcurrentOrders,
      paymentIntent: store.paymentIntent,
      paymentMethods: readPaymentMethods(store.paymentMethods),
      ordersPause: {
        paused: ordersPaused(store, new Date()),
        until: store.ordersPausedUntil,
        reason: store.ordersPausedReason,
      },
    };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
