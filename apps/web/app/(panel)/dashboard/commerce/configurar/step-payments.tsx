"use client";

import { useEffect, useState } from "react";
import { Banknote, Check, CreditCard, Plug, ShieldAlert } from "lucide-react";
import Card from "@/components/ui/card";
import { commerceRequest } from "./setup-api";
import type { StepProps } from "./setup-wizard";

type Key = "mercadoPago" | "cash" | "custom";

const METHODS: { key: Key; icon: typeof CreditCard; title: string; text: string; status: string }[] = [
  {
    key: "mercadoPago",
    icon: CreditCard,
    title: "Mercado Pago",
    text: "Tarjetas, débito y saldo en cuenta.",
    status: "Se conecta en la próxima etapa",
  },
  {
    key: "cash",
    icon: Banknote,
    title: "Efectivo",
    text: "El cliente paga al retirar o al recibir.",
    status: "Cuando se habilite el pago en la entrega",
  },
  {
    key: "custom",
    icon: Plug,
    title: "Otra pasarela",
    text: "Si ya cobrás con otro proveedor.",
    status: "Integración a medida, a coordinar",
  },
];

/**
 * Solo intención: qué medios le gustaría usar. En C1 no se conecta nada, no
 * se piden credenciales y no se llama a ningún proveedor.
 */
export default function StepPayments({ view, reload, registerFlush, onSaveState }: StepProps) {
  const [intent, setIntent] = useState<Record<Key, boolean>>({
    mercadoPago: view.store?.paymentIntent?.mercadoPago ?? false,
    cash: view.store?.paymentIntent?.cash ?? false,
    custom: view.store?.paymentIntent?.custom ?? false,
  });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    registerFlush(null);
  }, [registerFlush]);

  async function toggle(key: Key) {
    const next = { ...intent, [key]: !intent[key] };
    setIntent(next);
    setError(null);
    onSaveState("saving");
    try {
      await commerceRequest("/payment-intent", { method: "PATCH", body: { [key]: next[key] } });
      onSaveState("saved");
      await reload();
    } catch (caught) {
      setIntent(intent);
      onSaveState("error");
      setError(caught instanceof Error ? caught.message : "No se pudo guardar.");
    }
  }

  return (
    <div className="grid max-w-4xl gap-5">
      <p className="text-sm text-[color:var(--panel-text-secondary)]">
        Elegí cómo te gustaría cobrar. Por ahora solo lo dejamos anotado: la conexión con cada medio llega en la próxima etapa.
      </p>
      <div role="group" aria-label="Medios de pago" className="grid gap-4 md:grid-cols-3">
        {METHODS.map(({ key, icon: Icon, title, text, status }) => {
          const on = intent[key];
          return (
            <button
              key={key}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => void toggle(key)}
              className={`relative flex flex-col gap-2 rounded-[var(--panel-radius-card)] border-2 p-5 text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
                on
                  ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)]"
                  : "border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] hover:border-[color:var(--panel-border-strong)]"
              }`}
            >
              <span
                aria-hidden="true"
                className={`absolute right-4 top-4 flex h-5 w-5 items-center justify-center rounded-[6px] border-2 ${
                  on ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent)] text-white" : "border-[color:var(--panel-border-strong)]"
                }`}
              >
                {on ? <Check className="h-3.5 w-3.5" /> : null}
              </span>
              <Icon className="h-6 w-6 text-[color:var(--panel-accent)]" aria-hidden="true" />
              <span className="text-[15px] font-semibold text-[color:var(--panel-text)]">{title}</span>
              <span className="pr-4 text-sm text-[color:var(--panel-text-secondary)]">{text}</span>
              <span className="mt-1 text-xs font-semibold text-[color:var(--panel-text-muted)]">{status}</span>
            </button>
          );
        })}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">
          {error}
        </p>
      ) : null}

      <Card variant="muted" className="grid gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
          <ShieldAlert className="h-4 w-4 text-[color:var(--panel-warning-text)]" aria-hidden="true" />
          Tu tienda no va a aceptar pedidos hasta tener un medio de pago conectado y verificado
        </h3>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-[color:var(--panel-text-secondary)]">
          <li>Conectar tu cuenta del medio elegido (próxima etapa).</li>
          <li>Hacer una compra de prueba para verificar que el cobro llega.</li>
          <li>Publicar la tienda.</li>
        </ol>
      </Card>
    </div>
  );
}
