"use client";

import { useEffect, useRef, useState } from "react";
import type { PublicQuote } from "./contract";

/**
 * Pide el precio al backend (`quoteSelection()`) cada vez que cambia la
 * selección. Con una pequeña espera para no disparar un pedido por cada
 * toque, y cancelando el anterior: el precio en pantalla siempre corresponde
 * a la última selección. El frontend nunca suma importes por su cuenta.
 *
 * `loading` también es true mientras la cotización en pantalla es de una
 * selección anterior (durante la espera): nadie puede agregar al carrito con
 * un precio que no corresponde a lo elegido.
 */
export function useQuote(endpoint: string, variantId: string | null, optionIds: string[], delayMs = 150, quantity = 1) {
  const [quote, setQuote] = useState<PublicQuote | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [quotedKey, setQuotedKey] = useState<string | null>(null);
  const key = JSON.stringify([variantId, optionIds, quantity]);
  const latest = useRef(key);

  useEffect(() => {
    latest.current = key;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ variantId, optionIds, quantity }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as PublicQuote;
        if (latest.current === key) {
          setQuote(data);
          setQuotedKey(key);
          setFailed(false);
        }
      } catch (error) {
        if ((error as Error).name !== "AbortError" && latest.current === key) setFailed(true);
      } finally {
        if (latest.current === key) setLoading(false);
      }
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // `key` resume variantId + optionIds + quantity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint, key, delayMs]);

  return { quote, loading: loading || quotedKey !== key, failed };
}
