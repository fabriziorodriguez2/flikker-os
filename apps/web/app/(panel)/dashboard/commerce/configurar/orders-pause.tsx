"use client";

import { useState } from "react";
import { PauseCircle, PlayCircle } from "lucide-react";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import FormField from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import type { CommerceStoreFields } from "../commerce-view";
import { commerceRequest } from "./setup-api";

const DURATIONS: { value: number | null; label: string }[] = [
  { value: 30, label: "30 minutos" },
  { value: 60, label: "1 hora" },
  { value: 120, label: "2 horas" },
  { value: null, label: "Hasta que la reanude" },
];

function untilLabel(until: string | null) {
  if (!until) return "hasta que la reanudes";
  return `hasta las ${new Date(until).toLocaleTimeString("es-UY", { hour: "2-digit", minute: "2-digit" })}`;
}

/**
 * C3.2 — Pausar la recepción de pedidos. La tienda se sigue viendo, pero el
 * checkout no deja avanzar. Nunca cancela ni cambia pedidos ya hechos.
 */
export default function OrdersPauseCard({ store, onChange }: { store: CommerceStoreFields | null; onChange: () => Promise<unknown> }) {
  const pause = store?.ordersPause;
  const [minutes, setMinutes] = useState<number | null>(30);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(body: { paused: boolean; minutes?: number | null; reason?: string | null }) {
    setBusy(true);
    setError(null);
    try {
      await commerceRequest("/orders-pause", { method: "PATCH", body });
      await onChange();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="grid gap-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
        {pause?.paused ? (
          <PauseCircle className="h-4 w-4 text-[color:var(--panel-warning-text)]" aria-hidden="true" />
        ) : (
          <PlayCircle className="h-4 w-4 text-[color:var(--panel-accent)]" aria-hidden="true" />
        )}
        Recepción de pedidos
      </h3>
      {pause?.paused ? (
        <>
          <p role="status" className="text-sm text-[color:var(--panel-text)]">
            Pausada {untilLabel(pause.until)}.{pause.reason ? ` Motivo: ${pause.reason}` : ""}
          </p>
          <p className="text-[13px] text-[color:var(--panel-text-secondary)]">Tu tienda se sigue viendo, pero nadie puede avanzar en el checkout.</p>
          <Button variant="primary" onClick={() => void send({ paused: false })} disabled={busy} className="justify-self-start">
            Reanudar ahora
          </Button>
        </>
      ) : (
        <>
          <p className="text-[13px] text-[color:var(--panel-text-secondary)]">
            Si se te llena la cocina, pausá por un rato. Los pedidos que ya recibiste no cambian.
          </p>
          <div role="radiogroup" aria-label="Duración de la pausa" className="flex flex-wrap gap-2">
            {DURATIONS.map((d) => (
              <button
                key={d.label}
                type="button"
                role="radio"
                aria-checked={minutes === d.value}
                onClick={() => setMinutes(d.value)}
                className={`h-9 rounded-full border px-3 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
                  minutes === d.value
                    ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)] text-[color:var(--panel-text)]"
                    : "border-[color:var(--panel-border)] text-[color:var(--panel-text-secondary)]"
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>
          <FormField label="Motivo para tus clientes (opcional)" htmlFor="orders-pause-reason">
            <Input id="orders-pause-reason" value={reason} maxLength={140} onChange={(e) => setReason(e.target.value)} placeholder="Por ejemplo: estamos con mucha demanda." />
          </FormField>
          <Button variant="secondary" onClick={() => void send({ paused: true, minutes, reason: reason.trim() || null })} disabled={busy} className="justify-self-start">
            Pausar pedidos
          </Button>
        </>
      )}
      {error ? (
        <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">
          {error}
        </p>
      ) : null}
    </Card>
  );
}
