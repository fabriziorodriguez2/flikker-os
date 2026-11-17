"use client";

import { useEffect, useState } from "react";
import { Banknote, Bike, Check, CreditCard, ShieldAlert, Store } from "lucide-react";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import { commerceRequest } from "./setup-api";
import type { StepProps } from "./setup-wizard";
import {
  initialMethods,
  METHODS_BY_MODE,
  modesWithoutUsableMethod,
  toggleMethod,
  type PaymentMethodCode,
  type PaymentMethodsConfig,
} from "./payment-methods";

const MODES: { key: keyof PaymentMethodsConfig; title: string; icon: typeof Store; enabled: "pickupEnabled" | "deliveryEnabled" }[] = [
  { key: "pickup", title: "Retiro en el local", icon: Store, enabled: "pickupEnabled" },
  { key: "delivery", title: "Delivery", icon: Bike, enabled: "deliveryEnabled" },
];

/**
 * C3.2 — Cómo cobra el comercio, POR MODALIDAD (decisión D1). Sin
 * credenciales ni cobros: el efectivo se registra cuando llegue el motor de
 * pedidos y Mercado Pago se conecta en la etapa de pagos.
 */
export default function StepPayments({ view, reload, registerFlush, onSaveState }: StepProps) {
  const store = view.store;
  const initial = initialMethods(store);
  const [methods, setMethods] = useState<PaymentMethodsConfig>(initial.value);
  const [saved, setSaved] = useState(initial.saved);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    registerFlush(null);
  }, [registerFlush]);

  async function save(next: PaymentMethodsConfig) {
    const previous = methods;
    setMethods(next);
    setError(null);
    onSaveState("saving");
    try {
      await commerceRequest("/payment-methods", { method: "PATCH", body: next });
      setSaved(true);
      onSaveState("saved");
      await reload();
    } catch (caught) {
      setMethods(previous);
      onSaveState("error");
      setError(caught instanceof Error ? caught.message : "No se pudo guardar.");
    }
  }

  const missing = store ? modesWithoutUsableMethod(methods, store) : [];

  return (
    <div className="grid max-w-4xl gap-5">
      <p className="text-sm text-[color:var(--panel-text-secondary)]">
        Elegí cómo cobrás en cada forma de entrega. Tus clientes solo ven los medios de la modalidad que eligen.
      </p>

      {!saved ? (
        <Card variant="muted" className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-[color:var(--panel-text)]">
            Te sugerimos estos medios según lo que marcaste antes. Guardalos para que tu tienda los ofrezca.
          </p>
          <Button variant="primary" onClick={() => void save(methods)}>Guardar medios de pago</Button>
        </Card>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        {MODES.map(({ key, title, icon: ModeIcon, enabled }) => {
          const on = Boolean(store?.[enabled]);
          return (
            <Card key={key} className={`grid content-start gap-3 ${on ? "" : "opacity-60"}`}>
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-[color:var(--panel-text)]">
                <ModeIcon className="h-4 w-4 text-[color:var(--panel-accent)]" aria-hidden="true" />
                {title}
              </h3>
              {!on ? (
                <p className="text-sm text-[color:var(--panel-text-secondary)]">Esta forma de entrega está apagada en tu tienda.</p>
              ) : null}
              <div role="group" aria-label={`Medios de pago para ${title.toLowerCase()}`} className="grid gap-2">
                {METHODS_BY_MODE[key].map(({ code, title: methodTitle, text, pending }) => {
                  const checked = methods[key].includes(code as PaymentMethodCode);
                  const Icon = code === "MERCADO_PAGO" ? CreditCard : Banknote;
                  return (
                    <button
                      key={code}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      disabled={!on}
                      onClick={() => void save(toggleMethod(methods, key, code))}
                      className={`relative flex gap-3 rounded-[var(--panel-radius-card)] border-2 p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] disabled:cursor-not-allowed ${
                        checked
                          ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)]"
                          : "border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] hover:border-[color:var(--panel-border-strong)]"
                      }`}
                    >
                      <Icon className="mt-0.5 h-5 w-5 shrink-0 text-[color:var(--panel-accent)]" aria-hidden="true" />
                      <span className="grid gap-0.5 pr-6">
                        <span className="text-sm font-semibold text-[color:var(--panel-text)]">
                          {methodTitle}
                          {pending ? <span className="ml-2 rounded-full bg-[color:var(--panel-surface-muted)] px-2 py-0.5 text-[11px] font-semibold text-[color:var(--panel-text-muted)]">Próximamente</span> : null}
                        </span>
                        <span className="text-[13px] text-[color:var(--panel-text-secondary)]">{text}</span>
                      </span>
                      <span
                        aria-hidden="true"
                        className={`absolute right-4 top-4 flex h-5 w-5 items-center justify-center rounded-[6px] border-2 ${
                          checked ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent)] text-white" : "border-[color:var(--panel-border-strong)]"
                        }`}
                      >
                        {checked ? <Check className="h-3.5 w-3.5" /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </Card>
          );
        })}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">
          {error}
        </p>
      ) : null}
      {saved && missing.length ? (
        <p role="status" className="text-sm text-[color:var(--panel-warning-text)]">
          Para {missing.join(" y ")} no hay ningún medio que tus clientes puedan usar hoy: el checkout no deja avanzar con esa modalidad.
        </p>
      ) : null}

      <Card variant="muted" className="grid gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
          <ShieldAlert className="h-4 w-4 text-[color:var(--panel-warning-text)]" aria-hidden="true" />
          Todavía no se cobra nada desde la tienda
        </h3>
        <ul className="list-disc space-y-1 pl-5 text-sm text-[color:var(--panel-text-secondary)]">
          <li>Un pedido en efectivo no queda pagado al crearse: lo marca como cobrado una persona autorizada de tu equipo.</li>
          <li>Mercado Pago se vincula en Commerce → Pagos; el cobro online se habilita recién después de una compra de prueba.</li>
        </ul>
      </Card>
    </div>
  );
}
