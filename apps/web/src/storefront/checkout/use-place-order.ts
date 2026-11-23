"use client";

import { useCallback, useRef, useState } from "react";
import type { PlacedOrder, PlaceOrderResult } from "../contract";
import { CONNECTION_LOST, newIdempotencyKey, placeFailure, type PlaceFailure } from "./place-order";

export type PlaceState =
  | { status: "idle" }
  | { status: "placing" }
  | { status: "failed"; failure: PlaceFailure }
  | { status: "placed"; order: PlacedOrder };

/**
 * Confirma el pedido. Mientras el contenido sea el mismo, usa la misma clave
 * de idempotencia: dos clics, un reintento o un corte de conexión nunca crean
 * dos pedidos. La clave y el contenido viven solo en memoria.
 */
export function usePlaceOrder(endpoint: string) {
  const [state, setState] = useState<PlaceState>({ status: "idle" });
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const inFlight = useRef(false);

  const place = useCallback(
    async (body: Record<string, unknown>) => {
      if (inFlight.current) return null;
      const signature = JSON.stringify(body);
      if (!attempt.current || attempt.current.signature !== signature) {
        attempt.current = { signature, key: newIdempotencyKey() };
      }
      inFlight.current = true;
      setState({ status: "placing" });
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          // `x-flikker-csrf`: la tienda solo acepta pedidos con sesión desde su propio origen (C5.2).
          headers: { "Content-Type": "application/json", "Idempotency-Key": attempt.current.key, "x-flikker-csrf": "1" },
          credentials: "same-origin",
          cache: "no-store",
          body: signature,
        });
        const data = (await res.json().catch(() => null)) as (PlaceOrderResult & { code?: string; message?: string }) | null;
        if (res.ok && data?.order) {
          setState({ status: "placed", order: data.order });
          return data.order;
        }
        const failure = placeFailure(res.status, data);
        // Después de un conflicto, el próximo intento (con el total aceptado) es otro pedido.
        if (!failure.retryable) attempt.current = null;
        setState({ status: "failed", failure });
        return null;
      } catch {
        setState({ status: "failed", failure: CONNECTION_LOST });
        return null;
      } finally {
        inFlight.current = false;
      }
    },
    [endpoint],
  );

  const dismiss = useCallback(() => setState((s) => (s.status === "failed" ? { status: "idle" } : s)), []);
  return { state, place, dismiss };
}
