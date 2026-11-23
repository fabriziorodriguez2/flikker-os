"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, Check, Phone, RefreshCw, Store, Truck } from "lucide-react";
import type { BuyerRequestType, RequestReceipt, StorefrontLinks, TrackingView } from "../contract";
import { trackApi } from "../contract";
import ClaimBox from "./claim-box";
import { formatMoney } from "../format";
import { availableRequests, dateLabel, etaText, nextPollMs, REQUEST_STATUS, REQUEST_TEXT, timeLabel } from "./tracking-model";

const primary =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[var(--sf-accent)] px-5 text-[15px] font-semibold text-[var(--sf-on-accent)] hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2 disabled:opacity-45";
const secondary =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full px-4 text-[14px] font-semibold ring-1 ring-black/15 hover:ring-black/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] disabled:opacity-45";
const card = "rounded-[22px] bg-[var(--sf-surface)] p-5 ring-1 ring-black/[0.07] sm:p-6";

type Load =
  | { kind: "loading" }
  | { kind: "ready"; view: TrackingView }
  | { kind: "missing" }
  | { kind: "expired" }
  | { kind: "unavailable" };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={card} aria-label={title}>
      <h2 className="text-[15px] font-semibold">{title}</h2>
      <div className="mt-3 text-[14px] text-[#3d3731]">{children}</div>
    </section>
  );
}

/**
 * C3.5 — Recuperar el enlace: número de pedido + teléfono o email del pedido.
 * La respuesta es siempre la misma (no revela si el pedido existe); el enlace
 * nuevo va SOLO al email del pedido. Sin email: lo reenvía el comercio, que
 * verifica antes. No hay verificación por SMS todavía y no se simula.
 */
export function RecoverForm({ endpoint }: { endpoint: string }) {
  const id = useId();
  const [number, setNumber] = useState("");
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <form
      className="mx-auto mt-6 grid max-w-[380px] gap-2 text-left"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            referrerPolicy: "no-referrer",
            body: JSON.stringify({ number: Number(number), contact }),
          });
          const data = (await res.json().catch(() => null)) as { message?: string } | null;
          setMessage(res.ok && data?.message ? data.message : "No pudimos procesarlo ahora. Probá de nuevo en unos minutos.");
        } catch {
          setMessage("Sin conexión. Probá de nuevo en un momento.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2 className="text-[15px] font-semibold">Recuperar mi enlace</h2>
      <label htmlFor={`${id}-n`} className="text-[13.5px] font-semibold">
        Número de pedido
      </label>
      <input
        id={`${id}-n`}
        inputMode="numeric"
        required
        pattern="[0-9]{1,8}"
        value={number}
        onChange={(e) => setNumber(e.target.value.replace(/D/g, ""))}
        className="h-11 rounded-[14px] bg-[var(--sf-surface)] px-3 text-[15px] ring-1 ring-black/15 focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)]"
      />
      <label htmlFor={`${id}-c`} className="text-[13.5px] font-semibold">
        Teléfono o email que usaste al comprar
      </label>
      <input
        id={`${id}-c`}
        required
        maxLength={254}
        autoComplete="tel"
        value={contact}
        onChange={(e) => setContact(e.target.value)}
        className="h-11 rounded-[14px] bg-[var(--sf-surface)] px-3 text-[15px] ring-1 ring-black/15 focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)]"
      />
      <button type="submit" className={`${primary} mt-1`} disabled={busy}>
        {busy ? "Enviando…" : "Enviarme el enlace"}
      </button>
      <p role="status" className="text-[13.5px] text-[#3d3731]">
        {message}
      </p>
    </form>
  );
}

/** Pasos del pedido: lista ordenada, el actual marcado para lectores de pantalla. */
export function Steps({ view, timeZone }: { view: TrackingView; timeZone?: string }) {
  return (
    <ol className="grid gap-0" aria-label="Avance del pedido">
      {view.steps.map((step, i) => (
        <li key={step.key} aria-current={step.state === "current" ? "step" : undefined} className="relative flex gap-3 pb-4 last:pb-0">
          {i < view.steps.length - 1 ? (
            <span aria-hidden="true" className={`absolute left-[11px] top-6 h-[calc(100%-18px)] w-0.5 ${step.state === "done" ? "bg-[var(--sf-accent)]" : "bg-black/10"}`} />
          ) : null}
          <span
            aria-hidden="true"
            className={`relative z-[1] flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
              step.state === "done"
                ? "bg-[var(--sf-accent)] text-[var(--sf-on-accent)]"
                : step.state === "current"
                  ? "bg-[var(--sf-surface)] text-[var(--sf-accent)] ring-2 ring-[var(--sf-accent)]"
                  : "bg-black/[0.06] text-[#6b645c]"
            }`}
          >
            {step.state === "done" ? <Check className="h-3.5 w-3.5" /> : i + 1}
          </span>
          <span className="flex min-w-0 flex-1 items-baseline justify-between gap-2">
            <span className={`text-[14.5px] ${step.state === "todo" ? "text-[#6b645c]" : "font-semibold text-[#1a1714]"}`}>
              {step.label}
              {step.state === "done" ? <span className="sr-only"> (hecho)</span> : step.state === "current" ? <span className="sr-only"> (próximo paso)</span> : null}
            </span>
            {step.at ? <span className="text-[12.5px] tabular-nums text-[#6b645c]">{timeLabel(step.at, timeZone)}</span> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

function RequestForm({
  type,
  onSubmit,
  onCancel,
}: {
  type: BuyerRequestType;
  onSubmit: (message: string) => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const text = REQUEST_TEXT[type];
  return (
    <form
      className="mt-3 grid gap-2 rounded-[16px] bg-black/[0.03] p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await onSubmit(message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3 className="text-[15px] font-semibold">{text.title}</h3>
      <p className="text-[13.5px] text-[#5e574f]">{text.hint}</p>
      <label htmlFor={`${id}-m`} className="text-[13.5px] font-semibold">
        Mensaje para el comercio {type === "WITHDRAWAL" ? "(opcional)" : ""}
      </label>
      <textarea
        id={`${id}-m`}
        rows={3}
        maxLength={500}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        className="w-full rounded-[14px] bg-[var(--sf-surface)] px-3 py-2 text-[15px] ring-1 ring-black/15 focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)]"
      />
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={busy}>
          {busy ? "Enviando…" : "Enviar"}
        </button>
        <button type="button" className={secondary} onClick={onCancel} disabled={busy}>
          Volver
        </button>
      </div>
    </form>
  );
}

export default function TrackingViewClient({
  token,
  links,
  timeZone,
  storeName,
  standalone = false,
}: {
  token: string;
  links: StorefrontLinks;
  timeZone?: string;
  storeName?: string;
  /** C3.5 — Tienda no publicada: sin enlaces a la tienda. */
  standalone?: boolean;
}) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [receipt, setReceipt] = useState<RequestReceipt | null>(null);
  const [form, setForm] = useState<BuyerRequestType | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const errors = useRef(0);
  const timer = useRef<number | null>(null);
  const endpoint = trackApi(links, token);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(endpoint, { cache: "no-store", credentials: "same-origin", referrerPolicy: "no-referrer" });
      if (res.status === 404) return setLoad({ kind: "missing" });
      if (res.status === 410) return setLoad({ kind: "expired" });
      // C3.5 — Seguimiento apagado del lado del servidor (falta configuración): no es un error del comprador.
      if (res.status === 503) return setLoad({ kind: "unavailable" });
      if (!res.ok) throw new Error(String(res.status));
      const view = (await res.json()) as TrackingView;
      errors.current = 0;
      setOffline(false);
      setLoad((prev) => (prev.kind === "ready" && prev.view.version === view.version && prev.view.updatedAt === view.updatedAt ? prev : { kind: "ready", view }));
    } catch {
      errors.current++;
      setOffline(true);
    }
  }, [endpoint]);

  // Actualización sin recargar: consulta periódica con espera creciente si falla,
  // y de inmediato al volver a la pestaña o recuperar la conexión.
  useEffect(() => {
    let cancelled = false;
    const schedule = (state: TrackingView["state"] | null) => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(async () => {
        if (document.visibilityState === "visible") await refresh();
        if (!cancelled) schedule(state);
      }, nextPollMs(state, errors.current));
    };
    void refresh().then(() => !cancelled && schedule(null));
    const wake = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      cancelled = true;
      if (timer.current) window.clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  }, [refresh]);

  async function post(path: string, body?: unknown) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`${endpoint}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        referrerPolicy: "no-referrer",
        body: JSON.stringify(body ?? {}),
      });
      const data = (await res.json().catch(() => null)) as { message?: string; receipt?: RequestReceipt; view?: TrackingView } & Partial<TrackingView> | null;
      if (!res.ok) {
        setNotice({ tone: "error", text: typeof data?.message === "string" ? data.message : "No pudimos enviar tu pedido. Probá de nuevo." });
        await refresh();
        return null;
      }
      return data;
    } catch {
      setNotice({ tone: "error", text: "Sin conexión. Probá de nuevo en un momento." });
      return null;
    } finally {
      setBusy(false);
    }
  }

  if (load.kind === "loading") {
    return <div className="mx-auto h-[60vh] max-w-[760px] animate-pulse px-4 py-10" aria-busy="true" aria-label="Cargando tu pedido" />;
  }
  if (load.kind === "missing" || load.kind === "expired" || load.kind === "unavailable") {
    const text = {
      expired: ["Este enlace venció", "Por seguridad, los enlaces de seguimiento vencen. Pedile uno nuevo al comercio con tu número de pedido."],
      missing: ["No encontramos ese pedido", "Revisá que el enlace esté completo. Si el problema sigue, escribile al comercio con tu número de pedido."],
      unavailable: [
        "El seguimiento no está disponible",
        "Tu pedido sigue su curso: esto no lo afecta. Probá de nuevo más tarde o escribile al comercio con tu número de pedido.",
      ],
    }[load.kind];
    return (
      <div className="mx-auto max-w-[560px] px-4 py-16 text-center">
        <h1 className="sf-display text-[26px] font-semibold">{text[0]}</h1>
        <p className="mt-2 text-[15px] text-[#5e574f]">{text[1]}</p>
        <p className="mt-2 text-[13px] text-[#6b645c]">El comercio verifica que el pedido sea tuyo antes de reenviarte el enlace.</p>
        {load.kind !== "unavailable" && links.recoverApi && !standalone ? <RecoverForm endpoint={links.recoverApi} /> : null}
        {standalone || !storeName ? null : (
          <Link href={links.home} className={`${secondary} mt-6`}>
            Ir a {storeName}
          </Link>
        )}
      </div>
    );
  }

  const view = load.view;
  const requests = availableRequests(view);
  const eta = etaText(view, timeZone);
  const closed = view.state === "CLOSED";

  return (
    <div className="mx-auto grid max-w-[760px] gap-4 px-4 pb-12 pt-6 sm:px-6 sm:pt-8">
      {view.test ? (
        <p className="justify-self-start rounded-full bg-amber-100 px-3 py-1 text-[12.5px] font-semibold text-amber-900">Pedido de prueba (vista previa)</p>
      ) : null}
      <header className={card}>
        <p className="text-[13px] font-semibold uppercase tracking-[0.08em] text-[#6b645c]">
          Pedido #{view.number} · {dateLabel(view.placedAt, timeZone)}
        </p>
        <h1 ref={headingRef} tabIndex={-1} className="mt-1 sf-display text-[28px] font-semibold tracking-[-0.02em] focus:outline-none sm:text-[32px]">
          {view.status.title}
        </h1>
        <p aria-live="polite" className="mt-1 text-[15px] text-[#3d3731]">
          {view.status.detail}
        </p>
        {eta ? <p className="mt-2 text-[14px] font-semibold text-[var(--sf-accent)]">{eta}</p> : null}
        {offline ? (
          <p role="status" className="mt-3 flex items-center gap-1.5 text-[13px] text-[#9a3412]">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Sin conexión: mostramos lo último que vimos y volvemos a intentar solos.
          </p>
        ) : (
          <p className="mt-3 text-[12.5px] text-[#6b645c]">Esta página se actualiza sola.</p>
        )}
      </header>

      {view.readOnly ? (
        <div role="status" className="flex gap-2 rounded-[14px] bg-[#fff7e6] px-4 py-3 text-[14px] text-[#7a4b00]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {view.store.name} no está operando en Flikker en este momento. Podés ver tu pedido, pero las solicitudes se hacen
            directamente con el comercio{view.store.phone ? ` (${view.store.phone})` : ""}.
          </span>
        </div>
      ) : null}

      {notice ? (
        <div role={notice.tone === "error" ? "alert" : "status"} className={`flex gap-2 rounded-[14px] px-4 py-3 text-[14px] ${notice.tone === "error" ? "bg-[#fdf0ec] text-[#9a3412]" : "bg-[#eaf6ef] text-[#1d5b3a]"}`}>
          {notice.tone === "error" ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
          <span>{notice.text}</span>
        </div>
      ) : null}
      {receipt ? (
        <section role="status" className="rounded-[18px] bg-[#eaf6ef] p-4 text-[14px] text-[#1d5b3a]">
          <p className="font-semibold">Recibimos tu solicitud</p>
          <p className="mt-1">
            Comprobante <strong className="tabular-nums">{receipt.receiptNumber}</strong> · {new Date(receipt.createdAt).toLocaleString("es-UY", { timeZone })}
          </p>
          <p className="mt-1">Guardalo. El comercio te responde y lo vas a ver en esta página.</p>
          {receipt.outOfTerm ? <p className="mt-1 text-[13px]">El plazo legal parece vencido; igual quedó registrada y la decide una persona del comercio.</p> : null}
        </section>
      ) : null}

      {/* C5.4 — Solo en el host real de la tienda (no en la vista previa) y nunca para pedidos de prueba. */}
      {links.buyerApi && !view.test ? <ClaimBox endpoint={endpoint} storeName={storeName ?? view.store.name} orderNumber={view.number} /> : null}

      {!closed ? (
        <Section title="Avance">
          <Steps view={view} timeZone={timeZone} />
        </Section>
      ) : null}

      <Section title="Pago">
        <p className="font-semibold text-[#1a1714]">{view.payment.title}</p>
        <p className="mt-0.5">{view.payment.detail}</p>
        <p className="mt-2 flex justify-between border-t border-black/[0.07] pt-2">
          <span>Total</span>
          <span className="font-semibold tabular-nums">{formatMoney(view.totals.total, view.totals.currency)}</span>
        </p>
      </Section>

      <Section title={view.fulfillment === "PICKUP" ? "Retiro" : "Entrega"}>
        {view.fulfillment === "PICKUP" ? (
          <p className="flex gap-2">
            <Store className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Retirás en {view.store.address ?? view.store.name}.
              {view.store.pickupInstructions ? <span className="block text-[13.5px] text-[#5e574f]">{view.store.pickupInstructions}</span> : null}
            </span>
          </p>
        ) : view.delivery ? (
          <p className="flex gap-2">
            <Truck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {view.delivery.address}
              {view.delivery.neighborhood ? <span className="block text-[13.5px] text-[#5e574f]">Barrio {view.delivery.neighborhood}</span> : null}
            </span>
          </p>
        ) : null}
      </Section>

      <Section title="Tu pedido">
        <ul className="grid gap-2">
          {view.items.map((item, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="min-w-0">
                <span className="tabular-nums">{item.quantity} ×</span> {item.name}
                {item.variant || item.options.length ? (
                  <span className="block text-[12.5px] text-[#6b645c]">{[item.variant, ...item.options].filter(Boolean).join(" · ")}</span>
                ) : null}
              </span>
              <span className="shrink-0 tabular-nums">{formatMoney(item.total, view.totals.currency)}</span>
            </li>
          ))}
        </ul>
        {Number(view.totals.deliveryFee) > 0 ? (
          <p className="mt-2 flex justify-between border-t border-black/[0.07] pt-2">
            <span>Envío</span>
            <span className="tabular-nums">{formatMoney(view.totals.deliveryFee, view.totals.currency)}</span>
          </p>
        ) : null}
      </Section>

      {view.requests.length ? (
        <Section title="Tus solicitudes">
          <ul className="grid gap-2">
            {view.requests.map((r) => (
              <li key={r.receiptNumber} className="rounded-[14px] bg-black/[0.03] px-3 py-2">
                <p className="font-semibold">
                  {REQUEST_TEXT[r.type].label} · {REQUEST_STATUS[r.status] ?? r.status}
                </p>
                <p className="text-[12.5px] text-[#6b645c]">Comprobante {r.receiptNumber}</p>
                {r.storeResponse ? <p className="mt-1">Respuesta del comercio: {r.storeResponse}</p> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {view.actions.cancel || requests.length ? (
        <Section title="¿Necesitás algo?">
          {view.actions.cancel ? (
            confirmCancel ? (
              <div className="grid gap-2 rounded-[16px] bg-black/[0.03] p-4">
                <p className="font-semibold">¿Cancelar el pedido #{view.number}?</p>
                <p className="text-[13.5px] text-[#5e574f]">El comercio todavía no lo aceptó, así que podés cancelarlo ahora.</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={primary}
                    disabled={busy}
                    onClick={async () => {
                      const data = await post("cancel");
                      setConfirmCancel(false);
                      if (data) {
                        setNotice({ tone: "ok", text: "Cancelaste el pedido." });
                        await refresh();
                        headingRef.current?.focus();
                      }
                    }}
                  >
                    Sí, cancelar
                  </button>
                  <button type="button" className={secondary} onClick={() => setConfirmCancel(false)} disabled={busy}>
                    No, seguir con el pedido
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className={secondary} onClick={() => setConfirmCancel(true)}>
                Cancelar el pedido
              </button>
            )
          ) : null}
          {form ? (
            <RequestForm
              type={form}
              onCancel={() => setForm(null)}
              onSubmit={async (message) => {
                const data = await post("requests", { type: form, ...(message.trim() ? { message: message.trim() } : {}) });
                if (data?.receipt) {
                  setReceipt(data.receipt);
                  setForm(null);
                  await refresh();
                }
              }}
            />
          ) : (
            <div className="mt-2 flex flex-wrap gap-2">
              {requests.map((type) => (
                <button key={type} type="button" className={secondary} onClick={() => setForm(type)}>
                  {REQUEST_TEXT[type].action}
                </button>
              ))}
            </div>
          )}
        </Section>
      ) : null}

      {view.withdrawal.summary && view.state !== "CLOSED" ? (
        <Section title="Derecho de arrepentimiento">
          <p>{view.withdrawal.summary}</p>
          {view.withdrawal.deadline ? (
            <p className="mt-1 text-[13.5px] text-[#5e574f]">
              {view.withdrawal.outOfTerm
                ? "El plazo informado ya pasó; igual podés enviar tu solicitud y la decide el comercio."
                : `Podés arrepentirte hasta el ${dateLabel(view.withdrawal.deadline, timeZone)}.`}
            </p>
          ) : null}
        </Section>
      ) : null}

      <Section title={`Contacto de ${view.store.name}`}>
        {view.store.phone ? (
          <p className="flex items-center gap-2">
            <Phone className="h-4 w-4" aria-hidden="true" />
            <span className="select-all tabular-nums">{view.store.phone}</span>
          </p>
        ) : null}
        {view.store.email ? <p className="mt-1 select-all">{view.store.email}</p> : null}
        {view.store.address ? <p className="mt-1">{view.store.address}</p> : null}
      </Section>
    </div>
  );
}
