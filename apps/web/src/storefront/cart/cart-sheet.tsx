"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Minus, Plus, RefreshCw, ShoppingBag, X } from "lucide-react";
import type { CartQuoteLine } from "../contract";
import { formatMoney } from "../format";
import { useCart } from "./cart-context";
import { canContinue, priceChanges, type CartLine } from "./cart-store";

/** Botón del encabezado: bolsa con la cantidad de unidades. */
export function CartButton() {
  const cart = useCart();
  if (!cart) return null;
  const units = cart.state.lines.reduce((n, l) => n + l.quantity, 0);
  return (
    <button
      type="button"
      onClick={() => cart.setOpen(true)}
      aria-haspopup="dialog"
      aria-label={units ? `Carrito, ${units} ${units === 1 ? "producto" : "productos"}` : "Carrito vacío"}
      className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--sf-surface)] text-[#2b2620] ring-1 ring-black/[0.08] transition hover:ring-black/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
    >
      <ShoppingBag className="h-5 w-5" aria-hidden="true" />
      {cart.ready && units > 0 ? (
        <span
          aria-hidden="true"
          className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--sf-accent)] px-1 text-[11px] font-bold tabular-nums text-[var(--sf-on-accent)] ring-2 ring-[var(--sf-bg)]"
        >
          {units > 99 ? "99+" : units}
        </span>
      ) : null}
    </button>
  );
}

const LINE_STATUS: Record<string, string> = {
  INVALID: "Revisá tu elección",
  UNAVAILABLE: "No disponible",
  REMOVED: "Ya no está a la venta",
};

function LineRow({ line, q, busy }: { line: CartLine; q: CartQuoteLine | undefined; busy: boolean }) {
  const cart = useCart()!;
  const name = q?.name ?? line.seen.name;
  const currency = q?.currency ?? line.seen.currency;
  const problem = q && q.status !== "OK";
  const thumb = q?.image?.thumbUrl ?? null;
  const editable = q && q.status !== "REMOVED" && (q.variantName || q.options.length || q.status === "INVALID");
  return (
    <li className="flex gap-3 py-4">
      <div className="h-[72px] w-[72px] shrink-0 overflow-hidden rounded-[16px] bg-black/[0.04] ring-1 ring-black/[0.05]">
        {thumb ? (
          // eslint-disable-next-line @next/next/no-img-element -- miniatura ya optimizada por el backend (firmada o pública).
          <img src={thumb} alt="" width={72} height={72} loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <span aria-hidden="true" className="flex h-full w-full items-center justify-center sf-display text-[22px] font-semibold text-[#8a8178]">
            {name.charAt(0).toUpperCase()}
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {q?.slug ? (
              <Link
                href={cart.productHref(q.slug)}
                onClick={() => cart.setOpen(false)}
                className="block truncate text-[15px] font-semibold leading-snug hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
              >
                {name}
              </Link>
            ) : (
              <p className="truncate text-[15px] font-semibold leading-snug text-[#6b645c]">{name}</p>
            )}
            {q?.variantName ? <p className="mt-0.5 text-[13px] text-[#5e574f]">{q.variantName}</p> : null}
            {q?.options.length ? (
              <p className="mt-0.5 text-[13px] leading-snug text-[#5e574f]">
                {q.options.map((o) => o.name).join(" · ")}
              </p>
            ) : null}
          </div>
          <p className={`shrink-0 text-right text-[15px] font-semibold tabular-nums ${busy ? "opacity-60" : ""}`}>
            {q?.total && q.status === "OK" ? formatMoney(q.total, currency) : "—"}
          </p>
        </div>

        {problem ? (
          <p role="status" className="mt-2 flex items-start gap-1.5 text-[13px] font-medium leading-snug text-[#9a3412]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {LINE_STATUS[q.status]}
              {q.errors[0] ? `: ${q.errors[0].message}` : "."}
            </span>
          </p>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center rounded-full bg-[var(--sf-surface)] ring-1 ring-black/[0.1]">
            <button
              type="button"
              onClick={() => cart.update(line.key, line.quantity - 1)}
              disabled={line.quantity <= 1}
              aria-label={`Quitar uno de ${name}`}
              className="flex h-9 w-9 items-center justify-center rounded-full disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
            >
              <Minus className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="min-w-8 text-center text-[14px] font-semibold tabular-nums">
              <span className="sr-only">Cantidad: </span>
              {line.quantity}
            </span>
            <button
              type="button"
              onClick={() => cart.update(line.key, line.quantity + 1)}
              disabled={line.quantity >= 99}
              aria-label={`Agregar uno más de ${name}`}
              className="flex h-9 w-9 items-center justify-center rounded-full disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex items-center gap-3 text-[13px]">
            {q?.unitPrice && q.status !== "REMOVED" && line.quantity > 1 ? (
              <span className="tabular-nums text-[#6b645c]">{formatMoney(q.unitPrice, currency)} c/u</span>
            ) : null}
            {editable && q?.slug ? (
              <Link
                href={`${cart.productHref(q.slug)}?editar=${encodeURIComponent(line.key)}`}
                onClick={() => cart.setOpen(false)}
                className="font-semibold text-[var(--sf-accent-ink)] underline-offset-2 hover:underline"
              >
                Editar
              </Link>
            ) : null}
            <button
              type="button"
              onClick={() => cart.remove(line.key)}
              className="font-semibold text-[#5e574f] underline-offset-2 hover:underline"
              aria-label={`Quitar ${name} del carrito`}
            >
              Quitar
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

/** Carrito: hoja inferior en el celular, panel lateral en escritorio. */
export function CartSheet() {
  const cart = useCart();
  const id = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const open = cart?.open ?? false;

  useEffect(() => {
    if (!open || !cart) return;
    opener.current = document.activeElement;
    closeRef.current?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cart.setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
      setConfirmClear(false);
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
    // Solo al abrir/cerrar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!cart || !open) return null;
  const { state, quote, status, fresh } = cart;
  const byKey = new Map(quote?.lines.map((l) => [l.key, l]) ?? []);
  const changes = priceChanges(state, quote);
  const ups = changes.filter((c) => c.direction === "up");
  const units = state.lines.reduce((n, l) => n + l.quantity, 0);
  const problems = quote ? quote.lines.filter((l) => l.status !== "OK").length : 0;
  const ready = canContinue(state, quote, fresh);
  const busy = status === "loading" || !fresh;
  const currency = quote?.currency ?? state.lines[0]?.seen.currency ?? "UYU";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-end sm:items-stretch" role="presentation">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => cart.setOpen(false)}
        className="absolute inset-0 cursor-default bg-[#16130f]/40 backdrop-blur-[2px]"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        className="relative flex max-h-[92dvh] w-full flex-col rounded-t-[28px] bg-[var(--sf-bg)] shadow-2xl sm:h-full sm:max-h-none sm:w-[440px] sm:rounded-none sm:rounded-l-[28px]"
      >
        <header className="flex items-center justify-between gap-3 border-b border-black/[0.06] px-5 pb-3 pt-4">
          <div>
            <h2 id={`${id}-t`} className="sf-display text-[22px] font-semibold tracking-[-0.015em]">
              Tu carrito
            </h2>
            {units ? (
              <p className="text-[13px] text-[#6b645c]">
                {units} {units === 1 ? "producto" : "productos"}
              </p>
            ) : null}
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={() => cart.setOpen(false)}
            aria-label="Cerrar carrito"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--sf-surface)] ring-1 ring-black/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </header>

        {cart.demo ? (
          <p className="mx-5 mt-3 rounded-[14px] bg-[#16130f] px-3.5 py-2.5 text-[12.5px] leading-snug text-white/90">
            <strong className="font-semibold text-white">Modo demostración.</strong> Así verían el carrito tus clientes. No se
            crean pedidos ni se cobra nada.
          </p>
        ) : null}
        {!cart.persistent ? (
          <p className="mx-5 mt-3 text-[12.5px] text-[#6b645c]">
            Tu navegador no deja guardar el carrito: se va a perder si cerrás esta pestaña.
          </p>
        ) : null}

        {state.lines.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center px-8 py-14 text-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--sf-accent-soft)]">
              <ShoppingBag className="h-7 w-7 text-[var(--sf-accent-ink)]" aria-hidden="true" />
            </span>
            <p className="mt-4 sf-display text-[19px] font-semibold">Tu carrito está vacío</p>
            <p className="mt-1 max-w-[30ch] text-[14px] text-[#5e574f]">Elegí productos de la tienda y van a aparecer acá.</p>
            <button
              type="button"
              onClick={() => cart.setOpen(false)}
              className="mt-6 h-11 rounded-full bg-[var(--sf-accent)] px-6 text-[14.5px] font-semibold text-[var(--sf-on-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2"
            >
              Ver productos
            </button>
          </div>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5">
              {changes.length ? (
                <div role="status" className="mt-4 rounded-[16px] bg-amber-50 p-3.5 text-[13.5px] leading-snug text-[#5c3d0b] ring-1 ring-amber-200">
                  <p className="font-semibold">{changes.length === 1 ? "Cambió un precio" : "Cambiaron algunos precios"}</p>
                  <ul className="mt-1.5 space-y-0.5">
                    {changes.map((c) => (
                      <li key={c.key}>
                        {c.name}: <span className="line-through">{formatMoney(c.from, c.currency)}</span> →{" "}
                        <strong className="tabular-nums">{formatMoney(c.to, c.currency)}</strong>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    onClick={cart.acceptPrices}
                    className="mt-2.5 h-9 rounded-full bg-[#5c3d0b] px-4 text-[13px] font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5c3d0b] focus-visible:ring-offset-2"
                  >
                    {ups.length ? "Aceptar precios nuevos" : "Entendido"}
                  </button>
                </div>
              ) : null}
              <ul className="divide-y divide-black/[0.06]">
                {state.lines.map((line) => (
                  <LineRow key={line.key} line={line} q={byKey.get(line.key)} busy={busy} />
                ))}
              </ul>
              <div className="pb-4 pt-1">
                {confirmClear ? (
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="font-medium">¿Vaciar el carrito?</span>
                    <button
                      type="button"
                      onClick={() => {
                        cart.clear();
                        setConfirmClear(false);
                      }}
                      className="h-8 rounded-full bg-[#9a3412] px-3 font-semibold text-white"
                    >
                      Sí, vaciar
                    </button>
                    <button type="button" onClick={() => setConfirmClear(false)} className="h-8 rounded-full px-3 font-semibold ring-1 ring-black/15">
                      No
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="text-[13px] font-semibold text-[#5e574f] underline-offset-2 hover:underline"
                  >
                    Vaciar carrito
                  </button>
                )}
              </div>
            </div>

            <footer className="border-t border-black/[0.06] bg-[var(--sf-surface)] px-5 pb-[max(env(safe-area-inset-bottom),16px)] pt-4 sm:rounded-bl-[28px]">
              {status === "error" ? (
                <div role="alert" className="mb-3 flex items-center justify-between gap-3 rounded-[14px] bg-[#fdf0ec] px-3.5 py-2.5 text-[13px] text-[#9a3412]">
                  <span>{cart.quoteError ?? "No pudimos actualizar los precios."}</span>
                  <button type="button" onClick={cart.retry} className="inline-flex shrink-0 items-center gap-1 font-semibold underline-offset-2 hover:underline">
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Reintentar
                  </button>
                </div>
              ) : problems ? (
                <p role="status" className="mb-3 text-[13px] font-medium text-[#9a3412]">
                  {problems === 1 ? "Hay un producto para revisar" : `Hay ${problems} productos para revisar`} antes de seguir.
                </p>
              ) : null}
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[15px] font-semibold">Subtotal</span>
                <span
                  aria-live="polite"
                  aria-busy={busy}
                  className={`sf-display text-[24px] font-semibold tabular-nums tracking-[-0.02em] transition-opacity ${busy ? "opacity-50" : ""}`}
                >
                  {quote ? formatMoney(quote.subtotal, currency) : "—"}
                </span>
              </div>
              <p className="mt-0.5 text-[12.5px] text-[#6b645c]">
                {busy && status !== "error" ? "Actualizando precios…" : "Calculado por la tienda. El envío se suma en el próximo paso."}
              </p>
              {ready ? (
                <Link
                  href={cart.checkoutHref}
                  onClick={() => cart.setOpen(false)}
                  className="mt-4 flex h-12 w-full items-center justify-center rounded-full bg-[var(--sf-accent)] text-[15px] font-semibold text-[var(--sf-on-accent)] transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2"
                >
                  Continuar con la compra
                </Link>
              ) : (
                <button
                  type="button"
                  disabled
                  aria-describedby={`${id}-soon`}
                  className="mt-4 h-12 w-full rounded-full bg-[var(--sf-accent)] text-[15px] font-semibold text-[var(--sf-on-accent)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Continuar con la compra
                </button>
              )}
              <p id={`${id}-soon`} className="mt-2 text-center text-[12.5px] text-[#5e574f]">
                {ready
                  ? cart.demo
                    ? "Demostración: podés recorrer el checkout completo, pero no se crean pedidos ni se cobra."
                    : "Vas a revisar todo antes de confirmar."
                  : ups.length
                    ? "Aceptá los precios nuevos para seguir."
                    : "Revisá tu carrito para seguir."}
              </p>
            </footer>
          </>
        )}
      </section>
    </div>
  );
}
