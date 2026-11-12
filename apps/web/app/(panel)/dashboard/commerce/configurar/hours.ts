import type { TimeInterval, Weekday, WeeklyHours } from "../commerce-view";

export const WEEKDAYS: { key: Weekday; short: string; long: string }[] = [
  { key: "mon", short: "Lun", long: "Lunes" },
  { key: "tue", short: "Mar", long: "Martes" },
  { key: "wed", short: "Mié", long: "Miércoles" },
  { key: "thu", short: "Jue", long: "Jueves" },
  { key: "fri", short: "Vie", long: "Viernes" },
  { key: "sat", short: "Sáb", long: "Sábado" },
  { key: "sun", short: "Dom", long: "Domingo" },
];

/** Propuesta de partida: de lunes a sábado, mediodía y noche. Editable. */
export const DEFAULT_HOURS: WeeklyHours = {
  mon: [{ open: "11:00", close: "15:00" }, { open: "19:00", close: "23:00" }],
  tue: [{ open: "11:00", close: "15:00" }, { open: "19:00", close: "23:00" }],
  wed: [{ open: "11:00", close: "15:00" }, { open: "19:00", close: "23:00" }],
  thu: [{ open: "11:00", close: "15:00" }, { open: "19:00", close: "23:00" }],
  fri: [{ open: "11:00", close: "15:00" }, { open: "19:00", close: "23:59" }],
  sat: [{ open: "11:00", close: "15:00" }, { open: "19:00", close: "23:59" }],
};

const toMinutes = (t: string) => (t === "24:00" ? 1440 : Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)));

/**
 * Mismas reglas que el backend, para avisar antes de guardar: HH:MM, una
 * franja que pasa la medianoche (cierra antes de abrir) va última, y no hay
 * superposiciones en el día.
 */
export function dayProblem(intervals: TimeInterval[]): string | null {
  const sorted = [...intervals].sort((a, b) => toMinutes(a.open) - toMinutes(b.open));
  for (const { open, close } of sorted) {
    if (!/^\d{2}:\d{2}$/.test(open) || !/^\d{2}:\d{2}$/.test(close)) return "Completá las horas.";
    if (open === close) return "Una franja no puede abrir y cerrar a la misma hora.";
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const current = sorted[i];
    const end = toMinutes(current.close) < toMinutes(current.open) ? 1440 : toMinutes(current.close);
    if (end > toMinutes(sorted[i + 1].open)) return "Hay franjas que se superponen.";
  }
  return null;
}

export function hoursProblem(hours: WeeklyHours): string | null {
  for (const day of WEEKDAYS) {
    const problem = dayProblem(hours[day.key] ?? []);
    if (problem) return `${day.long}: ${problem}`;
  }
  return null;
}

function intervalsText(intervals: TimeInterval[]): string {
  return intervals
    .map(({ open, close }) => `${open}–${close}${toMinutes(close) < toMinutes(open) ? " (+1)" : ""}`)
    .join(", ");
}

/**
 * "Lun a Vie 11:00–15:00, 19:00–23:00 · Sáb 11:00–15:00 · Dom cerrado".
 * Agrupa días seguidos con el mismo horario.
 */
export function hoursSummary(hours: WeeklyHours | null | undefined): string {
  if (!hours) return "Sin definir";
  const groups: { from: string; to: string; text: string }[] = [];
  for (const day of WEEKDAYS) {
    const list = hours[day.key] ?? [];
    const text = list.length ? intervalsText(list) : "cerrado";
    const last = groups[groups.length - 1];
    if (last && last.text === text) last.to = day.short;
    else groups.push({ from: day.short, to: day.short, text });
  }
  if (groups.every((g) => g.text === "cerrado")) return "Cerrado todos los días";
  return groups.map((g) => `${g.from === g.to ? g.from : `${g.from} a ${g.to}`} ${g.text}`).join(" · ");
}

export function copyDayToAll(hours: WeeklyHours, from: Weekday): WeeklyHours {
  const source = hours[from] ?? [];
  const next: WeeklyHours = {};
  for (const day of WEEKDAYS) next[day.key] = source.map((i) => ({ ...i }));
  return next;
}
