"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap, Marker } from "maplibre-gl";

/**
 * C3.2 — Mapa del checkout: muestra el punto de entrega y deja corregirlo
 * (arrastrar el pin o tocar el mapa). El barrio y la tarifa nunca salen de
 * acá: la API los calcula desde las coordenadas confirmadas.
 * Base: OpenFreeMap (OpenStreetMap), sin API key; mismo estilo que el panel.
 */
const MAP_STYLE_URL = process.env.NEXT_PUBLIC_MAP_STYLE_URL?.trim() || "https://tiles.openfreemap.org/styles/positron";
const WORKER_URL = new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href;
const FALLBACK_CENTER: [number, number] = [-56.1645, -34.9011];

export default function DeliveryMap({
  point,
  center,
  onMove,
  fitKey,
}: {
  point: { lat: number; lng: number } | null;
  /** Dónde arrancar si todavía no hay punto (el local). */
  center: { lat: number; lng: number } | null;
  onMove: (point: { lat: number; lng: number }) => void;
  /** Cuando cambia, el mapa se centra en el punto (al elegir un resultado). */
  fitKey: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const libRef = useRef<typeof import("maplibre-gl") | null>(null);
  const marker = useRef<Marker | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const moveRef = useRef(onMove);
  useEffect(() => {
    moveRef.current = onMove;
  });

  useEffect(() => {
    let cancelled = false;
    let map: MapLibreMap | null = null;
    const start = point ?? center;
    void import("maplibre-gl")
      .then((lib) => {
        if (cancelled || !container.current) return;
        libRef.current = lib;
        lib.setWorkerUrl(WORKER_URL);
        map = new lib.Map({
          container: container.current,
          style: MAP_STYLE_URL,
          center: start ? [start.lng, start.lat] : FALLBACK_CENTER,
          zoom: point ? 16 : 13,
          attributionControl: { compact: true },
          cooperativeGestures: true,
        });
        map.addControl(new lib.NavigationControl({ showCompass: false }), "top-right");
        map.on("load", () => setReady(true));
        map.on("click", (event) => moveRef.current({ lat: event.lngLat.lat, lng: event.lngLat.lng }));
        map.on("error", (event) => {
          if (!map?.isStyleLoaded() && String(event.error?.message ?? "").includes("style")) setFailed(true);
        });
        mapRef.current = map;
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
      marker.current?.remove();
      marker.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib) return;
    if (!point) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    if (!marker.current) {
      const el = document.createElement("div");
      el.style.cursor = "grab";
      el.innerHTML =
        '<svg viewBox="0 0 32 40" width="34" height="42" aria-hidden="true" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,.35))"><path d="M16 39s13-12.3 13-23A13 13 0 0 0 3 16c0 10.7 13 23 13 23Z" fill="var(--sf-accent, #1f6f5c)" stroke="#fff" stroke-width="2"/><circle cx="16" cy="16" r="5" fill="#fff"/></svg>';
      marker.current = new lib.Marker({ element: el, anchor: "bottom", draggable: true }).setLngLat([point.lng, point.lat]).addTo(map);
      marker.current.on("dragend", () => {
        const p = marker.current?.getLngLat();
        if (p) moveRef.current({ lat: p.lat, lng: p.lng });
      });
    } else {
      marker.current.setLngLat([point.lng, point.lat]);
    }
  }, [ready, point]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !point) return;
    map.easeTo({ center: [point.lng, point.lat], zoom: Math.max(map.getZoom(), 16), duration: 400 });
    // Solo al elegir un resultado: mover el pin no recentra.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, fitKey]);

  return (
    <div className="relative h-[260px] w-full overflow-hidden rounded-[18px] bg-black/[0.04] ring-1 ring-black/[0.08] sm:h-[320px]">
      <div
        ref={container}
        className="h-full w-full"
        role="application"
        aria-label="Mapa del punto de entrega. Arrastrá el pin o tocá el mapa para moverlo."
      />
      {failed ? (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-[#5e574f]">
          No pudimos cargar el mapa. Revisá tu conexión: tu dirección no se pierde.
        </div>
      ) : null}
    </div>
  );
}
