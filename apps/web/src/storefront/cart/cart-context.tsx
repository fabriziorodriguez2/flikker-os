"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CartQuote } from "../contract";
import {
  acceptPrices as acceptPricesIn,
  addLine,
  clearCart,
  emptyCart,
  parseCart,
  quotePayload,
  quoteSignature,
  removeLine,
  replaceLine,
  serializeCart,
  setQuantity,
  storageKey,
  withLineKeys,
  type CartError,
  type CartState,
  type NewLine,
} from "./cart-store";

export type QuoteStatus = "idle" | "loading" | "ready" | "error";

interface CartContextValue {
  demo: boolean;
  /** Ya se leyó lo guardado (antes de eso no se muestra el contador, para no parpadear). */
  ready: boolean;
  /** False si el navegador no deja guardar (el carrito vive solo en esta pestaña). */
  persistent: boolean;
  state: CartState;
  quote: CartQuote | null;
  status: QuoteStatus;
  /** Mensaje del último error al cotizar. */
  quoteError: string | null;
  /** La cotización corresponde al carrito actual. */
  fresh: boolean;
  lastError: CartError | null;
  open: boolean;
  setOpen: (open: boolean) => void;
  add: (line: NewLine) => CartError | undefined;
  update: (key: string, quantity: number) => void;
  remove: (key: string) => void;
  replace: (oldKey: string, line: NewLine) => CartError | undefined;
  clear: () => void;
  acceptPrices: () => void;
  retry: () => void;
  productHref: (slug: string) => string;
  /** C3.2 — Página del checkout. */
  checkoutHref: string;
}

const CartContext = createContext<CartContextValue | null>(null);

/** El carrito de esta tienda, o null si la tienda no tiene carrito. */
export function useCart(): CartContextValue | null {
  return useContext(CartContext);
}

function safeStorage(): Storage | null {
  try {
    const s = window.localStorage;
    const probe = "flk-cart:probe";
    s.setItem(probe, "1");
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

export function CartProvider({
  scope,
  endpoint,
  demo,
  productBase,
  checkoutHref,
  children,
}: {
  scope: string;
  endpoint: string;
  demo: boolean;
  productBase: string;
  checkoutHref: string;
  children: ReactNode;
}) {
  const key = storageKey(scope);
  const [state, setState] = useState<CartState>(() => emptyCart(0));
  const [ready, setReady] = useState(false);
  const [persistent, setPersistent] = useState(true);
  const [quote, setQuote] = useState<CartQuote | null>(null);
  const [quotedSig, setQuotedSig] = useState<string | null>(null);
  const [status, setStatus] = useState<QuoteStatus>("idle");
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [lastError, setLastError] = useState<CartError | null>(null);
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const skipSave = useRef(true);

  // Leer lo guardado (solo en el navegador) y seguir los cambios de otras pestañas.
  useEffect(() => {
    const storage = safeStorage();
    setPersistent(Boolean(storage));
    setState(parseCart(storage?.getItem(key) ?? null));
    setReady(true);
    if (!storage) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key) return;
      skipSave.current = true;
      setState(parseCart(event.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key]);

  // Guardar cada cambio propio.
  useEffect(() => {
    if (!ready) return;
    if (skipSave.current) {
      skipSave.current = false;
      return;
    }
    try {
      if (state.lines.length === 0) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, serializeCart(state));
    } catch {
      setPersistent(false);
    }
  }, [state, ready, key]);

  // Cotizar en el backend cada vez que cambia el carrito (con espera y cancelando la anterior).
  const signature = quoteSignature(state);
  useEffect(() => {
    if (!ready) return;
    if (state.lines.length === 0) {
      setQuote(null);
      setQuotedSig(signature);
      setStatus("idle");
      setQuoteError(null);
      return;
    }
    const controller = new AbortController();
    const snapshot = state;
    setStatus("loading");
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(quotePayload(snapshot)),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(
            res.status === 404
              ? "Esta tienda no está disponible ahora."
              : res.status === 429
                ? "Demasiados intentos. Esperá un momento y probá de nuevo."
                : "No pudimos actualizar los precios.",
          );
        }
        const data = withLineKeys(snapshot, (await res.json()) as CartQuote);
        if (!data) throw new Error("No pudimos actualizar los precios.");
        setQuote(data);
        setQuotedSig(quoteSignature(snapshot));
        setStatus("ready");
        setQuoteError(null);
      } catch (error) {
        if ((error as Error).name === "AbortError") return;
        setStatus("error");
        setQuoteError(
          error instanceof TypeError
            ? "Sin conexión: no pudimos actualizar los precios."
            : (error as Error).message || "No pudimos actualizar los precios.",
        );
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // `signature` resume las líneas; `attempt` fuerza un reintento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, ready, endpoint, attempt]);

  // Precios al día: se vuelve a cotizar al abrir el carrito y al volver a la
  // pestaña (el comercio pudo cambiar un precio o agotar algo mientras tanto).
  useEffect(() => {
    if (open) setAttempt((n) => n + 1);
  }, [open]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") setAttempt((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // Las acciones calculan sobre el estado vigente (no dentro de un updater
  // diferido), así pueden devolver el error en el acto.
  const current = useRef(state);
  useEffect(() => {
    current.current = state;
  }, [state]);
  const apply = useCallback((fn: (s: CartState) => { state: CartState; error?: CartError }) => {
    const r = fn(current.current);
    current.current = r.state;
    setState(r.state);
    setLastError(r.error ?? null);
    return r.error;
  }, []);

  const value = useMemo<CartContextValue>(
    () => ({
      demo,
      ready,
      persistent,
      state,
      quote,
      status,
      quoteError,
      fresh: status === "ready" && quotedSig === signature,
      lastError,
      open,
      setOpen,
      add: (line) => apply((s) => addLine(s, line)),
      update: (k, q) => void apply((s) => setQuantity(s, k, q)),
      remove: (k) => void apply((s) => ({ state: removeLine(s, k) })),
      replace: (oldKey, line) => apply((s) => replaceLine(s, oldKey, line)),
      clear: () => void apply(() => ({ state: clearCart() })),
      acceptPrices: () => {
        if (quote) apply((s) => ({ state: acceptPricesIn(s, quote) }));
      },
      retry: () => setAttempt((n) => n + 1),
      productHref: (slug) => `${productBase}/${encodeURIComponent(slug)}`,
      checkoutHref,
    }),
    [demo, ready, persistent, state, quote, status, quoteError, quotedSig, signature, lastError, open, apply, productBase, checkoutHref],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}
