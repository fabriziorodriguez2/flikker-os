"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, Loader2, Lock, MapPin, ReceiptText } from "lucide-react";
import CustomerShell from "@/components/public/customer-shell";
import BottomNav from "@/components/public/bottom-nav";
import PublicState from "@/components/public/public-state";
import { day, money, totalLabel, trackingText, type PurchaseDetail } from "../../purchases-model";
import { MerchantLogo, StampBox } from "../../purchases-ui";

const focus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#19191F] focus-visible:ring-offset-2";

/** C5.5 — Una compra, tal como fue: importes y productos del momento. */
export default function PurchaseDetailClient({ purchaseRef, trackingNotice }: { purchaseRef: string; trackingNotice: string | null }) {
  const [state, setState] = useState<{ status: "loading" | "missing" | "unauthorized" | "error" } | { status: "ok"; data: PurchaseDetail }>({ status: "loading" });

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/mi-flikker/purchases/${purchaseRef}`, { cache: "no-store", signal });
        if (res.status === 401) return setState({ status: "unauthorized" });
        if (res.status === 404) return setState({ status: "missing" });
        if (!res.ok) throw new Error();
        setState({ status: "ok", data: (await res.json()) as PurchaseDetail });
      } catch {
        if (!signal?.aborted) setState({ status: "error" });
      }
    },
    [purchaseRef],
  );
  useEffect(() => {
    const c = new AbortController();
    void (async () => load(c.signal))();
    return () => c.abort();
  }, [load]);

  if (state.status === "ok") return <PurchaseDetailView data={state.data} trackingNotice={trackingNotice} />;
  return (
    <Shell>
      {state.status === "loading" ? (
        <p role="status" className="flex h-40 items-center justify-center gap-2 text-[14px] text-[#5F5F68]">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          Cargando tu compra…
        </p>
      ) : state.status === "unauthorized" ? (
        <PublicState icon={Lock} title="Tu sesión se cerró" description="Confirmá tu número para volver a ver tus compras." action={{ label: "Entrar a Mi Flikker", href: "/mi-flikker?tab=compras" }} />
      ) : state.status === "missing" ? (
        <PublicState icon={ReceiptText} title="No encontramos esa compra" description="Puede que no sea de tu cuenta o que ya no esté disponible." action={{ label: "Ver mis compras", href: "/mi-flikker?tab=compras" }} />
      ) : (
        <PublicState icon={AlertTriangle} tone="warning" title="No pudimos cargar esta compra" description="Puede ser algo momentáneo." action={{ label: "Probar de nuevo", onClick: () => void load() }} />
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <CustomerShell footer={false} wallet compact back={{ href: "/mi-flikker?tab=compras", label: "Mis compras" }}>
      <div className="flex min-h-[calc(100dvh-2.5rem)] flex-col [padding-bottom:calc(6rem+env(safe-area-inset-bottom))]">{children}</div>
      <BottomNav active="compras" />
    </CustomerShell>
  );
}

const card = "rounded-[20px] bg-white p-4 shadow-[0_3px_10px_#17171D0A]";

export function PurchaseDetailView({ data: p, trackingNotice = null }: { data: PurchaseDetail; trackingNotice?: string | null }) {
  const row = (label: string, value: string, strong = false) => (
    <div className={`flex justify-between gap-3 ${strong ? "border-t border-black/[0.07] pt-2.5 text-[16px] font-bold text-[#19191F]" : "text-[13.5px] text-[#33333E]"}`}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
  const m = (v: string) => money(v, p.currency);
  return (
    <Shell>
      <div className="grid gap-3">
        <header className={card}>
          <div className="flex items-center gap-3">
            <MerchantLogo name={p.merchant.name} src={p.logoUrl} size={52} />
            <div className="min-w-0">
              <h1 className="break-words text-[20px] font-bold leading-tight tracking-[-0.03em] text-[#19191F]">{p.merchant.name}</h1>
              <p className="mt-1 text-[12.5px] text-[#5F5F68]">
                Pedido #{p.number} · {day(p.placedAt)}
              </p>
            </div>
          </div>
          <div className="mt-4">
            <p className="text-[16px] font-bold text-[#19191F]">{p.status.title}</p>
            <p className="mt-0.5 text-[13px] leading-relaxed text-[#46464F]">{p.statusDetail}</p>
          </div>
        </header>

        {trackingNotice ? (
          <p role="alert" className="rounded-[14px] bg-[#FBF0DA] px-4 py-3 text-[13px] font-medium text-[#6B4A05]">
            {trackingText(trackingNotice)}
          </p>
        ) : null}

        <section aria-labelledby="p-stamp" className={card}>
          <h2 id="p-stamp" className="mb-3 text-[14px] font-bold text-[#19191F]">Tu sello</h2>
          <StampBox stamp={p.stamp} />
        </section>

        <section aria-labelledby="p-items" className={card}>
          <h2 id="p-items" className="text-[14px] font-bold text-[#19191F]">Productos</h2>
          <ul className="mt-3 grid gap-3">
            {p.items.map((i, k) => (
              <li key={k} className="flex justify-between gap-3 text-[13.5px] text-[#33333E]">
                <div className="min-w-0">
                  <p className="break-words font-semibold text-[#19191F]">
                    <span className="tabular-nums">{i.quantity} ×</span> {i.name}
                  </p>
                  {i.variant || i.options.length ? <p className="mt-0.5 break-words text-[12px] text-[#5F5F68]">{[i.variant, ...i.options].filter(Boolean).join(" · ")}</p> : null}
                  {i.quantity > 1 ? <p className="mt-0.5 text-[12px] text-[#5F5F68]">{m(i.unitPrice)} c/u</p> : null}
                </div>
                <span className="shrink-0 tabular-nums">{m(i.total)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-4 grid gap-1.5 border-t border-black/[0.07] pt-3">
            {row("Subtotal", m(p.totals.subtotal))}
            {Number(p.totals.discount) > 0 ? row("Descuentos", `− ${m(p.totals.discount)}`) : null}
            {p.fulfillment === "DELIVERY" ? row("Envío", Number(p.totals.deliveryFee) > 0 ? m(p.totals.deliveryFee) : "Gratis") : null}
            {row(totalLabel(p), m(p.totals.total), true)}
          </dl>
          <p className="mt-2 text-[11.5px] text-[#5F5F68]">Precios del momento de la compra.</p>
        </section>

        <section aria-labelledby="p-pay" className={card}>
          <h2 id="p-pay" className="text-[14px] font-bold text-[#19191F]">Pago</h2>
          <p className="mt-2 text-[13.5px] font-semibold text-[#19191F]">{p.payment.title}</p>
          <p className="mt-0.5 text-[13px] text-[#46464F]">{p.payment.detail}</p>
          {p.refund ? (
            <p className="mt-3 rounded-[12px] bg-[#EFEFF3] px-3 py-2 text-[13px] text-[#33333E]">
              {p.refund.status === "PENDING" ? "Devolución pendiente" : p.refund.status === "PARTIAL" ? "Devolución parcial" : "Devolución hecha"}: <strong className="tabular-nums">{m(p.refund.amount)}</strong>
              {p.refund.at ? ` · ${day(p.refund.at)}` : ""}
            </p>
          ) : null}
        </section>

        <section aria-labelledby="p-mode" className={card}>
          <h2 id="p-mode" className="text-[14px] font-bold text-[#19191F]">{p.fulfillment === "DELIVERY" ? "Envío" : "Retiro"}</h2>
          {p.fulfillment === "DELIVERY" ? (
            <p className="mt-2 text-[13px] text-[#46464F]">El comercio lo envía a la dirección que indicaste al comprar.</p>
          ) : (
            <p className="mt-2 flex gap-2 text-[13px] text-[#46464F]">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {p.pickupAddress ? `Retiro en ${p.pickupAddress}.` : "Retiro en el local."}
            </p>
          )}
        </section>

        <div className="grid gap-2.5">
          {p.tracking.available ? (
            <form method="post" action={`/api/mi-flikker/purchases/${p.ref}/tracking`}>
              <button type="submit" className={`min-h-12 w-full rounded-[14px] bg-[#19191F] px-4 text-[15px] font-bold text-white ${focus}`}>
                Seguir el pedido
              </button>
            </form>
          ) : (
            <p className="text-center text-[12.5px] text-[#5F5F68]">{trackingText(p.tracking.reason)}</p>
          )}
          {p.merchant.storeUrl ? (
            <a href={p.merchant.storeUrl} rel="noreferrer" className={`flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-white px-4 text-[15px] font-semibold text-[#19191F] ring-1 ring-black/10 ${focus}`}>
              Ir a la tienda
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          ) : (
            <p className="text-center text-[12.5px] text-[#5F5F68]">La tienda online no está disponible ahora.</p>
          )}
          {p.claim ? (
            <p className="text-center text-[12px] text-[#5F5F68]">
              Sumada a Mi Flikker el {day(p.claim.linkedAt)} · Comprobante {p.claim.receipt}
            </p>
          ) : null}
        </div>
      </div>
    </Shell>
  );
}
