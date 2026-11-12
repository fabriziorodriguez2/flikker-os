"use client";

import { Copy, Plus, X } from "lucide-react";
import Switch from "@/components/ui/switch";
import type { WeeklyHours } from "../commerce-view";
import { copyDayToAll, dayProblem, WEEKDAYS } from "./hours";

/**
 * Horario semanal editable: por día, abierto/cerrado y hasta 4 franjas.
 * Inputs nativos de hora (teclado y lector de pantalla incluidos).
 */
export default function HoursEditor({
  value,
  onChange,
  label,
}: {
  value: WeeklyHours;
  onChange: (next: WeeklyHours) => void;
  label: string;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="sr-only">{label}</legend>
      {WEEKDAYS.map((day) => {
        const intervals = value[day.key] ?? [];
        const open = intervals.length > 0;
        const problem = dayProblem(intervals);
        const set = (next: typeof intervals) => onChange({ ...value, [day.key]: next });
        return (
          <div key={day.key} className="grid gap-2 border-b border-[color:var(--panel-border)] pb-2 last:border-0 sm:grid-cols-[110px_minmax(0,1fr)] sm:items-start">
            <div className="flex items-center gap-2.5 pt-1.5">
              <Switch
                checked={open}
                label={`${day.long}: ${open ? "abierto" : "cerrado"}`}
                onCheckedChange={() => set(open ? [] : [{ open: "11:00", close: "23:00" }])}
              />
              <span className="text-sm font-semibold text-[color:var(--panel-text)]">{day.short}</span>
            </div>
            {open ? (
              <div className="grid gap-1.5">
                {intervals.map((interval, index) => (
                  <div key={index} className="flex flex-wrap items-center gap-2">
                    <input
                      type="time"
                      aria-label={`${day.long}, franja ${index + 1}: abre`}
                      value={interval.open}
                      onChange={(e) => set(intervals.map((it, i) => (i === index ? { ...it, open: e.target.value } : it)))}
                      className={TIME}
                    />
                    <span className="text-xs text-[color:var(--panel-text-muted)]">a</span>
                    <input
                      type="time"
                      aria-label={`${day.long}, franja ${index + 1}: cierra`}
                      value={interval.close === "24:00" ? "23:59" : interval.close}
                      onChange={(e) => set(intervals.map((it, i) => (i === index ? { ...it, close: e.target.value } : it)))}
                      className={TIME}
                    />
                    <button
                      type="button"
                      aria-label={`Quitar franja ${index + 1} del ${day.long}`}
                      onClick={() => set(intervals.filter((_, i) => i !== index))}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-[color:var(--panel-text-muted)] hover:bg-[color:var(--panel-surface-muted)]"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                ))}
                <div className="flex flex-wrap gap-3">
                  {intervals.length < 4 ? (
                    <button
                      type="button"
                      onClick={() => set([...intervals, { open: "19:00", close: "23:00" }])}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[color:var(--panel-accent)] hover:underline"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Otra franja
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onChange(copyDayToAll(value, day.key))}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[color:var(--panel-text-secondary)] hover:underline"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copiar a todos los días
                  </button>
                </div>
                {problem ? (
                  <p role="alert" className="text-xs text-[color:var(--panel-danger-text)]">
                    {problem}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="pt-1.5 text-sm text-[color:var(--panel-text-muted)]">Cerrado</p>
            )}
          </div>
        );
      })}
      <p className="text-xs text-[color:var(--panel-text-muted)]">
        Si cerrás después de la medianoche (por ejemplo 20:00 a 02:00), poné la hora tal cual: se entiende que termina al día siguiente.
      </p>
    </fieldset>
  );
}

const TIME =
  "h-9 rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] px-2 text-sm text-[color:var(--panel-text)] outline-none focus:border-[color:var(--panel-accent)] focus:ring-[3px] focus:ring-[color:var(--panel-focus-ring)]";
