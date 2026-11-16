import { validatePaymentMethods } from './storefront/checkout-rules';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CommerceDeliveryZone,
  CommerceStatus,
  CommerceStore,
  CommerceZoneKind,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import {
  compareZonePrecedence,
  type GeoJsonPolygon,
  type Position,
  resolveZone,
  ringsOverlap,
} from './geo/geometry';
import {
  isValidTimezone,
  MAX_COVER_BYTES,
  MAX_LOGO_BYTES,
  readPaymentIntent,
  stepProblems,
  validateClosedDates,
  validateImage,
  validateWeeklyHours,
} from './setup-rules';
import {
  normalizeSubdomain,
  SUBDOMAIN_PROBLEM_MESSAGES,
  subdomainProblem,
} from './subdomain';
import type {
  UpdateDeliveryModesDto,
  UpdateOperationDto,
  UpdatePaymentIntentDto,
  UpdateStoreIdentityDto,
  UpdateZoneDto,
  SaveNeighborhoodZonesDto,
} from './dto/commerce-setup.dto';
import { COMMERCE_SETUP_STEPS } from './commerce-status';
import {
  cityBounds,
  displayCollection,
  availableCities,
  cityContaining,
  getCity,
  neighborhoodAt,
  neighborhoodById,
} from './geo/neighborhoods';
import { legacyCoverage, type LegacyConversionItem } from './legacy-conversion';
import { neighborhoodConsistent } from './geo/geocode-quality';

export interface GeocodeResultLike {
  lat: number;
  lng: number;
  suburb: string | null;
}

/**
 * `deliveryCityId` reservado: el dueño eligió "otra ciudad" (sin barrios
 * cargados). Distinto de null, que es "todavía no eligió".
 */
export const OTHER_CITY = 'other';

/** Violeta Flikker: color de los barrios elegidos. */
const NEIGHBORHOOD_COLOR = '#9188F5';

const EDITABLE_AFTER_SETUP: CommerceStatus[] = [
  CommerceStatus.CONFIGURED_UNPUBLISHED,
  CommerceStatus.ACTIVE,
  CommerceStatus.PAUSED,
];

export type ZoneRow = CommerceDeliveryZone;

/**
 * Configuración de la tienda (onboarding y edición posterior). Todo se
 * scopea por el negocio de `TenantGuard`; las zonas se buscan siempre por
 * `{ id, businessId }`, así un id de otro negocio da 404.
 *
 * Nada del cliente se usa tal cual para dinero, geometría o permisos: las
 * zonas de radio se recalculan acá, los polígonos se validan y normalizan, y
 * los montos llegan como números validados con dos decimales como máximo.
 */
@Injectable()
export class CommerceSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ── Identidad (paso 1) ──────────────────────────────────────────────────

  async updateIdentity(businessId: string, dto: UpdateStoreIdentityDto) {
    const store = await this.requireEditable(businessId);
    const data: Prisma.CommerceStoreUncheckedUpdateInput = {};

    const text = (v: string | null | undefined) =>
      v === undefined ? undefined : v === null ? null : v.trim() || null;

    if (dto.publicName !== undefined) data.publicName = text(dto.publicName);
    if (dto.description !== undefined) data.description = text(dto.description);
    if (dto.phone !== undefined) data.phone = text(dto.phone);
    if (dto.email !== undefined)
      data.email = text(dto.email)?.toLowerCase() ?? null;
    if (dto.addressLine !== undefined) data.addressLine = text(dto.addressLine);
    if (dto.city !== undefined) data.city = text(dto.city);
    if (dto.region !== undefined) data.region = text(dto.region);
    if (dto.country !== undefined) data.country = dto.country;
    if (dto.currency !== undefined) {
      // Los precios se cargaron en una moneda: cambiarla los volvería falsos.
      const priced = await this.prisma.commerceProduct.count({
        where: { storeId: store.id, currency: { not: dto.currency } },
      });
      if (priced > 0) {
        throw new ConflictException(
          'Ya tenés productos con precio en otra moneda. Para cambiarla, escribinos.',
        );
      }
      data.currency = dto.currency;
    }
    if (dto.primaryColor !== undefined) data.primaryColor = dto.primaryColor;
    if (dto.secondaryColor !== undefined)
      data.secondaryColor = dto.secondaryColor;

    if (dto.timezone !== undefined) {
      if (!isValidTimezone(dto.timezone)) {
        throw new BadRequestException('La zona horaria no es válida.');
      }
      data.timezone = dto.timezone;
    }

    for (const [field, max] of [
      ['logoUrl', MAX_LOGO_BYTES],
      ['coverImageUrl', MAX_COVER_BYTES],
    ] as const) {
      const value = dto[field];
      if (value === undefined) continue;
      if (value === null || value === '') {
        data[field] = null;
        continue;
      }
      const check = validateImage(value, max);
      if (!check.ok) throw new BadRequestException(check.message);
      data[field] = value;
    }

    if (dto.latitude !== undefined || dto.longitude !== undefined) {
      if (dto.latitude === undefined || dto.longitude === undefined) {
        throw new BadRequestException(
          'La ubicación necesita latitud y longitud.',
        );
      }
      data.latitude = dto.latitude;
      data.longitude = dto.longitude;
      // Un resultado aproximado queda pendiente: el dueño confirma o ajusta.
      data.locationConfirmedAt =
        dto.locationSource === 'GEOCODE_APPROXIMATE' ? null : new Date();
    } else if (dto.locationSource === 'CONFIRMED') {
      if (store.latitude === null || store.longitude === null) {
        throw new BadRequestException('Primero ubicá tu local en el mapa.');
      }
      data.locationConfirmedAt = new Date();
    }

    if (dto.branchId !== undefined) {
      if (dto.branchId === null || dto.branchId === '') {
        data.branchId = null;
      } else {
        // Nunca confiar en el id: tiene que ser una sucursal de ESTE negocio.
        const branch = await this.prisma.branch.findFirst({
          where: { id: dto.branchId, businessId, isActive: true },
          select: { id: true },
        });
        if (!branch) throw new NotFoundException('Sucursal no encontrada');
        data.branchId = branch.id;
      }
    }

    if (dto.subdomain !== undefined) {
      if (dto.subdomain === null || dto.subdomain === '') {
        data.subdomain = null;
      } else {
        const name = normalizeSubdomain(dto.subdomain);
        const problem = subdomainProblem(name);
        if (problem)
          throw new BadRequestException(SUBDOMAIN_PROBLEM_MESSAGES[problem]);
        data.subdomain = name;
      }
    }

    return this.saveStore(store, data);
  }

  async subdomainAvailability(businessId: string, raw: string) {
    const name = normalizeSubdomain(raw);
    const problem = subdomainProblem(name);
    if (problem) {
      return {
        name,
        available: false,
        reason: SUBDOMAIN_PROBLEM_MESSAGES[problem],
      };
    }
    const taken = await this.prisma.commerceStore.findFirst({
      where: { subdomain: name, NOT: { businessId } },
      select: { id: true },
    });
    return taken
      ? {
          name,
          available: false,
          reason: 'Ese nombre ya lo usa otro comercio.',
        }
      : { name, available: true, reason: null };
  }

  // ── Modalidades (paso 2) ───────────────────────────────────────────────

  async updateDeliveryModes(businessId: string, dto: UpdateDeliveryModesDto) {
    const store = await this.requireEditable(businessId);
    const data: Prisma.CommerceStoreUncheckedUpdateInput = {};
    if (dto.pickupEnabled !== undefined) data.pickupEnabled = dto.pickupEnabled;
    if (dto.deliveryEnabled !== undefined)
      data.deliveryEnabled = dto.deliveryEnabled;
    return this.saveStore(store, data);
  }

  // ── Horarios y operación (paso 4) ─────────────────────────────────────

  async updateOperation(businessId: string, dto: UpdateOperationDto) {
    const store = await this.requireEditable(businessId);
    const data: Prisma.CommerceStoreUncheckedUpdateInput = {};

    for (const field of [
      'orderHours',
      'pickupHours',
      'deliveryHours',
    ] as const) {
      const value = dto[field];
      if (value === undefined) continue;
      if (value === null) {
        if (field === 'orderHours') {
          throw new BadRequestException(
            'El horario de pedidos no puede quedar vacío.',
          );
        }
        data[field] = Prisma.DbNull;
        continue;
      }
      const parsed = validateWeeklyHours(value);
      if (!parsed.ok) throw new BadRequestException(parsed.message);
      data[field] = parsed.value as Prisma.InputJsonValue;
    }
    if (dto.closedDates !== undefined) {
      const parsed = validateClosedDates(dto.closedDates);
      if (!parsed.ok) throw new BadRequestException(parsed.message);
      data.closedDates = parsed.value;
    }
    if (dto.prepTimeMinutes !== undefined)
      data.prepTimeMinutes = dto.prepTimeMinutes;
    if (dto.scheduledOrdersEnabled !== undefined) {
      data.scheduledOrdersEnabled = dto.scheduledOrdersEnabled;
    }
    if (dto.minOrderAmount !== undefined)
      data.minOrderAmount = dto.minOrderAmount;
    if (dto.maxConcurrentOrders !== undefined) {
      data.maxConcurrentOrders = dto.maxConcurrentOrders;
    }
    const text = (v: string | null) => (v === null ? null : v.trim() || null);
    if (dto.buyerInstructions !== undefined) {
      data.buyerInstructions = text(dto.buyerInstructions);
    }
    if (dto.operationalContact !== undefined) {
      data.operationalContact = text(dto.operationalContact);
    }
    if (dto.cancellationPolicy !== undefined) {
      data.cancellationPolicy = text(dto.cancellationPolicy);
    }
    return this.saveStore(store, data);
  }

  // ── Pagos (paso 5): solo intención, sin credenciales ───────────────────

  async updatePaymentIntent(businessId: string, dto: UpdatePaymentIntentDto) {
    const store = await this.requireEditable(businessId);
    const current = readPaymentIntent(store.paymentIntent);
    const next = {
      mercadoPago: dto.mercadoPago ?? current.mercadoPago,
      cash: dto.cash ?? current.cash,
      custom: dto.custom ?? current.custom,
    };
    return this.saveStore(store, { paymentIntent: next });
  }

  // ── Medios de pago por modalidad (C3.2, decisión D1) ────────────────

  /**
   * Qué medios acepta el comercio en retiro y en delivery. Lista cerrada: el
   * efectivo al retirar solo en retiro y el efectivo al recibir solo en
   * delivery. Mercado Pago se puede dejar elegido, pero no opera hasta C4.
   * La intención de C1 se mantiene sincronizada (resumen, compatibilidad).
   */
  async updatePaymentMethods(
    businessId: string,
    userId: string,
    input: { pickup: string[]; delivery: string[] },
  ) {
    const store = await this.requireEditable(businessId);
    const checked = validatePaymentMethods(input);
    if (!checked.ok) throw new BadRequestException(checked.message);
    const value = checked.value;
    const all = [...value.pickup, ...value.delivery];
    const intent = readPaymentIntent(store.paymentIntent);
    const result = await this.saveStore(store, {
      paymentMethods: value as unknown as Prisma.InputJsonValue,
      paymentIntent: {
        ...intent,
        mercadoPago: all.includes('MERCADO_PAGO'),
        cash: all.some((c) => c !== 'MERCADO_PAGO'),
      },
    });
    await this.audit.log({
      action: 'COMMERCE_PAYMENT_METHODS_UPDATED',
      entityType: 'CommerceStore',
      entityId: store.id,
      userId,
      businessId,
      metadata: { pickup: value.pickup, delivery: value.delivery },
    });
    return { ...result, paymentMethods: value };
  }

  // ── Pausar la recepción de pedidos (C3.2) ───────────────────────────

  /**
   * La tienda se sigue viendo, pero el checkout no deja avanzar. Nunca
   * cancela ni modifica pedidos ya hechos.
   */
  async updateOrdersPause(
    businessId: string,
    userId: string,
    input: { paused: boolean; minutes?: number | null; reason?: string | null },
    now = new Date(),
  ) {
    const store = await this.requireEditable(businessId);
    const data = input.paused
      ? {
          ordersPausedAt: now,
          ordersPausedUntil: input.minutes
            ? new Date(now.getTime() + input.minutes * 60_000)
            : null,
          ordersPausedReason: input.reason?.trim() || null,
        }
      : {
          ordersPausedAt: null,
          ordersPausedUntil: null,
          ordersPausedReason: null,
        };
    await this.prisma.commerceStore.update({ where: { id: store.id }, data });
    await this.audit.log({
      action: input.paused
        ? 'COMMERCE_ORDERS_PAUSED'
        : 'COMMERCE_ORDERS_RESUMED',
      entityType: 'CommerceStore',
      entityId: store.id,
      userId,
      businessId,
      metadata: input.paused
        ? { minutes: input.minutes ?? null, until: data.ordersPausedUntil }
        : {},
    });
    return {
      paused: input.paused,
      until: data.ordersPausedUntil,
      reason: data.ordersPausedReason,
    };
  }

  // ── Avance del onboarding ─────────────────────────────────────────────

  /**
   * "Continuar": valida el paso con lo que está guardado (no con lo que
   * diga la pantalla) y avanza el paso guardado. Volver atrás nunca lo baja.
   */
  async completeStep(businessId: string, step: number) {
    if (!Number.isInteger(step) || step < 1 || step >= COMMERCE_SETUP_STEPS) {
      throw new BadRequestException('Paso inválido.');
    }
    const store = await this.requireEditable(businessId);
    const zones = await this.activeZoneCount(store.id);
    const problems = stepProblems(step, store, zones);
    if (problems.length > 0) throw new BadRequestException(problems.join(' '));

    const nextStep = Math.min(
      Math.max(store.setupStep, step + 1),
      COMMERCE_SETUP_STEPS,
    );
    await this.prisma.commerceStore.update({
      where: { id: store.id },
      data: { setupStep: nextStep },
    });
    return { setupStep: nextStep };
  }

  /**
   * "Guardar configuración de mi tienda": queda Configurada, pendiente de
   * publicación. Nunca publica: en C1 no hay venta ni pago verificado.
   */
  async finalize(businessId: string, userId: string) {
    const store = await this.requireEditable(businessId);
    const zones = await this.activeZoneCount(store.id);
    const problems = stepProblems(COMMERCE_SETUP_STEPS, store, zones);
    if (problems.length > 0) throw new BadRequestException(problems.join(' '));
    if (store.status !== CommerceStatus.SETUP_IN_PROGRESS) {
      return { status: store.status };
    }
    const updated = await this.prisma.commerceStore.updateMany({
      where: { id: store.id, status: CommerceStatus.SETUP_IN_PROGRESS },
      data: {
        status: CommerceStatus.CONFIGURED_UNPUBLISHED,
        configuredAt: new Date(),
        setupStep: COMMERCE_SETUP_STEPS,
      },
    });
    if (updated.count > 0) {
      await this.audit.log({
        action: 'COMMERCE_CONFIGURED',
        entityType: 'CommerceStore',
        entityId: store.id,
        userId,
        businessId,
      });
    }
    return { status: CommerceStatus.CONFIGURED_UNPUBLISHED };
  }

  // ── Zonas de reparto (paso 3) ─────────────────────────────────────────

  async listZones(businessId: string) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
      select: { id: true },
    });
    if (!store) return { zones: [], overlaps: [] };
    const zones = await this.zonesOf(store.id);
    return { zones: zones.map(zoneView), overlaps: overlapsOf(zones) };
  }

  /**
   * El editor por radio o polígono se reemplazó por la selección de barrios
   * (límites reales). Las zonas viejas se siguen respetando hasta pasarlas a
   * barrios, pero no se crean nuevas.
   */
  createZone(): never {
    throw new ConflictException(
      'Las zonas de reparto ahora se eligen por barrio. Seleccioná los barrios en el mapa.',
    );
  }

  // ── Barrios (paso 3) ──────────────────────────────────────────────────

  /**
   * Mapa de barrios del paso 3. La ciudad es la que eligió el dueño
   * (`deliveryCityId`); si todavía no eligió, se propone la que CONTIENE su
   * local. Nunca se muestra otra ciudad por cercanía: un local de otra ciudad
   * la elige a mano. Sin ciudad (o sin datos), `city: null` con el motivo.
   */
  async neighborhoods(businessId: string) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
    });
    const point =
      store?.latitude != null && store?.longitude != null
        ? { lat: store.latitude, lng: store.longitude }
        : null;
    const zones = store ? await this.zonesOf(store.id) : [];
    const selected = zones.filter(
      (z) => z.kind === CommerceZoneKind.NEIGHBORHOOD,
    );
    const legacy = zones.filter(
      (z) => z.kind !== CommerceZoneKind.NEIGHBORHOOD && z.active,
    );
    const detected = point ? cityContaining(point) : null;
    const otherCity = store?.deliveryCityId === OTHER_CITY;
    const chosenId = otherCity
      ? null
      : (store?.deliveryCityId ?? selected[0]?.cityId ?? detected?.id ?? null);
    const city = chosenId ? getCity(chosenId) : null;
    const base = {
      availableCities: availableCities(),
      detectedCityId: detected?.id ?? null,
      deliveryCityId: otherCity ? null : (store?.deliveryCityId ?? null),
      otherCity,
      store: point,
      legacyZones: legacy.map(zoneView),
    };
    if (!city) {
      return {
        ...base,
        city: null,
        reason: otherCity
          ? ('NO_DATA_FOR_CITY' as const)
          : ('CHOOSE_CITY' as const),
        storeNeighborhoodId: null,
        neighborhoods: null,
        selection: [],
      };
    }
    return {
      ...base,
      city: {
        id: city.id,
        name: city.name,
        source: city.source,
        bounds: cityBounds(city.id),
      },
      reason: null,
      storeNeighborhoodId: point
        ? (neighborhoodAt(city.id, point)?.id ?? null)
        : null,
      neighborhoods: displayCollection(city.id),
      selection: selected.map(selectionView),
    };
  }

  /**
   * El dueño elige en qué ciudad entrega (puede no ser la de su local).
   * `null` = "otra ciudad": todavía no hay barrios cargados ahí. Cambiar de
   * ciudad archiva los barrios elegidos en la anterior (no se borran).
   */
  async setDeliveryCity(businessId: string, cityId: string | null) {
    const store = await this.requireEditable(businessId);
    if (cityId !== null && !getCity(cityId)) {
      throw new BadRequestException('Esa ciudad no tiene barrios disponibles.');
    }
    const zones = await this.zonesOf(store.id);
    const elsewhere = zones.filter(
      (z) => z.kind === CommerceZoneKind.NEIGHBORHOOD && z.cityId !== cityId,
    );
    const remaining = zones.filter(
      (z) => z.active && !elsewhere.some((e) => e.id === z.id),
    ).length;
    if (
      elsewhere.length > 0 &&
      remaining === 0 &&
      EDITABLE_AFTER_SETUP.includes(store.status) &&
      store.deliveryEnabled
    ) {
      throw new BadRequestException(
        'Tu tienda ya está configurada con delivery en esta ciudad. Para cambiarla, primero desactivá el delivery en el paso Entregas.',
      );
    }
    await this.prisma.$transaction([
      this.prisma.commerceDeliveryZone.updateMany({
        where: { id: { in: elsewhere.map((z) => z.id) } },
        data: { archivedAt: new Date(), active: false },
      }),
      this.prisma.commerceStore.update({
        where: { id: store.id },
        data: { deliveryCityId: cityId ?? OTHER_CITY },
      }),
    ]);
    return { deliveryCityId: cityId, archivedNeighborhoods: elsewhere.length };
  }

  /**
   * Guarda la selección completa de barrios (reemplaza la anterior): los
   * nuevos se crean, los que siguen se actualizan y los que salieron se
   * archivan. Todo en una transacción. Al pasar a barrios, las zonas del
   * editor anterior se archivan (no se borran).
   */
  async saveNeighborhoodZones(
    businessId: string,
    dto: SaveNeighborhoodZonesDto,
  ) {
    const store = await this.requireEditable(businessId);
    const city = getCity(dto.cityId);
    if (!city) {
      throw new BadRequestException('Esa ciudad no tiene barrios disponibles.');
    }
    // La ciudad tiene que ser la elegida; si todavía no eligió, sirve la que
    // contiene su local (y queda guardada como elegida).
    const detected =
      store.latitude !== null && store.longitude !== null
        ? cityContaining({ lat: store.latitude, lng: store.longitude })
        : null;
    const expected = store.deliveryCityId ?? detected?.id ?? null;
    if (expected !== city.id) {
      throw new BadRequestException(
        'Elegí primero la ciudad donde entregás: esos barrios no son de esa ciudad.',
      );
    }
    const seen = new Set<string>();
    for (const item of dto.items) {
      if (seen.has(item.neighborhoodId)) {
        throw new BadRequestException(
          'Hay un barrio repetido en la selección.',
        );
      }
      seen.add(item.neighborhoodId);
      if (!neighborhoodById(city.id, item.neighborhoodId)) {
        throw new BadRequestException(
          'Uno de los barrios no existe en el mapa.',
        );
      }
      checkEta(item.etaMinMinutes ?? null, item.etaMaxMinutes ?? null);
    }
    if (
      dto.items.length === 0 &&
      EDITABLE_AFTER_SETUP.includes(store.status) &&
      store.deliveryEnabled
    ) {
      throw new BadRequestException(
        'Tu tienda tiene delivery: dejá al menos un barrio o desactivá el delivery primero.',
      );
    }

    const zones = await this.zonesOf(store.id);
    const current = new Map(
      zones
        .filter(
          (z) => z.kind === CommerceZoneKind.NEIGHBORHOOD && z.neighborhoodId,
        )
        .map((z) => [z.neighborhoodId!, z]),
    );
    const now = new Date();
    const ops: Prisma.PrismaPromise<unknown>[] = [];
    for (const item of dto.items) {
      const nb = neighborhoodById(city.id, item.neighborhoodId)!;
      const fields = {
        name: nb.name,
        cityId: city.id,
        fee: item.fee,
        minOrderAmount: item.minOrderAmount ?? null,
        etaMinMinutes: item.etaMinMinutes ?? null,
        etaMaxMinutes: item.etaMaxMinutes ?? null,
        freeShippingFrom: item.freeShippingFrom ?? null,
        active: true,
      };
      const existing = current.get(item.neighborhoodId);
      ops.push(
        existing
          ? this.prisma.commerceDeliveryZone.update({
              where: { id: existing.id },
              data: fields,
            })
          : this.prisma.commerceDeliveryZone.create({
              data: {
                ...fields,
                businessId,
                storeId: store.id,
                kind: CommerceZoneKind.NEIGHBORHOOD,
                neighborhoodId: item.neighborhoodId,
                color: NEIGHBORHOOD_COLOR,
                priority: 0,
              },
            }),
      );
    }
    const removed = [...current.values()].filter(
      (z) => !seen.has(z.neighborhoodId!),
    );
    if (removed.length > 0) {
      ops.push(
        this.prisma.commerceDeliveryZone.updateMany({
          where: { id: { in: removed.map((z) => z.id) } },
          data: { archivedAt: now, active: false },
        }),
      );
    }
    if (dto.items.length > 0) {
      ops.push(
        this.prisma.commerceDeliveryZone.updateMany({
          where: {
            storeId: store.id,
            archivedAt: null,
            kind: { in: [CommerceZoneKind.RADIUS, CommerceZoneKind.POLYGON] },
          },
          data: { archivedAt: now, active: false },
        }),
      );
    }
    if (store.deliveryCityId !== city.id) {
      ops.push(
        this.prisma.commerceStore.update({
          where: { id: store.id },
          data: { deliveryCityId: city.id },
        }),
      );
    }
    await this.prisma.$transaction(ops);

    const after = await this.zonesOf(store.id);
    return {
      selection: after
        .filter((z) => z.kind === CommerceZoneKind.NEIGHBORHOOD)
        .map(selectionView),
      legacyZones: after
        .filter((z) => z.kind !== CommerceZoneKind.NEIGHBORHOOD && z.active)
        .map(zoneView),
    };
  }

  /**
   * Vista previa de la conversión de zonas viejas (radio/polígono) a barrios.
   * Para cada barrio que alguna zona toca, qué porcentaje del barrio cubría
   * y con qué tarifa. Se recomiendan solo los cubiertos en su mayoría
   * (≥ 50 %): un barrio apenas rozado no se habilita solo. No guarda nada; el
   * dueño confirma cuáles.
   */
  async legacySuggestion(businessId: string) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
    });
    const none = { cityId: null, items: [] as LegacyConversionItem[] };
    if (!store) return none;
    const point =
      store.latitude !== null && store.longitude !== null
        ? { lat: store.latitude, lng: store.longitude }
        : null;
    const cityId =
      store.deliveryCityId ??
      (point ? cityContaining(point)?.id : null) ??
      null;
    if (!cityId) return none;
    const legacy = (await this.zonesOf(store.id))
      .filter(
        (z) =>
          z.kind !== CommerceZoneKind.NEIGHBORHOOD && z.active && z.geometry,
      )
      .map((z) => ({ ...z, ring: ringOf(z) }));
    if (legacy.length === 0) return { cityId, items: [] };
    return { cityId, items: legacyCoverage(cityId, legacy) };
  }

  async updateZone(businessId: string, zoneId: string, dto: UpdateZoneDto) {
    const store = await this.requireEditable(businessId);
    const zone = await this.requireZone(businessId, zoneId);
    const data: Prisma.CommerceDeliveryZoneUncheckedUpdateInput = {};

    if (
      dto.centerLat !== undefined ||
      dto.centerLng !== undefined ||
      dto.radiusMeters !== undefined ||
      dto.geometry !== undefined
    ) {
      throw new ConflictException(
        'La forma de las zonas ya no se edita: elegí barrios en el mapa.',
      );
    }
    if (dto.name !== undefined) {
      const others = (await this.zonesOf(store.id)).filter(
        (z) => z.id !== zone.id,
      );
      assertUniqueName(others, dto.name);
      data.name = dto.name.trim();
    }
    checkEta(
      dto.etaMinMinutes !== undefined ? dto.etaMinMinutes : zone.etaMinMinutes,
      dto.etaMaxMinutes !== undefined ? dto.etaMaxMinutes : zone.etaMaxMinutes,
    );
    if (dto.color !== undefined) data.color = dto.color;
    if (dto.fee !== undefined) data.fee = dto.fee;
    if (dto.minOrderAmount !== undefined)
      data.minOrderAmount = dto.minOrderAmount;
    if (dto.etaMinMinutes !== undefined) data.etaMinMinutes = dto.etaMinMinutes;
    if (dto.etaMaxMinutes !== undefined) data.etaMaxMinutes = dto.etaMaxMinutes;
    if (dto.freeShippingFrom !== undefined)
      data.freeShippingFrom = dto.freeShippingFrom;
    if (dto.active !== undefined) {
      if (dto.active === false) await this.guardLastActiveZone(store, zone.id);
      data.active = dto.active;
    }

    await this.prisma.commerceDeliveryZone.update({
      where: { id: zone.id },
      data,
    });
    return this.listZones(businessId);
  }

  /** "Eliminar" archiva: la zona deja de existir para el dueño, el dato queda. */
  async archiveZone(businessId: string, zoneId: string) {
    const store = await this.requireEditable(businessId);
    const zone = await this.requireZone(businessId, zoneId);
    if (zone.active) await this.guardLastActiveZone(store, zone.id);
    await this.prisma.commerceDeliveryZone.update({
      where: { id: zone.id },
      data: { archivedAt: new Date(), active: false },
    });
    return this.listZones(businessId);
  }

  /** Orden = precedencia ante superposición: la de arriba gana. */
  async reorderZones(businessId: string, zoneIds: string[]) {
    const store = await this.requireEditable(businessId);
    const zones = await this.zonesOf(store.id);
    const ids = new Set(zones.map((z) => z.id));
    if (
      zoneIds.length !== zones.length ||
      !zoneIds.every((id) => ids.has(id)) ||
      new Set(zoneIds).size !== zoneIds.length
    ) {
      throw new BadRequestException(
        'El orden tiene que incluir todas las zonas, una vez cada una.',
      );
    }
    await this.prisma.$transaction(
      zoneIds.map((id, index) =>
        this.prisma.commerceDeliveryZone.update({
          where: { id },
          data: { priority: index },
        }),
      ),
    );
    return this.listZones(businessId);
  }

  /**
   * ¿Llega el delivery a esta ubicación, con qué tarifa y condiciones? Es lo
   * que va a usar el checkout: 1) en qué barrio cae (límites completos),
   * 2) si el comercio reparte ahí, 3) tarifa, mínimo y envío gratis.
   */
  async checkCoverage(
    businessId: string,
    point: { lat: number; lng: number },
    orderAmount?: number,
  ) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
    });
    const none = { neighborhood: null, zone: null, quote: null };
    if (!store || !store.deliveryEnabled) {
      return { covered: false, reason: 'DELIVERY_DISABLED' as const, ...none };
    }
    const zones = await this.zonesOf(store.id);
    const match = zoneAtPoint(zones, point);
    if (!match.zone) {
      return {
        covered: false,
        reason: match.reason!,
        ...none,
        neighborhood: match.neighborhood,
      };
    }
    const view = zoneView(match.zone);
    return {
      covered: true,
      reason: null,
      neighborhood: match.neighborhood,
      zone: view,
      quote: deliveryQuote(view, orderAmount),
    };
  }

  /**
   * Agrega a cada resultado de búsqueda el barrio OFICIAL donde cae el punto
   * y si coincide con el que informa el proveedor. Un desacuerdo no se
   * corrige solo: se le pide al dueño que confirme el pin.
   */
  annotateGeocodeResults<
    T extends { lat: number; lng: number; suburb: string | null },
  >(results: T[]) {
    return results.map((r) => {
      const city = cityContaining({ lat: r.lat, lng: r.lng });
      const nb = city
        ? neighborhoodAt(city.id, { lat: r.lat, lng: r.lng })
        : null;
      return {
        ...r,
        cityId: city?.id ?? null,
        neighborhood: nb ? { id: nb.id, name: nb.name } : null,
        neighborhoodConsistent: neighborhoodConsistent(r.suburb, nb?.name),
      };
    });
  }

  /**
   * Cobertura a partir del texto de una dirección: el flujo del checkout.
   * Solo decide con un resultado EXACTO y coherente con el barrio oficial;
   * si es aproximado, una esquina o hay desacuerdo de barrio, devuelve el
   * candidato para que la persona confirme el punto (nunca adivina).
   */
  async resolveAddressCoverage(
    businessId: string,
    search: {
      results: (GeocodeResultLike & { precision: 'EXACT' | 'APPROXIMATE' })[];
      unavailable?: boolean;
      limitReached?: boolean;
      intersectionUnresolved?: boolean;
    },
    orderAmount?: number,
  ) {
    if (search.results.length === 0) {
      return {
        status: search.intersectionUnresolved
          ? ('INTERSECTION_UNRESOLVED' as const)
          : search.unavailable
            ? ('GEOCODER_UNAVAILABLE' as const)
            : ('NOT_FOUND' as const),
        candidate: null,
        coverage: null,
      };
    }
    const [candidate] = this.annotateGeocodeResults([search.results[0]]);
    if (candidate.precision !== 'EXACT' || !candidate.neighborhoodConsistent) {
      return {
        status: 'NEEDS_CONFIRMATION' as const,
        candidate,
        coverage: null,
      };
    }
    const coverage = await this.checkCoverage(
      businessId,
      { lat: candidate.lat, lng: candidate.lng },
      orderAmount,
    );
    return { status: 'RESOLVED' as const, candidate, coverage };
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  private async requireEditable(businessId: string): Promise<CommerceStore> {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
    });
    if (!store || store.status === CommerceStatus.DISABLED) {
      throw new ConflictException(
        'Activá Flikker Commerce para configurar tu tienda.',
      );
    }
    return store;
  }

  private async requireZone(
    businessId: string,
    zoneId: string,
  ): Promise<ZoneRow> {
    const zone = await this.prisma.commerceDeliveryZone.findFirst({
      where: { id: zoneId, businessId, archivedAt: null },
    });
    if (!zone) throw new NotFoundException('Zona no encontrada');
    return zone;
  }

  private zonesOf(storeId: string) {
    return this.prisma.commerceDeliveryZone
      .findMany({ where: { storeId, archivedAt: null } })
      .then((zones) => zones.sort(compareZonePrecedence));
  }

  private activeZoneCount(storeId: string) {
    return this.prisma.commerceDeliveryZone.count({
      where: { storeId, archivedAt: null, active: true },
    });
  }

  /**
   * Una tienda ya configurada no puede quedar con delivery y sin ninguna
   * zona activa: se apaga el delivery primero, o se deja otra zona.
   */
  private async guardLastActiveZone(store: CommerceStore, zoneId: string) {
    if (!EDITABLE_AFTER_SETUP.includes(store.status) || !store.deliveryEnabled)
      return;
    const others = await this.prisma.commerceDeliveryZone.count({
      where: {
        storeId: store.id,
        archivedAt: null,
        active: true,
        NOT: { id: zoneId },
      },
    });
    if (others === 0) {
      throw new BadRequestException(
        'Tu tienda tiene delivery y esta es la única zona activa. Creá otra o desactivá el delivery primero.',
      );
    }
  }

  /**
   * Guarda y, si la tienda ya estaba configurada, verifica que siga
   * completa: editar un dato nunca la deja a medias.
   */
  private async saveStore(
    store: CommerceStore,
    data: Prisma.CommerceStoreUncheckedUpdateInput,
  ) {
    if (EDITABLE_AFTER_SETUP.includes(store.status)) {
      const merged = { ...store, ...stripPrismaNulls(data) } as CommerceStore;
      const problems = stepProblems(
        COMMERCE_SETUP_STEPS,
        merged,
        await this.activeZoneCount(store.id),
      );
      if (problems.length > 0) {
        throw new BadRequestException(
          `Tu tienda ya está configurada y quedaría incompleta: ${problems.join(' ')}`,
        );
      }
    }
    try {
      await this.prisma.commerceStore.update({ where: { id: store.id }, data });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Ese nombre ya lo usa otro comercio.');
      }
      throw error;
    }
    return { saved: true };
  }
}

function stripPrismaNulls(data: Prisma.CommerceStoreUncheckedUpdateInput) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    out[key] = value === Prisma.DbNull ? null : value;
  }
  return out;
}

function assertUniqueName(zones: { name: string }[], name: string) {
  const wanted = name.trim().toLocaleLowerCase('es');
  if (zones.some((z) => z.name.trim().toLocaleLowerCase('es') === wanted)) {
    throw new BadRequestException('Ya tenés una zona con ese nombre.');
  }
}

function checkEta(min: number | null, max: number | null) {
  if (min !== null && max !== null && min > max) {
    throw new BadRequestException(
      'El tiempo mínimo de entrega no puede ser mayor que el máximo.',
    );
  }
}

export function ringOf(zone: Pick<ZoneRow, 'geometry'>): Position[] {
  return (
    (zone.geometry as unknown as GeoJsonPolygon | null)?.coordinates[0] ?? []
  );
}

const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));

export type CoverageMiss =
  | 'OUTSIDE_CITY'
  | 'NEIGHBORHOOD_NOT_COVERED'
  | 'OUTSIDE_ZONES';

/**
 * Zona que cubre un punto, con el barrio OFICIAL donde cae (límites
 * completos del catálogo). Es geometría pura: la usan el panel, la
 * cotización del checkout (C3.2) y la creación del pedido (C3.3).
 * `zones`: sin archivar y ordenadas por precedencia.
 */
export function zoneAtPoint(
  zones: ZoneRow[],
  point: { lat: number; lng: number },
): {
  zone: ZoneRow | null;
  neighborhood: { id: string; name: string } | null;
  reason: CoverageMiss | null;
} {
  const byNeighborhood = zones.filter(
    (z) => z.kind === CommerceZoneKind.NEIGHBORHOOD,
  );
  if (byNeighborhood.length > 0) {
    const nb = neighborhoodAt(byNeighborhood[0].cityId!, point);
    if (!nb) return { zone: null, neighborhood: null, reason: 'OUTSIDE_CITY' };
    const neighborhood = { id: nb.id, name: nb.name };
    const zone = byNeighborhood.find(
      (z) => z.neighborhoodId === nb.id && z.active,
    );
    return zone
      ? { zone, neighborhood, reason: null }
      : { zone: null, neighborhood, reason: 'NEIGHBORHOOD_NOT_COVERED' };
  }
  // Compatibilidad: zonas del editor anterior, hasta que pase a barrios.
  const match = resolveZone(
    point,
    zones
      .filter((z) => z.geometry !== null)
      .map((z) => ({ ...z, ring: ringOf(z) })),
  );
  return match
    ? { zone: match, neighborhood: null, reason: null }
    : { zone: null, neighborhood: null, reason: 'OUTSIDE_ZONES' };
}

export function zoneView(zone: ZoneRow) {
  return {
    id: zone.id,
    name: zone.name,
    kind: zone.kind,
    centerLat: zone.centerLat,
    centerLng: zone.centerLng,
    radiusMeters: zone.radiusMeters,
    geometry: zone.geometry,
    color: zone.color,
    fee: Number(zone.fee),
    minOrderAmount: num(zone.minOrderAmount),
    etaMinMinutes: zone.etaMinMinutes,
    etaMaxMinutes: zone.etaMaxMinutes,
    freeShippingFrom: num(zone.freeShippingFrom),
    active: zone.active,
    priority: zone.priority,
    cityId: zone.cityId,
    neighborhoodId: zone.neighborhoodId,
  };
}

function selectionView(zone: ZoneRow) {
  return {
    neighborhoodId: zone.neighborhoodId!,
    name: zone.name,
    fee: Number(zone.fee),
    minOrderAmount: num(zone.minOrderAmount),
    etaMinMinutes: zone.etaMinMinutes,
    etaMaxMinutes: zone.etaMaxMinutes,
    freeShippingFrom: num(zone.freeShippingFrom),
  };
}

/**
 * Lo que paga el cliente por el envío y si llega al mínimo. Con envío gratis
 * desde un monto, un pedido que lo alcanza no paga envío. Sin monto, la
 * tarifa de la zona.
 */
export function deliveryQuote(
  zone: {
    fee: number;
    minOrderAmount: number | null;
    freeShippingFrom: number | null;
  },
  orderAmount?: number,
) {
  if (orderAmount === undefined) {
    return { fee: zone.fee, meetsMinimum: null, freeShippingApplied: false };
  }
  const free =
    zone.freeShippingFrom !== null && orderAmount >= zone.freeShippingFrom;
  return {
    fee: free ? 0 : zone.fee,
    meetsMinimum:
      zone.minOrderAmount === null || orderAmount >= zone.minOrderAmount,
    freeShippingApplied: free,
  };
}

/**
 * Pares de zonas activas que se superponen y cuál gana en la parte común.
 * No es un error: es una decisión del dueño que la pantalla le explica.
 */
export function overlapsOf(zones: ZoneRow[]) {
  const active = zones
    .filter((z) => z.active && z.geometry !== null)
    .sort(compareZonePrecedence);
  const pairs: { zoneId: string; otherZoneId: string; winnerId: string }[] = [];
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      if (ringsOverlap(ringOf(active[i]), ringOf(active[j]))) {
        pairs.push({
          zoneId: active[i].id,
          otherZoneId: active[j].id,
          winnerId: active[i].id,
        });
      }
    }
  }
  return pairs;
}
