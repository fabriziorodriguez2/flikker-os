import type { CheckoutQuote } from "../contract";
import { formatMoney } from "../format";

/**
 * Condiciones de la compra en texto plano, para que el comprador las guarde
 * antes de confirmar. Sin datos personales del comprador: solo el comercio,
 * el pedido (productos, entrega, pago, total) y sus derechos.
 */
export function termsText(quote: CheckoutQuote, at: Date): string {
  const s = quote.store;
  const w = quote.legal.withdrawal;
  const money = (v: string) => formatMoney(v, quote.currency);
  const lines: string[] = [];
  const push = (...xs: string[]) => lines.push(...xs);

  push(`Condiciones de compra — ${s.name}`, `Consultadas el ${at.toLocaleString("es-UY")}`, "");
  push("COMERCIO");
  push(s.name);
  if (s.legalName) push(s.legalName);
  const address = [s.address, s.city, s.region].filter(Boolean).join(", ");
  if (address) push(`Dirección: ${address}`);
  if (s.phone) push(`Teléfono: ${s.phone}`);
  if (s.email) push(`Email: ${s.email}`);
  push("");

  push("PEDIDO");
  for (const l of quote.cart.lines) {
    const detail = [l.variantName, ...l.options.map((o) => o.name)].filter(Boolean).join(" · ");
    push(`${l.quantity} × ${l.name ?? "Producto"}${detail ? ` (${detail})` : ""}: ${l.total ? money(l.total) : "—"}`);
  }
  push(`Subtotal: ${money(quote.totals.subtotal)}`);
  if (quote.fulfillment === "DELIVERY") {
    push(`Envío: ${quote.delivery?.freeShippingApplied ? "gratis" : money(quote.totals.deliveryFee)}`);
    if (quote.delivery?.neighborhood) push(`Barrio de entrega: ${quote.delivery.neighborhood.name}`);
  } else if (quote.fulfillment === "PICKUP") {
    push(`Retiro en: ${quote.pickup?.address ?? "el local"}`);
  }
  push(`Total: ${money(quote.totals.total)}`);
  if (quote.payment.selectedLabel) push(`Medio de pago: ${quote.payment.selectedLabel}`);
  push("");

  push("CANCELACIÓN Y DEVOLUCIONES", quote.legal.cancellation, "");
  push("DERECHO DE ARREPENTIMIENTO", w.summary, ...w.details.map((d) => `- ${d}`));
  if (w.exceptions.length) push(w.exceptionsNote, ...w.exceptions.map((e) => `- ${e}`));
  if (w.upcoming) push(w.upcoming);
  push("", "Normativa:", ...w.sources.map((src) => `- ${src.label}: ${src.url}`));
  return lines.join("\n");
}
