"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readApiError } from "../commerce-view";

export const COMMERCE_API = "/api/proxy/commerce";

/** Llamada a la API de Commerce. Tira el mensaje real del backend si falla. */
export async function commerceRequest<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await fetch(`${COMMERCE_API}${path}`, {
    method: init.method ?? "GET",
    headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  if (!response.ok) throw new Error(await readApiError(response));
  return (await response.json()) as T;
}

export type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * Guardado automático: junta los cambios que el dueño va haciendo y los
 * manda después de una pausa corta. Lo que falta para "Continuar" lo decide
 * el backend; acá solo se guarda.
 */
export function useAutosave<T extends object>(
  save: (patch: Partial<T>) => Promise<unknown>,
  delayMs = 900,
) {
  const [state, setState] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Partial<T>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (inflight.current) await inflight.current;
    const patch = pending.current;
    if (Object.keys(patch).length === 0) return;
    pending.current = {};
    setState("saving");
    const run = (async () => {
      try {
        await saveRef.current(patch);
        setState("saved");
        setError(null);
      } catch (caught) {
        // Lo que no se pudo guardar vuelve a la cola para el próximo intento.
        pending.current = { ...patch, ...pending.current };
        setState("error");
        setError(caught instanceof Error ? caught.message : "No se pudo guardar.");
        throw caught;
      }
    })();
    inflight.current = run.finally(() => {
      inflight.current = null;
    }).catch(() => undefined);
    await run;
  }, []);

  const queue = useCallback(
    (patch: Partial<T>) => {
      pending.current = { ...pending.current, ...patch };
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void flush().catch(() => undefined);
      }, delayMs);
    },
    [delayMs, flush],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return { queue, flush, state, error };
}

export function saveStateLabel(state: SaveState): string {
  switch (state) {
    case "saving":
      return "Guardando…";
    case "saved":
      return "Guardado";
    case "error":
      return "No se pudo guardar";
    default:
      return "";
  }
}
