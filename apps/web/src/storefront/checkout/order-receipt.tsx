"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { Copy, Download, Printer } from "lucide-react";
import type { PlacedOrder, StorefrontStore } from "../contract";
import { formatMoney } from "../format";
import { paymentLabel } from "./place-order";

/**
 * C3.5 — Comprobante del pedido para quien no dejó email (o lo quiere
 * guardar): número, total y el ENLACE PRIVADO de seguimiento, para copiar,
 * descargar o imprimir. Si se pierde, la recuperación es asistida por el
 * comercio (verifica por teléfono antes de reenviarlo): no hay verificación
 * automática por SMS todavía y no se simula una.
 */
export function receiptText(input: {
  order: Pick<PlacedOrder, "number" | "total" | "currency" | "paymentMethod" | "fulfillment" | "placedAt" | "test">;
  storeName: string;
  storePhone: string | null;
  timeZone?: string;
  trackingUrl: string | null;
}): string {
  const { order } = input;
  const when = new Intl.DateTimeFormat("es-UY", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: input.timeZone,
  }).format(new Date(order.placedAt));
  const lines = [
    `${input.storeName} — Comprobante de pedido`,
    order.test ? "PEDIDO DE PRUEBA (vista previa): no es una compra real." : null,
    "",
    `Pedido: #${order.number}`,
    `Fecha: ${when}`,
    `Total: ${formatMoney(order.total, order.currency)}`,
    `Pago: ${paymentLabel(order.paymentMethod)}`,
    `Entrega: ${order.fulfillment === "PICKUP" ? "Retiro en el local" : "Envío a domicilio"}`,
    "",
    input.trackingUrl
      ? `Seguimiento (enlace privado, no lo compartas): ${input.trackingUrl}`
      : "El seguimiento online no estaba disponible al hacer el pedido.",
    "",
    "Si perdés este enlace, escribile al comercio con tu número de pedido.",
    input.storePhone ? `Teléfono del comercio: ${input.storePhone}` : null,
    "Por seguridad, el comercio verifica que el pedido sea tuyo antes de reenviarte el enlace.",
  ];
  return lines.filter((l): l is string => l !== null).join("\n");
}

const noSubscribe = () => () => undefined;

const btn =
  "inline-flex h-10 items-center justify-center gap-1.5 rounded-full px-4 text-[13.5px] font-semibold ring-1 ring-black/15 hover:ring-black/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]";

export function OrderReceipt({
  order,
  store,
  trackingPath,
}: {
  order: PlacedOrder;
  store: StorefrontStore;
  /** Ruta relativa del seguimiento, o null si no hay enlace. */
  trackingPath: string | null;
}) {
  const id = useId();
  // La URL absoluta depende del host: se arma en el navegador (sin desajuste de hidratación).
  const [copied, setCopied] = useState(false);
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => "");
  const phone = store.contact?.phone ?? null;
  const trackingUrl = trackingPath ? (/^https?:/.test(trackingPath) ? trackingPath : `${origin}${trackingPath}`) : null;
  const text = receiptText({
    order,
    storeName: store.name,
    storePhone: phone,
    timeZone: store.timezone || undefined,
    trackingUrl,
  });

  async function copy() {
    if (!trackingUrl) return;
    try {
      await navigator.clipboard.writeText(trackingUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      (document.getElementById(`${id}-url`) as HTMLInputElement | null)?.select();
    }
  }

  function download() {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pedido-${order.number}.txt`;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section aria-labelledby={`${id}-t`} className="sf-receipt mt-6 rounded-[18px] bg-black/[0.03] p-4 text-left">
      <h2 id={`${id}-t`} className="text-[14.5px] font-semibold">
        Tu comprobante
      </h2>
      {trackingUrl !== null ? (
        <>
          <p className="mt-1 text-[13px] text-[#5e574f]">
            Si no dejaste email, guardá este enlace: es la forma de seguir tu pedido. Es privado, no lo compartas.
          </p>
          <label htmlFor={`${id}-url`} className="sr-only">
            Enlace de seguimiento
          </label>
          <input
            id={`${id}-url`}
            readOnly
            value={trackingUrl}
            onFocus={(e) => e.currentTarget.select()}
            className="mt-2 w-full truncate rounded-[12px] bg-[var(--sf-surface)] px-3 py-2 text-[13px] ring-1 ring-black/10 focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)]"
          />
        </>
      ) : (
        <p className="mt-1 text-[13px] text-[#5e574f]">
          El seguimiento online no está disponible en este momento. Guardá el número de pedido; el comercio te puede informar el estado.
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2 print:hidden">
        {trackingUrl !== null ? (
          <button type="button" className={btn} onClick={copy}>
            <Copy className="h-4 w-4" aria-hidden="true" />
            {copied ? "Enlace copiado" : "Copiar enlace"}
          </button>
        ) : null}
        <button type="button" className={btn} onClick={download}>
          <Download className="h-4 w-4" aria-hidden="true" />
          Descargar comprobante
        </button>
        <button type="button" className={btn} onClick={() => window.print()}>
          <Printer className="h-4 w-4" aria-hidden="true" />
          Imprimir
        </button>
      </div>
      <p className="mt-3 text-[12.5px] text-[#6b645c]">
        ¿Lo perdiste? Escribile a {store.name}
        {phone ? ` (${phone})` : ""} con tu número de pedido: verifica que sea tuyo y te lo reenvía.
      </p>
      <span role="status" className="sr-only">
        {copied ? "Enlace copiado" : ""}
      </span>
    </section>
  );
}
