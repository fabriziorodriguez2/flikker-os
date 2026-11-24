"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Banknote,
  Bike,
  Check,
  ChevronDown,
  CircleCheck,
  CreditCard,
  Download,
  MapPin,
  Pencil,
  RefreshCw,
  Search,
  ShoppingBag,
  Store,
} from "lucide-react";
import type {
  CheckoutAddressResult,
  CheckoutNotice,
  CheckoutQuote,
  FulfillmentMode,
  PaymentMethodCode,
  PlacedOrder,
  StorefrontLinks,
  StorefrontStore,
} from "../contract";
import { trackHref } from "../contract";
import { etaLabel, formatMoney } from "../format";
import { useCart } from "../cart/cart-context";
import { priceChanges } from "../cart/cart-store";
import {
  blockersFor,
  canAdvance,
  checkoutPayload,
  chooseFulfillment,
  chooseOrderedFor,
  EMPTY_FORM,
  generalBlockers,
  prefillSelf,
  STEPS,
  stepTitle,
  validateBuyer,
  type CheckoutForm,
  type StepNumber,
} from "./checkout-form";
import { useCheckoutQuote } from "./use-checkout-quote";
import { termsText } from "./terms";
import { canConfirm, paymentLabel } from "./place-order";
import { OrderReceipt } from "./order-receipt";
import { usePlaceOrder, type PlaceState } from "./use-place-order";
import { BuyerLogin, connectNotice, localPhone, useBuyerSession } from "./buyer-login";

const DeliveryMap = dynamic(() => import("./delivery-map"), {
  ssr: false,
  loading: () => <div className="h-[260px] w-full animate-pulse rounded-[18px] bg-black/[0.05] sm:h-[320px]" />,
});

const field =
  "h-12 w-full rounded-[14px] bg-[var(--sf-surface)] px-3.5 text-[15px] text-[#1a1714] ring-1 ring-black/15 placeholder:text-[#8a8279] focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)] aria-[invalid=true]:ring-[#b42318]";
const primary =
  "inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[var(--sf-accent)] px-6 text-[15px] font-semibold text-[var(--sf-on-accent)] transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45";
const secondary =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full px-4 text-[14px] font-semibold ring-1 ring-black/15 transition hover:ring-black/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]";

function Notice({ tone = "warn", children, role = "status" }: { tone?: "warn" | "info" | "error"; children: ReactNode; role?: "status" | "alert" }) {
  const styles =
    tone === "error"
      ? "bg-[#fdf0ec] text-[#9a3412]"
      : tone === "info"
        ? "bg-black/[0.04] text-[#3d3731]"
        : "bg-[#fff6e6] text-[#7a4a00]";
  return (
    <div role={role} className={`flex gap-2.5 rounded-[14px] px-3.5 py-3 text-[14px] leading-snug ${styles}`}>
      {tone === "info" ? null : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function NoticeList({ items, tone = "warn" }: { items: CheckoutNotice[]; tone?: "warn" | "error" | "info" }) {
  if (!items.length) return null;
  return (
    <div className="grid gap-2">
      {items.map((b) => (
        <Notice key={b.code} tone={tone}>
          {b.message}
        </Notice>
      ))}
    </div>
  );
}

function Stepper({ step, maxReached, fulfillment, go }: { step: StepNumber; maxReached: StepNumber; fulfillment: FulfillmentMode | null; go: (n: StepNumber) => void }) {
  return (
    <nav aria-label="Pasos de la compra">
      {/* En celular se desplaza en horizontal: enfocable para poder desplazarlo con el teclado. */}
      <ol tabIndex={0} className="flex items-center gap-1.5 overflow-x-auto pb-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] sm:gap-2">
        {STEPS.map(({ n }) => {
          const current = n === step;
          const done = n < step || n <= maxReached;
          const reachable = n <= maxReached && n !== step;
          const label = stepTitle(n, fulfillment);
          const inner = (
            <>
              <span
                aria-hidden="true"
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${
                  current
                    ? "bg-[var(--sf-accent)] text-[var(--sf-on-accent)]"
                    : done
                      ? "bg-[var(--sf-accent)]/15 text-[var(--sf-accent)]"
                      : "bg-black/[0.06] text-[#6b645c]"
                }`}
              >
                {n < step ? <Check className="h-3.5 w-3.5" /> : n}
              </span>
              <span className={`whitespace-nowrap text-[13px] ${current ? "font-semibold text-[#1a1714]" : "text-[#5e574f]"}`}>{label}</span>
            </>
          );
          return (
            <li key={n} className="flex items-center gap-1.5 sm:gap-2">
              {reachable ? (
                <button type="button" onClick={() => go(n)} className="flex items-center gap-1.5 rounded-full py-1 pr-2 hover:bg-black/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]">
                  {inner}
                  <span className="sr-only">(volver a este paso)</span>
                </button>
              ) : (
                <span aria-current={current ? "step" : undefined} className="flex items-center gap-1.5 py-1 pr-2">
                  {inner}
                </span>
              )}
              {n < 5 ? <span aria-hidden="true" className="h-px w-3 shrink-0 bg-black/15 sm:w-5" /> : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * Aviso de recálculo, separado de los importes: mientras la tienda recotiza,
 * los precios se siguen leyendo con su contraste normal (nada de opacidad
 * sobre el texto) y este indicador avisa que pueden cambiar.
 */
function QuoteUpdating({ busy, className = "" }: { busy: boolean; className?: string }) {
  return (
    <p role="status" className={`min-h-[18px] text-[12.5px] font-medium text-[#5e574f] ${className}`}>
      {busy ? (
        <span className="inline-flex items-center gap-1.5">
          <RefreshCw className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
          Actualizando precios…
        </span>
      ) : null}
    </p>
  );
}

/**
 * C5.4 — ¿Para quién es el pedido? Queda guardado con el pedido y no se puede
 * cambiar después: decide a qué celular se manda el código si más adelante
 * alguien quiere sumar la compra a Mi Flikker.
 */
export function OrderedForChoice({ value, onChange, error }: { value: "SELF" | "OTHER" | null; onChange: (v: "SELF" | "OTHER") => void; error?: string }) {
  const id = useId();
  const options = [
    { v: "SELF" as const, label: "Para mí", hint: "Los datos de contacto son tuyos." },
    { v: "OTHER" as const, label: "Para otra persona", hint: "Un regalo, o lo recibe o retira alguien más." },
  ];
  return (
    <fieldset className="grid gap-2" aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`}>
      <legend className="mb-1 text-[14px] font-semibold">¿Para quién es el pedido?</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <label
            key={o.v}
            htmlFor={`${id}-${o.v}`}
            className={`flex cursor-pointer items-start gap-2.5 rounded-[14px] p-3 ring-1 transition ${
              value === o.v ? "bg-[var(--sf-accent)]/[0.06] ring-2 ring-[var(--sf-accent)]" : "ring-black/15 hover:ring-black/30"
            }`}
          >
            <input
              id={`${id}-${o.v}`}
              type="radio"
              required
              name={`${id}-ordered-for`}
              className="mt-1 h-4 w-4 shrink-0 accent-[var(--sf-accent)]"
              checked={value === o.v}
              onChange={() => onChange(o.v)}
            />
            <span className="grid gap-0.5">
              <span className="text-[14px] font-semibold">{o.label}</span>
              <span className="text-[12.5px] text-[#5e574f]">{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <p id={`${id}-help`} className="text-[12.5px] text-[#5e574f]">
        El celular que dejes como tuyo puede usarse después para sumar esta compra a Mi Flikker.
      </p>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-[13px] font-medium text-[#b42318]">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

export function Summary({ quote, currency, busy, links }: { quote: CheckoutQuote | null; currency: string; busy: boolean; links: StorefrontLinks }) {
  const cart = useCart();
  const lines = quote?.cart.lines ?? [];
  const delivery = quote?.fulfillment === "DELIVERY" ? quote.delivery : null;
  const shipping =
    quote?.fulfillment === "PICKUP"
      ? "Sin costo (retiro)"
      : delivery?.fee
        ? delivery.freeShippingApplied
          ? "Gratis"
          : formatMoney(delivery.fee, currency)
        : "Se calcula con tu dirección";
  return (
    <div className="rounded-[22px] bg-[var(--sf-surface)] p-5 ring-1 ring-black/[0.07]">
      <div className="flex items-center justify-between gap-3">
        <h2 className="sf-display text-[18px] font-semibold">Tu pedido</h2>
        <button type="button" onClick={() => cart?.setOpen(true)} className="text-[13px] font-semibold text-[var(--sf-accent)] underline-offset-2 hover:underline">
          Editar carrito
        </button>
      </div>
      <ul className="mt-3 grid gap-3" aria-label="Productos">
        {lines.map((l) => (
          <li key={l.key} className="flex justify-between gap-3 text-[14px]">
            <div className="min-w-0">
              <p className="font-medium">
                <span className="tabular-nums">{l.quantity} ×</span> {l.name ?? "Producto no disponible"}
              </p>
              {l.variantName || l.options.length ? (
                <p className="text-[12.5px] text-[#6b645c]">{[l.variantName, ...l.options.map((o) => o.name)].filter(Boolean).join(" · ")}</p>
              ) : null}
              {l.status !== "OK" ? <p className="text-[12.5px] font-semibold text-[#9a3412]">{l.status === "INVALID" ? "Revisá tu elección" : "No disponible"}</p> : null}
            </div>
            <span className="shrink-0 tabular-nums">{l.total ? formatMoney(l.total, currency) : "—"}</span>
          </li>
        ))}
      </ul>
      <QuoteUpdating busy={busy} className="mt-3" />
      <dl className="mt-2 grid gap-1.5 border-t border-black/[0.07] pt-3 text-[14px]" aria-busy={busy}>
        <div className="flex justify-between gap-3">
          <dt>Subtotal</dt>
          <dd className="tabular-nums">{quote ? formatMoney(quote.totals.subtotal, currency) : "—"}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt>Envío</dt>
          <dd className="text-right tabular-nums">{quote ? shipping : "—"}</dd>
        </div>
        <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-black/[0.07] pt-2">
          <dt className="text-[15px] font-semibold">Total</dt>
          <dd aria-live="polite" className="sf-display text-[22px] font-semibold tabular-nums tracking-[-0.02em]">
            {quote ? formatMoney(quote.totals.total, currency) : "—"}
          </dd>
        </div>
      </dl>
      <p className="mt-1 text-[12px] text-[#6b645c]">Precios y envío calculados por la tienda.</p>
      {quote?.minimum.amount && !quote.minimum.met ? (
        <p className="mt-2 text-[12.5px] font-medium text-[#9a3412]">
          Pedido mínimo {formatMoney(quote.minimum.amount, currency)}.{" "}
          <Link href={links.home} className="underline underline-offset-2">
            Sumar productos
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/** Pedido confirmado. Sin datos personales en pantalla ni en la URL. */
export function OrderPlaced({ order, store, links }: { order: PlacedOrder; store: StorefrontStore; links: StorefrontLinks }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  const readyAt = order.estimatedReadyAt
    ? new Intl.DateTimeFormat("es-UY", { hour: "2-digit", minute: "2-digit", timeZone: store.timezone || undefined }).format(new Date(order.estimatedReadyAt))
    : null;
  return (
    <div className="mx-auto max-w-[620px] px-4 py-12 sm:py-16">
      <div className="rounded-[24px] bg-[var(--sf-surface)] p-6 text-center ring-1 ring-black/[0.07] sm:p-8">
        <CircleCheck className="mx-auto h-12 w-12 text-[var(--sf-accent)]" aria-hidden="true" />
        <h1 ref={headingRef} tabIndex={-1} className="mt-4 sf-display text-[26px] font-semibold tracking-[-0.02em] focus:outline-none sm:text-[30px]">
          {order.test ? `Pedido de prueba #${order.number} creado` : `¡Listo! Tu pedido #${order.number} está confirmado`}
        </h1>
        <p className="mx-auto mt-2 max-w-[44ch] text-[15px] text-[#5e574f]">
          {order.test
            ? "Ya está en Commerce → Pedidos, esperando que lo aceptes. No se cobró nada ni se le avisó a nadie."
            : `${store.name} tiene que aceptarlo. Te va a avisar por el celular que dejaste.`}
        </p>
        <dl className="mx-auto mt-6 grid max-w-[360px] gap-2 text-left text-[14px]">
          <div className="flex justify-between gap-3">
            <dt className="text-[#6b645c]">Número</dt>
            <dd className="font-semibold tabular-nums">#{order.number}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-[#6b645c]">Total</dt>
            <dd className="font-semibold tabular-nums">{formatMoney(order.total, order.currency)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-[#6b645c]">Pago</dt>
            <dd>{paymentLabel(order.paymentMethod)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-[#6b645c]">{order.fulfillment === "PICKUP" ? "Retiro" : "Entrega"}</dt>
            <dd>{readyAt ? `Estimado ${readyAt}` : "Lo antes posible"}</dd>
          </div>
        </dl>
        <OrderReceipt order={order} store={store} trackingPath={order.trackingToken ? trackHref(links, order.trackingToken) : null} />
        <div className="mt-7 flex flex-col items-center justify-center gap-2 sm:flex-row">
          {order.trackingToken ? (
            <Link href={trackHref(links, order.trackingToken)} className={primary}>
              Seguir mi pedido
            </Link>
          ) : null}
          {order.test && links.ordersPanel ? (
            <a href={`${links.ordersPanel}?pedido=${order.id}`} className={secondary}>
              Gestionarlo en Pedidos
            </a>
          ) : null}
          <Link href={links.home} className={secondary}>
            Volver a la tienda
          </Link>
        </div>
      </div>
    </div>
  );
}

function hoursText(hours: { open: string; close: string }[]): string {
  return hours.length ? hours.map((h) => `${h.open} a ${h.close}`).join(" y ") : "Hoy no abre";
}

export default function CheckoutView({ store, links }: { store: StorefrontStore; links: StorefrontLinks }) {
  const cart = useCart();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const id = useId();
  const [form, setForm] = useState<CheckoutForm>(EMPTY_FORM);
  const [maxReached, setMaxReached] = useState<StepNumber>(1);
  const [touched, setTouched] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const requested = Number(params.get("paso"));
  const step: StepNumber = (requested >= 1 && requested <= 5 ? Math.min(requested, maxReached) : 1) as StepNumber;

  // Un paso al que todavía no se llegó (URL escrita a mano o recarga) vuelve al último alcanzado.
  useEffect(() => {
    if (params.get("paso") && requested !== step) router.replace(`${pathname}?paso=${step}`, { scroll: false });
  }, [params, requested, step, pathname, router]);

  const go = useCallback(
    (n: StepNumber) => {
      setMaxReached((m) => (n > m ? n : m) as StepNumber);
      router.push(`${pathname}?paso=${n}`, { scroll: false });
    },
    [pathname, router],
  );

  // Al cambiar de paso, el foco va al título (lectores de pantalla y teclado).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    headingRef.current?.focus();
    headingRef.current?.scrollIntoView({ block: "nearest" });
  }, [step]);

  const state = cart?.state;
  const payload = useMemo(() => (state ? checkoutPayload(state, form, maxReached) : null), [state, form, maxReached]);
  const enabled = Boolean(cart?.ready && state && state.lines.length > 0);
  const { quote, status, error, fresh, retry } = useCheckoutQuote(links.checkoutQuote, state ?? { v: 1, lines: [], updatedAt: 0 }, payload, enabled);
  const busy = enabled && !fresh && status !== "error";
  const currency = quote?.currency ?? store.currency;
  const placement = usePlaceOrder(links.checkoutPlace);
  // C5.2 — Sesión de comprador de esta tienda (solo en su host propio). Si ya
  // existía al entrar, precarga una vez y solo los campos vacíos.
  const buyerSession = useBuyerSession(links.buyerApi, (b) =>
    setForm((f) => ({
      ...f,
      buyer: prefillSelf(f.buyer, { name: b.name ?? "", phone: localPhone(b.phoneE164), email: b.email ?? "" }),
    })),
  );

  if (placement.state.status === "placed") {
    return <OrderPlaced order={placement.state.order} store={store} links={links} />;
  }
  if (!cart) return null;
  if (!cart.ready) {
    return <div className="mx-auto h-[60vh] max-w-[1100px] animate-pulse px-4 py-10" aria-busy="true" aria-label="Cargando tu carrito" />;
  }
  if (cart.state.lines.length === 0) {
    return (
      <div className="mx-auto flex max-w-[560px] flex-col items-center px-4 py-20 text-center">
        <ShoppingBag className="h-10 w-10 text-[#8a8279]" aria-hidden="true" />
        <h1 className="mt-4 sf-display text-[26px] font-semibold">Tu carrito está vacío</h1>
        <p className="mt-2 text-[15px] text-[#5e574f]">Agregá productos para seguir con la compra.</p>
        <Link href={links.home} className={`${primary} mt-6`}>
          Ver productos
        </Link>
      </div>
    );
  }

  const set = (patch: Partial<CheckoutForm>) => setForm((f) => ({ ...f, ...patch }));
  const buyerErrors = validateBuyer(form.buyer);
  const showBuyerErrors = touched;
  const ups = priceChanges(cart.state, cart.quote).filter((c) => c.direction === "up");
  const general = generalBlockers(quote);
  const stepBlockers = blockersFor(quote, step);
  const advance = canAdvance(step, form, quote, fresh);

  const next = () => {
    if (step === 1) {
      setTouched(true);
      if (Object.keys(buyerErrors).length) {
        document.getElementById(`${id}-${Object.keys(buyerErrors)[0]}`)?.focus();
        return;
      }
    }
    if (!canAdvance(step, form, quote, fresh) && step !== 1) return;
    go((step + 1) as StepNumber);
  };

  const footer = (label = "Continuar") => (
    <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
      {step > 1 ? (
        <button type="button" onClick={() => go((step - 1) as StepNumber)} className={secondary}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Volver
        </button>
      ) : (
        <Link href={links.home} className={secondary}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Seguir comprando
        </Link>
      )}
      <button type="button" onClick={next} disabled={step !== 1 && !advance} className={primary}>
        {step !== 1 && busy ? "Calculando…" : label}
      </button>
    </div>
  );

  return (
    <div className="mx-auto max-w-[1100px] px-4 pb-10 pt-6 sm:px-6 sm:pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sf-display text-[28px] font-semibold tracking-[-0.02em] sm:text-[32px]">Finalizar compra</h1>
        {quote?.demo ? (
          <span className="rounded-full bg-amber-100 px-3 py-1 text-[12.5px] font-semibold text-amber-900">Vista previa: pedidos de prueba</span>
        ) : null}
      </div>
      <div className="mt-4">
        <Stepper step={step} maxReached={maxReached} fulfillment={form.fulfillment} go={go} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="min-w-0">
          {status === "error" ? (
            <div className="mb-4">
              <Notice tone="error" role="alert">
                <span>{error}</span>{" "}
                <button type="button" onClick={retry} className="inline-flex items-center gap-1 font-semibold underline underline-offset-2">
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Reintentar
                </button>
              </Notice>
            </div>
          ) : null}
          {general.length ? (
            <div className="mb-4">
              <NoticeList items={general} tone="error" />
            </div>
          ) : null}

          <section aria-labelledby={`${id}-title`} className="rounded-[22px] bg-[var(--sf-surface)] p-5 ring-1 ring-black/[0.07] sm:p-6">
            <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1} className="sf-display text-[21px] font-semibold focus:outline-none">
              {step}. {stepTitle(step, form.fulfillment)}
            </h2>

            {step === 1 ? (
              <div className="mt-4 grid gap-4">
                {links.buyerApi ? (
                  <BuyerLogin
                    buyerApi={links.buyerApi}
                    storeName={store.name}
                    onlineStamps={Boolean(quote?.loyalty.onlineStamps)}
                    session={buyerSession}
                    onIdentified={(b) =>
                      // Precarga sin pisar lo que el comprador ya escribió; todo sigue editable.
                      set({
                        buyer: prefillSelf(form.buyer, { name: b.name ?? "", phone: localPhone(b.phoneE164), email: b.email ?? "" }),
                      })
                    }
                    onLoggedOut={() => undefined}
                    notice={connectNotice(params.get("miflikker"))}
                  />
                ) : null}
                <p className="text-[14px] text-[#5e574f]">
                  {buyerSession.state.status === "identified"
                    ? "Datos de contacto de este pedido: podés cambiarlos."
                    : "Comprás como invitado: solo necesitamos cómo llamarte y un celular para coordinar el pedido."}
                </p>
                <OrderedForChoice
                  value={form.buyer.orderedFor}
                  onChange={(orderedFor) => set({ buyer: chooseOrderedFor(form.buyer, orderedFor) })}
                  error={showBuyerErrors ? buyerErrors.orderedFor : undefined}
                />
                {form.buyer.orderedFor ? (
                  <>
                <div className="grid gap-1.5">
                  <label htmlFor={`${id}-name`} className="text-[14px] font-semibold">
                    {form.buyer.orderedFor === "OTHER" ? "Nombre de quien recibe o retira" : "Nombre"}
                  </label>
                  <input
                    id={`${id}-name`}
                    className={field}
                    autoComplete="name"
                    maxLength={80}
                    value={form.buyer.name}
                    onChange={(e) => set({ buyer: { ...form.buyer, name: e.target.value } })}
                    aria-invalid={showBuyerErrors && Boolean(buyerErrors.name)}
                    aria-describedby={showBuyerErrors && buyerErrors.name ? `${id}-name-error` : undefined}
                  />
                  {showBuyerErrors && buyerErrors.name ? (
                    <p id={`${id}-name-error`} className="text-[13px] font-medium text-[#b42318]">
                      {buyerErrors.name}
                    </p>
                  ) : null}
                </div>
                <div className="grid gap-1.5">
                  <label htmlFor={`${id}-phone`} className="text-[14px] font-semibold">
                    {form.buyer.orderedFor === "OTHER" ? "Celular de quien recibe o retira" : "Tu celular"}
                  </label>
                  <input
                    id={`${id}-phone`}
                    className={field}
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="099 123 456"
                    maxLength={32}
                    value={form.buyer.phone}
                    onChange={(e) => set({ buyer: { ...form.buyer, phone: e.target.value } })}
                    aria-invalid={showBuyerErrors && Boolean(buyerErrors.phone)}
                    aria-describedby={`${id}-phone-help${showBuyerErrors && buyerErrors.phone ? ` ${id}-phone-error` : ""}`}
                  />
                  <p id={`${id}-phone-help`} className="text-[12.5px] text-[#6b645c]">
                    {form.buyer.orderedFor === "OTHER"
                      ? "Lo usamos para coordinar la entrega o el retiro con esa persona."
                      : "Para avisarte cuando tu pedido esté listo o si hay que coordinar algo."}
                  </p>
                  {showBuyerErrors && buyerErrors.phone ? (
                    <p id={`${id}-phone-error`} className="text-[13px] font-medium text-[#b42318]">
                      {buyerErrors.phone}
                    </p>
                  ) : null}
                </div>
                <div className="grid gap-1.5">
                  <label htmlFor={`${id}-email`} className="text-[14px] font-semibold">
                    Email <span className="font-normal text-[#6b645c]">(opcional)</span>
                  </label>
                  <input
                    id={`${id}-email`}
                    className={field}
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    maxLength={254}
                    value={form.buyer.email}
                    onChange={(e) => set({ buyer: { ...form.buyer, email: e.target.value } })}
                    aria-invalid={showBuyerErrors && Boolean(buyerErrors.email)}
                    aria-describedby={showBuyerErrors && buyerErrors.email ? `${id}-email-error` : undefined}
                  />
                  {showBuyerErrors && buyerErrors.email ? (
                    <p id={`${id}-email-error`} className="text-[13px] font-medium text-[#b42318]">
                      {buyerErrors.email}
                    </p>
                  ) : null}
                </div>
                {form.buyer.orderedFor === "OTHER" && buyerSession.state.status !== "identified" ? (
                  <div className="grid gap-1.5">
                    <label htmlFor={`${id}-own-phone`} className="text-[14px] font-semibold">
                      Tu celular <span className="font-normal text-[#6b645c]">(opcional)</span>
                    </label>
                    <input
                      id={`${id}-own-phone`}
                      className={field}
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      placeholder="099 123 456"
                      maxLength={32}
                      value={form.buyer.purchaserPhone}
                      onChange={(e) => set({ buyer: { ...form.buyer, purchaserPhone: e.target.value } })}
                      aria-invalid={showBuyerErrors && Boolean(buyerErrors.purchaserPhone)}
                      aria-describedby={`${id}-own-phone-help${showBuyerErrors && buyerErrors.purchaserPhone ? ` ${id}-own-phone-error` : ""}`}
                    />
                    <p id={`${id}-own-phone-help`} className="text-[12.5px] text-[#6b645c]">
                      Si después querés sumar esta compra a Mi Flikker, te mandamos el código a este número (nunca al de quien recibe). No se lo mostramos a nadie.
                    </p>
                    {showBuyerErrors && buyerErrors.purchaserPhone ? (
                      <p id={`${id}-own-phone-error`} className="text-[13px] font-medium text-[#b42318]">
                        {buyerErrors.purchaserPhone}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                  </>
                ) : null}
                {quote ? <p className="text-[12.5px] text-[#6b645c]">{quote.consent.orderNotice}</p> : null}
                {footer()}
              </div>
            ) : null}

            {step === 2 && quote ? (
              <fieldset className="mt-4 grid gap-3">
                <legend className="sr-only">¿Cómo querés recibir tu pedido?</legend>
                {(["PICKUP", "DELIVERY"] as const).map((mode) => {
                  const op = quote.operation.modes[mode];
                  if (!op.enabled) return null;
                  const checked = form.fulfillment === mode;
                  const Icon = mode === "PICKUP" ? Store : Bike;
                  return (
                    <label
                      key={mode}
                      className={`flex cursor-pointer gap-3 rounded-[18px] p-4 ring-1 transition ${
                        checked ? "bg-[var(--sf-accent)]/[0.06] ring-2 ring-[var(--sf-accent)]" : "ring-black/12 hover:ring-black/25"
                      } ${op.available ? "" : "cursor-not-allowed opacity-60"}`}
                    >
                      <input
                        type="radio"
                        name={`${id}-mode`}
                        className="mt-1 h-4 w-4 accent-[var(--sf-accent)]"
                        checked={checked}
                        disabled={!op.available}
                        onChange={() => setForm((f) => chooseFulfillment(f, mode))}
                      />
                      <span className="min-w-0">
                        <span className="flex items-center gap-2 text-[15px] font-semibold">
                          <Icon className="h-4 w-4" aria-hidden="true" />
                          {mode === "PICKUP" ? "Retiro en el local" : "Delivery"}
                        </span>
                        <span className="mt-0.5 block text-[13.5px] text-[#5e574f]">
                          {op.available
                            ? mode === "PICKUP"
                              ? `${quote.store.address ?? "En el local"}${store.fulfillment.prepTimeMinutes ? ` · listo en unos ${store.fulfillment.prepTimeMinutes} min` : ""}`
                              : "Lo lleva el comercio. El costo depende de tu barrio."
                            : op.reason}
                        </span>
                      </span>
                    </label>
                  );
                })}
                {!quote.operation.modes.PICKUP.enabled && !quote.operation.modes.DELIVERY.enabled ? (
                  <Notice tone="error">Esta tienda todavía no tiene formas de entrega habilitadas.</Notice>
                ) : null}
                <NoticeList items={stepBlockers.filter((b) => b.code !== "FULFILLMENT_REQUIRED")} />
                {footer()}
              </fieldset>
            ) : null}

            {step === 3 && quote && form.fulfillment === "PICKUP" ? (
              <div className="mt-4 grid gap-4">
                <div className="grid gap-3 rounded-[18px] bg-black/[0.03] p-4 text-[14.5px]">
                  <p className="flex gap-2">
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sf-accent)]" aria-hidden="true" />
                    <span>
                      <span className="font-semibold">Dónde retirás: </span>
                      {quote.pickup?.address ?? "Consultá la dirección con el comercio."}
                    </span>
                  </p>
                  <p>
                    <span className="font-semibold">Horario de retiro hoy: </span>
                    {hoursText(quote.pickup?.hoursToday ?? [])}
                  </p>
                  {quote.pickup?.readyInMinutes ? (
                    <p>
                      <span className="font-semibold">Tiempo estimado: </span>
                      unos {quote.pickup.readyInMinutes} minutos desde que el comercio acepta tu pedido.
                    </p>
                  ) : null}
                  {quote.pickup?.instructions ? (
                    <p>
                      <span className="font-semibold">Indicaciones: </span>
                      {quote.pickup.instructions}
                    </p>
                  ) : null}
                </div>
                <p className="text-[13px] text-[#6b645c]">Los pedidos programados todavía no están disponibles: tu pedido se prepara lo antes posible.</p>
                {footer()}
              </div>
            ) : null}

            {step === 3 && quote && form.fulfillment === "DELIVERY" ? (
              <AddressStep form={form} setForm={setForm} quote={quote} fresh={fresh} links={links} store={store} footer={footer()} onSwitchToPickup={() => {
                setForm((f) => chooseFulfillment(f, "PICKUP"));
                go(2);
              }} />
            ) : null}

            {step === 4 && quote ? (
              <div className="mt-4 grid gap-4">
                <fieldset className="grid gap-3">
                  <legend className="mb-1 text-[14px] text-[#5e574f]">
                    {form.fulfillment === "PICKUP" ? "Medios disponibles para retiro" : "Medios disponibles para delivery"}
                  </legend>
                  {quote.payment.options.map((o) => {
                    const checked = form.paymentMethod === o.code;
                    const Icon = o.code === "MERCADO_PAGO" ? CreditCard : Banknote;
                    return (
                      <label
                        key={o.code}
                        className={`flex gap-3 rounded-[18px] p-4 ring-1 transition ${
                          checked ? "bg-[var(--sf-accent)]/[0.06] ring-2 ring-[var(--sf-accent)]" : "ring-black/12 hover:ring-black/25"
                        } ${o.selectable ? "cursor-pointer" : "cursor-not-allowed opacity-60"}`}
                      >
                        <input
                          type="radio"
                          name={`${id}-pay`}
                          className="mt-1 h-4 w-4 accent-[var(--sf-accent)]"
                          checked={checked}
                          disabled={!o.selectable}
                          onChange={() => set({ paymentMethod: o.code as PaymentMethodCode })}
                        />
                        <span>
                          <span className="flex items-center gap-2 text-[15px] font-semibold">
                            <Icon className="h-4 w-4" aria-hidden="true" />
                            {o.label}
                          </span>
                          <span className="mt-0.5 block text-[13.5px] text-[#5e574f]">{o.description}</span>
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
                <NoticeList items={stepBlockers.filter((b) => b.code !== "PAYMENT_METHOD_REQUIRED")} tone="error" />
                <div className="grid gap-1.5">
                  <label htmlFor={`${id}-notes`} className="text-[14px] font-semibold">
                    Nota para el comercio <span className="font-normal text-[#6b645c]">(opcional)</span>
                  </label>
                  <textarea
                    id={`${id}-notes`}
                    rows={3}
                    maxLength={500}
                    value={form.notes}
                    onChange={(e) => set({ notes: e.target.value })}
                    placeholder="Por ejemplo: sin cebolla, o tocar el timbre 2."
                    className={`${field} h-auto py-3`}
                  />
                </div>
                {footer("Revisar el pedido")}
              </div>
            ) : null}

            {step === 5 && quote ? (
              <ReviewStep
                quote={quote}
                form={form}
                setForm={setForm}
                go={go}
                ups={ups.length > 0}
                onAcceptPrices={cart.acceptPrices}
                fresh={fresh}
                busy={busy}
                placeState={placement.state}
                onPlace={async () => {
                  if (!payload) return;
                  const order = await placement.place({ ...payload, acceptedQuoteHash: quote.quoteHash });
                  if (order) {
                    // El carrito ya es un pedido: se vacía (sin datos personales guardados).
                    cart.clear();
                  } else {
                    // Algo cambió (precio, stock, horario): se vuelve a cotizar y la persona
                    // acepta el total nuevo antes de reintentar.
                    retry();
                  }
                }}
              />
            ) : null}

            {step > 1 && !quote ? <p className="mt-4 text-[14px] text-[#5e574f]">Calculando…</p> : null}
          </section>
        </div>

        <aside aria-label="Resumen del pedido" className="lg:sticky lg:top-24">
          <Summary quote={quote} currency={currency} busy={busy} links={links} />
        </aside>
      </div>
    </div>
  );
}

export function AddressStep({
  form,
  setForm,
  quote,
  fresh,
  links,
  store,
  footer,
  onSwitchToPickup,
}: {
  form: CheckoutForm;
  setForm: (fn: (f: CheckoutForm) => CheckoutForm) => void;
  quote: CheckoutQuote;
  fresh: boolean;
  links: StorefrontLinks;
  store: StorefrontStore;
  footer: ReactNode;
  onSwitchToPickup: () => void;
}) {
  const id = useId();
  const [q, setQ] = useState(form.point?.addressText ?? "");
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<CheckoutAddressResult | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [fitKey, setFitKey] = useState("0");
  const point = form.point;
  const delivery = quote.delivery;

  async function search(event: React.FormEvent) {
    event.preventDefault();
    const text = q.trim();
    if (text.length < 3) {
      setSearchError("Escribí la calle y el número.");
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const res = await fetch(links.checkoutAddress, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ q: text.slice(0, 160) }),
      });
      if (!res.ok) throw new Error(res.status === 429 ? "Demasiadas búsquedas seguidas. Esperá un momento." : "No pudimos buscar la dirección.");
      const data = (await res.json()) as CheckoutAddressResult;
      setResult(data);
      if (data.results.length === 1) choose(data.results[0]);
    } catch (caught) {
      setSearchError(caught instanceof TypeError ? "Sin conexión: no pudimos buscar la dirección." : (caught as Error).message);
    } finally {
      setSearching(false);
    }
  }

  function choose(r: CheckoutAddressResult["results"][number]) {
    setForm((f) => ({
      ...f,
      point: { lat: r.lat, lng: r.lng, addressText: r.label, confirmed: !r.needsConfirmation, needsConfirmation: r.needsConfirmation },
    }));
    setFitKey(`${r.lat},${r.lng}`);
  }

  const moved = (p: { lat: number; lng: number }) =>
    setForm((f) => ({
      ...f,
      point: {
        lat: p.lat,
        lng: p.lng,
        addressText: f.point?.addressText || q.trim() || "Punto marcado en el mapa",
        // Mover el pin siempre pide confirmar de nuevo.
        confirmed: false,
        needsConfirmation: true,
      },
    }));

  const statusText =
    !point
      ? null
      : !point.confirmed
        ? null
        : !fresh
          ? "Verificando cobertura…"
          : null;

  return (
    <div className="mt-4 grid gap-4">
      <form onSubmit={search} className="grid gap-1.5" role="search">
        <label htmlFor={`${id}-q`} className="text-[14px] font-semibold">
          Dirección de entrega
        </label>
        <div className="flex gap-2">
          <input
            id={`${id}-q`}
            className={field}
            autoComplete="street-address"
            placeholder="Calle y número, por ejemplo: Benito Blanco 1000"
            maxLength={160}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-describedby={searchError ? `${id}-q-error` : undefined}
          />
          <button type="submit" className={`${primary} h-12 shrink-0 px-4`} disabled={searching}>
            <Search className="h-4 w-4" aria-hidden="true" />
            <span className="max-sm:sr-only">{searching ? "Buscando…" : "Buscar"}</span>
          </button>
        </div>
        {searchError ? (
          <p id={`${id}-q-error`} role="alert" className="text-[13px] font-medium text-[#b42318]">
            {searchError}
          </p>
        ) : null}
      </form>

      {result && result.status !== "FOUND" ? (
        <Notice>
          {result.status === "NOT_FOUND"
            ? "No encontramos esa dirección. Probá con calle y número, o marcá el punto en el mapa."
            : result.status === "INTERSECTION_UNRESOLVED"
              ? "No pudimos ubicar esa esquina. Marcá el punto en el mapa."
              : "La búsqueda no está disponible ahora. Marcá el punto en el mapa."}
        </Notice>
      ) : null}

      {result && result.results.length > 1 ? (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-[13.5px] text-[#5e574f]">Elegí tu dirección</legend>
          {result.results.map((r) => (
            <label key={`${r.lat},${r.lng}`} className="flex cursor-pointer gap-3 rounded-[14px] p-3 ring-1 ring-black/12 hover:ring-black/25">
              <input
                type="radio"
                name={`${id}-result`}
                className="mt-1 h-4 w-4 accent-[var(--sf-accent)]"
                checked={point?.lat === r.lat && point?.lng === r.lng}
                onChange={() => choose(r)}
              />
              <span className="text-[14px]">
                {r.label}
                {r.neighborhood ? <span className="block text-[12.5px] text-[#6b645c]">Barrio {r.neighborhood.name}</span> : null}
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}

      <div className="grid gap-2">
        <DeliveryMap point={point} center={quote.store.coordinates} onMove={moved} fitKey={fitKey} />
        <p className="text-[12.5px] text-[#6b645c]">
          {point ? "Si el pin no está en tu puerta, arrastralo o tocá el lugar correcto." : "También podés tocar el mapa para marcar dónde entregamos."}
          {result?.attribution ? ` ${result.attribution}` : ""}
        </p>
      </div>

      {point && !point.confirmed ? (
        <Notice>
          <p className="font-semibold">Confirmá el punto de entrega</p>
          <p className="mt-0.5">
            {point.needsConfirmation
              ? "La dirección es aproximada o el barrio no coincide. Revisá que el pin esté en tu puerta antes de seguir."
              : "Revisá que el pin esté en tu puerta."}
          </p>
          <button
            type="button"
            onClick={() => setForm((f) => (f.point ? { ...f, point: { ...f.point, confirmed: true } } : f))}
            className={`${secondary} mt-2 bg-[var(--sf-surface)]`}
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            Confirmar ubicación
          </button>
        </Notice>
      ) : null}

      {statusText ? <p role="status" className="text-[14px] text-[#5e574f]">{statusText}</p> : null}

      {point?.confirmed && fresh && delivery ? (
        delivery.status === "COVERED" ? (
          <div role="status" className="grid gap-1 rounded-[18px] bg-[#edf7f1] p-4 text-[14.5px] text-[#14532d]">
            <p className="flex items-center gap-2 font-semibold">
              <Check className="h-4 w-4" aria-hidden="true" />
              Llegamos a {delivery.neighborhood?.name ?? delivery.zone?.name}
            </p>
            <p>
              Envío: {delivery.freeShippingApplied ? "gratis" : formatMoney(delivery.fee ?? "0", quote.currency)}
              {delivery.zone && etaLabel(delivery.zone.etaMinMinutes, delivery.zone.etaMaxMinutes)
                ? ` · llega en ${etaLabel(delivery.zone.etaMinMinutes, delivery.zone.etaMaxMinutes)}`
                : ""}
            </p>
            {delivery.missingForFreeShipping ? (
              <p className="text-[13px]">Sumando {formatMoney(delivery.missingForFreeShipping, quote.currency)} el envío es gratis.</p>
            ) : null}
            {quote.minimum.amount ? (
              <p className="text-[13px]">
                Pedido mínimo: {formatMoney(quote.minimum.amount, quote.currency)}
                {quote.minimum.met ? "" : ` · te faltan ${formatMoney(quote.minimum.missing ?? "0", quote.currency)}`}
              </p>
            ) : null}
          </div>
        ) : delivery.status === "NOT_COVERED" || delivery.status === "OUTSIDE_AREA" ? (
          <Notice tone="error" role="alert">
            <p className="font-semibold">
              {delivery.status === "NOT_COVERED" && delivery.neighborhood
                ? `No hacemos envíos a ${delivery.neighborhood.name}`
                : "Esa dirección queda fuera de la zona de reparto"}
            </p>
            <p className="mt-0.5">Probá con otra dirección{quote.operation.modes.PICKUP.available ? " o retiralo en el local." : "."}</p>
            {quote.operation.modes.PICKUP.available ? (
              <button type="button" onClick={onSwitchToPickup} className={`${secondary} mt-2 bg-[var(--sf-surface)]`}>
                <Store className="h-4 w-4" aria-hidden="true" />
                Cambiar a retiro
              </button>
            ) : null}
          </Notice>
        ) : null
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <label htmlFor={`${id}-apt`} className="text-[14px] font-semibold">
            Apartamento o referencia <span className="font-normal text-[#6b645c]">(opcional)</span>
          </label>
          <input
            id={`${id}-apt`}
            className={field}
            maxLength={120}
            autoComplete="address-line2"
            value={form.apartment}
            onChange={(e) => {
              const apartment = e.target.value;
              setForm((f) => ({ ...f, apartment }));
            }}
          />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor={`${id}-ins`} className="text-[14px] font-semibold">
            Indicaciones para el repartidor <span className="font-normal text-[#6b645c]">(opcional)</span>
          </label>
          <input
            id={`${id}-ins`}
            className={field}
            maxLength={300}
            value={form.instructions}
            onChange={(e) => {
              const instructions = e.target.value;
              setForm((f) => ({ ...f, instructions }));
            }}
          />
        </div>
      </div>
      <p className="text-[13px] text-[#6b645c]">
        {store.fulfillment.prepTimeMinutes ? `Preparación: unos ${store.fulfillment.prepTimeMinutes} min. ` : ""}
        Los pedidos programados todavía no están disponibles: tu pedido sale lo antes posible.
      </p>
      {footer}
    </div>
  );
}

function SummaryBlock({ title, onEdit, children }: { title: string; onEdit?: () => void; children: ReactNode }) {
  return (
    <div className="grid gap-1 border-b border-black/[0.07] py-3.5 last:border-b-0">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[14px] font-semibold">{title}</h3>
        {onEdit ? (
          <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 text-[13px] font-semibold text-[var(--sf-accent)] underline-offset-2 hover:underline">
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            Editar<span className="sr-only"> {title.toLowerCase()}</span>
          </button>
        ) : null}
      </div>
      <div className="text-[14px] text-[#3d3731]">{children}</div>
    </div>
  );
}

export function ReviewStep({
  quote,
  form,
  setForm,
  go,
  ups,
  onAcceptPrices,
  fresh,
  busy,
  placeState = { status: "idle" },
  onPlace,
}: {
  quote: CheckoutQuote;
  form: CheckoutForm;
  setForm: (fn: (f: CheckoutForm) => CheckoutForm) => void;
  go: (n: StepNumber) => void;
  ups: boolean;
  onAcceptPrices: () => void;
  fresh: boolean;
  busy: boolean;
  placeState?: PlaceState;
  onPlace?: () => void;
}) {
  const id = useId();
  // Total que vio al llegar al resumen: si después cambia, se avisa.
  const [shownHash, setShownHash] = useState<string | null>(fresh ? quote.quoteHash : null);
  if (fresh && !shownHash) setShownHash(quote.quoteHash);
  const changed = Boolean(shownHash && fresh && quote.quoteHash !== shownHash);
  const placing = placeState.status === "placing";
  const failure = placeState.status === "failed" ? placeState.failure : null;
  const confirmable = Boolean(onPlace) && canConfirm({ quote, fresh, priceUps: ups, totalChangedUnseen: changed, placing });

  const s = quote.store;
  const w = quote.legal.withdrawal;
  const delivery = quote.fulfillment === "DELIVERY" ? quote.delivery : null;
  const emailGiven = Boolean(form.buyer.email.trim());

  function download() {
    const blob = new Blob([termsText(quote, new Date())], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `condiciones-${s.name.toLowerCase().replace(/[^a-z0-9]+/gi, "-")}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="mt-2 grid gap-4">
      {ups ? (
        <Notice tone="error" role="alert">
          <p className="font-semibold">Cambió el precio de algún producto</p>
          <p className="mt-0.5">El total ya está actualizado. Aceptá los precios nuevos para seguir.</p>
          <button type="button" onClick={onAcceptPrices} className={`${secondary} mt-2 bg-[var(--sf-surface)]`}>
            Aceptar precios nuevos
          </button>
        </Notice>
      ) : null}
      {changed ? (
        <Notice role="alert">
          El total cambió mientras revisabas (precio, disponibilidad o envío): ahora es {formatMoney(quote.totals.total, quote.currency)}.{" "}
          <button type="button" className="font-semibold underline underline-offset-2" onClick={() => setShownHash(quote.quoteHash)}>
            Acepto el total nuevo
          </button>
        </Notice>
      ) : null}
      <NoticeList items={quote.blockers.filter((b) => b.step !== "summary")} tone="error" />

      <div>
        <SummaryBlock title={form.buyer.orderedFor === "OTHER" ? "Para otra persona" : "Tus datos"} onEdit={() => go(1)}>
          <p>{form.buyer.name.trim()}</p>
          <p>{form.buyer.phone.trim()}</p>
          {emailGiven ? <p>{form.buyer.email.trim()}</p> : null}
          {form.buyer.orderedFor === "OTHER" && form.buyer.purchaserPhone.trim() ? <p>Tu celular: {form.buyer.purchaserPhone.trim()}</p> : null}
        </SummaryBlock>
        <SummaryBlock title={quote.fulfillment === "PICKUP" ? "Retiro" : "Entrega"} onEdit={() => go(quote.fulfillment === "PICKUP" ? 2 : 3)}>
          {quote.fulfillment === "PICKUP" ? (
            <>
              <p>Retirás en {quote.pickup?.address ?? "el local"}.</p>
              <p>Horario de retiro hoy: {hoursText(quote.pickup?.hoursToday ?? [])}.</p>
            </>
          ) : delivery?.address ? (
            <>
              <p>
                {delivery.address.text}
                {delivery.address.apartment ? ` · ${delivery.address.apartment}` : ""}
              </p>
              {delivery.neighborhood ? <p>Barrio {delivery.neighborhood.name}</p> : null}
              {delivery.address.instructions ? <p>Indicaciones: {delivery.address.instructions}</p> : null}
              <p>
                Envío {delivery.freeShippingApplied ? "gratis" : delivery.fee ? formatMoney(delivery.fee, quote.currency) : "—"}
                {delivery.zone && etaLabel(delivery.zone.etaMinMinutes, delivery.zone.etaMaxMinutes)
                  ? ` · llega en ${etaLabel(delivery.zone.etaMinMinutes, delivery.zone.etaMaxMinutes)}`
                  : ""}
              </p>
            </>
          ) : (
            <p>Falta la dirección.</p>
          )}
          <p className="text-[13px] text-[#6b645c]">Lo antes posible (todavía no hay pedidos programados).</p>
        </SummaryBlock>
        <SummaryBlock title="Pago" onEdit={() => go(4)}>
          <p>{quote.payment.selectedLabel ?? "Falta elegir el medio de pago."}</p>
          {quote.notes ? <p className="text-[13px] text-[#6b645c]">Nota: {quote.notes}</p> : null}
        </SummaryBlock>
        <SummaryBlock title="Comercio">
          <p className="font-medium">{s.name}</p>
          {s.legalName ? <p>{s.legalName}</p> : null}
          {[s.address, s.city, s.region].filter(Boolean).length ? <p>{[s.address, s.city, s.region].filter(Boolean).join(", ")}</p> : null}
          {s.phone ? <p>Tel. {s.phone}</p> : null}
          {s.email ? <p>{s.email}</p> : null}
        </SummaryBlock>
      </div>

      <section aria-labelledby={`${id}-terms`} className="grid gap-3 rounded-[18px] bg-black/[0.03] p-4">
        <h3 id={`${id}-terms`} className="text-[15px] font-semibold">
          Condiciones de compra
        </h3>
        <div className="grid gap-1 text-[14px]">
          <p className="font-semibold">Cancelación y devoluciones</p>
          <p className="text-[#3d3731]">{quote.legal.cancellation}</p>
        </div>
        <div className="grid gap-1 text-[14px]">
          <p className="font-semibold">Derecho de arrepentimiento</p>
          <p className="text-[#3d3731]">{w.summary}</p>
          {w.upcoming ? <p className="text-[13px] text-[#6b645c]">{w.upcoming}</p> : null}
        </div>
        <details className="group text-[14px]">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-semibold text-[var(--sf-accent)]">
            Ver todas las condiciones
            <ChevronDown className="h-4 w-4 transition group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="mt-2 grid gap-2 text-[#3d3731]">
            <ul className="list-disc space-y-1 pl-5">
              {w.details.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
            {w.exceptions.length ? (
              <>
                <p>{w.exceptionsNote}</p>
                <ul className="list-disc space-y-1 pl-5">
                  {w.exceptions.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </>
            ) : null}
            <p className="text-[13px]">
              Normativa:{" "}
              {w.sources.map((src, i) => (
                <span key={src.url}>
                  {i ? " · " : ""}
                  <a href={src.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                    {src.label}
                  </a>
                </span>
              ))}
            </p>
          </div>
        </details>
        <button type="button" onClick={download} className={`${secondary} justify-self-start bg-[var(--sf-surface)]`}>
          <Download className="h-4 w-4" aria-hidden="true" />
          Descargar las condiciones
        </button>
      </section>

      <fieldset className="grid gap-2.5">
        <legend className="mb-1 text-[14px] font-semibold">Promociones (opcional)</legend>
        <label className="flex cursor-pointer gap-3 text-[14px]">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--sf-accent)]"
            checked={form.consent.whatsapp}
            onChange={(e) => {
              const whatsapp = e.target.checked;
              setForm((f) => ({ ...f, consent: { ...f.consent, whatsapp } }));
            }}
          />
          <span>{quote.consent.whatsapp}</span>
        </label>
        {emailGiven ? (
          <label className="flex cursor-pointer gap-3 text-[14px]">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--sf-accent)]"
              checked={form.consent.email}
              onChange={(e) => {
                const email = e.target.checked;
                setForm((f) => ({ ...f, consent: { ...f.consent, email } }));
              }}
            />
            <span>{quote.consent.email}</span>
          </label>
        ) : null}
        <p className="text-[12.5px] text-[#6b645c]">{quote.consent.note}</p>
      </fieldset>

      <div className="grid gap-2 border-t border-black/[0.07] pt-4">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[15px] font-semibold">Total a pagar</span>
          <span aria-live="polite" aria-busy={busy} className="sf-display text-[26px] font-semibold tabular-nums tracking-[-0.02em]">
            {formatMoney(quote.totals.total, quote.currency)}
          </span>
        </div>
        <QuoteUpdating busy={busy} />
        {failure ? (
          <Notice tone="error" role="alert">
            {failure.message}
          </Notice>
        ) : null}
        <button
          type="button"
          disabled={!confirmable}
          aria-describedby={`${id}-soon`}
          aria-busy={placing}
          onClick={onPlace}
          className={`${primary} w-full`}
        >
          {placing ? "Confirmando…" : failure?.retryable ? "Reintentar" : quote.placeOrderLabel}
        </button>
        <p id={`${id}-soon`} className="text-center text-[13px] text-[#5e574f]">
          {!quote.ready || ups
            ? "Revisá lo marcado arriba para poder confirmar."
            : changed
              ? "Aceptá el total nuevo para confirmar."
              : !quote.canPlaceOrder
                ? "Todo está listo. Muy pronto vas a poder confirmar tu pedido."
                : quote.demo
                  ? "Es un pedido de prueba: aparece en Commerce → Pedidos para que lo gestiones. No se cobra ni se le avisa a nadie."
                  : "Al confirmar, el comercio recibe tu pedido. El pago se hace como elegiste."}
        </p>
        <button type="button" onClick={() => go(4)} className={`${secondary} justify-self-start`}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Volver
        </button>
      </div>
    </div>
  );
}
