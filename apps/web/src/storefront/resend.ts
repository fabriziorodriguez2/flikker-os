"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Espera para pedir otro código. El tiempo lo dice SIEMPRE el servidor
 * (`retryAfterSeconds` o `Retry-After`); acá solo se muestra. Saltearla desde
 * el navegador no manda nada: el límite lo aplica la API.
 */
export function retryAfterOf(status: number, data: Record<string, unknown> | null, header: string | null): number | null {
  const details = data?.details as { retryAfterSeconds?: unknown } | undefined;
  const raw = status === 429 ? (details?.retryAfterSeconds ?? header) : data?.retryAfterSeconds;
  const n = typeof raw === "string" ? Number(raw) : raw;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.min(Math.ceil(n), 24 * 3600) : null;
}

export function waitText(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 100) return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return `${Math.ceil(seconds / 60)} minutos`;
}

/** Cuenta regresiva por reloj (no se atrasa si la pestaña queda en segundo plano). */
export function useResendWait() {
  const [until, setUntil] = useState(0);
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!until) return;
    const t = window.setInterval(() => {
      const next = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setLeft(next);
      if (next === 0) window.clearInterval(t);
    }, 500);
    return () => window.clearInterval(t);
  }, [until]);
  const start = useCallback((seconds: number | null) => {
    if (!seconds) return;
    setUntil(Date.now() + seconds * 1000);
    setLeft(seconds);
  }, []);
  return { left, start };
}
