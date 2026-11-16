"use client";

import { useEffect } from "react";
import { CircleAlert, Pencil } from "lucide-react";
import Card from "@/components/ui/card";
import type { CommerceStoreFields, CommerceView } from "../commerce-view";
import { hoursSummary } from "./hours";
import type { StepProps } from "./setup-wizard";
import { zoneSummary } from "./zone-geometry";

export function paymentSummary(intent: CommerceStoreFields["paymentIntent"]): string {
  const names = [
    intent?.mercadoPago ? "Mercado Pago" : null,
    intent?.cash ? "Efectivo" : null,
    intent?.custom ? "Otra pasarela" : null,
  ].filter(Boolean);
  return names.length ? `${names.join(", ")} · sin conectar todavía` : "Sin elegir";
}

const METHOD_LABEL: Record<string, string> = {
  CASH_ON_PICKUP: "Efectivo al retirar",
  CASH_ON_DELIVERY: "Efectivo al recibir",
  MERCADO_PAGO: "Mercado Pago (próximamente)",
};

/** C3.2 — Medios por modalidad, si ya los configuró. */
export function paymentMethodsSummary(store: Pick<CommerceStoreFields, "paymentMethods" | "paymentIntent" | "pickupEnabled" | "deliveryEnabled"> | null): [string, string][] {
  const m = store?.paymentMethods;
  if (!m) return [["Medios elegidos", paymentSummary(store?.paymentIntent ?? null)]];
  const list = (codes: string[]) => (codes.length ? codes.map((c) => METHOD_LABEL[c] ?? c).join(", ") : "Ninguno");
  const rows: [string, string][] = [];
  if (store.pickupEnabled) rows.push(["Retiro", list(m.pickup)]);
  if (store.deliveryEnabled) rows.push(["Delivery", list(m.delivery)]);
  return rows.length ? rows : [["Medios elegidos", "Sin formas de entrega"]];
}

/** Lo que falta en toda la configuración, más lo que falta para publicar. */
export function pendingItems(view: Pick<CommerceView, "steps" | "publication">): string[] {
  const missing = view.steps.slice(0, 5).flatMap((s) => s.problems);
  const blockers = view.publication.blockers
    .filter((b) => b.code !== "SETUP_INCOMPLETE" && b.code !== "MODULE_DISABLED")
    .map((b) => b.message);
  return [...missing, ...blockers];
}

export default function StepSummary({ view, goTo, registerFlush }: StepProps) {
  useEffect(() => {
    registerFlush(null);
  }, [registerFlush]);

  const s = view.store;
  const currency = s?.currency ?? view.prefill.currency;
  const modes = [s?.pickupEnabled ? "Retiro en local" : null, s?.deliveryEnabled ? "Delivery propio" : null].filter(Boolean);
  const activeZones = view.zones.filter((z) => z.active);
  const pending = pendingItems(view);

  const sections: { title: string; step: number; rows: [string, string][] }[] = [
    {
      title: "Identidad",
      step: 1,
      rows: [
        ["Nombre", s?.publicName ?? "—"],
        ["Descripción", s?.description ?? "—"],
        ["Contacto", [s?.phone, s?.email].filter(Boolean).join(" · ") || "—"],
        ["Moneda y zona horaria", [s?.currency, s?.timezone].filter(Boolean).join(" · ") || "—"],
        ["Dirección de la tienda", s?.subdomain ? `${s.subdomain}.${view.storeDomain} (reservado)` : "—"],
      ],
    },
    {
      title: "Dirección del local",
      step: 1,
      rows: [
        ["Dirección", [s?.addressLine, s?.city, s?.region, s?.country].filter(Boolean).join(", ") || "—"],
        ["Ubicación en el mapa", s?.latitude != null ? "Marcada" : "Falta"],
      ],
    },
    {
      title: "Entregas",
      step: 2,
      rows: [["Modalidades", modes.length ? modes.join(" y ") : "—"]],
    },
    ...(s?.deliveryEnabled
      ? [
          {
            title: "Barrios y costos",
            step: 3,
            rows: activeZones.length
              ? activeZones.map((z) => [z.name, zoneSummary(z, currency)] as [string, string])
              : ([["Barrios", "Ninguno elegido"]] as [string, string][]),
          },
        ]
      : []),
    {
      title: "Horarios",
      step: 4,
      rows: [
        ["Pedidos", hoursSummary(s?.orderHours)],
        ...(s?.pickupEnabled ? [["Retiro", s?.pickupHours ? hoursSummary(s.pickupHours) : "Igual que pedidos"] as [string, string]] : []),
        ...(s?.deliveryEnabled ? [["Delivery", s?.deliveryHours ? hoursSummary(s.deliveryHours) : "Igual que pedidos"] as [string, string]] : []),
        ["Preparación", s?.prepTimeMinutes != null ? `${s.prepTimeMinutes} min` : "—"],
        ["Días cerrados", s?.closedDates?.length ? `${s.closedDates.length}` : "Ninguno"],
      ],
    },
    {
      title: "Pagos",
      step: 5,
      rows: paymentMethodsSummary(s ?? null),
    },
  ];

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 content-start gap-4">
        {sections.map((section) => (
          <Card key={section.title} className="grid gap-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-[color:var(--panel-text)]">{section.title}</h3>
              <button
                type="button"
                onClick={() => goTo(section.step)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[color:var(--panel-accent)] hover:underline"
                aria-label={`Editar ${section.title}`}
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Editar
              </button>
            </div>
            <dl className="grid gap-2">
              {section.rows.map(([label, value]) => (
                <div key={label} className="grid gap-0.5 sm:grid-cols-[170px_minmax(0,1fr)] sm:gap-3">
                  <dt className="text-xs text-[color:var(--panel-text-muted)]">{label}</dt>
                  <dd className="min-w-0 break-words text-sm text-[color:var(--panel-text)]">{value}</dd>
                </div>
              ))}
            </dl>
          </Card>
        ))}
      </div>

      <div className="grid min-w-0 content-start gap-4">
        <Card variant="muted" className="grid gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
            <CircleAlert className="h-4 w-4 text-[color:var(--panel-warning-text)]" aria-hidden="true" />
            Pendiente antes de vender
          </h3>
          <ul className="list-disc space-y-1 pl-5 text-sm text-[color:var(--panel-text-secondary)]">
            {pending.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className="text-xs text-[color:var(--panel-text-muted)]">
            Al guardar, tu tienda queda <strong>configurada y pendiente de publicación</strong>. No recibe pedidos todavía.
          </p>
        </Card>
      </div>
    </div>
  );
}
