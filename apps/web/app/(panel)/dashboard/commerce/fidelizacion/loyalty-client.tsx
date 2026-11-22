"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Stamp } from "lucide-react";
import Badge from "@/components/ui/badge";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import FormField from "@/components/ui/form-field";
import InlineNotice from "@/components/ui/inline-notice";
import { Input } from "@/components/ui/input";
import Switch from "@/components/ui/switch";
import { readApiError } from "../commerce-view";
import { dayLabel, money, parseMinAmount, REVERSAL_TEXT, reviewCopy, type LoyaltyReview, type LoyaltyView } from "./loyalty-model";

const API = "/api/proxy/commerce/loyalty";

/**
 * C5.1 — Commerce → Fidelización. Las compras online suman sellos en la misma
 * tarjeta de Flikker Pass que las visitas. Sin descuentos ni canjes en la
 * compra (eso es C6).
 */
export default function LoyaltyClient() {
  const [view, setView] = useState<LoyaltyView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [minAmount, setMinAmount] = useState("");

  const apply = useCallback((next: LoyaltyView) => {
    setView(next);
    setEnabled(next.store?.stampsEnabled ?? false);
    setMinAmount(next.store?.minAmount ?? "");
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch(API, { cache: "no-store" });
      if (!res.ok) throw new Error(await readApiError(res));
      apply((await res.json()) as LoyaltyView);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos cargar la fidelización.");
    }
  }, [apply]);

  useEffect(() => {
    void load();
  }, [load]);

  const parsedMin = parseMinAmount(minAmount);
  const minError = parsedMin === undefined ? "Escribí un importe válido, por ejemplo 250 o 250,50." : undefined;
  const dirty = view?.store ? enabled !== view.store.stampsEnabled || (parsedMin ?? null) !== (view.store.minAmount ?? null) : false;

  async function save() {
    if (parsedMin === undefined) return;
    setBusy("save");
    setError(null);
    setSaved(false);
    try {
      const res = await fetch(`${API}/settings`, {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stampsEnabled: enabled, minAmount: parsedMin }),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      apply((await res.json()) as LoyaltyView);
      setSaved(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos guardar los cambios.");
    } finally {
      setBusy(null);
    }
  }

  async function resolve(id: string) {
    setBusy(id);
    setError(null);
    try {
      const res = await fetch(`${API}/reviews/${id}/resolve`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error(await readApiError(res));
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos marcarla como revisada.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-5">
      <header>
        <h1 className="text-[22px] font-bold text-[color:var(--panel-text)]">Fidelización</h1>
        <p className="mt-1 max-w-[70ch] text-sm text-[color:var(--panel-text-secondary)]">
          Las compras online suman sellos en la misma tarjeta de Flikker Pass que las visitas al local.
        </p>
      </header>

      {error ? <InlineNotice tone="danger">{error}</InlineNotice> : null}
      {saved ? <InlineNotice tone="success">Cambios guardados.</InlineNotice> : null}

      {!view ? (
        <div className="h-48 animate-pulse rounded-[var(--panel-radius-card)] bg-black/[0.04]" aria-busy="true" aria-label="Cargando fidelización" />
      ) : (
        <>
          <StampsCard
            view={view}
            enabled={enabled}
            minAmount={minAmount}
            minError={minError}
            dirty={dirty}
            saving={busy === "save"}
            onToggle={() => {
              setEnabled((v) => !v);
              setSaved(false);
            }}
            onMinAmount={(v) => {
              setMinAmount(v);
              setSaved(false);
            }}
            onSave={() => void save()}
          />
          <ReviewsCard reviews={view.reviews} currency={view.store?.currency ?? null} busy={busy} onResolve={(id) => void resolve(id)} />
        </>
      )}
    </div>
  );
}

export function StampsCard({
  view,
  enabled,
  minAmount,
  minError,
  dirty,
  saving,
  onToggle,
  onMinAmount,
  onSave,
}: {
  view: LoyaltyView;
  enabled: boolean;
  minAmount: string;
  minError?: string;
  dirty: boolean;
  saving: boolean;
  onToggle: () => void;
  onMinAmount: (value: string) => void;
  onSave: () => void;
}) {
  const passOff = !view.pass.active;
  return (
    <Card className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[color:var(--panel-text)]">
          <Stamp className="h-4 w-4 text-[color:var(--panel-accent)]" aria-hidden="true" />
          Sellos por compras online
        </h2>
        <Badge tone={passOff ? "neutral" : enabled ? "success" : "neutral"}>{passOff ? "Flikker Pass inactivo" : enabled ? "Activo" : "Apagado"}</Badge>
      </div>

      {passOff ? (
        <p className="text-sm text-[color:var(--panel-text-secondary)]">
          Para que las compras sumen sellos, primero activá la tarjeta de sellos con una recompensa en{" "}
          <Link href="/dashboard/programa" className="font-semibold text-[color:var(--panel-accent)] hover:underline">
            Programa
          </Link>
          .
        </p>
      ) : (
        <p className="max-w-[70ch] text-sm text-[color:var(--panel-text-secondary)]">
          Cada pedido completado y cobrado suma 1 sello hacia <strong className="text-[color:var(--panel-text)]">{view.pass.rewardName ?? "la recompensa"}</strong>. Si ese día el cliente también vino al local, suma un solo sello.
        </p>
      )}

      <div className="flex items-center justify-between gap-4 rounded-[var(--panel-radius-control)] bg-[color:var(--panel-surface-muted)] p-4">
        <div>
          <p className="text-sm font-semibold text-[color:var(--panel-text)]">Las compras online suman sellos</p>
          <p className="text-[13px] text-[color:var(--panel-text-secondary)]">Rige para los pedidos que se completen desde ahora.</p>
        </div>
        <Switch checked={enabled} onCheckedChange={onToggle} disabled={passOff && !enabled} label="Las compras online suman sellos" />
      </div>

      <FormField label="Importe mínimo para sumar (opcional)" htmlFor="loyalty-min" hint="Productos menos descuentos, sin el envío. Vacío: cualquier compra suma." error={minError}>
        <Input
          id="loyalty-min"
          inputMode="decimal"
          autoComplete="off"
          placeholder="Sin mínimo"
          value={minAmount}
          onChange={(e) => onMinAmount(e.target.value)}
          aria-invalid={minError ? true : undefined}
          className="max-w-[220px]"
        />
      </FormField>

      <ul className="list-disc space-y-1 pl-5 text-[13px] text-[color:var(--panel-text-secondary)]">
        <li>Suman solo los pedidos completados y cobrados de clientes identificados. Los pedidos de prueba nunca suman.</li>
        <li>Si devolvés una compra, se descuenta su sello. Un premio ya desbloqueado nunca se anula solo: te avisamos abajo para que decidas.</li>
      </ul>

      <div>
        <Button variant="primary" onClick={onSave} disabled={!dirty || Boolean(minError)} loading={saving} loadingLabel="Guardando…">
          Guardar
        </Button>
      </div>
    </Card>
  );
}

export function ReviewsCard({
  reviews,
  currency,
  busy,
  onResolve,
}: {
  reviews: LoyaltyReview[];
  currency: string | null;
  busy: string | null;
  onResolve: (id: string) => void;
}) {
  return (
    <Card className="grid gap-3">
      <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[color:var(--panel-text)]">
        <AlertTriangle className="h-4 w-4 text-[color:var(--panel-accent)]" aria-hidden="true" />
        Para revisar
        {reviews.length > 0 ? <Badge tone="warning">{reviews.length}</Badge> : null}
      </h2>
      {reviews.length === 0 ? (
        <p className="text-sm text-[color:var(--panel-text-secondary)]">No hay compras devueltas que necesiten tu decisión.</p>
      ) : (
        <ul className="grid gap-3">
          {reviews.map((review) => {
            const copy = reviewCopy(review.reason);
            return (
              <li key={review.id} className="grid gap-2 rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] p-4">
                <p className="text-sm font-semibold text-[color:var(--panel-text)]">{copy.title}</p>
                <p className="text-[13px] text-[color:var(--panel-text-secondary)]">{copy.text}</p>
                <p className="text-[13px] text-[color:var(--panel-text)]">
                  Pedido #{review.order.number} · {money(review.order.total, currency)}
                  {review.customer ? ` · ${review.customer.name}` : ""}
                  {review.localDay ? ` · ${dayLabel(review.localDay)}` : ""}
                  {REVERSAL_TEXT[review.reversalReason] ? ` · ${REVERSAL_TEXT[review.reversalReason]}` : ""}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Link href={`/dashboard/commerce/pedidos?pedido=${review.order.id}`} className="inline-flex h-9 items-center text-sm font-semibold text-[color:var(--panel-accent)] hover:underline">
                    Ver pedido
                  </Link>
                  <Button onClick={() => onResolve(review.id)} loading={busy === review.id} loadingLabel="Guardando…">
                    Marcar como revisada
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
