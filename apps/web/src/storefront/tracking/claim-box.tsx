"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, UserRound } from "lucide-react";
import { retryAfterOf, useResendWait, waitText } from "../resend";

/**
 * C5.4 — "Sumá esta compra a Mi Flikker" en el seguimiento.
 *
 * Solo con el enlace privado y en el host de la tienda. El código va al
 * celular que quien compró declaró como suyo al comprar (nunca a uno que se
 * escriba acá, ni al de quien recibe un regalo). Vincular no es acreditar:
 * el sello se informa aparte y nunca se promete.
 */

export type ClaimStamp = { status: "CREDITED" | "PENDING" | "NOT_ELIGIBLE" | "REVERSED"; reason: string | null };
export type ClaimView =
  | { state: "UNAVAILABLE" }
  | { state: "AVAILABLE"; phone: string; completed: boolean; windowDays: number; miFlikkerUrl?: string | null }
  | { state: "LINKED"; stamp: ClaimStamp; miFlikkerUrl?: string | null }
  | { state: "EXPIRED"; miFlikkerUrl?: string | null }
  | { state: "NOT_ELIGIBLE"; reason?: "CLOSED" | "LEGACY" | "NO_PURCHASER_PHONE"; miFlikkerUrl?: string | null };

type Step = "idle" | "confirm" | "code" | "done";

const CSRF = { "Content-Type": "application/json", "x-flikker-csrf": "1" };
const primary =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[var(--sf-accent)] px-5 text-[14px] font-semibold text-[var(--sf-on-accent)] hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45";
const secondary =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full px-4 text-[14px] font-semibold ring-1 ring-black/15 hover:ring-black/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]";
const field =
  "h-12 w-full max-w-[220px] rounded-[14px] bg-[var(--sf-surface)] px-3.5 text-[15px] tracking-[0.3em] text-[#1a1714] ring-1 ring-black/15 focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)]";

/** Qué decir del sello, sin prometer nada que no se cumpla. */
export function stampText(stamp: ClaimStamp, storeName: string): { title: string; detail: string | null } {
  if (stamp.status === "CREDITED") return { title: `Sumaste un sello en ${storeName}`, detail: "Lo ves en tu tarjeta de Flikker Pass, en Mi Flikker." };
  if (stamp.status === "REVERSED") return { title: "Esta compra ya no suma sello", detail: "Se devolvió el dinero de la compra." };
  if (stamp.status === "PENDING") {
    if (stamp.reason === "REFUND_PENDING") return { title: "Sello en espera", detail: "Hay una devolución en curso: se decide cuando termine." };
    if (stamp.reason === "GUEST_ORDER") return { title: "Estamos revisando el sello", detail: "En unos instantes vas a verlo en Mi Flikker si corresponde." };
    return { title: "Compra vinculada, pendiente de completarse", detail: "Cuando el comercio la complete y se pague, el sello se suma solo si cumple sus condiciones." };
  }
  const why: Record<string, string> = {
    BELOW_MINIMUM: "no llega al monto mínimo del comercio para sumar sellos",
    ONLINE_STAMPS_DISABLED: "el comercio no da sellos por compras online",
    PASS_INACTIVE: "el comercio no tiene Flikker Pass activo",
    REFUNDED_BEFORE_CREDIT: "se devolvió el dinero",
    CLAIM_WINDOW_EXPIRED: "pasó el plazo para sumarla",
    ORDER_CLOSED: "el pedido se canceló",
  };
  return { title: "Esta compra no suma sello", detail: stamp.reason && why[stamp.reason] ? `Motivo: ${why[stamp.reason]}.` : null };
}

export default function ClaimBox({
  endpoint,
  storeName,
  orderNumber,
  initialView = null,
}: {
  endpoint: string;
  storeName: string;
  orderNumber: number;
  /** Estado ya conocido (tests y renders sin red); igual se recarga al montar. */
  initialView?: ClaimView | null;
}) {
  const id = useId();
  const [view, setView] = useState<ClaimView | null>(initialView);
  const [step, setStep] = useState<Step>("idle");
  const [phone, setPhone] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const resend = useResendWait();
  const [error, setError] = useState<{ text: string } | null>(null);
  const [result, setResult] = useState<{ receipt: string; linkedAt: string; stamp: ClaimStamp } | null>(null);
  const focusRef = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${endpoint}/claim`, { cache: "no-store", credentials: "same-origin", referrerPolicy: "no-referrer" });
      if (!res.ok) return setView({ state: "UNAVAILABLE" });
      setView((await res.json()) as ClaimView);
    } catch {
      setView({ state: "UNAVAILABLE" });
    }
  }, [endpoint]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (alive) await load();
    })();
    return () => {
      alive = false;
    };
  }, [load]);

  // El foco acompaña cada paso que la persona elige (nunca al cargar la página).
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    focusRef.current?.focus();
  }, [step]);

  async function post(path: "start" | "confirm", body: unknown) {
    const res = await fetch(`${endpoint}/claim/${path}`, {
      method: "POST",
      headers: CSRF,
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: res.ok, status: res.status, data, wait: retryAfterOf(res.status, data, res.headers.get("retry-after")) };
  }

  async function sendCode() {
    setBusy(true);
    setError(null);
    try {
      const r = await post("start", { confirm: true });
      resend.start(r.wait);
      if (r.ok) {
        setPhone(typeof r.data?.phone === "string" ? r.data.phone : null);
        setCode("");
        setStep("code");
      } else if (r.status === 429) {
        setError({ text: `Pediste muchos códigos. Probá de nuevo en ${r.wait ? waitText(r.wait) : "un rato"}.` });
      } else if (r.status === 409) {
        await load();
        setStep("idle");
      } else {
        setError({ text: "No pudimos mandar el código. Probá de nuevo." });
      }
    } catch {
      setError({ text: "Se cortó la conexión. Probá de nuevo." });
    } finally {
      setBusy(false);
    }
  }

  async function confirmCode() {
    setBusy(true);
    setError(null);
    try {
      const r = await post("confirm", { code });
      if (r.ok && r.data?.state === "LINKED") {
        setResult({ receipt: String(r.data.receipt), linkedAt: String(r.data.linkedAt), stamp: r.data.stamp as ClaimStamp });
        setStep("done");
      } else if (r.data?.code === "CODE_EXPIRED") {
        setError({ text: "El código venció o se usaron todos los intentos. Pedí uno nuevo." });
      } else if (r.data?.code === "CODE_INVALID") {
        setError({ text: "El código no es correcto. Revisalo y probá de nuevo." });
      } else if (r.status === 409) {
        // Mientras tanto cambió algo (ya se vinculó, venció el plazo): se muestra el estado real.
        await load();
        setStep("idle");
      } else {
        setError({ text: r.status === 429 ? "Demasiados intentos. Esperá unos minutos." : "No pudimos verificar el código. Probá de nuevo." });
      }
    } catch {
      setError({ text: "Se cortó la conexión. Probá de nuevo: si el código ya se usó, pedí uno nuevo." });
    } finally {
      setBusy(false);
    }
  }

  if (!view || view.state === "UNAVAILABLE") return null;
  if (view.state === "NOT_ELIGIBLE" && view.reason === "CLOSED") return null;

  const miFlikker = view.miFlikkerUrl ?? null;
  const wrap = (body: ReactNode, tone: "accent" | "neutral" = "accent") => (
    <section
      aria-labelledby={`${id}-title`}
      className={`rounded-[22px] p-5 ring-1 sm:p-6 ${tone === "accent" ? "bg-[var(--sf-accent)]/[0.07] ring-[var(--sf-accent)]/20" : "bg-[var(--sf-surface)] ring-black/[0.07]"}`}
    >
      {body}
    </section>
  );
  const title = (text: string) => (
    <h2 id={`${id}-title`} tabIndex={-1} ref={(el) => void (focusRef.current = el)} className="flex items-center gap-2 text-[16px] font-semibold focus:outline-none">
      <UserRound className="h-4 w-4 text-[var(--sf-accent)]" aria-hidden="true" />
      {text}
    </h2>
  );
  const goMiFlikker = miFlikker ? (
    <a href={miFlikker} className={secondary}>
      Ir a Mi Flikker
    </a>
  ) : null;

  if (step === "done" && result) {
    const s = stampText(result.stamp, storeName);
    return wrap(
      <div role="status" className="grid gap-2 text-[14px] text-[#3d3731]">
        {title("¡Listo! Sumaste esta compra a Mi Flikker")}
        <p className="flex items-start gap-1.5 font-semibold text-[#1a1714]">
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sf-accent)]" aria-hidden="true" />
          {s.title}
        </p>
        {s.detail ? <p>{s.detail}</p> : null}
        <p className="text-[13px] text-[#5e574f]">
          Comprobante <strong className="tabular-nums">{result.receipt}</strong> · {new Date(result.linkedAt).toLocaleString("es-UY")}
        </p>
        <div className="flex flex-wrap gap-2 pt-1">{goMiFlikker}</div>
      </div>,
    );
  }

  if (view.state === "LINKED") {
    const s = stampText(view.stamp, storeName);
    return wrap(
      <div className="grid gap-1.5 text-[14px] text-[#3d3731]">
        {title("Esta compra ya está en Mi Flikker")}
        <p>{s.title}.</p>
        {s.detail ? <p>{s.detail}</p> : null}
      </div>,
      "neutral",
    );
  }

  if (view.state === "EXPIRED") {
    return wrap(
      <div className="grid gap-1.5 text-[14px] text-[#3d3731]">
        {title("Sumá esta compra a Mi Flikker")}
        <p>Pasó el plazo de 30 días desde que se completó para sumarla.</p>
      </div>,
      "neutral",
    );
  }

  if (view.state === "NOT_ELIGIBLE") {
    // Pedido viejo o "para otra persona" sin celular propio: no sabemos con
    // seguridad quién compró, así que no se puede verificar desde acá.
    return wrap(
      <div className="grid gap-1.5 text-[14px] text-[#3d3731]">
        {title("Sumá esta compra a Mi Flikker")}
        <p>
          {view.reason === "NO_PURCHASER_PHONE"
            ? "Esta compra se hizo para otra persona sin dejar un celular propio, así que no podemos verificar desde acá quién la hizo."
            : "Esta compra se hizo antes de que pudiéramos registrar quién compra, así que no podemos verificarla desde acá."}
        </p>
        <p>Si fuiste vos, escribile al comercio con tu número de pedido (#{orderNumber}) para que la revise.</p>
      </div>,
      "neutral",
    );
  }

  // AVAILABLE
  return wrap(
    <div className="grid gap-2 text-[14px] text-[#3d3731]">
      {title(step === "code" ? "Verificá tu celular" : "Sumá esta compra a Mi Flikker")}

      {step === "idle" ? (
        <>
          <p>
            Guardala en tu cuenta de Mi Flikker
            {view.completed ? ". Si cumple las condiciones del comercio, suma un sello." : ". Si cumple las condiciones del comercio, va a sumar un sello cuando se complete."}
          </p>
          <div>
            <button type="button" className={primary} onClick={() => setStep("confirm")}>
              Sumar a Mi Flikker
            </button>
          </div>
        </>
      ) : null}

      {step === "confirm" ? (
        <>
          <p>
            Te vamos a mandar un código a <strong className="whitespace-nowrap">{view.phone}</strong>, el celular que dejaste como tuyo al comprar. ¿Confirmás que esta compra es tuya?
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} onClick={() => void sendCode()} disabled={busy || resend.left > 0}>
              {busy ? "Enviando…" : resend.left > 0 ? `Mandar el código en ${waitText(resend.left)}` : "Sí, mandame el código"}
            </button>
            <button type="button" className={secondary} onClick={() => setStep("idle")} disabled={busy}>
              Cancelar
            </button>
          </div>
        </>
      ) : null}

      {step === "code" ? (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void confirmCode();
          }}
        >
          <label htmlFor={`${id}-code`} className="font-semibold">
            Código de 6 números
          </label>
          <input
            id={`${id}-code`}
            className={field}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            aria-describedby={`${id}-code-help`}
            aria-invalid={Boolean(error) || undefined}
          />
          <p id={`${id}-code-help`} className="text-[12.5px] text-[#5e574f]">
            Lo mandamos a {phone ?? view.phone}. Vence en 10 minutos.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primary} disabled={busy || code.length !== 6}>
              {busy ? "Verificando…" : "Sumar a Mi Flikker"}
            </button>
            <button type="button" className={secondary} onClick={() => void sendCode()} disabled={busy || resend.left > 0}>
              {resend.left > 0 ? `Pedir otro código en ${waitText(resend.left)}` : "Pedir otro código"}
            </button>
          </div>
        </form>
      ) : null}

      {error ? (
        <p role="alert" className="flex items-start gap-1.5 font-medium text-[#b42318]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {error.text}
        </p>
      ) : null}
    </div>,
  );
}
