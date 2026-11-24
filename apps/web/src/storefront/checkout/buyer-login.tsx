"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, LogOut, UserRound } from "lucide-react";
import { retryAfterOf, useResendWait, waitText } from "../resend";

/**
 * C5.2 — "Ingresar con Mi Flikker" dentro de la tienda.
 * C5.3 — "Continuar con Mi Flikker": quien ya tiene la sesión abierta en Mi
 * Flikker se conecta sin volver a pedir el código (navegación completa a
 * `/cuenta/conectar`, que lo resuelve en el servidor).
 *
 * El celular se verifica con un código; la sesión queda en una cookie
 * httpOnly host-only de ESTA tienda (este componente nunca ve el token). Es
 * opcional: comprar como invitado siempre sigue disponible. Ingresar no
 * bloquea los datos de contacto del pedido: se pueden cambiar.
 */
export interface BuyerProfile {
  phoneE164: string;
  phoneMasked: string;
  name: string | null;
  email: string | null;
}

/** Formas de ingreso disponibles en esta tienda (las decide el servidor). */
export interface BuyerMethods {
  otp: boolean;
  connect: boolean;
}
const ALL_METHODS: BuyerMethods = { otp: true, connect: false };

type SessionState =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "guest"; methods?: BuyerMethods }
  | { status: "identified"; buyer: BuyerProfile };

/** Resultado de volver de Mi Flikker (`?miflikker=`): solo un aviso, nunca datos de autorización. */
export type ConnectNotice = "cancelado" | "error" | "no-disponible" | null;
export function connectNotice(raw: string | null): ConnectNotice {
  return raw === "cancelado" || raw === "error" || raw === "no-disponible" ? raw : null;
}
const NOTICE_TEXT: Record<Exclude<ConnectNotice, null>, string> = {
  cancelado: "Cancelaste la conexión con Mi Flikker. Podés seguir como invitado.",
  error: "No pudimos conectar tu cuenta de Mi Flikker. Probá de nuevo o seguí como invitado.",
  "no-disponible": "La conexión con Mi Flikker no está disponible ahora. Podés seguir como invitado.",
};

const CSRF = { "x-flikker-csrf": "1" };

/** "+59899123456" → "099123456" (lo que la tienda espera en el campo celular). */
export function localPhone(e164: string) {
  return e164.startsWith("+598") ? `0${e164.slice(4)}` : e164;
}

export function useBuyerSession(buyerApi: string | null | undefined, onLoadedIdentified?: (buyer: BuyerProfile) => void) {
  const [state, setState] = useState<SessionState>(buyerApi ? { status: "loading" } : { status: "unavailable" });
  const onLoaded = useRef(onLoadedIdentified);
  useEffect(() => {
    onLoaded.current = onLoadedIdentified;
  });
  useEffect(() => {
    if (!buyerApi) return;
    let alive = true;
    void (async () => {
      let next: SessionState = { status: "guest" };
      try {
        const res = await fetch(`${buyerApi}/session`, { credentials: "same-origin", cache: "no-store" });
        const data = (await res.json()) as { available?: boolean; authenticated?: boolean; buyer?: BuyerProfile; methods?: Partial<BuyerMethods> };
        const methods: BuyerMethods = { otp: data.methods?.otp ?? true, connect: data.methods?.connect === true };
        if (!data.available || (!methods.otp && !methods.connect)) next = { status: "unavailable" };
        else if (data.authenticated && data.buyer) next = { status: "identified", buyer: data.buyer };
        else next = { status: "guest", methods };
      } catch {
        next = { status: "guest" };
      }
      if (!alive) return;
      setState(next);
      if (next.status === "identified") onLoaded.current?.(next.buyer);
    })();
    return () => {
      alive = false;
    };
  }, [buyerApi]);
  return { state, setState };
}

const field =
  "h-12 w-full rounded-[14px] bg-[var(--sf-surface)] px-3.5 text-[15px] text-[#1a1714] ring-1 ring-black/15 placeholder:text-[#8a8279] focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)] aria-[invalid=true]:ring-[#b42318]";
const primary =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[var(--sf-accent)] px-5 text-[14px] font-semibold text-[var(--sf-on-accent)] transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45";
const secondary =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[var(--sf-surface)] px-4 text-[14px] font-semibold ring-1 ring-black/15 transition hover:ring-black/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]";
const link = "h-11 px-1 text-[14px] font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] rounded";

export function BuyerLogin({
  buyerApi,
  storeName,
  onlineStamps,
  session,
  onIdentified,
  onLoggedOut,
  notice = null,
  connectHref = "/cuenta/conectar?volver=checkout",
}: {
  buyerApi: string;
  storeName: string;
  onlineStamps: boolean;
  session: ReturnType<typeof useBuyerSession>;
  onIdentified: (buyer: BuyerProfile) => void;
  onLoggedOut: () => void;
  notice?: ConnectNotice;
  connectHref?: string;
}) {
  const id = useId();
  const [step, setStep] = useState<"idle" | "phone" | "code">("idle");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const resend = useResendWait();
  const [error, setError] = useState<string | null>(null);
  const focusRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step !== "idle") focusRef.current?.focus();
  }, [step]);

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${buyerApi}/${path}`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json", ...CSRF },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: res.ok, status: res.status, data, wait: retryAfterOf(res.status, data, res.headers.get("retry-after")) };
  };

  async function requestCode() {
    setBusy(true);
    setError(null);
    try {
      const r = await post("otp/start", { phone });
      resend.start(r.wait);
      if (r.ok) {
        setSentTo(typeof r.data?.phone === "string" ? r.data.phone : null);
        setStep("code");
        setCode("");
      } else {
        setError(r.status === 429 ? `Demasiados intentos. Probá de nuevo en ${r.wait ? waitText(r.wait) : "unos minutos"}.` : r.status === 400 ? "Revisá el número de celular." : "No pudimos mandar el código. Probá de nuevo o seguí como invitado.");
      }
    } catch {
      setError("Se cortó la conexión. Probá de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmCode() {
    setBusy(true);
    setError(null);
    try {
      const r = await post("otp/confirm", { phone, code });
      const buyer = r.data?.buyer as BuyerProfile | undefined;
      if (r.ok && buyer) {
        session.setState({ status: "identified", buyer });
        onIdentified(buyer);
        setStep("idle");
      } else {
        setError(r.status === 429 ? "Demasiados intentos. Esperá unos minutos." : "El código no es correcto o venció. Pedí uno nuevo.");
      }
    } catch {
      setError("Se cortó la conexión. Probá de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await post("logout", {});
    } finally {
      session.setState({ status: "guest", methods: guestMethods });
      onLoggedOut();
      setBusy(false);
    }
  }

  const state = session.state;
  if (state.status === "unavailable") return null;
  const guestMethods = state.status === "guest" ? (state.methods ?? ALL_METHODS) : ALL_METHODS;
  const benefit = onlineStamps ? `tu compra suma un sello en ${storeName}` : `tu compra queda guardada en tu cuenta de ${storeName}`;

  return (
    <section aria-labelledby={`${id}-title`} aria-busy={state.status === "loading"} className="rounded-[18px] bg-[var(--sf-accent)]/[0.07] p-4 ring-1 ring-[var(--sf-accent)]/20">
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-[15px] font-semibold">
        <UserRound className="h-4 w-4 text-[var(--sf-accent)]" aria-hidden="true" />
        {state.status === "identified" ? "Ingresaste con Mi Flikker" : "¿Tenés Mi Flikker?"}
      </h3>

      {state.status === "loading" ? <div className="mt-2 h-11 animate-pulse rounded-full bg-black/[0.05]" /> : null}

      {state.status === "identified" ? (
        <div className="mt-1.5 grid gap-2 text-[14px] text-[#3d3731]">
          <p>
            <span className="inline-flex items-center gap-1 font-semibold text-[#1a1714]">
              <Check className="h-4 w-4 text-[var(--sf-accent)]" aria-hidden="true" />
              {state.buyer.name ? `${state.buyer.name} · ` : ""}
              {state.buyer.phoneMasked}
            </span>
          </p>
          <p>Con tu cuenta, {benefit}. Podés cambiar abajo los datos de contacto de este pedido.</p>
          <button type="button" onClick={() => void logout()} disabled={busy} className={`${link} inline-flex items-center gap-1.5 justify-self-start`}>
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Cerrar sesión
          </button>
        </div>
      ) : null}

      {notice && state.status === "guest" ? (
        <p role="status" className="mt-2 text-[14px] font-medium text-[#3d3731]">
          {NOTICE_TEXT[notice]}
        </p>
      ) : null}

      {state.status === "guest" && step === "idle" ? (
        <div className="mt-1.5 grid gap-2 text-[14px] text-[#3d3731]">
          <p>
            {guestMethods.connect ? "Usá tu cuenta" : "Ingresá con tu celular"} y {benefit}. Es opcional: también podés seguir como invitado.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {guestMethods.connect ? (
              // Navegación completa: el inicio del flujo lo arma el servidor de la tienda.
              <a href={connectHref} className={primary}>
                Continuar con Mi Flikker
              </a>
            ) : null}
            {guestMethods.otp ? (
              <button type="button" className={guestMethods.connect ? secondary : primary} onClick={() => setStep("phone")}>
                {guestMethods.connect ? "Ingresar con un código" : "Ingresar con Mi Flikker"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {state.status === "guest" && step === "phone" ? (
        <form
          className="mt-2 grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void requestCode();
          }}
        >
          <label htmlFor={`${id}-phone`} className="text-[14px] font-semibold">
            Tu celular
          </label>
          <input ref={focusRef} id={`${id}-phone`} className={field} inputMode="tel" autoComplete="tel" maxLength={20} placeholder="099 123 456" value={phone} onChange={(e) => setPhone(e.target.value)} aria-describedby={`${id}-phone-help`} />
          <p id={`${id}-phone-help`} className="text-[12.5px] text-[#6b645c]">
            Te mandamos un código para confirmar que es tuyo.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className={primary} disabled={busy || resend.left > 0 || phone.replace(/\D/g, "").length < 8}>
              {busy ? "Enviando…" : resend.left > 0 ? `Recibir código en ${waitText(resend.left)}` : "Recibir código"}
            </button>
            <button type="button" className={link} onClick={() => setStep("idle")}>
              Seguir como invitado
            </button>
          </div>
        </form>
      ) : null}

      {state.status === "guest" && step === "code" ? (
        <form
          className="mt-2 grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void confirmCode();
          }}
        >
          <label htmlFor={`${id}-code`} className="text-[14px] font-semibold">
            Código de 6 números
          </label>
          <input
            ref={focusRef}
            id={`${id}-code`}
            className={`${field} max-w-[220px] tracking-[0.3em]`}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            aria-describedby={`${id}-code-help`}
          />
          <p id={`${id}-code-help`} className="text-[12.5px] text-[#6b645c]">
            Lo mandamos a {sentTo ?? "tu celular"}. Vence en 10 minutos.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className={primary} disabled={busy || code.length !== 6}>
              {busy ? "Verificando…" : "Ingresar"}
            </button>
            <button type="button" className={secondary} onClick={() => void requestCode()} disabled={busy || resend.left > 0}>
              {resend.left > 0 ? `Pedir otro código en ${waitText(resend.left)}` : "Pedir otro código"}
            </button>
            <button type="button" className={secondary} onClick={() => setStep("phone")} disabled={busy}>
              Cambiar celular
            </button>
            <button type="button" className={link} onClick={() => setStep("idle")}>
              Seguir como invitado
            </button>
          </div>
        </form>
      ) : null}

      {error ? (
        <p role="alert" className="mt-2 text-[14px] font-medium text-[#b42318]">
          {error}
        </p>
      ) : null}
    </section>
  );
}
