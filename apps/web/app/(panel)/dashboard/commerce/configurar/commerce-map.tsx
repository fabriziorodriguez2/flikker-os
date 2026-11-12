"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap, Marker } from "maplibre-gl";

/**
 * Mapa para ubicar el local (paso Identidad): calles de fondo y un pin que
 * se arrastra. Base map: OpenFreeMap (OpenStreetMap), sin API key; se cambia
 * con NEXT_PUBLIC_MAP_STYLE_URL sin tocar esta pantalla.
 */
const MAP_STYLE_URL =
  process.env.NEXT_PUBLIC_MAP_STYLE_URL?.trim() || "https://tiles.openfreemap.org/styles/positron";

/** MapLibre 6 trae el worker como módulo aparte: el bundler lo publica en el mismo origen. */
const WORKER_URL = new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href;

/** Montevideo: punto de partida si todavía no hay ubicación. */
const FALLBACK_CENTER: [number, number] = [-56.1645, -34.9011];

export default function CommerceMap({
  store,
  storeDraggable = false,
  onStoreMove,
  onMapClick,
  fitKey,
  ariaLabel,
  className = "h-[360px] sm:h-[440px]",
}: {
  store: { lat: number; lng: number } | null;
  storeDraggable?: boolean;
  onStoreMove?: (point: { lat: number; lng: number }) => void;
  onMapClick?: (point: { lat: number; lng: number }) => void;
  /** Cuando cambia, el mapa se centra en el local. */
  fitKey?: string;
  ariaLabel: string;
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const libRef = useRef<typeof import("maplibre-gl") | null>(null);
  const storeMarker = useRef<Marker | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const callbacks = useRef({ onStoreMove, onMapClick });
  useEffect(() => {
    callbacks.current = { onStoreMove, onMapClick };
  });

  useEffect(() => {
    let cancelled = false;
    let map: MapLibreMap | null = null;
    void import("maplibre-gl")
      .then((lib) => {
        if (cancelled || !container.current) return;
        libRef.current = lib;
        lib.setWorkerUrl(WORKER_URL);
        map = new lib.Map({
          container: container.current,
          style: MAP_STYLE_URL,
          center: store ? [store.lng, store.lat] : FALLBACK_CENTER,
          zoom: store ? 15 : 11,
          attributionControl: { compact: true },
        });
        map.addControl(new lib.NavigationControl({ showCompass: false }), "top-right");
        map.on("load", () => setReady(true));
        map.on("click", (event) => {
          callbacks.current.onMapClick?.({ lat: event.lngLat.lat, lng: event.lngLat.lng });
        });
        map.on("error", (event) => {
          if (!map?.isStyleLoaded() && String(event.error?.message ?? "").includes("style")) setFailed(true);
        });
        mapRef.current = map;
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
      storeMarker.current?.remove();
      storeMarker.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib) return;
    if (!store) {
      storeMarker.current?.remove();
      storeMarker.current = null;
      return;
    }
    if (!storeMarker.current) {
      const el = document.createElement("div");
      el.setAttribute("aria-label", "Ubicación de tu local");
      el.style.cursor = storeDraggable ? "grab" : "default";
      el.innerHTML =
        '<svg viewBox="0 0 32 40" width="32" height="40" aria-hidden="true" style="filter:drop-shadow(0 3px 6px rgba(0,4,65,.3))"><path d="M16 39s13-12.3 13-23A13 13 0 0 0 3 16c0 10.7 13 23 13 23Z" fill="#000441" stroke="#fff" stroke-width="2"/><circle cx="16" cy="16" r="5" fill="#fff"/></svg>';
      storeMarker.current = new lib.Marker({ element: el, anchor: "bottom", draggable: storeDraggable })
        .setLngLat([store.lng, store.lat])
        .addTo(map);
      storeMarker.current.on("dragend", () => {
        const p = storeMarker.current?.getLngLat();
        if (p) callbacks.current.onStoreMove?.({ lat: p.lat, lng: p.lng });
      });
    } else {
      storeMarker.current.setLngLat([store.lng, store.lat]);
      storeMarker.current.setDraggable(storeDraggable);
    }
  }, [ready, store, storeDraggable]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !store) return;
    map.easeTo({ center: [store.lng, store.lat], zoom: Math.max(map.getZoom(), 15), duration: 400 });
    // Solo cuando el padre lo pide: arrastrar el pin no recentra.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, fitKey]);

  return (
    <div
      className={`relative w-full overflow-hidden rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface-muted)] ${className}`}
    >
      {/* maplibre pone `position: relative` en este div: el tamaño va explícito. */}
      <div ref={container} className="h-full w-full" role="application" aria-label={ariaLabel} />
      {failed ? (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-[color:var(--panel-text-secondary)]">
          No pudimos cargar el mapa. Revisá tu conexión y recargá la página. Lo que ya guardaste no se pierde.
        </div>
      ) : null}
    </div>
  );
}
