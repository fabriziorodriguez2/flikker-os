"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Banknote, CreditCard, ExternalLink, FlaskConical, ShieldCheck, Unlink } from "lucide-react";
import Badge from "@/components/ui/badge";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import InlineNotice from "@/components/ui/inline-notice";
import { readApiError } from "../commerce-view";
import {
  environmentLabel,
  errorText,
  shortDate,
  STATUS_COPY,
  unavailableText,
  type MpAccountView,
} from "./mercadopago-model";

const API = "/api/proxy/commerce/payments/mercadopago";

/**
 * C4.1 — Commerce → Pagos. Efectivo (C3.2) sigue igual; Mercado Pago se
 * puede vincular, pero el cobro online no se habilita hasta terminar C4.
 */
export default function PaymentsClient() {
  const [view, setView] = useState<MpAccountView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(API, { cache: "no-store" });
      if (!res.ok) throw new Error(await readApiError(res));
      setView((await res.json()) as MpAccountView);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos cargar el estado de Mercado Pago.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function connect() {
    setBusy("connect");
    setError(null);
    try {
      const res = await fetch(`${API}/connect`, { method: "POST", cache: "no-store" });
      if (!res.ok) throw new Error(await readApiError(res));
      const { authorizationUrl } = (await res.json()) as { authorizationUrl: string };
      // Misma pestaña: Mercado Pago vuelve a la ruta central del panel.
      window.location.assign(authorizationUrl);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos iniciar la vinculación.");
      setBusy(null);
    }
  }

  async function disconnect() {
    setBusy("disconnect");
    setError(null);
    try {
      const res = await fetch(`${API}/disconnect`, { method: "POST", cache: "no-store" });
      if (!res.ok) throw new Error(await readApiError(res));
      setView((await res.json()) as MpAccountView);
      setConfirmDisconnect(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos desconectar la cuenta.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-5">
      <header>
        <h1 className="text-[22px] font-bold text-[color:var(--panel-text)]">Pagos</h1>
        <p className="mt-1 max-w-[70ch] text-sm text-[color:var(--panel-text-secondary)]">
          Cómo cobra tu tienda. Los medios que ve cada cliente se eligen por forma de entrega en la configuración de la tienda.
        </p>
      </header>

      {error ? <InlineNotice tone="danger">{error}</InlineNotice> : null}

      <Card className="grid gap-3">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[color:var(--panel-text)]">
          <Banknote className="h-4 w-4 text-[color:var(--panel-accent)]" aria-hidden="true" />
          Efectivo
        </h2>
        <p className="text-sm text-[color:var(--panel-text-secondary)]">
          Al retirar o al recibir el pedido. Conectar Mercado Pago no cambia ni apaga el efectivo.
        </p>
        <div>
          <Link href="/dashboard/commerce/configurar?paso=5" className="text-sm font-semibold text-[color:var(--panel-accent)] hover:underline">
            Elegir medios por forma de entrega
          </Link>
        </div>
      </Card>

      <MercadoPagoCard view={view} busy={busy} onConnect={() => void connect()} onAskDisconnect={() => setConfirmDisconnect(true)} />

      {confirmDisconnect ? (
        <div role="dialog" aria-modal="true" aria-labelledby="mp-disc-t" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-[460px] rounded-[var(--panel-radius-card)] bg-[color:var(--panel-surface)] p-5 shadow-xl">
            <h2 id="mp-disc-t" className="text-lg font-bold text-[color:var(--panel-text)]">
              ¿Desconectar Mercado Pago?
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-[color:var(--panel-text-secondary)]">
              <li>Flikker borra las credenciales de tu cuenta.</li>
              <li>Tu tienda deja de poder cobrar con Mercado Pago. El efectivo sigue igual.</li>
              <li>Para quitar el permiso también del lado de Mercado Pago, hacelo desde tu cuenta de Mercado Pago.</li>
            </ul>
            <div className="mt-5 flex justify-end gap-2">
              <Button onClick={() => setConfirmDisconnect(false)} disabled={busy === "disconnect"}>
                Cancelar
              </Button>
              <Button variant="danger" onClick={() => void disconnect()} loading={busy === "disconnect"} loadingLabel="Desconectando…" autoFocus>
                Desconectar
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const DT = "text-xs font-semibold uppercase tracking-wide text-[color:var(--panel-text-secondary)]";

export function MercadoPagoCard({
  view,
  busy,
  onConnect,
  onAskDisconnect,
}: {
  view: MpAccountView | null;
  busy: "connect" | "disconnect" | null;
  onConnect: () => void;
  onAskDisconnect: () => void;
}) {
  if (!view) {
    return <div className="h-48 animate-pulse rounded-[var(--panel-radius-card)] bg-black/[0.04]" aria-busy="true" aria-label="Cargando Mercado Pago" />;
  }
  const copy = STATUS_COPY[view.status];
  const env = environmentLabel(view.environment);
  const actionLabel = copy.action === "reconnect" ? "Volver a conectar" : copy.action === "retry" ? "Empezar de nuevo" : "Conectar Mercado Pago";

  return (
    <Card className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[color:var(--panel-text)]">
          <CreditCard className="h-4 w-4 text-[color:var(--panel-accent)]" aria-hidden="true" />
          Mercado Pago
        </h2>
        <Badge tone={view.available ? copy.tone : "neutral"}>{view.available ? copy.label : "No disponible"}</Badge>
        {view.available ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-[color:var(--panel-border)] px-2 py-0.5 text-[11px] font-semibold text-[color:var(--panel-text-secondary)]">
            {view.environment === "TEST" ? <FlaskConical className="h-3 w-3" aria-hidden="true" /> : null}
            {env.label}
          </span>
        ) : null}
        {view.mode === "SIMULATED" ? (
          <span className="rounded-full bg-[color:var(--panel-warning-bg)] px-2 py-0.5 text-[11px] font-semibold text-[color:var(--panel-warning-text)]">Simulado</span>
        ) : null}
      </div>

      {!view.available ? (
        <p className="text-sm text-[color:var(--panel-text-secondary)]">{unavailableText(view.unavailableReason)}</p>
      ) : (
        <>
          <p className="max-w-[70ch] text-sm text-[color:var(--panel-text-secondary)]">{copy.text}</p>
          <p className="text-[13px] text-[color:var(--panel-text-secondary)]">{env.text}</p>

          {view.account ? (
            <dl className="grid gap-x-6 gap-y-3 rounded-[var(--panel-radius-control)] bg-[color:var(--panel-surface-muted)] p-4 text-sm sm:grid-cols-2">
              <div>
                <dt className={DT}>Cuenta vinculada</dt>
                <dd className="mt-0.5 break-words font-semibold text-[color:var(--panel-text)]">{view.account.nickname ?? `Usuario ${view.account.mpUserId}`}</dd>
              </div>
              {view.account.emailMasked ? (
                <div>
                  <dt className={DT}>Email</dt>
                  <dd className="mt-0.5 break-words text-[color:var(--panel-text)]">{view.account.emailMasked}</dd>
                </div>
              ) : null}
              <div>
                <dt className={DT}>N.º de usuario en Mercado Pago</dt>
                <dd className="mt-0.5 tabular-nums text-[color:var(--panel-text)]">{view.account.mpUserId}</dd>
              </div>
              {view.connectedAt ? (
                <div>
                  <dt className={DT}>Conectada el</dt>
                  <dd className="mt-0.5 text-[color:var(--panel-text)]">{shortDate(view.connectedAt)}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}

          {view.lastError && view.status !== "CONNECTED" ? (
            <InlineNotice tone={view.status === "REAUTH_REQUIRED" ? "danger" : "warning"} title="Requiere tu atención">
              {errorText(view.lastError.code)}
            </InlineNotice>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {copy.action ? (
              <Button
                variant="primary"
                onClick={onConnect}
                loading={busy === "connect"}
                loadingLabel="Abriendo Mercado Pago…"
                leadingIcon={<ExternalLink className="h-4 w-4" aria-hidden="true" />}
              >
                {actionLabel}
              </Button>
            ) : null}
            {copy.canDisconnect ? (
              <Button variant="ghost" onClick={onAskDisconnect} disabled={busy !== null} leadingIcon={<Unlink className="h-4 w-4" aria-hidden="true" />}>
                Desconectar
              </Button>
            ) : null}
          </div>
        </>
      )}

      <div className="grid gap-1.5 border-t border-[color:var(--panel-border)] pt-4 text-[13px] text-[color:var(--panel-text-secondary)]">
        <p className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--panel-accent)]" aria-hidden="true" />
          <span>
            Te conectás con el inicio de sesión oficial de Mercado Pago. Flikker nunca te pide tu contraseña, tu Access Token ni tu Client Secret, y guarda la autorización cifrada.
          </span>
        </p>
        <p className="pl-6">
          Los cobros online todavía no están habilitados: aunque conectes la cuenta, tus clientes ven Mercado Pago como “próximamente” hasta que terminemos las pruebas.
        </p>
      </div>
    </Card>
  );
}
