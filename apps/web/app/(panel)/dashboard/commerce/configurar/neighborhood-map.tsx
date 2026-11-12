"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import type { GeoJSONSource, Map as MapLibreMap, Marker } from "maplibre-gl";

/**
 * Mapa fijo de barrios. Sin mapa base, sin controles y sin desplazamiento:
 * la ciudad entera, encuadrada, y cada barrio como una pieza que se toca.
 * Elegir o sacar barrios nunca mueve el mapa; solo se re-encuadra si cambia
 * el tamaño de la pantalla.
 */

export const FLIKKER_VIOLET = "#9188F5";
const NEUTRAL = "#E9EAF1";
const HOVER = "#D9D6FB";
const BORDER = "#FFFFFF";
const SELECTED_BORDER = "#7C72EC";
const INK = "#000441";

const WORKER_URL = new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href;

export interface NeighborhoodCollection {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    properties: { id: string; name: string };
    geometry: { type: "MultiPolygon"; coordinates: number[][][][] };
  }[];
}

export default function NeighborhoodMap({
  collection,
  bounds,
  selected,
  store,
  onToggle,
  labelFor,
  frameClassName = "aspect-[4/3] sm:aspect-[16/10]",
}: {
  collection: NeighborhoodCollection;
  /** [minLng, minLat, maxLng, maxLat] de la ciudad */
  bounds: [number, number, number, number];
  selected: string[];
  store: { lat: number; lng: number } | null;
  onToggle: (id: string) => void;
  /** Texto del globito: nombre y, si está elegido, su tarifa. */
  labelFor: (id: string) => string;
  /** Proporción del recuadro (la vista ampliada usa uno más alto). */
  frameClassName?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const appliedSelection = useRef<Set<string>>(new Set());
  const boundsRef = useRef(bounds);
  const callbacks = useRef({ onToggle, labelFor });
  useEffect(() => {
    callbacks.current = { onToggle, labelFor };
  });

  useEffect(() => {
    let cancelled = false;
    let map: MapLibreMap | null = null;
    let marker: Marker | null = null;
    let observer: ResizeObserver | null = null;
    let hovered: string | null = null;
    let tipTimer: ReturnType<typeof setTimeout> | null = null;
    const fit = () =>
      map?.fitBounds(boundsRef.current, { padding: 12, animate: false });

    void import("maplibre-gl")
      .then((lib) => {
        if (cancelled || !container.current) return;
        lib.setWorkerUrl(WORKER_URL);
        map = new lib.Map({
          container: container.current,
          style: {
            version: 8,
            sources: {},
            layers: [{ id: "bg", type: "background", paint: { "background-color": "rgba(0,0,0,0)" } }],
          },
          bounds: boundsRef.current,
          fitBoundsOptions: { padding: 12 },
          // Fijo: nada de arrastrar, zoom, rotar ni inclinar.
          dragPan: false,
          scrollZoom: false,
          boxZoom: false,
          dragRotate: false,
          keyboard: false,
          doubleClickZoom: false,
          touchZoomRotate: false,
          touchPitch: false,
          renderWorldCopies: false,
          attributionControl: false,
        });
        map.on("load", () => {
          if (!map) return;
          map.addSource("nb", { type: "geojson", data: collection, promoteId: "id" });
          map.addLayer({
            id: "nb-fill",
            type: "fill",
            source: "nb",
            paint: {
              "fill-color": [
                "case",
                ["boolean", ["feature-state", "selected"], false],
                FLIKKER_VIOLET,
                ["boolean", ["feature-state", "hover"], false],
                HOVER,
                NEUTRAL,
              ],
              "fill-color-transition": { duration: 220, delay: 0 },
            },
          });
          map.addLayer({
            id: "nb-line",
            type: "line",
            source: "nb",
            paint: {
              "line-color": [
                "case",
                ["boolean", ["feature-state", "selected"], false],
                SELECTED_BORDER,
                BORDER,
              ],
              "line-width": ["case", ["boolean", ["feature-state", "selected"], false], 1.4, 1.1],
              "line-color-transition": { duration: 220, delay: 0 },
            },
          });

          const setHover = (id: string | null) => {
            if (!map || hovered === id) return;
            if (hovered) map.setFeatureState({ source: "nb", id: hovered }, { hover: false });
            hovered = id;
            if (id) map.setFeatureState({ source: "nb", id }, { hover: true });
            map.getCanvas().style.cursor = id ? "pointer" : "";
          };
          map.on("mousemove", "nb-fill", (e) => {
            const id = e.features?.[0]?.properties?.id as string | undefined;
            setHover(id ?? null);
            if (id) setTip({ x: e.point.x, y: e.point.y, text: callbacks.current.labelFor(id) });
          });
          map.on("mouseleave", "nb-fill", () => {
            setHover(null);
            setTip(null);
          });
          map.on("click", "nb-fill", (e) => {
            const id = e.features?.[0]?.properties?.id as string | undefined;
            if (!id) return;
            callbacks.current.onToggle(id);
            // En pantallas táctiles no hay "hover": el nombre aparece al tocar.
            setTip({ x: e.point.x, y: e.point.y, text: callbacks.current.labelFor(id) });
            if (tipTimer) clearTimeout(tipTimer);
            tipTimer = setTimeout(() => setTip(null), 1600);
          });

          if (store) {
            const el = document.createElement("div");
            el.setAttribute("aria-hidden", "true");
            el.style.pointerEvents = "none";
            el.innerHTML = `<svg viewBox="0 0 28 36" width="24" height="31"><path d="M14 35s11-10.6 11-19.6A11 11 0 0 0 3 15.4C3 24.4 14 35 14 35Z" fill="${INK}" stroke="#fff" stroke-width="2"/><circle cx="14" cy="15" r="4.2" fill="#fff"/></svg>`;
            marker = new lib.Marker({ element: el, anchor: "bottom" }).setLngLat([store.lng, store.lat]).addTo(map);
          }
          appliedSelection.current = new Set();
          setReady(true);
        });
        map.on("error", (event) => {
          if (!map?.isStyleLoaded() && String(event.error?.message ?? "").length) setFailed(true);
        });
        observer = new ResizeObserver(() => {
          map?.resize();
          fit();
        });
        observer.observe(container.current);
        mapRef.current = map;
      })
      .catch(() => setFailed(true));

    return () => {
      cancelled = true;
      if (tipTimer) clearTimeout(tipTimer);
      observer?.disconnect();
      marker?.remove();
      map?.remove();
      mapRef.current = null;
    };
    // El mapa se arma una vez por ciudad.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collection]);

  // Cambiar el encuadre (vista ampliada) no rearma el mapa ni toca la selección.
  useEffect(() => {
    boundsRef.current = bounds;
    const map = mapRef.current;
    if (ready && map) map.fitBounds(bounds, { padding: 12, duration: 300 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, bounds[0], bounds[1], bounds[2], bounds[3]]);

  // Selección → estado de cada barrio. Sin mover el mapa.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !(map.getSource("nb") as GeoJSONSource | undefined)) return;
    const next = new Set(selected);
    for (const id of appliedSelection.current) {
      if (!next.has(id)) map.setFeatureState({ source: "nb", id }, { selected: false });
    }
    for (const id of next) {
      if (!appliedSelection.current.has(id)) map.setFeatureState({ source: "nb", id }, { selected: true });
    }
    appliedSelection.current = next;
  }, [ready, selected]);

  return (
    <div className={`relative w-full max-w-full ${frameClassName} overflow-hidden rounded-[22px] border border-[#ECEBF7] bg-[linear-gradient(180deg,#FBFBFE_0%,#F4F4FA_100%)] shadow-[0_10px_30px_rgba(0,4,65,0.06)]`}>
      <div
        ref={container}
        className="h-full w-full"
        role="img"
        aria-label={`Mapa de barrios. ${selected.length} elegidos. Para elegir con teclado, usá la lista.`}
      />
      {tip ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[calc(100%+10px)] whitespace-nowrap rounded-full bg-[#000441] px-3 py-1.5 text-xs font-semibold text-white shadow-[0_6px_16px_rgba(0,4,65,0.25)]"
          style={{ left: tip.x, top: tip.y }}
        >
          {tip.text}
        </div>
      ) : null}
      {!ready && !failed ? (
        <div className="absolute inset-0 animate-pulse bg-[#F1F1F7]" aria-hidden="true" />
      ) : null}
      {failed ? (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-[color:var(--panel-text-secondary)]">
          No pudimos dibujar el mapa. Podés elegir los barrios desde la lista.
        </div>
      ) : null}
    </div>
  );
}
