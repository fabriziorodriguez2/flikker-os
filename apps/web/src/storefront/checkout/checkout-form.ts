import type {
  CheckoutNotice,
  CheckoutQuote,
  CheckoutStep,
  FulfillmentMode,
  PaymentMethodCode,
} from "../contract";
import { quotePayload, type CartState } from "../cart/cart-store";

/**
 * C3.2 — Estado del checkout en el navegador. Vive SOLO en memoria (React):
 * nunca en localStorage, sessionStorage, la URL ni logs. Al cerrar o
 * recargar la pestaña, los datos personales se pierden a propósito; el
 * carrito (sin datos personales) sigue guardado aparte.
 */

export interface DeliveryPoint {
  lat: number;
  lng: number;
  /** El comprador vio el punto en el mapa y lo aceptó. */
  confirmed: boolean;
  /** Lo que eligió de la búsqueda (texto visible). */
  addressText: string;
  /** La búsqueda fue aproximada o el barrio no coincidía: hay que confirmar. */
  needsConfirmation: boolean;
}

/**
 * C5.4 — Para quién es el pedido. "Para mí": el celular de contacto es el de
 * quien compra. "Para otra persona": nombre y celular son de quien recibe o
 * retira, y quien compra puede dejar su propio celular (opcional) para sumar
 * la compra a Mi Flikker después.
 */
export type OrderedFor = "SELF" | "OTHER";

type Contact = { name: string; phone: string; email: string };
const NO_CONTACT: Contact = { name: "", phone: "", email: "" };

export interface BuyerForm extends Contact {
  /** D1 — Sin preselección: la persona tiene que elegir. */
  orderedFor: OrderedFor | null;
  purchaserPhone: string;
  /** Lo escrito en la otra modalidad: vuelve si se vuelve a ella, nunca se mezcla. */
  drafts: Partial<Record<OrderedFor, Contact>>;
}

/** Cambiar de modalidad guarda lo escrito y muestra SOLO lo de la otra. */
export function chooseOrderedFor(buyer: BuyerForm, next: OrderedFor): BuyerForm {
  if (buyer.orderedFor === next) return buyer;
  const { name, phone, email } = buyer;
  const drafts = buyer.orderedFor ? { ...buyer.drafts, [buyer.orderedFor]: { name, phone, email } } : buyer.drafts;
  return { ...buyer, ...(drafts[next] ?? NO_CONTACT), orderedFor: next, drafts };
}

/** Datos de la cuenta: solo completan "Para mí", nunca a quien recibe, y sin pisar lo escrito. */
export function prefillSelf(buyer: BuyerForm, own: Contact): BuyerForm {
  const fill = (c: Contact): Contact => ({
    name: c.name.trim() ? c.name : own.name,
    phone: c.phone.trim() ? c.phone : own.phone,
    email: c.email.trim() ? c.email : own.email,
  });
  if (buyer.orderedFor === "SELF") return { ...buyer, ...fill(buyer) };
  return { ...buyer, drafts: { ...buyer.drafts, SELF: fill(buyer.drafts.SELF ?? NO_CONTACT) } };
}

export interface CheckoutForm {
  buyer: BuyerForm;
  fulfillment: FulfillmentMode | null;
  point: DeliveryPoint | null;
  apartment: string;
  instructions: string;
  paymentMethod: PaymentMethodCode | null;
  consent: { whatsapp: boolean; email: boolean };
  notes: string;
}

export const EMPTY_FORM: CheckoutForm = {
  buyer: { name: "", phone: "", email: "", orderedFor: null, purchaserPhone: "", drafts: {} },
  fulfillment: null,
  point: null,
  apartment: "",
  instructions: "",
  paymentMethod: null,
  // Desmarcadas por defecto: promociones solo si la persona lo pide.
  consent: { whatsapp: false, email: false },
  notes: "",
};

/** Los cinco pasos, en orden. */
export const STEPS = [
  { n: 1, key: "buyer", title: "Tus datos" },
  { n: 2, key: "fulfillment", title: "Entrega" },
  { n: 3, key: "address", title: "Dirección" },
  { n: 4, key: "payment", title: "Pago" },
  { n: 5, key: "summary", title: "Resumen" },
] as const;

export type StepNumber = 1 | 2 | 3 | 4 | 5;

/** Con retiro, el paso 3 muestra el lugar y el horario de retiro. */
export function stepTitle(n: StepNumber, fulfillment: FulfillmentMode | null): string {
  if (n === 3) return fulfillment === "PICKUP" ? "Retiro" : "Dirección";
  return STEPS[n - 1].title;
}

const STEP_OF: Record<CheckoutStep, StepNumber> = {
  buyer: 1,
  fulfillment: 2,
  address: 3,
  payment: 4,
  cart: 5,
  summary: 5,
};

export const stepOf = (notice: Pick<CheckoutNotice, "step">): StepNumber => STEP_OF[notice.step];

/** Problemas que se corrigen en un paso dado. */
export function blockersFor(quote: CheckoutQuote | null, step: StepNumber): CheckoutNotice[] {
  if (!quote) return [];
  return quote.blockers.filter((b) => STEP_OF[b.step] === step && b.step !== "cart" && b.step !== "summary");
}

/** Problemas generales (tienda cerrada, pausada, carrito) que se ven en todos los pasos. */
export function generalBlockers(quote: CheckoutQuote | null): CheckoutNotice[] {
  if (!quote) return [];
  return quote.blockers.filter((b) => b.step === "cart" || b.step === "summary");
}

// ── Validación en el navegador (espejo de la API; manda la API) ──

export type BuyerErrors = Partial<Record<"name" | "phone" | "email" | "orderedFor" | "purchaserPhone", string>>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizePhone(raw: string): string | null {
  const value = raw.trim();
  if (!value || !/^[+\d\s().-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  const e164 = value.startsWith("+") || digits.startsWith("598") ? `+${digits}` : `+598${digits.replace(/^0+/, "")}`;
  if (e164.startsWith("+598")) return /^\+598[249]\d{7}$/.test(e164) ? e164 : null;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

export function validateBuyer(buyer: CheckoutForm["buyer"]): BuyerErrors {
  // Sin elegir no hay campos en pantalla: es lo único que falta decir.
  if (!buyer.orderedFor) return { orderedFor: "Elegí para quién es el pedido." };
  const errors: BuyerErrors = {};
  const name = buyer.name.trim().replace(/\s+/g, " ");
  if (name.length < 2) errors.name = "Escribí tu nombre.";
  else if (name.length > 80) errors.name = "El nombre es demasiado largo.";
  else if (!/\p{L}/u.test(name)) errors.name = "Escribí un nombre válido.";
  if (!buyer.phone.trim()) errors.phone = "Necesitamos un celular para coordinar tu pedido.";
  else if (!normalizePhone(buyer.phone)) errors.phone = "Revisá el número: por ejemplo, 099 123 456.";
  const email = buyer.email.trim();
  if (email && (email.length > 254 || !EMAIL.test(email))) errors.email = "Revisá el email.";
  if (buyer.orderedFor === "OTHER" && buyer.purchaserPhone.trim() && !normalizePhone(buyer.purchaserPhone)) {
    errors.purchaserPhone = "Revisá tu celular: por ejemplo, 099 123 456.";
  }
  return errors;
}

/**
 * Lo que se manda a la cotización. Solo elecciones y contacto: nunca
 * precios, tarifas, barrio ni totales (la API rechaza esos campos).
 * `upTo` = último paso alcanzado: no se mandan datos de pasos futuros.
 */
export function checkoutPayload(state: CartState, form: CheckoutForm, upTo: StepNumber) {
  const { lines } = quotePayload(state);
  const buyer = {
    name: form.buyer.name.trim(),
    phone: form.buyer.phone.trim(),
    ...(form.buyer.email.trim() ? { email: form.buyer.email.trim() } : {}),
    ...(form.buyer.orderedFor ? { orderedFor: form.buyer.orderedFor } : {}),
    ...(form.buyer.orderedFor === "OTHER" && form.buyer.purchaserPhone.trim() ? { purchaserPhone: form.buyer.purchaserPhone.trim() } : {}),
  };
  const delivery =
    form.fulfillment === "DELIVERY" && form.point
      ? {
          lat: form.point.lat,
          lng: form.point.lng,
          confirmed: form.point.confirmed,
          addressText: form.point.addressText.slice(0, 160),
          ...(form.apartment.trim() ? { apartment: form.apartment.trim().slice(0, 120) } : {}),
          ...(form.instructions.trim() ? { instructions: form.instructions.trim().slice(0, 300) } : {}),
        }
      : null;
  return {
    lines,
    buyer: upTo >= 2 ? buyer : null,
    fulfillment: form.fulfillment,
    delivery,
    paymentMethod: upTo >= 4 ? form.paymentMethod : null,
    consent: { whatsapp: form.consent.whatsapp, email: Boolean(buyer.email) && form.consent.email },
    ...(form.notes.trim() ? { notes: form.notes.trim().slice(0, 500) } : {}),
  };
}

/** ¿Se puede pasar del paso `n` al siguiente? */
export function canAdvance(n: StepNumber, form: CheckoutForm, quote: CheckoutQuote | null, fresh: boolean): boolean {
  if (n === 1) return Object.keys(validateBuyer(form.buyer)).length === 0;
  if (!quote || !fresh) return false;
  if (n === 2) {
    if (!form.fulfillment) return false;
    return quote.operation.modes[form.fulfillment].available;
  }
  if (n === 3) {
    if (form.fulfillment === "PICKUP") return true;
    return quote.delivery?.status === "COVERED";
  }
  if (n === 4) {
    return Boolean(form.paymentMethod) && quote.payment.selected === form.paymentMethod;
  }
  return false;
}

/** Cambiar de modalidad descarta lo que ya no aplica (pago de la otra modalidad). */
export function chooseFulfillment(form: CheckoutForm, mode: FulfillmentMode): CheckoutForm {
  if (form.fulfillment === mode) return form;
  const keep =
    form.paymentMethod === "MERCADO_PAGO" ? form.paymentMethod : null;
  return { ...form, fulfillment: mode, paymentMethod: keep };
}

/** Clave estable de lo que se cotiza (para saber si la cotización está al día). */
export function payloadKey(payload: ReturnType<typeof checkoutPayload>): string {
  return JSON.stringify(payload);
}
