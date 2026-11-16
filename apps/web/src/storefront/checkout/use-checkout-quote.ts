"use client";

import { useCallback, useEffect, useState } from "react";
import type { CheckoutQuote } from "../contract";
import type { CartState } from "../cart/cart-store";
import { withLineKeys } from "../cart/cart-store";

export type CheckoutQuoteStatus = "idle" | "loading" | "ready" | "error";

/**
 * Cotización del checkout en el backend cada vez que cambia lo elegido (con
 * una espera corta y cancelando la anterior). `fresh` = la cotización en
 * pantalla corresponde a lo que está elegido ahora: sin eso no se avanza.
 * El navegador nunca calcula importes; solo muestra los de la API.
 */
export function useCheckoutQuote(endpoint: string, state: CartState, payload: unknown, enabled: boolean, delayMs = 350) {
  const [quote, setQuote] = useState<CheckoutQuote | null>(null);
  const [status, setStatus] = useState<CheckoutQuoteStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [quotedKey, setQuotedKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify(payload);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const snapshot = state;
    setStatus("loading");
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          body: key,
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(
            res.status === 404
              ? "Esta tienda no está disponible ahora."
              : res.status === 429
                ? "Demasiados intentos. Esperá un momento y probá de nuevo."
                : "No pudimos calcular tu pedido.",
          );
        }
        const data = (await res.json()) as CheckoutQuote;
        const cart = withLineKeys(snapshot, data.cart);
        if (!cart) throw new Error("No pudimos calcular tu pedido.");
        setQuote({ ...data, cart });
        setQuotedKey(key);
        setStatus("ready");
        setError(null);
      } catch (caught) {
        if ((caught as Error).name === "AbortError") return;
        setStatus("error");
        setError(
          caught instanceof TypeError
            ? "Sin conexión: no pudimos calcular tu pedido."
            : (caught as Error).message || "No pudimos calcular tu pedido.",
        );
      }
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // `key` resume el pedido entero; `attempt` fuerza un reintento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, endpoint, enabled, attempt, delayMs]);

  // Al volver a la pestaña: el comercio pudo cambiar un precio o cerrar.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") setAttempt((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { quote, status, error, fresh: status === "ready" && quotedKey === key, retry };
}
