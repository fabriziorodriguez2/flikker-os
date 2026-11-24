import { Prisma } from '@prisma/client';
import {
  validateClosedDates,
  validateWeeklyHours,
  WEEKDAYS,
  type TimeInterval,
  type Weekday,
  type WeeklyHours,
} from '../setup-rules';

/**
 * C3.2 — Reglas puras del checkout. Sin base de datos ni red: la usan la
 * cotización del checkout (C3.2) y la van a volver a usar, dentro de una
 * transacción, la creación del pedido (C3.3). El backend es la única
 * autoridad: la pantalla solo avisa antes.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);

export type FulfillmentMode = 'PICKUP' | 'DELIVERY';
export const FULFILLMENT_MODES: readonly FulfillmentMode[] = [
  'PICKUP',
  'DELIVERY',
];

/** En qué paso del checkout se corrige cada problema. */
export type CheckoutStep =
  | 'cart'
  | 'buyer'
  | 'fulfillment'
  | 'address'
  | 'payment'
  | 'summary';

export interface CheckoutNotice {
  code: string;
  message: string;
  step: CheckoutStep;
}

// ── Medios de pago por modalidad (D1) ─────────────────────────────────────

export const PAYMENT_METHOD_CODES = [
  'CASH_ON_PICKUP',
  'CASH_ON_DELIVERY',
  'MERCADO_PAGO',
] as const;
export type PaymentMethodCode = (typeof PAYMENT_METHOD_CODES)[number];

/** Qué medio tiene sentido en cada modalidad: el efectivo es de una sola. */
export const METHODS_BY_MODE: Record<
  FulfillmentMode,
  readonly PaymentMethodCode[]
> = {
  PICKUP: ['CASH_ON_PICKUP', 'MERCADO_PAGO'],
  DELIVERY: ['CASH_ON_DELIVERY', 'MERCADO_PAGO'],
};

export interface PaymentMethodsConfig {
  pickup: PaymentMethodCode[];
  delivery: PaymentMethodCode[];
}

/**
 * Mercado Pago se conecta en C4. Hasta entonces se puede dejar elegido
 * (queda anotado), pero el checkout nunca lo presenta como operativo.
 */
export const MERCADO_PAGO_CONNECTED = false;

const isCode = (v: unknown): v is PaymentMethodCode =>
  (PAYMENT_METHOD_CODES as readonly unknown[]).includes(v);

/** Validación estricta de lo que guarda el dueño. */
export function validatePaymentMethods(
  input: unknown,
): { ok: true; value: PaymentMethodsConfig } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Los medios de pago no son válidos.' };
  }
  const raw = input as Record<string, unknown>;
  const extra = Object.keys(raw).filter(
    (k) => k !== 'pickup' && k !== 'delivery',
  );
  if (extra.length > 0) {
    return { ok: false, message: 'Los medios de pago no son válidos.' };
  }
  const value: PaymentMethodsConfig = { pickup: [], delivery: [] };
  for (const [key, mode] of [
    ['pickup', 'PICKUP'],
    ['delivery', 'DELIVERY'],
  ] as const) {
    const list = raw[key] ?? [];
    if (!Array.isArray(list) || list.length > PAYMENT_METHOD_CODES.length) {
      return { ok: false, message: 'Los medios de pago no son válidos.' };
    }
    for (const code of list as unknown[]) {
      if (!isCode(code)) {
        return { ok: false, message: 'Hay un medio de pago desconocido.' };
      }
      if (!METHODS_BY_MODE[mode].includes(code)) {
        return {
          ok: false,
          message:
            code === 'CASH_ON_PICKUP'
              ? 'El efectivo al retirar solo se puede ofrecer para retiro.'
              : 'El efectivo al recibir solo se puede ofrecer para delivery.',
        };
      }
      if (!value[key].includes(code)) value[key].push(code);
    }
  }
  return { ok: true, value };
}

/** Lectura tolerante de lo guardado: descarta lo que no corresponde. */
export function readPaymentMethods(raw: unknown): PaymentMethodsConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const pick = (list: unknown, mode: FulfillmentMode) =>
    Array.isArray(list)
      ? [...new Set(list.filter(isCode))].filter((c) =>
          METHODS_BY_MODE[mode].includes(c),
        )
      : [];
  return {
    pickup: pick(r.pickup, 'PICKUP'),
    delivery: pick(r.delivery, 'DELIVERY'),
  };
}

export interface PaymentOption {
  code: PaymentMethodCode;
  label: string;
  description: string;
  /** False = se muestra, pero no se puede elegir (p. ej. Mercado Pago antes de C4). */
  selectable: boolean;
  unavailableReason: string | null;
}

const METHOD_COPY: Record<
  PaymentMethodCode,
  { label: string; description: string }
> = {
  CASH_ON_PICKUP: {
    label: 'Efectivo al retirar',
    description: 'Pagás en el local cuando retirás tu pedido.',
  },
  CASH_ON_DELIVERY: {
    label: 'Efectivo al recibir',
    description: 'Pagás cuando llega tu pedido. Si podés, tené el monto justo.',
  },
  MERCADO_PAGO: {
    label: 'Mercado Pago',
    description: 'Tarjetas, débito y saldo en cuenta.',
  },
};

/** Los medios que ve el comprador para una modalidad, en orden fijo. */
export function paymentOptions(
  config: PaymentMethodsConfig | null,
  mode: FulfillmentMode,
  mercadoPagoConnected = MERCADO_PAGO_CONNECTED,
): PaymentOption[] {
  if (!config) return [];
  const chosen = mode === 'PICKUP' ? config.pickup : config.delivery;
  return METHODS_BY_MODE[mode]
    .filter((code) => chosen.includes(code))
    .map((code) => {
      const pending = code === 'MERCADO_PAGO' && !mercadoPagoConnected;
      return {
        code,
        ...METHOD_COPY[code],
        description: pending
          ? 'Próximamente en esta tienda.'
          : METHOD_COPY[code].description,
        selectable: !pending,
        unavailableReason: pending
          ? 'El pago con Mercado Pago todavía no está disponible.'
          : null,
      };
    });
}

export const paymentMethodLabel = (code: PaymentMethodCode) =>
  METHOD_COPY[code].label;

// ── Horarios, pausas y capacidad ──────────────────────────────────────────

export function parseHours(value: unknown): WeeklyHours | null {
  if (value === null || value === undefined) return null;
  const parsed = validateWeeklyHours(value);
  if (!parsed.ok) return null;
  return Object.keys(parsed.value).length ? parsed.value : null;
}

export function parseClosedDates(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  const parsed = validateClosedDates(value);
  return parsed.ok ? parsed.value : [];
}

interface LocalNow {
  date: string;
  weekday: Weekday;
  minutes: number;
}

export function localNow(now: Date, timeZone: string): LocalNow {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday.toLowerCase().slice(0, 3) as Weekday,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

const toMinutes = (hhmm: string) =>
  hhmm === '24:00'
    ? 1440
    : Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** "YYYY-MM-DD" + n días (calendario puro, sin zona horaria). */
function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function weekdayOf(date: string): Weekday {
  const [y, m, d] = date.split('-').map(Number);
  // getUTCDay: 0 = domingo.
  return WEEKDAYS[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7];
}

/**
 * ¿Abierto en este momento? Respeta intervalos que cruzan la medianoche y
 * los días cerrados (un día cerrado también corta lo que venía de la noche
 * anterior). Null = sin horario cargado: nunca se inventa "abierto".
 */
export function isOpenAt(
  hours: WeeklyHours | null,
  closedDates: string[],
  local: LocalNow,
): boolean | null {
  if (!hours) return null;
  if (!closedDates.includes(local.date)) {
    for (const i of hours[local.weekday] ?? []) {
      const open = toMinutes(i.open);
      const close = toMinutes(i.close);
      if (close > open) {
        if (local.minutes >= open && local.minutes < close) return true;
      } else if (local.minutes >= open) {
        return true;
      }
    }
  }
  const yesterday = addDays(local.date, -1);
  if (closedDates.includes(yesterday)) return false;
  for (const i of hours[weekdayOf(yesterday)] ?? []) {
    const open = toMinutes(i.open);
    const close = toMinutes(i.close);
    if (close <= open && local.minutes < close) return true;
  }
  return false;
}

const DAY_NAMES: Record<Weekday, string> = {
  mon: 'el lunes',
  tue: 'el martes',
  wed: 'el miércoles',
  thu: 'el jueves',
  fri: 'el viernes',
  sat: 'el sábado',
  sun: 'el domingo',
};

/**
 * Próxima apertura dentro de la semana, en palabras: "hoy a las 19:00",
 * "mañana a las 11:00", "el viernes a las 11:00". Null si no abre en 8 días.
 */
export function nextOpening(
  hours: WeeklyHours | null,
  closedDates: string[],
  local: LocalNow,
): string | null {
  if (!hours) return null;
  for (let offset = 0; offset <= 7; offset++) {
    const date = addDays(local.date, offset);
    if (closedDates.includes(date)) continue;
    const day = weekdayOf(date);
    const opens = (hours[day] ?? [])
      .map((i) => i.open)
      .filter((open) => offset > 0 || toMinutes(open) > local.minutes)
      .sort();
    if (opens.length === 0) continue;
    const when =
      offset === 0 ? 'hoy' : offset === 1 ? 'mañana' : DAY_NAMES[day];
    return `${when} a las ${opens[0]}`;
  }
  return null;
}

export function intervalsOn(
  hours: WeeklyHours | null,
  closedDates: string[],
  local: LocalNow,
): TimeInterval[] {
  if (!hours || closedDates.includes(local.date)) return [];
  return hours[local.weekday] ?? [];
}

export interface StoreOperationInput {
  /** Estado del módulo (ACTIVE, PAUSED, CONFIGURED_UNPUBLISHED…). */
  status: string;
  ordersPausedAt: Date | null;
  ordersPausedUntil: Date | null;
  ordersPausedReason: string | null;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  orderHours: unknown;
  pickupHours: unknown;
  deliveryHours: unknown;
  closedDates: unknown;
  timezone: string | null;
  maxConcurrentOrders: number | null;
}

export interface ModeOperation {
  mode: FulfillmentMode;
  enabled: boolean;
  /** Null = sin horario cargado para esa modalidad ni general. */
  open: boolean | null;
  opensAt: string | null;
  hoursToday: TimeInterval[];
  /** Habilitada y abierta ahora (lo único que permite seguir). */
  available: boolean;
  /** Por qué no se puede usar ahora, en palabras para el comprador. */
  reason: string | null;
}

export interface StoreOperation {
  /** Recibe pedidos en este momento (independiente de la modalidad). */
  accepting: boolean;
  blockers: CheckoutNotice[];
  modes: Record<FulfillmentMode, ModeOperation>;
  pausedUntil: Date | null;
}

/** ¿La pausa manual sigue vigente? */
export function ordersPaused(
  store: Pick<StoreOperationInput, 'ordersPausedAt' | 'ordersPausedUntil'>,
  now: Date,
): boolean {
  if (!store.ordersPausedAt || store.ordersPausedAt > now) return false;
  return !store.ordersPausedUntil || store.ordersPausedUntil > now;
}

/**
 * C3.2 no crea pedidos: la cantidad de pedidos activos siempre es 0. C3.3
 * pasa el conteo real (dentro de la transacción) y esta regla no cambia.
 */
export function capacityAvailable(
  maxConcurrentOrders: number | null,
  activeOrders: number,
): boolean {
  return maxConcurrentOrders === null || activeOrders < maxConcurrentOrders;
}

function timeLabel(at: Date, timeZone: string) {
  try {
    return new Intl.DateTimeFormat('es-UY', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(at);
  } catch {
    return at.toISOString().slice(11, 16);
  }
}

/**
 * Qué se puede pedir ahora y cómo. Todo en la hora local de la tienda. Un
 * horario por modalidad vacío usa el horario general de pedidos.
 */
export function storeOperation(
  store: StoreOperationInput,
  now: Date,
  activeOrders = 0,
): StoreOperation {
  const timeZone = store.timezone ?? 'America/Montevideo';
  let local: LocalNow;
  try {
    local = localNow(now, timeZone);
  } catch {
    local = localNow(now, 'America/Montevideo');
  }
  const closedDates = parseClosedDates(store.closedDates);
  const orderHours = parseHours(store.orderHours);
  const blockers: CheckoutNotice[] = [];

  if (store.status === 'PAUSED') {
    blockers.push({
      code: 'STORE_PAUSED',
      message: 'La tienda está pausada: por ahora no recibe pedidos.',
      step: 'summary',
    });
  }
  const paused = ordersPaused(store, now);
  if (paused) {
    const until = store.ordersPausedUntil
      ? ` hasta las ${timeLabel(store.ordersPausedUntil, timeZone)}`
      : '';
    blockers.push({
      code: 'ORDERS_PAUSED',
      message: `El comercio pausó la recepción de pedidos${until}.${
        store.ordersPausedReason ? ` ${store.ordersPausedReason}` : ''
      }`,
      step: 'summary',
    });
  }
  const openForOrders = isOpenAt(orderHours, closedDates, local);
  if (openForOrders === null) {
    blockers.push({
      code: 'NO_ORDER_HOURS',
      message: 'El comercio todavía no cargó su horario de pedidos.',
      step: 'summary',
    });
  } else if (!openForOrders) {
    const opens = nextOpening(orderHours, closedDates, local);
    blockers.push({
      code: closedDates.includes(local.date) ? 'CLOSED_TODAY' : 'STORE_CLOSED',
      message: `${
        closedDates.includes(local.date)
          ? 'Hoy el comercio está cerrado.'
          : 'El comercio no está recibiendo pedidos en este horario.'
      }${opens ? ` Vuelve a recibir ${opens}.` : ''}`,
      step: 'summary',
    });
  }
  if (!capacityAvailable(store.maxConcurrentOrders, activeOrders)) {
    blockers.push({
      code: 'CAPACITY_FULL',
      message:
        'El comercio está con muchos pedidos en este momento. Probá de nuevo en unos minutos.',
      step: 'summary',
    });
  }

  const mode = (
    m: FulfillmentMode,
    enabled: boolean,
    own: unknown,
  ): ModeOperation => {
    const hours = parseHours(own) ?? orderHours;
    const open = isOpenAt(hours, closedDates, local);
    const opensAt = open ? null : nextOpening(hours, closedDates, local);
    const what = m === 'PICKUP' ? 'El retiro' : 'El delivery';
    const reason = !enabled
      ? `${what} no está disponible en esta tienda.`
      : open === null
        ? `${what} todavía no tiene horario.`
        : !open
          ? `${what} no está disponible ahora.${opensAt ? ` Abre ${opensAt}.` : ''}`
          : null;
    return {
      mode: m,
      enabled,
      open,
      opensAt,
      hoursToday: intervalsOn(hours, closedDates, local),
      available: enabled && open === true,
      reason,
    };
  };

  return {
    accepting: blockers.length === 0,
    blockers,
    modes: {
      PICKUP: mode('PICKUP', store.pickupEnabled, store.pickupHours),
      DELIVERY: mode('DELIVERY', store.deliveryEnabled, store.deliveryHours),
    },
    pausedUntil: paused ? store.ordersPausedUntil : null,
  };
}

// ── Mínimo de compra, envío y envío gratis (Decimal exacto) ───────────────

export interface DeliveryZoneTerms {
  fee: Prisma.Decimal;
  minOrderAmount: Prisma.Decimal | null;
  freeShippingFrom: Prisma.Decimal | null;
}

export interface FulfillmentTerms {
  deliveryFee: Prisma.Decimal;
  freeShippingFrom: Prisma.Decimal | null;
  freeShippingApplied: boolean;
  /** Cuánto falta para el envío gratis (null si no hay o ya aplica). */
  missingForFreeShipping: Prisma.Decimal | null;
  /** El mínimo que rige (el mayor entre el de la tienda y el de la zona). */
  minimum: Prisma.Decimal | null;
  meetsMinimum: boolean;
  missingForMinimum: Prisma.Decimal | null;
}

/**
 * El mínimo se compara contra el subtotal de productos (sin envío). Con
 * envío gratis desde un monto, un subtotal que lo alcanza no paga envío.
 */
export function fulfillmentTerms(
  subtotal: Prisma.Decimal,
  storeMinimum: Prisma.Decimal | null,
  zone: DeliveryZoneTerms | null,
): FulfillmentTerms {
  const minima = [storeMinimum, zone?.minOrderAmount ?? null].filter(
    (m): m is Prisma.Decimal => m !== null && m.greaterThan(ZERO),
  );
  const minimum = minima.length
    ? minima.reduce((a, b) => (b.greaterThan(a) ? b : a))
    : null;
  const meetsMinimum = !minimum || subtotal.greaterThanOrEqualTo(minimum);
  const freeFrom = zone?.freeShippingFrom ?? null;
  const freeShippingApplied = Boolean(
    zone && freeFrom && subtotal.greaterThanOrEqualTo(freeFrom),
  );
  return {
    deliveryFee: zone ? (freeShippingApplied ? ZERO : zone.fee) : ZERO,
    freeShippingFrom: freeFrom,
    freeShippingApplied,
    missingForFreeShipping:
      freeFrom && !freeShippingApplied ? freeFrom.minus(subtotal) : null,
    minimum,
    meetsMinimum,
    missingForMinimum:
      minimum && !meetsMinimum ? minimum.minus(subtotal) : null,
  };
}

// ── Datos del comprador ───────────────────────────────────────────────────

export interface BuyerInput {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  /**
   * "Para mí" (SELF) o "Para otra persona" (OTHER). Obligatorio y explícito
   * (D1): sin elegir no hay comprador declarado y el pedido no se confirma.
   */
  orderedFor?: string | null;
  /** C5.4 — Con OTHER: el celular PROPIO de quien compra (opcional). */
  purchaserPhone?: string | null;
}

export interface BuyerFieldError {
  field: 'name' | 'phone' | 'email' | 'orderedFor' | 'purchaserPhone';
  message: string;
}

export interface ValidBuyer {
  name: string;
  phoneE164: string;
  email: string | null;
  orderedFor: 'SELF' | 'OTHER';
  /**
   * C5.4 — Celular que quien compra declaró como suyo: con SELF, el de
   * contacto; con OTHER, el opcional (o null). Es el único al que puede ir el
   * código para reclamar el pedido después.
   */
  purchaserPhoneE164: string | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Celular o teléfono para coordinar el pedido. Uruguay por defecto: 8
 * dígitos nacionales (09X XXX XXX, 2XXX XXXX, 4XXX XXXX). Otro país, con
 * "+" y entre 8 y 15 dígitos.
 */
export function normalizeBuyerPhone(raw: string): string | null {
  const value = raw.trim();
  if (!value || !/^[+\d\s().-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  let e164: string;
  if (value.startsWith('+')) {
    e164 = `+${digits}`;
  } else if (digits.startsWith('598')) {
    e164 = `+${digits}`;
  } else {
    e164 = `+598${digits.replace(/^0+/, '')}`;
  }
  if (e164.startsWith('+598')) {
    return /^\+598[249]\d{7}$/.test(e164) ? e164 : null;
  }
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

export function validateBuyer(
  input: BuyerInput,
): { ok: true; value: ValidBuyer } | { ok: false; errors: BuyerFieldError[] } {
  const errors: BuyerFieldError[] = [];
  const name = (input.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 2) {
    errors.push({ field: 'name', message: 'Escribí tu nombre.' });
  } else if (name.length > 80) {
    errors.push({ field: 'name', message: 'El nombre es demasiado largo.' });
  } else if (!/\p{L}/u.test(name)) {
    errors.push({ field: 'name', message: 'Escribí un nombre válido.' });
  }
  const phone = normalizeBuyerPhone(input.phone ?? '');
  if (!(input.phone ?? '').trim()) {
    errors.push({
      field: 'phone',
      message: 'Necesitamos un celular para coordinar tu pedido.',
    });
  } else if (!phone) {
    errors.push({
      field: 'phone',
      message: 'Revisá el número: por ejemplo, 099 123 456.',
    });
  }
  const email = (input.email ?? '').trim().toLowerCase();
  if (email && (email.length > 254 || !EMAIL.test(email))) {
    errors.push({ field: 'email', message: 'Revisá el email.' });
  }
  const orderedFor =
    input.orderedFor === 'SELF' || input.orderedFor === 'OTHER'
      ? input.orderedFor
      : null;
  if (!orderedFor) {
    errors.push({
      field: 'orderedFor',
      message: 'Elegí para quién es el pedido.',
    });
  }
  const ownPhone = (input.purchaserPhone ?? '').trim();
  let purchaserPhoneE164: string | null = null;
  if (orderedFor === 'SELF' && ownPhone) {
    // Restos de la otra modalidad: no se descartan en silencio.
    errors.push({
      field: 'purchaserPhone',
      message: 'Con «Para mí», tu celular es el de contacto.',
    });
  }
  if (orderedFor === 'OTHER' && ownPhone) {
    purchaserPhoneE164 = normalizeBuyerPhone(ownPhone);
    if (!purchaserPhoneE164) {
      errors.push({
        field: 'purchaserPhone',
        message: 'Revisá tu celular: por ejemplo, 099 123 456.',
      });
    }
  }
  if (errors.length || !orderedFor) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      phoneE164: phone!,
      email: email || null,
      orderedFor,
      purchaserPhoneE164: orderedFor === 'SELF' ? phone! : purchaserPhoneE164,
    },
  };
}

// ── Consentimiento promocional (separado del pedido) ──────────────────────

/** Versión del texto: se registra junto con la autorización en C3.3. */
export const CHECKOUT_CONSENT_VERSION = 'commerce-checkout-2026-11-v1';

export function consentTexts(storeName: string) {
  return {
    version: CHECKOUT_CONSENT_VERSION,
    orderNotice: `Usamos tu nombre y tu contacto solo para gestionar este pedido con ${storeName}.`,
    whatsapp: `Quiero recibir novedades y promociones de ${storeName} por WhatsApp.`,
    email: `Quiero recibir novedades y promociones de ${storeName} por email.`,
    note: 'Es opcional: no cambia nada de tu pedido y podés darte de baja cuando quieras.',
  };
}

// ── Derecho de arrepentimiento (Uruguay) ──────────────────────────────────

/**
 * Ley 20.531, art. 108 (sustituye el art. 16 de la Ley 17.250): 10 días
 * corridos y "Botón de arrepentimiento" visible desde el primer acceso,
 * vigente desde el 1.º de enero de 2027 (comunicado MEF/UDECO del
 * 12/11/2026). Antes de esa fecha rige el texto anterior: 5 días hábiles.
 */
export const WITHDRAWAL_REFORM_FROM = '2027-01-01';

export interface WithdrawalRight {
  regime: 'LEY_17250_ART16' | 'LEY_20531_ART108';
  days: number;
  dayKind: 'HABILES' | 'CORRIDOS';
  summary: string;
  details: string[];
  /** Excepciones legales: solo informan; el sistema nunca rechaza solo. */
  exceptions: string[];
  exceptionsNote: string;
  /** Aviso del cambio que viene (solo antes de la reforma). */
  upcoming: string | null;
  buttonRequired: boolean;
  sources: { label: string; url: string }[];
}

const WITHDRAWAL_SOURCES = [
  {
    label: 'Ley 20.531, artículo 108 (IMPO)',
    url: 'https://www.impo.com.uy/bases/leyes-originales/20531-2026/108',
  },
  {
    label: 'MEF – UDECO: nuevo botón de arrepentimiento (12/11/2026)',
    url: 'https://www.gub.uy/ministerio-economia-finanzas/comunicacion/noticias/udeco-informo-sobre-cambios-compras-web-nuevo-boton-arrepentimiento-10-dias',
  },
];

const WITHDRAWAL_EXCEPTIONS = [
  'Productos hechos a medida o personalizados.',
  'Bienes perecederos o que se deterioran rápido (por ejemplo, comida preparada).',
  'Productos de salud o higiene desprecintados después de la entrega.',
  'Grabaciones o software con el sello abierto.',
  'Diarios y revistas (salvo suscripciones).',
  'Servicios de gastronomía, alojamiento, transporte o esparcimiento para una fecha concreta.',
];

/** El derecho que rige para una compra hecha en `at` (fecha local de la tienda). */
export function withdrawalRight(
  at: Date,
  timeZone = 'America/Montevideo',
): WithdrawalRight {
  let date: string;
  try {
    date = localNow(at, timeZone).date;
  } catch {
    date = at.toISOString().slice(0, 10);
  }
  const common = [
    'Para arrepentirte, avisale al comercio por un medio que deje constancia. No tenés que explicar el motivo.',
    'El producto se devuelve sin uso y en el mismo estado en que lo recibiste. El comercio te devuelve todo lo que pagaste.',
  ];
  if (date >= WITHDRAWAL_REFORM_FROM) {
    return {
      regime: 'LEY_20531_ART108',
      days: 10,
      dayKind: 'CORRIDOS',
      summary:
        'Tenés 10 días corridos para arrepentirte de esta compra, desde que la confirmás o desde que recibís el producto.',
      details: [
        ...common,
        'Podés usar el "Botón de arrepentimiento" de esta tienda: deja constancia de tu pedido.',
      ],
      exceptions: WITHDRAWAL_EXCEPTIONS,
      exceptionsNote:
        'La ley prevé excepciones. Si alguna aplica a tu compra, el comercio te lo tiene que explicar; igual podés enviar tu solicitud.',
      upcoming: null,
      buttonRequired: true,
      sources: WITHDRAWAL_SOURCES,
    };
  }
  return {
    regime: 'LEY_17250_ART16',
    days: 5,
    dayKind: 'HABILES',
    summary:
      'Tenés 5 días hábiles para arrepentirte de esta compra, desde que la confirmás o desde que recibís el producto.',
    details: common,
    exceptions: [],
    exceptionsNote: '',
    upcoming:
      'Desde el 1.º de enero de 2027 el plazo pasa a 10 días corridos y las tiendas suman un "Botón de arrepentimiento" (Ley 20.531, art. 108).',
    buttonRequired: false,
    sources: WITHDRAWAL_SOURCES,
  };
}
