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
  circlePolygon,
  compareZonePrecedence,
  type GeoJsonPolygon,
  MAX_RADIUS_M,
  MIN_RADIUS_M,
  POLYGON_PROBLEM_MESSAGES,
  type Position,
  resolveZone,
  ringsOverlap,
  validatePolygon,
  distanceMeters,
  MAX_DISTANCE_FROM_STORE_M,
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
  CreateZoneDto,
  UpdateDeliveryModesDto,
  UpdateOperationDto,
  UpdatePaymentIntentDto,
  UpdateStoreIdentityDto,
  UpdateZoneDto,
} from './dto/commerce-setup.dto';
import { COMMERCE_SETUP_STEPS } from './commerce-status';

const ZONE_PALETTE = [
  '#5C6BC0',
  '#26A69A',
  '#FFA726',
  '#EC407A',
  '#7E57C2',
  '#42A5F5',
  '#9CCC65',
  '#8D6E63',
];

const EDITABLE_AFTER_SETUP: CommerceStatus[] = [
  CommerceStatus.CONFIGURED_UNPUBLISHED,
  CommerceStatus.ACTIVE,
  CommerceStatus.PAUSED,
];

type ZoneRow = CommerceDeliveryZone;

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
    if (dto.currency !== undefined) data.currency = dto.currency;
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

  async createZone(businessId: string, dto: CreateZoneDto) {
    const store = await this.requireEditable(businessId);
    const shape = this.zoneShape(store, {
      kind: dto.kind,
      centerLat: dto.centerLat,
      centerLng: dto.centerLng,
      radiusMeters: dto.radiusMeters,
      geometry: dto.geometry,
    });
    checkEta(dto.etaMinMinutes ?? null, dto.etaMaxMinutes ?? null);
    const existing = await this.zonesOf(store.id);
    if (existing.length >= 50) {
      throw new BadRequestException('Podés tener hasta 50 zonas.');
    }
    assertUniqueName(existing, dto.name);

    const priority =
      existing.reduce((max, z) => Math.max(max, z.priority), -1) + 1;
    await this.prisma.commerceDeliveryZone.create({
      data: {
        businessId,
        storeId: store.id,
        name: dto.name.trim(),
        kind: dto.kind,
        ...shape,
        color: dto.color ?? ZONE_PALETTE[existing.length % ZONE_PALETTE.length],
        fee: dto.fee,
        minOrderAmount: dto.minOrderAmount ?? null,
        etaMinMinutes: dto.etaMinMinutes ?? null,
        etaMaxMinutes: dto.etaMaxMinutes ?? null,
        freeShippingFrom: dto.freeShippingFrom ?? null,
        active: dto.active ?? true,
        priority,
      },
    });
    return this.listZones(businessId);
  }

  async updateZone(businessId: string, zoneId: string, dto: UpdateZoneDto) {
    const store = await this.requireEditable(businessId);
    const zone = await this.requireZone(businessId, zoneId);
    const data: Prisma.CommerceDeliveryZoneUncheckedUpdateInput = {};

    const shapeTouched =
      dto.centerLat !== undefined ||
      dto.centerLng !== undefined ||
      dto.radiusMeters !== undefined ||
      dto.geometry !== undefined;
    if (shapeTouched) {
      Object.assign(
        data,
        this.zoneShape(store, {
          kind: zone.kind,
          centerLat: dto.centerLat ?? zone.centerLat ?? undefined,
          centerLng: dto.centerLng ?? zone.centerLng ?? undefined,
          radiusMeters: dto.radiusMeters ?? zone.radiusMeters ?? undefined,
          geometry: dto.geometry ?? (zone.geometry as Record<string, unknown>),
        }),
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
   * ¿Esta ubicación tiene reparto, y con qué tarifa? La función que va a
   * usar el checkout (C2+); acá sirve para que el dueño pruebe sus zonas.
   */
  async checkCoverage(businessId: string, point: { lat: number; lng: number }) {
    const store = await this.prisma.commerceStore.findUnique({
      where: { businessId },
    });
    if (!store || !store.deliveryEnabled) {
      return {
        covered: false,
        reason: 'DELIVERY_DISABLED' as const,
        zone: null,
      };
    }
    const zones = await this.zonesOf(store.id);
    const match = resolveZone(
      point,
      zones.map((z) => ({ ...z, ring: ringOf(z) })),
    );
    if (!match)
      return { covered: false, reason: 'OUTSIDE_ZONES' as const, zone: null };
    return { covered: true, reason: null, zone: zoneView(match) };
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

  private zoneShape(
    store: CommerceStore,
    input: {
      kind: CommerceZoneKind | 'RADIUS' | 'POLYGON';
      centerLat?: number;
      centerLng?: number;
      radiusMeters?: number;
      geometry?: Record<string, unknown>;
    },
  ) {
    const storePoint =
      store.latitude !== null && store.longitude !== null
        ? { lat: store.latitude, lng: store.longitude }
        : null;
    if (input.kind === CommerceZoneKind.RADIUS) {
      const center =
        input.centerLat !== undefined && input.centerLng !== undefined
          ? { lat: input.centerLat, lng: input.centerLng }
          : storePoint;
      if (!center) {
        throw new BadRequestException(
          'Ubicá tu local en el mapa antes de crear zonas.',
        );
      }
      const radius = input.radiusMeters;
      if (
        radius === undefined ||
        !Number.isInteger(radius) ||
        radius < MIN_RADIUS_M ||
        radius > MAX_RADIUS_M
      ) {
        throw new BadRequestException(
          `El radio tiene que estar entre ${MIN_RADIUS_M / 1000} y ${MAX_RADIUS_M / 1000} km.`,
        );
      }
      if (
        storePoint &&
        distanceMeters(storePoint, center) > MAX_DISTANCE_FROM_STORE_M
      ) {
        throw new BadRequestException(
          POLYGON_PROBLEM_MESSAGES.TOO_FAR_FROM_STORE,
        );
      }
      // La geometría de un radio la calcula el backend, nunca el cliente.
      const polygon = circlePolygon(center, radius);
      return {
        centerLat: center.lat,
        centerLng: center.lng,
        radiusMeters: radius,
        geometry: polygon as unknown as Prisma.InputJsonValue,
      };
    }
    const checked = validatePolygon(input.geometry, storePoint);
    if (!checked.ok)
      throw new BadRequestException(POLYGON_PROBLEM_MESSAGES[checked.problem]);
    return {
      centerLat: null,
      centerLng: null,
      radiusMeters: null,
      geometry: checked.polygon as unknown as Prisma.InputJsonValue,
    };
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
  return (zone.geometry as unknown as GeoJsonPolygon).coordinates[0];
}

const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));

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
  };
}

/**
 * Pares de zonas activas que se superponen y cuál gana en la parte común.
 * No es un error: es una decisión del dueño que la pantalla le explica.
 */
export function overlapsOf(zones: ZoneRow[]) {
  const active = zones.filter((z) => z.active).sort(compareZonePrecedence);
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
