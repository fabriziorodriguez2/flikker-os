"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Bike, ChevronRight, ExternalLink, Loader2, ShoppingBag, Store } from "lucide-react";
import PublicState from "@/components/public/public-state";
import { day, money, totalLabel, type Merchant, type PurchasesPage, type PurchaseSummary } from "./purchases-model";
import { MerchantLogo, StampChip } from "./purchases-ui";

const focus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#19191F] focus-visible:ring-offset-2";

/**
 * C5.5 — Mis compras: todas las compras online vinculadas a la cuenta, de
 * todos los comercios, de nueva a vieja, con un filtro opcional.
 */
export default function PurchasesTab({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [merchants, setMerchants] = useState<Merchant[]>([]);
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState<PurchasesPage | null>(null);
  const [status, setStatus] = useState<"loading" | "ok" | "error">("loading");
  const [more, setMore] = useState<"idle" | "loading" | "error">("idle");
  const request = useRef<AbortController | null>(null);
  const unauthorized = useRef(onUnauthorized);
  useEffect(() => {
    unauthorized.current = onUnauthorized;
  });

  const fetchPage = useCallback(async (businessId: string, cursor: string | null, signal: AbortSignal) => {
    const q = new URLSearchParams();
    if (businessId) q.set("businessId", businessId);
    if (cursor) q.set("cursor", cursor);
    const res = await fetch(`/api/mi-flikker/purchases?${q.toString()}`, { cache: "no-store", signal });
    if (res.status === 401) {
      unauthorized.current();
      return null;
    }
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as PurchasesPage;
  }, []);

  const load = useCallback(
    async (businessId: string) => {
      request.current?.abort();
      const c = new AbortController();
      request.current = c;
      setStatus("loading");
      setMore("idle");
      try {
        const data = await fetchPage(businessId, null, c.signal);
        if (!c.signal.aborted && data) {
          setPage(data);
          setStatus("ok");
        }
      } catch {
        if (!c.signal.aborted) setStatus("error");
      }
    },
    [fetchPage],
  );

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (alive) await load("");
    })();
    void (async () => {
      const res = await fetch("/api/mi-flikker/purchases/merchants", { cache: "no-store" }).catch(() => null);
      if (alive && res?.ok) setMerchants((await res.json()) as Merchant[]);
    })();
    return () => {
      alive = false;
      request.current?.abort();
    };
  }, [load]);

  async function loadMore() {
    const cursor = page?.nextCursor;
    if (!cursor) return;
    const c = request.current ?? new AbortController();
    setMore("loading");
    try {
      const next = await fetchPage(filter, cursor, c.signal);
      if (c.signal.aborted || !next) return;
      setPage((p) => {
        if (!p) return next;
        const seen = new Set(p.items.map((i) => i.ref));
        return { items: [...p.items, ...next.items.filter((i) => !seen.has(i.ref))], logos: { ...p.logos, ...next.logos }, nextCursor: next.nextCursor };
      });
      setMore("idle");
    } catch {
      if (!c.signal.aborted) setMore("error");
    }
  }

  return (
    <PurchasesView
      merchants={merchants}
      filter={filter}
      onFilter={(v) => {
        setFilter(v);
        void load(v);
      }}
      page={page}
      status={status}
      more={more}
      onMore={() => void loadMore()}
      onRetry={() => void load(filter)}
    />
  );
}

export function PurchasesView({
  merchants,
  filter,
  onFilter,
  page,
  status,
  more,
  onMore,
  onRetry,
}: {
  merchants: Merchant[];
  filter: string;
  onFilter: (v: string) => void;
  page: PurchasesPage | null;
  status: "loading" | "ok" | "error";
  more: "idle" | "loading" | "error";
  onMore: () => void;
  onRetry: () => void;
}) {
  return (
    <section aria-label="Mis compras" aria-busy={status === "loading"}>
      {merchants.length > 1 ? (
        <div className="mb-4">
          <label htmlFor="purchases-merchant" className="mb-1.5 block text-[12px] font-semibold text-[#33333E]">
            Comercio
          </label>
          <select
            id="purchases-merchant"
            value={filter}
            onChange={(e) => onFilter(e.target.value)}
            className={`h-12 w-full rounded-[14px] border border-black/10 bg-white px-3.5 text-[14px] font-semibold text-[#19191F] ${focus}`}
          >
            <option value="">Todos los comercios</option>
            {merchants.map((m) => (
              <option key={m.businessId} value={m.businessId}>
                {m.name} ({m.purchases})
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {status === "loading" ? (
        <div role="status">
          <span className="sr-only">Cargando tus compras…</span>
          <ul aria-hidden="true" className="grid gap-3">
            {[0, 1, 2].map((i) => (
              <li key={i} className="h-[132px] rounded-[20px] bg-white/70 motion-safe:animate-pulse" />
            ))}
          </ul>
        </div>
      ) : status === "error" ? (
        <div role="alert">
          <PublicState icon={AlertTriangle} tone="warning" title="No pudimos cargar tus compras" description="Puede ser algo momentáneo. Tus compras siguen guardadas." action={{ label: "Probar de nuevo", onClick: onRetry }} />
        </div>
      ) : !page || page.items.length === 0 ? (
        <PublicState
          icon={ShoppingBag}
          title={filter ? "Sin compras en este comercio" : "Todavía no tenés compras online"}
          description={
            filter
              ? "Elegí «Todos los comercios» para ver el resto."
              : "Cuando compres en una tienda Flikker con tu cuenta, aparece acá. Si compraste como invitado, abrí el seguimiento de tu pedido y tocá «Sumar a Mi Flikker»."
          }
        />
      ) : (
        <>
          <ul className="grid gap-3">
            {page.items.map((p) => (
              <PurchaseCard key={p.ref} purchase={p} logo={page.logos[p.merchant.businessId]} />
            ))}
          </ul>
          <div aria-live="polite" className="mt-4">
            {more === "error" ? <p className="mb-2 text-center text-[13px] text-[#A3302B]">No pudimos cargar más compras.</p> : null}
            {page.nextCursor ? (
              <button type="button" onClick={onMore} disabled={more === "loading"} className={`flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-white text-[14px] font-semibold text-[#19191F] ring-1 ring-black/10 ${focus}`}>
                {more === "loading" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                {more === "loading" ? "Cargando…" : more === "error" ? "Probar de nuevo" : "Ver más compras"}
              </button>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

function PurchaseCard({ purchase: p, logo }: { purchase: PurchaseSummary; logo?: string }) {
  const Mode = p.fulfillment === "DELIVERY" ? Bike : Store;
  return (
    <li className="overflow-hidden rounded-[20px] bg-white shadow-[0_3px_10px_#17171D0A]">
      <Link href={`/mi-flikker/compras/${p.ref}`} prefetch={false} className={`block rounded-[20px] p-4 ${focus} focus-visible:ring-inset focus-visible:ring-offset-0`}>
        <div className="flex items-start gap-3">
          <MerchantLogo name={p.merchant.name} src={logo} />
          <div className="min-w-0 flex-1">
            <p className="break-words text-[15px] font-bold leading-tight text-[#19191F]">{p.merchant.name}</p>
            <p className="mt-1 text-[12px] text-[#5F5F68]">
              Pedido #{p.number} · {day(p.placedAt)}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-[16px] font-bold tabular-nums text-[#19191F]">{money(p.total, p.currency)}</p>
            <p className="mt-1 text-[11px] text-[#5F5F68]">{totalLabel(p)}</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-[#33333E]">
          <span className="font-semibold">{p.status.title}</span>
          <span className="inline-flex items-center gap-1 text-[#5F5F68]">
            <Mode className="h-3.5 w-3.5" aria-hidden="true" />
            {p.fulfillment === "DELIVERY" ? "Envío" : "Retiro"}
          </span>
          {p.payment.status !== "PAID" ? <span className="text-[#5F5F68]">{p.payment.title}</span> : null}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <StampChip stamp={p.stamp} />
          <span className="inline-flex items-center text-[12px] font-semibold text-[#19191F]">
            Ver detalle
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </span>
        </div>
      </Link>
      {p.merchant.storeUrl ? (
        <a href={p.merchant.storeUrl} rel="noreferrer" className={`flex min-h-11 items-center justify-center gap-1.5 border-t border-black/[0.06] text-[12.5px] font-semibold text-[#3F4BA0] ${focus} focus-visible:ring-inset`}>
          Ir a la tienda<span className="sr-only"> de {p.merchant.name}</span>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      ) : null}
    </li>
  );
}
