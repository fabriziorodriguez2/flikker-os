"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Bell, BellRing, Volume2, VolumeX, Wifi, WifiOff } from "lucide-react";
import Button from "@/components/ui/button";
import { ALERT_LABEL, STATE_LABEL, type OrderAlert } from "./alerts-model";
import type { StreamStatus } from "./use-order-events";

const STATE_CLASS: Record<OrderAlert["state"], string> = {
  NEW: "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)]",
  READ: "border-[color:var(--panel-border)] bg-[color:var(--panel-surface)]",
  HANDLED: "border-[color:var(--panel-border)] bg-[color:var(--panel-surface-subtle)] opacity-80",
};

function timeAgo(iso: string, now: number) {
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  return m < 1 ? "recién" : m < 60 ? `hace ${m} min` : `hace ${Math.floor(m / 60)} h`;
}

/** Estado del tiempo real, visible y anunciado sin molestar. */
export function LiveStatus({ status }: { status: StreamStatus }) {
  const live = status === "live";
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold ${
        live
          ? "border-[color:var(--panel-success-border)] bg-[color:var(--panel-success-bg)] text-[color:var(--panel-success-text)]"
          : "border-[color:var(--panel-warning-border)] bg-[color:var(--panel-warning-bg)] text-[color:var(--panel-warning-text)]"
      }`}
    >
      {live ? <Wifi className="h-3 w-3" aria-hidden="true" /> : <WifiOff className="h-3 w-3" aria-hidden="true" />}
      {live ? "En vivo" : status === "connecting" ? "Conectando…" : "Sin conexión en vivo: actualiza cada 15 s"}
    </span>
  );
}

/**
 * Campana de avisos: nuevos / vistos / gestionados, marcar como vistos, abrir
 * el pedido, y el sonido (apagado salvo que el usuario lo active).
 */
export default function AlertsCenter({
  alerts,
  unread,
  soundOn,
  soundHint = false,
  onToggleSound,
  onOpenOrder,
  onMarkAllRead,
}: {
  alerts: OrderAlert[];
  unread: number;
  soundOn: boolean;
  /** La última vez estaba activado: se sugiere volver a activarlo (requiere un clic). */
  soundHint?: boolean;
  onToggleSound: () => void;
  onOpenOrder: (alert: OrderAlert) => void;
  onMarkAllRead: () => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onClick = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  return (
    <div ref={box} className="relative flex items-center gap-1">
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={soundOn}
        onClick={onToggleSound}
        leadingIcon={soundOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
      >
        {soundOn ? "Sonido activado" : soundHint ? "Reactivar sonido" : "Activar sonido"}
      </Button>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        onClick={() => setOpen((o) => !o)}
        className="relative inline-flex h-9 items-center gap-1.5 rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] px-3 text-sm font-semibold text-[color:var(--panel-text)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
      >
        {unread ? <BellRing className="h-4 w-4 text-[color:var(--panel-accent)]" aria-hidden="true" /> : <Bell className="h-4 w-4" aria-hidden="true" />}
        Avisos
        {unread ? (
          <span className="rounded-full bg-[color:var(--panel-danger-text)] px-1.5 text-xs tabular-nums text-white">
            {unread}
            <span className="sr-only"> sin ver</span>
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          id={`${id}-list`}
          className="absolute right-0 top-11 z-30 w-[min(92vw,380px)] rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-2 shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <p className="text-sm font-semibold text-[color:var(--panel-text)]">Avisos</p>
            {unread ? (
              <button type="button" onClick={onMarkAllRead} className="text-xs font-semibold text-[color:var(--panel-accent)] hover:underline">
                Marcar todos como vistos
              </button>
            ) : null}
          </div>
          {alerts.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-[color:var(--panel-text-muted)]">No hay avisos.</p>
          ) : (
            <ul className="grid max-h-[60vh] gap-1.5 overflow-y-auto" aria-label="Lista de avisos">
              {alerts.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onOpenOrder(a);
                    }}
                    className={`grid w-full gap-0.5 rounded-[var(--panel-radius-control)] border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${STATE_CLASS[a.state]}`}
                  >
                    <span className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold uppercase tracking-[0.06em] text-[color:var(--panel-text-secondary)]">{ALERT_LABEL[a.kind] ?? a.kind}</span>
                      <span className="text-[color:var(--panel-text-secondary)]">
                        {STATE_LABEL[a.state]} · {timeAgo(a.createdAt, now)}
                      </span>
                    </span>
                    <span className={`text-sm ${a.state === "NEW" ? "font-semibold text-[color:var(--panel-text)]" : "text-[color:var(--panel-text-secondary)]"}`}>{a.message}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
