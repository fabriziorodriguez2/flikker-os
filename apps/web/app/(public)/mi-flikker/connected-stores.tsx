"use client";

import { useEffect, useState } from "react";
import { Loader2, Store } from "lucide-react";

export interface ConnectedStore {
  id: string;
  storeName: string;
  subdomain: string | null;
  connectedAt: string;
  lastActivityAt: string;
  status: "ACTIVE" | "EXPIRED" | "REVOKED";
}

const STATUS: Record<ConnectedStore["status"], string> = {
  ACTIVE: "Conectada",
  EXPIRED: "Venció",
  REVOKED: "Desconectada",
};

const CSRF = { "x-flikker-csrf": "1" };

export function formatDay(iso: string): string {
  return new Intl.DateTimeFormat("es-UY", { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
}

/**
 * C5.3 — Mi Flikker → Cuenta → Tiendas conectadas. Cada tienda tiene su
 * propia sesión (C5.2/C5.3); desconectar la revoca en el servidor, así que
 * deja de valer en esa tienda aunque su cookie siga en otro dominio. Cerrar
 * la sesión de Mi Flikker no desconecta las tiendas: para eso está "Desconectar todas".
 */
export default function ConnectedStores() {
  const [items, setItems] = useState<ConnectedStore[] | null>(null);
  const [status, setStatus] = useState<"loading" | "ok" | "error">("loading");
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function load(signal?: AbortSignal) {
    try {
      const res = await fetch("/api/mi-flikker/stores", { cache: "no-store", signal });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as ConnectedStore[];
      if (!signal?.aborted) {
        setItems(data);
        setStatus("ok");
      }
    } catch {
      if (!signal?.aborted) setStatus("error");
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  async function act(key: string, url: string) {
    setBusy(key);
    setActionError(null);
    try {
      const res = await fetch(url, { method: "POST", headers: CSRF, cache: "no-store" });
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setActionError("No pudimos desconectar. Probá de nuevo.");
    } finally {
      setBusy(null);
    }
  }

  const active = (items ?? []).filter((s) => s.status === "ACTIVE");

  return (
    <section aria-labelledby="connected-stores-title" className="mt-4 rounded-[16px] bg-white p-4">
      <h2 id="connected-stores-title" className="text-sm font-bold text-[#1C1B23]">
        Tiendas conectadas
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-[#5F5F68]">Las tiendas online donde entraste con Mi Flikker. Cada una solo ve tus compras ahí.</p>

      {status === "loading" ? (
        <p role="status" className="mt-3 flex items-center gap-2 text-[13px] text-[#5F5F68]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Cargando…
        </p>
      ) : status === "error" ? (
        <p role="alert" className="mt-3 text-[13px] text-[#A3302B]">
          No pudimos cargar tus tiendas conectadas.
        </p>
      ) : items && items.length === 0 ? (
        <p className="mt-3 text-[13px] text-[#5F5F68]">Todavía no conectaste ninguna tienda.</p>
      ) : (
        <ul className="mt-3 grid gap-2">
          {(items ?? []).map((s) => (
            <li key={s.id} className="flex items-start justify-between gap-3 rounded-[12px] bg-[#F6F6F8] px-3 py-2.5">
              <div className="flex min-w-0 gap-2.5">
                <Store className="mt-0.5 h-4 w-4 shrink-0 text-[#5F5F68]" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="break-words text-[13px] font-semibold text-[#1C1B23]">{s.storeName}</p>
                  <p className="text-[11.5px] text-[#5F5F68]">
                    {STATUS[s.status]} · desde el {formatDay(s.connectedAt)}
                  </p>
                  <p className="text-[11.5px] text-[#5F5F68]">Última actividad: {formatDay(s.lastActivityAt)}</p>
                </div>
              </div>
              {s.status === "ACTIVE" ? (
                <button
                  type="button"
                  onClick={() => void act(s.id, `/api/mi-flikker/stores/${s.id}/revoke`)}
                  disabled={busy !== null}
                  aria-label={`Desconectar ${s.storeName}`}
                  className="min-h-11 shrink-0 rounded-[10px] px-2 text-[12px] font-semibold text-[#A3302B] disabled:opacity-60"
                >
                  {busy === s.id ? "Desconectando…" : "Desconectar"}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {active.length > 0 ? (
        <button
          type="button"
          onClick={() => void act("all", "/api/mi-flikker/stores/revoke-all")}
          disabled={busy !== null}
          className="mt-3 min-h-11 w-full rounded-[12px] border border-[#EBD4D2] px-3 text-[12px] font-semibold text-[#A3302B] disabled:opacity-60"
        >
          {busy === "all" ? "Desconectando…" : "Desconectar todas"}
        </button>
      ) : null}
      {actionError ? (
        <p role="alert" className="mt-2 text-[12px] text-[#A3302B]">
          {actionError}
        </p>
      ) : null}
    </section>
  );
}
