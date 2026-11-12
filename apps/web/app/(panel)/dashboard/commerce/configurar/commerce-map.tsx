"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap, Marker, GeoJSONSource } from "maplibre-gl";
import type { Position } from "../commerce-view";
import { boundsOf } from "./zone-geometry";

/**
 * Base map: OpenFreeMap (datos de OpenStreetMap), sin API key ni costo por
 * carga. Se cambia con NEXT_PUBLIC_MAP_STYLE_URL sin tocar esta pantalla
 * (MapTiler, Stadia, un estilo propio...).
 */
const MAP_STYLE_URL =
  process.env.NEXT_PUBLIC_MAP_STYLE_URL?.trim() ||
  "https://tiles.openfreemap.org/styles/positron";

const WORKER_URL = new URL(
  "maplibre-gl/dist/maplibre-gl-worker.mjs",
  import.meta.url,
).href;

/** Montevideo: punto de partida si todavía no hay ubicación. */
const FALLBACK_CENTER: Position = [-56.1645, -34.9011];

export interface MapZone {
  id: string;
  ring: Position[];
  color: string;
  active: boolean;
  selected: boolean;
}

export interface MapHandle {
  id: string;
  position: Position;
  kind: "vertex" | "move";
  label: string;
}

export default function CommerceMap({
  store,
  storeDraggable = false,
  onStoreMove,
  zones = [],
  draft = null,
  handles = [],
  onHandleDrag,
  onHandleDragEnd,
  onMapClick,
  onZoneClick,
  onDoubleClick,
  fitKey,
  ariaLabel,
  className = "h-[360px] sm:h-[440px]",
}: {
  store: { lat: number; lng: number } | null;
  storeDraggable?: boolean;
  onStoreMove?: (point: { lat: number; lng: number }) => void;
  zones?: MapZone[];
  /** Zona que se está dibujando (abierta, sin cerrar). */
  draft?: Position[] | null;
  handles?: MapHandle[];
  onHandleDrag?: (id: string, point: Position) => void;
  onHandleDragEnd?: (id: string, point: Position) => void;
  onMapClick?: (point: { lat: number; lng: number }) => void;
  onZoneClick?: (zoneId: string) => void;
  onDoubleClick?: () => void;
  /** Cuando cambia, el mapa se vuelve a encuadrar sobre el local y las zonas. */
  fitKey?: string;
  ariaLabel: string;
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const libRef = useRef<typeof import("maplibre-gl") | null>(null);
  const storeMarker = useRef<Marker | null>(null);
  const handleMarkers = useRef<Map<string, Marker>>(new Map());
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  // Callbacks siempre frescos sin re-crear el mapa.
  const callbacks = useRef({ onStoreMove, onHandleDrag, onHandleDragEnd, onMapClick, onZoneClick, onDoubleClick });
  useEffect(() => {
    callbacks.current = { onStoreMove, onHandleDrag, onHandleDragEnd, onMapClick, onZoneClick, onDoubleClick };
  });

  // ── Crear el mapa una sola vez ────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    let map: MapLibreMap | null = null;
    const markers = handleMarkers.current;
    void import("maplibre-gl")
      .then((lib) => {
        if (cancelled || !container.current) return;
        libRef.current = lib;
        // MapLibre 6 trae el worker como módulo aparte: el bundler lo publica
        // como asset propio y se le indica la URL (mismo origen, sin CDN).
        lib.setWorkerUrl(WORKER_URL);
        map = new lib.Map({
          container: container.current,
          style: MAP_STYLE_URL,
          center: store ? [store.lng, store.lat] : FALLBACK_CENTER,
          zoom: store ? 13 : 11,
          attributionControl: { compact: true },
          doubleClickZoom: false,
        });
        map.addControl(new lib.NavigationControl({ showCompass: false }), "top-right");
        map.on("load", () => {
          if (!map) return;
          map.addSource("zones", { type: "geojson", data: emptyCollection() });
          map.addSource("draft", { type: "geojson", data: emptyCollection() });
          map.addLayer({
            id: "zones-fill",
            type: "fill",
            source: "zones",
            paint: {
              "fill-color": ["get", "color"],
              "fill-opacity": [
                "case",
                ["get", "selected"],
                0.32,
                ["get", "active"],
                0.18,
                0.06,
              ],
            },
          });
          map.addLayer({
            id: "zones-line",
            type: "line",
            source: "zones",
            filter: ["==", ["get", "active"], true],
            paint: {
              "line-color": ["get", "color"],
              "line-width": ["case", ["get", "selected"], 3, 1.6],
            },
          });
          map.addLayer({
            id: "zones-line-inactive",
            type: "line",
            source: "zones",
            filter: ["==", ["get", "active"], false],
            paint: { "line-color": ["get", "color"], "line-width": 1.4, "line-dasharray": [2, 2] },
          });
          map.addLayer({
            id: "draft-line",
            type: "line",
            source: "draft",
            paint: { "line-color": "#5C6BC0", "line-width": 2.5, "line-dasharray": [1.5, 1] },
          });
          map.on("click", "zones-fill", (event) => {
            const id = event.features?.[0]?.properties?.id;
            if (typeof id === "string") callbacks.current.onZoneClick?.(id);
          });
          map.on("mouseenter", "zones-fill", () => {
            if (map && callbacks.current.onZoneClick) map.getCanvas().style.cursor = "pointer";
          });
          map.on("mouseleave", "zones-fill", () => {
            if (map) map.getCanvas().style.cursor = "";
          });
          setReady(true);
        });
        map.on("click", (event) => {
          callbacks.current.onMapClick?.({ lat: event.lngLat.lat, lng: event.lngLat.lng });
        });
        map.on("dblclick", (event) => {
          if (callbacks.current.onDoubleClick) {
            event.preventDefault();
            callbacks.current.onDoubleClick();
          }
        });
        map.on("error", (event) => {
          // Un tile que falla no rompe nada; un estilo que no carga sí.
          if (!map?.isStyleLoaded() && String(event.error?.message ?? "").includes("style")) {
            setFailed(true);
          }
        });
        mapRef.current = map;
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
      markers.forEach((m) => m.remove());
      markers.clear();
      storeMarker.current?.remove();
      storeMarker.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Pin del local ────────────────────────────────────────────────────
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
      el.className = "flk-store-pin";
      el.setAttribute("aria-label", "Ubicación de tu local");
      el.innerHTML =
        '<svg viewBox="0 0 32 40" width="32" height="40" aria-hidden="true"><path d="M16 39s13-12.3 13-23A13 13 0 0 0 3 16c0 10.7 13 23 13 23Z" fill="#5C6BC0" stroke="#fff" stroke-width="2"/><circle cx="16" cy="16" r="5" fill="#fff"/></svg>';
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

  // ── Zonas y borrador ─────────────────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    (map.getSource("zones") as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: zones
        .filter((z) => z.ring.length >= 4)
        .map((z) => ({
          type: "Feature",
          properties: { id: z.id, color: z.color, active: z.active, selected: z.selected },
          geometry: { type: "Polygon", coordinates: [z.ring] },
        })),
    });
    (map.getSource("draft") as GeoJSONSource | undefined)?.setData(
      draft && draft.length >= 2
        ? {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: [...draft, draft[0]] },
              },
            ],
          }
        : emptyCollection(),
    );
  }, [ready, zones, draft]);

  // ── Manijas (vértices y "mover") ─────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!ready || !map || !lib) return;
    const current = handleMarkers.current;
    const wanted = new Set(handles.map((h) => h.id));
    for (const [id, marker] of current) {
      if (!wanted.has(id)) {
        marker.remove();
        current.delete(id);
      }
    }
    for (const handle of handles) {
      const existing = current.get(handle.id);
      if (existing) {
        existing.setLngLat(handle.position);
        continue;
      }
      const el = document.createElement("div");
      el.className = handle.kind === "move" ? "flk-handle flk-handle-move" : "flk-handle";
      el.setAttribute("aria-label", handle.label);
      el.title = handle.label;
      const marker = new lib.Marker({ element: el, draggable: true }).setLngLat(handle.position).addTo(map);
      marker.on("drag", () => {
        const p = marker.getLngLat();
        callbacks.current.onHandleDrag?.(handle.id, [p.lng, p.lat]);
      });
      marker.on("dragend", () => {
        const p = marker.getLngLat();
        callbacks.current.onHandleDragEnd?.(handle.id, [p.lng, p.lat]);
      });
      current.set(handle.id, marker);
    }
  }, [ready, handles]);

  // ── Encuadre ─────────────────────────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const points: Position[] = zones.flatMap((z) => z.ring);
    if (store) points.push([store.lng, store.lat]);
    const bounds = boundsOf(points);
    if (!bounds) return;
    if (points.length === 1) {
      map.easeTo({ center: points[0], zoom: Math.max(map.getZoom(), 14) });
    } else {
      map.fitBounds(bounds, { padding: 48, maxZoom: 15, duration: 400 });
    }
    // Solo cuando el padre lo pide (fitKey): no se re-encuadra en cada arrastre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, fitKey]);

  return (
    <div className={`relative w-full overflow-hidden rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface-muted)] ${className}`}>
      {/* maplibre pone `position: relative` en este div: el tamaño va explícito, no con inset. */}
      <div ref={container} className="h-full w-full" role="application" aria-label={ariaLabel} />
      {failed ? (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-[color:var(--panel-text-secondary)]">
          No pudimos cargar el mapa. Revisá tu conexión y recargá la página. Lo que ya guardaste no se pierde.
        </div>
      ) : null}
      <style>{`
        .flk-handle { width: 14px; height: 14px; border-radius: 9999px; background: #fff; border: 2.5px solid #5C6BC0; box-shadow: 0 1px 4px rgba(30,20,70,.35); cursor: grab; }
        .flk-handle-move { width: 26px; height: 26px; background: #5C6BC0; border-color: #fff; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='2.2' stroke-linecap='round'%3E%3Cpath d='M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3'/%3E%3C/svg%3E"); background-size: 16px; background-position: center; background-repeat: no-repeat; }
        .flk-store-pin { cursor: ${storeDraggable ? "grab" : "default"}; filter: drop-shadow(0 3px 6px rgba(30,20,70,.3)); }
      `}</style>
    </div>
  );
}

function emptyCollection(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}
