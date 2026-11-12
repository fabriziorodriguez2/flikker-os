"use client";

import { useEffect, useState } from "react";
import { Bike, Check, Info, Store } from "lucide-react";
import { commerceRequest } from "./setup-api";
import type { StepProps } from "./setup-wizard";

const MODES = [
  {
    key: "pickupEnabled",
    icon: Store,
    title: "Retiro en local",
    text: "El cliente hace el pedido online y lo pasa a buscar.",
  },
  {
    key: "deliveryEnabled",
    icon: Bike,
    title: "Delivery",
    text: "Lo llevás vos, con tu equipo o un servicio que contrates. Definís zonas y tarifas en el paso siguiente.",
  },
] as const;

export default function StepModes({ view, reload, registerFlush, onSaveState }: StepProps) {
  const [modes, setModes] = useState({
    pickupEnabled: view.store?.pickupEnabled ?? false,
    deliveryEnabled: view.store?.deliveryEnabled ?? false,
  });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    registerFlush(null);
  }, [registerFlush]);

  // Cada cambio se guarda al momento: son dos interruptores, no hay qué juntar.
  async function toggle(key: keyof typeof modes) {
    const next = { ...modes, [key]: !modes[key] };
    setModes(next);
    setError(null);
    onSaveState("saving");
    try {
      await commerceRequest("/delivery-modes", { method: "PATCH", body: { [key]: next[key] } });
      onSaveState("saved");
      await reload();
    } catch (caught) {
      setModes(modes);
      onSaveState("error");
      setError(caught instanceof Error ? caught.message : "No se pudo guardar.");
    }
  }

  const none = !modes.pickupEnabled && !modes.deliveryEnabled;

  return (
    <div className="grid max-w-3xl gap-4">
      <div role="group" aria-label="Formas de entrega" className="grid gap-4 sm:grid-cols-2">
        {MODES.map(({ key, icon: Icon, title, text }) => {
          const on = modes[key];
          return (
            <button
              key={key}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => void toggle(key)}
              className={`relative flex flex-col gap-3 rounded-[var(--panel-radius-card)] border-2 p-5 text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
                on
                  ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)]"
                  : "border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] hover:border-[color:var(--panel-border-strong)]"
              }`}
            >
              <span
                aria-hidden="true"
                className={`absolute right-4 top-4 flex h-5 w-5 items-center justify-center rounded-[6px] border-2 ${
                  on
                    ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent)] text-white"
                    : "border-[color:var(--panel-border-strong)] bg-[color:var(--panel-surface)]"
                }`}
              >
                {on ? <Check className="h-3.5 w-3.5" /> : null}
              </span>
              <Icon className="h-6 w-6 text-[color:var(--panel-accent)]" aria-hidden="true" />
              <span className="text-[15px] font-semibold text-[color:var(--panel-text)]">{title}</span>
              <span className="pr-6 text-sm leading-6 text-[color:var(--panel-text-secondary)]">{text}</span>
            </button>
          );
        })}
      </div>

      <p className="flex items-start gap-2 rounded-[var(--panel-radius-control)] bg-[color:var(--panel-info-bg)] px-3 py-2.5 text-sm text-[color:var(--panel-info-text)]">
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        Flikker no provee repartidores: el delivery lo organiza tu negocio.
      </p>
      {none ? (
        <p className="text-sm text-[color:var(--panel-text-muted)]">
          Elegí al menos una forma de entrega para continuar. Podés tener las dos.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
