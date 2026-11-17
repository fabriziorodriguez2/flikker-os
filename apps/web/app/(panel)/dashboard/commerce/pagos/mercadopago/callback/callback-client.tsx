"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CircleCheck, CircleX, Loader2 } from "lucide-react";
import Card from "@/components/ui/card";
import { callbackOutcome, parseCallback, type CallbackOutcome } from "../../mercadopago-model";

/**
 * Manda state + code a la API (que verifica el state contra ESTA sesión) una
 * sola vez, y saca el code de la barra de direcciones enseguida.
 */
export default function CallbackClient() {
  const params = useSearchParams();
  const sent = useRef(false);
  const [outcome, setOutcome] = useState<CallbackOutcome | null>(null);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const input = parseCallback(new URLSearchParams(params.toString()));
    window.history.replaceState(null, "", window.location.pathname);
    const done = (o: CallbackOutcome) => setOutcome(o);
    if (!input) {
      queueMicrotask(() => done(callbackOutcome({ ok: false, code: null, message: "Faltan datos de Mercado Pago. Volvé a Pagos y empezá de nuevo." })));
      return;
    }
    void fetch("/api/proxy/commerce/payments/mercadopago/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      cache: "no-store",
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { result?: string; code?: string; message?: unknown };
        done(
          res.ok
            ? callbackOutcome({ ok: true, result: body.result ?? "CONNECTED" })
            : callbackOutcome({ ok: false, code: body.code ?? null, message: typeof body.message === "string" ? body.message : null }),
        );
      })
      .catch(() => done(callbackOutcome({ ok: false, code: null, message: null })));
  }, [params]);

  if (!outcome) {
    return (
      <Card className="flex items-center gap-3" aria-busy="true">
        <Loader2 className="h-5 w-5 animate-spin text-[color:var(--panel-accent)]" aria-hidden="true" />
        <p className="text-sm text-[color:var(--panel-text)]">Verificando la autorización de Mercado Pago…</p>
      </Card>
    );
  }
  const ok = outcome.kind === "connected";
  const Icon = ok ? CircleCheck : CircleX;
  return (
    <Card className="grid gap-3" role={ok ? "status" : "alert"}>
      <h1 className="flex items-center gap-2 text-lg font-bold text-[color:var(--panel-text)]">
        <Icon className={`h-5 w-5 ${ok ? "text-[color:var(--panel-success-text)]" : "text-[color:var(--panel-danger-text)]"}`} aria-hidden="true" />
        {outcome.title}
      </h1>
      <p className="text-sm text-[color:var(--panel-text-secondary)]">{outcome.text}</p>
      <div>
        <Link
          href="/dashboard/commerce/pagos"
          className="inline-flex h-10 items-center rounded-[var(--panel-radius-control)] bg-[color:var(--panel-accent)] px-4 text-sm font-semibold text-white hover:opacity-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
        >
          Volver a Pagos
        </Link>
      </div>
    </Card>
  );
}
