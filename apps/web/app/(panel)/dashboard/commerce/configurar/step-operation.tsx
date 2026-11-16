"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarX, X } from "lucide-react";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import FormField from "@/components/ui/form-field";
import { Input, Textarea } from "@/components/ui/input";
import Switch from "@/components/ui/switch";
import type { WeeklyHours } from "../commerce-view";
import HoursEditor from "./hours-editor";
import OrdersPauseCard from "./orders-pause";
import { DEFAULT_HOURS, hoursProblem } from "./hours";
import { commerceRequest, useAutosave } from "./setup-api";
import type { StepProps } from "./setup-wizard";

interface Operation {
  orderHours: WeeklyHours;
  pickupHours: WeeklyHours | null;
  deliveryHours: WeeklyHours | null;
  closedDates: string[];
  prepTimeMinutes: number | null;
  scheduledOrdersEnabled: boolean;
  minOrderAmount: number | null;
  buyerInstructions: string | null;
  operationalContact: string | null;
  cancellationPolicy: string | null;
  maxConcurrentOrders: number | null;
}

const optionalNumber = (raw: string, integer: boolean): number | null | "invalid" => {
  const text = raw.trim().replace(",", ".");
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || (integer && !Number.isInteger(n))) return "invalid";
  return n;
};

export default function StepOperation({ view, reload, registerFlush, onSaveState }: StepProps) {
  const s = view.store;
  const currency = s?.currency ?? view.prefill.currency;
  const [op, setOp] = useState<Operation>(() => ({
    orderHours: s?.orderHours ?? DEFAULT_HOURS,
    pickupHours: s?.pickupHours ?? null,
    deliveryHours: s?.deliveryHours ?? null,
    closedDates: s?.closedDates ?? [],
    prepTimeMinutes: s?.prepTimeMinutes ?? 20,
    scheduledOrdersEnabled: s?.scheduledOrdersEnabled ?? false,
    minOrderAmount: s?.minOrderAmount ?? null,
    buyerInstructions: s?.buyerInstructions ?? null,
    operationalContact: s?.operationalContact ?? null,
    cancellationPolicy: s?.cancellationPolicy ?? null,
    maxConcurrentOrders: s?.maxConcurrentOrders ?? null,
  }));
  const [raw, setRaw] = useState({
    prep: String(op.prepTimeMinutes ?? ""),
    min: op.minOrderAmount === null ? "" : String(op.minOrderAmount),
    max: op.maxConcurrentOrders === null ? "" : String(op.maxConcurrentOrders),
  });
  const [newDate, setNewDate] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const autosave = useAutosave<Operation>((patch) => commerceRequest("/operation", { method: "PATCH", body: patch }));
  const { queue, flush } = autosave;
  useEffect(() => onSaveState(autosave.state), [autosave.state, onSaveState]);
  useEffect(() => {
    registerFlush(() => flush());
    return () => registerFlush(null);
  }, [flush, registerFlush]);

  // Propuesta inicial guardada de entrada: si el dueño la acepta, ya está.
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    const patch: Partial<Operation> = {};
    if (!s?.orderHours) patch.orderHours = op.orderHours;
    if (s?.prepTimeMinutes == null && op.prepTimeMinutes !== null) patch.prepTimeMinutes = op.prepTimeMinutes;
    if (Object.keys(patch).length > 0) queue(patch);
  }, [queue, op, s]);

  function update(patch: Partial<Operation>) {
    const next = { ...op, ...patch };
    setOp(next);
    const hoursIssue =
      hoursProblem(next.orderHours) ??
      (next.pickupHours ? hoursProblem(next.pickupHours) : null) ??
      (next.deliveryHours ? hoursProblem(next.deliveryHours) : null);
    setProblem(hoursIssue);
    // Un horario con errores no se manda hasta que esté bien; el resto sí.
    const safe = { ...patch };
    if (hoursIssue) {
      delete safe.orderHours;
      delete safe.pickupHours;
      delete safe.deliveryHours;
    }
    if (Object.keys(safe).length > 0) queue(safe);
  }

  function numberField(key: "prep" | "min" | "max", value: string) {
    setRaw((r) => ({ ...r, [key]: value }));
    const parsed = optionalNumber(value, key !== "min");
    if (parsed === "invalid") return;
    if (key === "prep") update({ prepTimeMinutes: parsed });
    if (key === "min") update({ minOrderAmount: parsed === null ? null : Math.round(parsed * 100) / 100 });
    if (key === "max") update({ maxConcurrentOrders: parsed === 0 ? null : parsed });
  }

  const separate = (key: "pickupHours" | "deliveryHours", applies: boolean, title: string) =>
    applies ? (
      <Card className="grid gap-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[color:var(--panel-text)]">{title}</h3>
          <label className="flex items-center gap-2 text-xs text-[color:var(--panel-text-secondary)]">
            Igual que los pedidos
            <Switch
              checked={op[key] === null}
              label={`${title}: igual que el horario de pedidos`}
              onCheckedChange={() => update({ [key]: op[key] === null ? { ...op.orderHours } : null })}
            />
          </label>
        </div>
        {op[key] ? <HoursEditor label={title} value={op[key]!} onChange={(v) => update({ [key]: v })} /> : null}
      </Card>
    ) : null;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 content-start gap-5">
        <OrdersPauseCard store={view.store} onChange={reload} />
        <Card className="grid gap-3">
          <h3 className="text-sm font-semibold text-[color:var(--panel-text)]">Horario para recibir pedidos</h3>
          <p className="text-xs text-[color:var(--panel-text-muted)]">
            En hora de {(s?.timezone ?? view.prefill.timezone).replace("America/", "").replace("_", " ")}.
          </p>
          <HoursEditor label="Horario para recibir pedidos" value={op.orderHours} onChange={(v) => update({ orderHours: v })} />
          {problem ? (
            <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">
              {problem} Hasta corregirlo, el horario no se guarda.
            </p>
          ) : null}
        </Card>
        {separate("pickupHours", s?.pickupEnabled ?? false, "Horario de retiro")}
        {separate("deliveryHours", s?.deliveryEnabled ?? false, "Horario de delivery")}

        <Card className="grid gap-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
            <CalendarX className="h-4 w-4" aria-hidden="true" /> Días cerrados
          </h3>
          <div className="flex flex-wrap items-end gap-2">
            <FormField label="Fecha" htmlFor="o-date">
              <Input id="o-date" type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className="w-44" />
            </FormField>
            <Button
              variant="secondary"
              disabled={!newDate || op.closedDates.includes(newDate)}
              onClick={() => {
                update({ closedDates: [...op.closedDates, newDate].sort() });
                setNewDate("");
              }}
              className="h-10"
            >
              Agregar
            </Button>
          </div>
          {op.closedDates.length ? (
            <ul className="flex flex-wrap gap-2">
              {op.closedDates.map((d) => (
                <li key={d} className="inline-flex items-center gap-1 rounded-full bg-[color:var(--panel-surface-muted)] py-1 pl-3 pr-1 text-xs font-semibold text-[color:var(--panel-text)]">
                  {new Date(`${d}T12:00:00`).toLocaleDateString("es-UY", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
                  <button
                    type="button"
                    aria-label={`Quitar ${d}`}
                    onClick={() => update({ closedDates: op.closedDates.filter((x) => x !== d) })}
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-[color:var(--panel-border)]"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[color:var(--panel-text-muted)]">Feriados o días especiales en los que no tomás pedidos.</p>
          )}
        </Card>
      </div>

      <div className="grid min-w-0 content-start gap-5">
        <Card className="grid gap-4">
          <h3 className="text-sm font-semibold text-[color:var(--panel-text)]">Operación</h3>
          <div className="grid grid-cols-2 gap-3">
            <FormField label="Preparación (min)" htmlFor="o-prep" required hint="Tiempo estimado por pedido.">
              <Input id="o-prep" inputMode="numeric" value={raw.prep} onChange={(e) => numberField("prep", e.target.value)} />
            </FormField>
            <FormField label={`Pedido mínimo (${currency})`} htmlFor="o-min" hint="Opcional.">
              <Input id="o-min" inputMode="decimal" value={raw.min} onChange={(e) => numberField("min", e.target.value)} />
            </FormField>
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-[color:var(--panel-text)]">Pedidos programados</p>
              <p className="text-xs text-[color:var(--panel-text-muted)]">El cliente elige para cuándo lo quiere.</p>
            </div>
            <Switch
              checked={op.scheduledOrdersEnabled}
              label="Permitir pedidos programados"
              onCheckedChange={() => update({ scheduledOrdersEnabled: !op.scheduledOrdersEnabled })}
            />
          </div>
          <FormField label="Pedidos a la vez (opcional)" htmlFor="o-max" hint="Máximo de pedidos en preparación al mismo tiempo. Vacío = sin límite.">
            <Input id="o-max" inputMode="numeric" value={raw.max} onChange={(e) => numberField("max", e.target.value)} />
          </FormField>
        </Card>

        <Card className="grid gap-4">
          <h3 className="text-sm font-semibold text-[color:var(--panel-text)]">Para tus compradores</h3>
          <FormField label="Contacto operativo (opcional)" htmlFor="o-contact" hint="A quién llamar si hay un problema con un pedido.">
            <Input
              id="o-contact"
              maxLength={160}
              value={op.operationalContact ?? ""}
              onChange={(e) => update({ operationalContact: e.target.value || null })}
            />
          </FormField>
          <FormField label="Instrucciones (opcional)" htmlFor="o-instr" hint="Ej.: “Retirá por la puerta lateral”.">
            <Textarea
              id="o-instr"
              maxLength={500}
              className="min-h-20"
              value={op.buyerInstructions ?? ""}
              onChange={(e) => update({ buyerInstructions: e.target.value || null })}
            />
          </FormField>
          <FormField label="Condiciones de cancelación (opcional)" htmlFor="o-cancel">
            <Textarea
              id="o-cancel"
              maxLength={1000}
              className="min-h-20"
              placeholder="Ej.: Podés cancelar sin costo hasta que empecemos a preparar tu pedido."
              value={op.cancellationPolicy ?? ""}
              onChange={(e) => update({ cancellationPolicy: e.target.value || null })}
            />
          </FormField>
        </Card>
      </div>
    </div>
  );
}
