/**
 * Reglas puras del onboarding de Commerce: qué falta en cada paso, horarios
 * e imágenes. El backend es la única autoridad; la pantalla solo avisa antes.
 */

export const WEEKDAYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export interface TimeInterval {
  open: string;
  close: string;
}
export type WeeklyHours = Partial<Record<Weekday, TimeInterval[]>>;

export const MAX_INTERVALS_PER_DAY = 4;
export const MAX_CLOSED_DATES = 120;

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minutes = (hhmm: string) =>
  hhmm === '24:00'
    ? 1440
    : Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Horario semanal en hora local del comercio. Un intervalo cuyo cierre es
 * anterior a la apertura cruza la medianoche (un bar que cierra a las 02:00):
 * se permite, y tiene que ser el último del día. "24:00" vale como cierre.
 * Días ausentes o vacíos = cerrado ese día.
 */
export function validateWeeklyHours(
  input: unknown,
): { ok: true; value: WeeklyHours } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'El horario no tiene un formato válido.' };
  }
  const value: WeeklyHours = {};
  for (const [day, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!(WEEKDAYS as readonly string[]).includes(day)) {
      return { ok: false, message: `Día desconocido en el horario: ${day}.` };
    }
    if (!Array.isArray(raw)) {
      return { ok: false, message: 'El horario no tiene un formato válido.' };
    }
    if (raw.length > MAX_INTERVALS_PER_DAY) {
      return {
        ok: false,
        message: `Cada día puede tener hasta ${MAX_INTERVALS_PER_DAY} franjas.`,
      };
    }
    const intervals: TimeInterval[] = [];
    for (const item of raw as unknown[]) {
      const open = (item as TimeInterval | null)?.open;
      const close = (item as TimeInterval | null)?.close;
      if (
        typeof open !== 'string' ||
        typeof close !== 'string' ||
        !TIME.test(open) ||
        (!TIME.test(close) && close !== '24:00')
      ) {
        return { ok: false, message: 'Usá horas con formato HH:MM.' };
      }
      if (open === close) {
        return {
          ok: false,
          message: 'Una franja no puede abrir y cerrar a la misma hora.',
        };
      }
      intervals.push({ open, close });
    }
    intervals.sort((a, b) => minutes(a.open) - minutes(b.open));
    for (let i = 0; i < intervals.length; i++) {
      const current = intervals[i];
      // Dentro del mismo día, una franja que pasa la medianoche ocupa hasta
      // las 24:00: cualquier otra que empiece después se superpone.
      const overnight = minutes(current.close) < minutes(current.open);
      const sameDayClose = overnight ? 1440 : minutes(current.close);
      const next = intervals[i + 1];
      if (next && sameDayClose > minutes(next.open)) {
        return {
          ok: false,
          message: 'Hay franjas que se superponen en el mismo día.',
        };
      }
    }
    if (intervals.length > 0) value[day as Weekday] = intervals;
  }
  return { ok: true, value };
}

export function hasAnyInterval(hours: unknown): boolean {
  const parsed = validateWeeklyHours(hours ?? {});
  return (
    parsed.ok && Object.values(parsed.value).some((d) => d && d.length > 0)
  );
}

/** Fechas cerradas "YYYY-MM-DD", únicas y ordenadas. */
export function validateClosedDates(
  input: unknown,
): { ok: true; value: string[] } | { ok: false; message: string } {
  if (!Array.isArray(input)) {
    return { ok: false, message: 'Las fechas cerradas no son válidas.' };
  }
  if (input.length > MAX_CLOSED_DATES) {
    return {
      ok: false,
      message: `Podés marcar hasta ${MAX_CLOSED_DATES} días cerrados.`,
    };
  }
  const set = new Set<string>();
  for (const raw of input as unknown[]) {
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return { ok: false, message: 'Usá fechas con formato AAAA-MM-DD.' };
    }
    const date = new Date(`${raw}T00:00:00Z`);
    if (
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== raw
    ) {
      return { ok: false, message: `La fecha ${raw} no existe.` };
    }
    set.add(raw);
  }
  return { ok: true, value: [...set].sort() };
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('es', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ── Imágenes ───────────────────────────────────────────────────────────────

export const MAX_LOGO_BYTES = 1_500_000;
export const MAX_COVER_BYTES = 2_500_000;

/**
 * Logo y portada. No hay storage de archivos todavía (el logo del negocio ya
 * vive como data URI), así que se acepta un data URI de PNG, JPEG o WebP —
 * verificado por los bytes reales, no por lo que dice el encabezado — o una
 * URL https. SVG no: puede llevar scripts.
 */
export function validateImage(
  value: string,
  maxBytes: number,
): { ok: true } | { ok: false; message: string } {
  if (/^https:\/\/[^\s]+$/i.test(value)) {
    return value.length <= 2048
      ? { ok: true }
      : { ok: false, message: 'La dirección de la imagen es demasiado larga.' };
  }
  const match =
    /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) {
    return { ok: false, message: 'Subí una imagen PNG, JPG o WebP.' };
  }
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > maxBytes) {
    return {
      ok: false,
      message: `La imagen pesa demasiado (máximo ${Math.round(maxBytes / 100_000) / 10} MB).`,
    };
  }
  const kind = match[1];
  const isPng =
    bytes.length > 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47;
  const isJpeg =
    bytes.length > 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;
  const isWebp =
    bytes.length > 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP';
  const matches =
    (kind === 'png' && isPng) ||
    (kind === 'jpeg' && isJpeg) ||
    (kind === 'webp' && isWebp);
  return matches
    ? { ok: true }
    : { ok: false, message: 'El archivo no es una imagen válida.' };
}

// ── Pasos del onboarding ──────────────────────────────────────────────────

export interface PaymentIntent {
  mercadoPago: boolean;
  cash: boolean;
  custom: boolean;
}

export interface StoreForSteps {
  publicName: string | null;
  phone: string | null;
  email: string | null;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  latitude: number | null;
  longitude: number | null;
  /** Null con coordenadas = ubicación aproximada sin confirmar. */
  locationConfirmedAt?: Date | null;
  currency: string | null;
  timezone: string | null;
  subdomain: string | null;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  orderHours: unknown;
  prepTimeMinutes: number | null;
  paymentIntent: unknown;
  /** C3.2: medios por modalidad. Null = todavía rige la intención de C1. */
  paymentMethods?: unknown;
}

export const SETUP_STEP_TITLES = [
  'Identidad de la tienda',
  'Modalidades de entrega',
  'Zonas de reparto',
  'Horarios y operación',
  'Pagos',
  'Resumen',
] as const;

export function readPaymentIntent(value: unknown): PaymentIntent {
  const v = (value ?? {}) as Partial<Record<keyof PaymentIntent, unknown>>;
  return {
    mercadoPago: v.mercadoPago === true,
    cash: v.cash === true,
    custom: v.custom === true,
  };
}

/** Lo que falta para dar por completo un paso (1-5). El 6 es la suma de todos. */
export function stepProblems(
  step: number,
  store: StoreForSteps,
  activeZones: number,
): string[] {
  const missing: string[] = [];
  const need = (condition: boolean, message: string) => {
    if (!condition) missing.push(message);
  };
  switch (step) {
    case 1:
      need(Boolean(store.publicName), 'Falta el nombre público de la tienda.');
      need(Boolean(store.phone), 'Falta el teléfono comercial.');
      need(Boolean(store.email), 'Falta el email operativo.');
      need(Boolean(store.addressLine), 'Falta la dirección del local.');
      need(Boolean(store.city), 'Falta la ciudad.');
      need(Boolean(store.region), 'Falta el departamento.');
      need(Boolean(store.country), 'Falta el país.');
      need(
        store.latitude !== null && store.longitude !== null,
        'Ubicá tu local en el mapa.',
      );
      if (store.latitude !== null && store.longitude !== null) {
        need(
          store.locationConfirmedAt !== null,
          'Confirmá la ubicación de tu local en el mapa: la búsqueda dio un resultado aproximado.',
        );
      }
      need(Boolean(store.currency), 'Falta la moneda.');
      need(Boolean(store.timezone), 'Falta la zona horaria.');
      need(Boolean(store.subdomain), 'Elegí la dirección de tu tienda.');
      break;
    case 2:
      need(
        store.pickupEnabled || store.deliveryEnabled,
        'Elegí al menos una forma de entrega.',
      );
      break;
    case 3:
      if (store.deliveryEnabled) {
        need(activeZones > 0, 'Creá al menos una zona de reparto activa.');
      }
      break;
    case 4:
      need(
        hasAnyInterval(store.orderHours),
        'Indicá en qué horarios recibís pedidos.',
      );
      need(
        store.prepTimeMinutes !== null,
        'Indicá el tiempo estimado de preparación.',
      );
      break;
    case 5: {
      const methods = store.paymentMethods as
        | { pickup?: unknown; delivery?: unknown }
        | null
        | undefined;
      if (methods && typeof methods === 'object') {
        const has = (list: unknown) => Array.isArray(list) && list.length > 0;
        if (store.pickupEnabled) {
          need(
            has(methods.pickup),
            'Elegí cómo cobrás los pedidos para retirar.',
          );
        }
        if (store.deliveryEnabled) {
          need(
            has(methods.delivery),
            'Elegí cómo cobrás los pedidos con delivery.',
          );
        }
        break;
      }
      const intent = readPaymentIntent(store.paymentIntent);
      need(
        intent.mercadoPago || intent.cash || intent.custom,
        'Elegí cómo te gustaría cobrar.',
      );
      break;
    }
    case 6:
      for (let s = 1; s <= 5; s++)
        missing.push(...stepProblems(s, store, activeZones));
      break;
  }
  return missing;
}
