"use client";

import { useEffect, useRef, useState } from "react";
import { SseParser } from "../../intelligence/sse";
import { COMMERCE_API } from "../configurar/setup-api";
import { reconnectDelay, type OrderAlert } from "./alerts-model";

export type StreamStatus = "connecting" | "live" | "offline";

/**
 * C3.4 — Tiempo real de Pedidos por SSE (a través del proxy del panel).
 *
 * - Reconexión automática con espera creciente.
 * - Al reconectar pide desde el último `seq` visto: el servidor reenvía
 *   desde la base lo que se perdió mientras no hubo conexión.
 * - No es la fuente de verdad: cada aviso dispara una relectura de la
 *   bandeja, y la consulta periódica sigue como respaldo.
 */
export function useOrderEvents(handlers: { onAlert: (a: OrderAlert) => void; onOrdersChanged: () => void; onReconnect: () => void }) {
  const [status, setStatus] = useState<StreamStatus>("connecting");
  const cursor = useRef(0);
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });

  useEffect(() => {
    let stopped = false;
    let attempt = 0;
    let controller: AbortController | null = null;
    let timer: number | null = null;

    const connect = async () => {
      if (stopped) return;
      controller = new AbortController();
      setStatus("connecting");
      try {
        const res = await fetch(`${COMMERCE_API}/orders/events?after=${cursor.current}`, {
          headers: { Accept: "text/event-stream" },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok || !res.body) throw new Error(String(res.status));
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        const parser = new SseParser();
        let first = true;
        while (!stopped) {
          const chunk = await reader.read();
          if (chunk.done) break;
          for (const message of parser.push(decoder.decode(chunk.value, { stream: true }))) {
            if (message.event === "hello") {
              setStatus("live");
              if (attempt > 0 || !first) ref.current.onReconnect();
              attempt = 0;
              first = false;
              const hello = JSON.parse(message.data) as { lastSeq: number };
              if (!cursor.current) cursor.current = hello.lastSeq;
            } else if (message.event === "alert") {
              const alert = JSON.parse(message.data) as OrderAlert;
              cursor.current = Math.max(cursor.current, alert.seq);
              ref.current.onAlert(alert);
            } else if (message.event === "orders") {
              ref.current.onOrdersChanged();
            }
          }
        }
      } catch {
        // Se cortó, falló el proxy o se abortó: reconectar (salvo que se haya desmontado).
      }
      if (stopped) return;
      setStatus("offline");
      timer = window.setTimeout(() => void connect(), reconnectDelay(attempt++));
    };
    void connect();
    const online = () => {
      if (timer) window.clearTimeout(timer);
      attempt = 0;
      controller?.abort();
    };
    window.addEventListener("online", online);
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      controller?.abort();
      window.removeEventListener("online", online);
    };
  }, []);

  return status;
}

/** Un "ding" corto con Web Audio (sin archivos). Solo después de que el usuario lo activó. */
export function playChime(ctx: AudioContext | null) {
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    for (const [i, freq] of [880, 1320].entries()) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + i * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.25, now + i * 0.18 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.18 + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * 0.18);
      osc.stop(now + i * 0.18 + 0.4);
    }
  } catch {
    /* sin audio: el aviso visual sigue */
  }
}
