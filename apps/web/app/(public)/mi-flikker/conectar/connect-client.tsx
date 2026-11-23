"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Loader2, ShieldCheck, Store } from "lucide-react";
import CustomerShell from "@/components/public/customer-shell";
import { VerifyScreen } from "../mi-flikker-client";

export interface ConnectView {
  store: { name: string; subdomain: string };
  account: { phoneMasked: string; firstName: string | null };
  alreadyConnected: boolean;
}

type Kind = "invalid" | "login" | "unavailable" | "error" | "consent";

interface Request {
  tienda: string;
  state: string;
  challenge: string;
}

/**
 * C5.3 — Pantalla de consentimiento de "Continuar con Mi Flikker". El
 * formulario se envía al servidor del host central (`/api/mi-flikker/conectar`),
 * que emite el código y redirige: este componente nunca lo ve.
 */
export default function ConnectClient({
  kind,
  request,
  view,
  notice = null,
}: {
  kind: Kind;
  request: Request;
  view?: ConnectView;
  notice?: "error" | "limite" | null;
}) {
  const router = useRouter();
  const [sending, setSending] = useState<"aceptar" | "cancelar" | null>(null);

  if (kind === "login") {
    return (
      <VerifyScreen
        description="Una tienda te pidió continuar con Mi Flikker. Ingresá con tu WhatsApp y después confirmás la conexión."
        onVerified={() => router.refresh()}
      />
    );
  }

  if (kind !== "consent" || !view) {
    const text =
      kind === "invalid"
        ? "Este enlace de conexión no es válido. Volvé a la tienda y probá de nuevo."
        : kind === "unavailable"
          ? "Esta tienda no está disponible para conectarse con Mi Flikker."
          : "No pudimos cargar la conexión. Probá de nuevo en unos minutos.";
    return (
      <CustomerShell footer={false}>
        <main className="mx-auto flex w-full max-w-[420px] flex-col gap-4 py-6">
          <h1 className="text-[22px] font-bold tracking-[-0.03em] text-[#171A2B]">Conectar con una tienda</h1>
          <p role="alert" className="text-[15px] text-[#4A5064]">
            {text}
          </p>
          <Link href="/mi-flikker" className="text-[14px] font-semibold text-[#3F4BA0] underline underline-offset-2">
            Ir a Mi Flikker
          </Link>
        </main>
      </CustomerShell>
    );
  }

  const who = view.account.firstName ? `${view.account.firstName} · ${view.account.phoneMasked}` : view.account.phoneMasked;
  return (
    <CustomerShell footer={false}>
      <main className="mx-auto flex w-full max-w-[420px] flex-col gap-5 py-6" aria-labelledby="connect-title">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-[#EEF0FB] text-[#3F4BA0]" aria-hidden="true">
            <Store className="h-5 w-5" />
          </span>
          <h1 id="connect-title" className="text-[22px] font-bold leading-tight tracking-[-0.03em] text-[#171A2B] [text-wrap:balance]">
            {view.store.name} quiere reconocerte
          </h1>
        </div>

        <section aria-label="Tu identidad" className="rounded-[18px] bg-white p-4 ring-1 ring-black/[0.06]">
          <p className="text-[13px] font-semibold uppercase tracking-[0.06em] text-[#5B6275]">Vas a continuar como</p>
          <p className="mt-1 text-[17px] font-bold text-[#171A2B]">{who}</p>
        </section>

        <ul className="grid gap-2.5 text-[14px] leading-relaxed text-[#3A3F52]">
          <li className="flex gap-2">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#3F4BA0]" aria-hidden="true" />
            <span>
              {view.store.name} va a poder reconocerte en tus compras, precargar tus datos y sumar tus sellos de Flikker Pass.
            </span>
          </li>
          <li className="flex gap-2">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#3F4BA0]" aria-hidden="true" />
            <span>No ve tus otros lugares ni tu cuenta de Mi Flikker.</span>
          </li>
          <li className="flex gap-2">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#3F4BA0]" aria-hidden="true" />
            <span>Conectarte no te suscribe a promociones. Podés desconectar la tienda cuando quieras desde Mi Flikker → Cuenta.</span>
          </li>
        </ul>

        {view.alreadyConnected ? <p className="text-[13px] text-[#4A5064]">Ya tenés esta tienda conectada en otro dispositivo o navegador.</p> : null}

        {notice ? (
          <p role="alert" className="rounded-[12px] bg-[#FDECEA] px-3 py-2 text-[14px] font-medium text-[#8A1F17]">
            {notice === "limite" ? "Hiciste muchos intentos. Esperá unos minutos y probá de nuevo." : "No pudimos completar la conexión. Probá de nuevo."}
          </p>
        ) : null}

        <form method="post" action="/api/mi-flikker/conectar" className="grid gap-2.5" onSubmit={(e) => {
            // Un solo envío. Sin `disabled`: un botón deshabilitado durante el
            // envío dejaría `decision` fuera del formulario.
            if (sending) {
              e.preventDefault();
              return;
            }
            setSending((e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "cancelar" ? "cancelar" : "aceptar");
          }}
          aria-busy={sending !== null}
        >
          <input type="hidden" name="tienda" value={request.tienda} />
          <input type="hidden" name="state" value={request.state} />
          <input type="hidden" name="code_challenge" value={request.challenge} />
          <button
            type="submit"
            name="decision"
            value="aceptar"
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[14px] bg-[#3F4BA0] px-4 text-[15px] font-bold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3F4BA0] focus-visible:ring-offset-2"
          >
            {sending === "aceptar" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            Continuar en {view.store.name}
          </button>
          <button
            type="submit"
            name="decision"
            value="cancelar"
            className="min-h-12 w-full rounded-[14px] bg-white px-4 text-[15px] font-semibold text-[#3A3F52] ring-1 ring-black/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3F4BA0]"
          >
            Cancelar
          </button>
        </form>
      </main>
    </CustomerShell>
  );
}
