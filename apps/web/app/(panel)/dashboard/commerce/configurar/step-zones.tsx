"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CircleDot,
  Layers,
  PenTool,
  Search,
  Trash2,
  Undo2,
} from "lucide-react";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import FormField from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import Switch from "@/components/ui/switch";
import type { CommerceZone, Position, ZoneOverlap } from "../commerce-view";
import AddressSearch from "./address-search";
import CommerceMap, { type MapHandle, type MapZone } from "./commerce-map";
import { commerceRequest } from "./setup-api";
import type { StepProps } from "./setup-wizard";
import {
  centroid,
  circleRing,
  closeRing,
  openRing,
  parseZoneForm,
  translate,
  zoneRing,
  zoneSummary,
  zoneToForm,
  type ZoneFormValues,
} from "./zone-geometry";

type Shape =
  | { kind: "RADIUS"; center: { lat: number; lng: number }; radiusMeters: number }
  | { kind: "POLYGON"; vertices: Position[] };

type Mode =
  | { type: "idle" }
  | { type: "drawing"; vertices: Position[] }
  | { type: "new"; shape: Shape }
  | { type: "edit"; zoneId: string; shape: Shape; shapeChanged: boolean };

const NEW_ID = "__new";

function shapeRing(shape: Shape): Position[] {
  return shape.kind === "RADIUS" ? circleRing(shape.center, shape.radiusMeters) : closeRing(shape.vertices);
}

function shapeOf(zone: CommerceZone): Shape {
  if (zone.kind === "RADIUS" && zone.centerLat !== null && zone.centerLng !== null && zone.radiusMeters) {
    return { kind: "RADIUS", center: { lat: zone.centerLat, lng: zone.centerLng }, radiusMeters: zone.radiusMeters };
  }
  return { kind: "POLYGON", vertices: openRing(zoneRing(zone)) };
}

export default function StepZones({ view, registerFlush }: StepProps) {
  const currency = view.store?.currency ?? view.prefill.currency;
  const store =
    view.store?.latitude != null && view.store?.longitude != null
      ? { lat: view.store.latitude, lng: view.store.longitude }
      : null;
  const [zones, setZones] = useState<CommerceZone[]>(view.zones);
  const [overlaps, setOverlaps] = useState<ZoneOverlap[]>(view.overlaps);
  const [mode, setMode] = useState<Mode>({ type: "idle" });
  const [form, setForm] = useState<ZoneFormValues>(zoneToForm(null));
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<string | null>(null);
  const [fitKey, setFitKey] = useState("initial");

  // Las zonas se guardan con su propio botón; "Continuar" no tiene nada pendiente.
  useEffect(() => {
    registerFlush(null);
  }, [registerFlush]);

  function applyResult(result: { zones: CommerceZone[]; overlaps: ZoneOverlap[] }) {
    setZones(result.zones);
    setOverlaps(result.overlaps);
  }

  function reset() {
    setMode({ type: "idle" });
    setFormError(null);
    setConfirmDelete(false);
  }

  function startRadius() {
    if (!store) return;
    reset();
    const nextForm = { ...zoneToForm(null), name: `Zona ${zones.length + 1}`, radiusKm: "2" };
    setForm(nextForm);
    setMode({ type: "new", shape: { kind: "RADIUS", center: store, radiusMeters: 2000 } });
  }

  function startDrawing() {
    reset();
    setForm({ ...zoneToForm(null), name: `Zona ${zones.length + 1}` });
    setMode({ type: "drawing", vertices: [] });
  }

  function finishDrawing() {
    if (mode.type !== "drawing" || mode.vertices.length < 3) return;
    setMode({ type: "new", shape: { kind: "POLYGON", vertices: mode.vertices } });
  }

  function select(zoneId: string) {
    const zone = zones.find((z) => z.id === zoneId);
    if (!zone || mode.type === "drawing") return;
    setFormError(null);
    setConfirmDelete(false);
    setForm(zoneToForm(zone));
    setMode({ type: "edit", zoneId, shape: shapeOf(zone), shapeChanged: false });
  }

  function updateShape(shape: Shape) {
    setMode((current) =>
      current.type === "new"
        ? { ...current, shape }
        : current.type === "edit"
          ? { ...current, shape, shapeChanged: true }
          : current,
    );
  }

  function setRadiusKm(value: string) {
    setForm((f) => ({ ...f, radiusKm: value }));
    const meters = Math.round(Number(value.replace(",", ".")) * 1000);
    if ((mode.type === "new" || mode.type === "edit") && mode.shape.kind === "RADIUS" && Number.isFinite(meters) && meters >= 100 && meters <= 30_000) {
      updateShape({ ...mode.shape, radiusMeters: meters });
    }
  }

  async function save() {
    if (mode.type !== "new" && mode.type !== "edit") return;
    const parsed = parseZoneForm(form);
    if (!parsed.ok) {
      setFormError(parsed.error);
      return;
    }
    const { radiusMeters, ...fields } = parsed.values;
    const shape = mode.shape;
    const geometryPayload =
      shape.kind === "RADIUS"
        ? { centerLat: shape.center.lat, centerLng: shape.center.lng, radiusMeters }
        : { geometry: { type: "Polygon", coordinates: [closeRing(shape.vertices)] } };
    setBusy(true);
    setFormError(null);
    try {
      const result =
        mode.type === "new"
          ? await commerceRequest<{ zones: CommerceZone[]; overlaps: ZoneOverlap[] }>("/zones", {
              method: "POST",
              body: { kind: shape.kind, ...fields, ...geometryPayload },
            })
          : await commerceRequest<{ zones: CommerceZone[]; overlaps: ZoneOverlap[] }>(`/zones/${mode.zoneId}`, {
              method: "PATCH",
              body: {
                ...fields,
                ...(mode.shapeChanged || (shape.kind === "RADIUS" && zones.find((z) => z.id === mode.zoneId)?.radiusMeters !== radiusMeters)
                  ? geometryPayload
                  : {}),
              },
            });
      applyResult(result);
      reset();
      // Encuadrar de nuevo: una zona grande puede tapar toda la vista.
      setFitKey(String(Date.now()));
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "No se pudo guardar la zona.");
    } finally {
      setBusy(false);
    }
  }

  async function listAction(action: () => Promise<{ zones: CommerceZone[]; overlaps: ZoneOverlap[] }>) {
    setListError(null);
    try {
      applyResult(await action());
    } catch (caught) {
      setListError(caught instanceof Error ? caught.message : "No se pudo guardar.");
    }
  }

  function move(index: number, delta: number) {
    const order = zones.map((z) => z.id);
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    void listAction(() => commerceRequest("/zones/reorder", { method: "POST", body: { zoneIds: order } }));
  }

  async function archive() {
    if (mode.type !== "edit") return;
    setBusy(true);
    try {
      applyResult(await commerceRequest(`/zones/${mode.zoneId}`, { method: "DELETE" }));
      reset();
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "No se pudo eliminar.");
    } finally {
      setBusy(false);
    }
  }

  // ── Lo que dibuja el mapa ───────────────────────────────────────────
  const mapZones = useMemo<MapZone[]>(() => {
    const list: MapZone[] = zones.map((z) => ({
      id: z.id,
      ring: mode.type === "edit" && mode.zoneId === z.id ? shapeRing(mode.shape) : zoneRing(z),
      color: z.color,
      active: z.active,
      selected: mode.type === "edit" && mode.zoneId === z.id,
    }));
    if (mode.type === "new") {
      list.push({ id: NEW_ID, ring: shapeRing(mode.shape), color: "#5C6BC0", active: true, selected: true });
    }
    return list;
  }, [zones, mode]);

  const handles = useMemo<MapHandle[]>(() => {
    if (mode.type === "drawing") {
      return mode.vertices.map((p, i) => ({ id: `v${i}`, position: p, kind: "vertex", label: `Punto ${i + 1}` }));
    }
    if (mode.type !== "new" && mode.type !== "edit") return [];
    const shape = mode.shape;
    if (shape.kind === "RADIUS") {
      return [{ id: "move", position: [shape.center.lng, shape.center.lat], kind: "move", label: "Mover la zona" }];
    }
    const c = centroid(shape.vertices);
    return [
      ...shape.vertices.map((p, i) => ({ id: `v${i}`, position: p, kind: "vertex" as const, label: `Punto ${i + 1}` })),
      { id: "move", position: [c.lng, c.lat] as Position, kind: "move" as const, label: "Mover la zona" },
    ];
  }, [mode]);

  function onHandleDrag(id: string, p: Position) {
    if (mode.type === "drawing") {
      const i = Number(id.slice(1));
      setMode({ type: "drawing", vertices: mode.vertices.map((v, j) => (j === i ? p : v)) });
      return;
    }
    if (mode.type !== "new" && mode.type !== "edit") return;
    const shape = mode.shape;
    if (shape.kind === "RADIUS") {
      updateShape({ ...shape, center: { lat: p[1], lng: p[0] } });
    } else if (id === "move") {
      const c = centroid(shape.vertices);
      updateShape({ kind: "POLYGON", vertices: translate(shape.vertices, p[0] - c.lng, p[1] - c.lat) });
    } else {
      const i = Number(id.slice(1));
      updateShape({ kind: "POLYGON", vertices: shape.vertices.map((v, j) => (j === i ? p : v)) });
    }
  }

  const overlapNotes = overlaps.map((o) => {
    const winner = zones.find((z) => z.id === o.winnerId)?.name ?? "";
    const loser = zones.find((z) => z.id === (o.winnerId === o.zoneId ? o.otherZoneId : o.zoneId))?.name ?? "";
    return `"${winner}" y "${loser}" se superponen: en la parte común se cobra la tarifa de "${winner}", que está más arriba en la lista.`;
  });

  const editing = mode.type === "new" || mode.type === "edit";
  const radiusShape = editing && mode.shape.kind === "RADIUS";

  if (!store) {
    return (
      <Card className="max-w-2xl">
        <p className="text-sm text-[color:var(--panel-text)]">
          Primero ubicá tu local en el mapa (paso Identidad). Las zonas se dibujan alrededor de él.
        </p>
      </Card>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 content-start gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={startRadius} disabled={busy || mode.type === "drawing"} leadingIcon={<CircleDot className="h-4 w-4" aria-hidden="true" />}>
            Zona por radio
          </Button>
          <Button variant="secondary" onClick={startDrawing} disabled={busy || mode.type === "drawing"} leadingIcon={<PenTool className="h-4 w-4" aria-hidden="true" />}>
            Dibujar zona
          </Button>
        </div>

        {mode.type === "drawing" ? (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--panel-radius-control)] bg-[color:var(--panel-info-bg)] px-3 py-2 text-sm text-[color:var(--panel-info-text)]">
            <span>
              Tocá el mapa para marcar los bordes de la zona ({mode.vertices.length} {mode.vertices.length === 1 ? "punto" : "puntos"}).
              {mode.vertices.length >= 3 ? " Doble clic o “Terminar” para cerrarla." : ""}
            </span>
            <span className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setMode({ type: "drawing", vertices: mode.vertices.slice(0, -1) })} disabled={mode.vertices.length === 0} leadingIcon={<Undo2 className="h-3.5 w-3.5" aria-hidden="true" />}>
                Deshacer
              </Button>
              <Button size="sm" variant="ghost" onClick={reset}>Cancelar</Button>
              <Button size="sm" variant="primary" onClick={finishDrawing} disabled={mode.vertices.length < 3}>Terminar</Button>
            </span>
          </div>
        ) : null}

        <CommerceMap
          store={store}
          zones={mapZones}
          draft={mode.type === "drawing" ? mode.vertices : null}
          handles={handles}
          onHandleDrag={onHandleDrag}
          onMapClick={(p) => {
            if (mode.type === "drawing" && mode.vertices.length < 100) {
              setMode({ type: "drawing", vertices: [...mode.vertices, [p.lng, p.lat]] });
            }
          }}
          onZoneClick={(id) => {
            if (id !== NEW_ID && mode.type !== "drawing") select(id);
          }}
          onDoubleClick={mode.type === "drawing" ? finishDrawing : undefined}
          fitKey={fitKey}
          ariaLabel="Mapa de zonas de reparto. Las zonas también se pueden crear y editar con el formulario y la lista."
        />
        <p className="text-xs text-[color:var(--panel-text-muted)]">
          {editing && mode.shape.kind === "POLYGON"
            ? "Arrastrá los puntos para ajustar el borde, o el círculo del centro para mover la zona entera."
            : editing
              ? "Arrastrá el círculo del centro para mover la zona y ajustá el radio en el formulario."
              : "Las zonas de radio se crean y ajustan también desde el teclado; para dibujar una zona a mano se usa el mouse o el dedo."}
        </p>

        <Card className="grid gap-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
            <Search className="h-4 w-4" aria-hidden="true" /> Probá una dirección
          </h3>
          <AddressSearch
            label="¿Llega el delivery a esta dirección?"
            onPick={(result) => {
              setCoverage("Revisando…");
              void commerceRequest<{ covered: boolean; reason: string | null; zone: CommerceZone | null }>("/coverage", {
                method: "POST",
                body: { lat: result.lat, lng: result.lng },
              })
                .then((r) =>
                  setCoverage(
                    r.covered && r.zone
                      ? `Sí: entra en "${r.zone.name}". ${zoneSummary(r.zone, currency)}.`
                      : r.reason === "DELIVERY_DISABLED"
                        ? "El delivery está desactivado."
                        : "No: esa dirección queda fuera de tus zonas activas.",
                  ),
                )
                .catch(() => setCoverage("No pudimos revisar esa dirección."));
            }}
          />
          {coverage ? (
            <p role="status" className="text-sm text-[color:var(--panel-text)]">
              {coverage}
            </p>
          ) : null}
        </Card>
      </div>

      <div className="grid min-w-0 content-start gap-4">
        {editing ? (
          <Card className="grid gap-4">
            <h3 className="text-sm font-semibold text-[color:var(--panel-text)]">
              {mode.type === "new" ? "Nueva zona" : "Editar zona"}
            </h3>
            <FormField label="Nombre" htmlFor="z-name" required>
              <Input id="z-name" value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </FormField>
            {radiusShape ? (
              <FormField label="Radio (km)" htmlFor="z-radius" hint="Entre 0,1 y 30 km alrededor del centro.">
                <div className="flex items-center gap-3">
                  <input
                    aria-label="Radio en kilómetros (control deslizante)"
                    type="range"
                    min={0.5}
                    max={15}
                    step={0.1}
                    value={Number(form.radiusKm.replace(",", ".")) || 2}
                    onChange={(e) => setRadiusKm(e.target.value)}
                    className="min-w-0 flex-1 accent-[color:var(--panel-accent)]"
                  />
                  <Input id="z-radius" inputMode="decimal" value={form.radiusKm} onChange={(e) => setRadiusKm(e.target.value)} className="w-20" />
                </div>
              </FormField>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <FormField label={`Tarifa de envío (${currency})`} htmlFor="z-fee" required hint="0 = envío gratis.">
                <Input id="z-fee" inputMode="decimal" value={form.fee} onChange={(e) => setForm({ ...form, fee: e.target.value })} />
              </FormField>
              <FormField label={`Pedido mínimo (${currency})`} htmlFor="z-min">
                <Input id="z-min" inputMode="decimal" value={form.minOrderAmount} onChange={(e) => setForm({ ...form, minOrderAmount: e.target.value })} />
              </FormField>
              <FormField label="Entrega desde (min)" htmlFor="z-etamin">
                <Input id="z-etamin" inputMode="numeric" value={form.etaMinMinutes} onChange={(e) => setForm({ ...form, etaMinMinutes: e.target.value })} />
              </FormField>
              <FormField label="Entrega hasta (min)" htmlFor="z-etamax">
                <Input id="z-etamax" inputMode="numeric" value={form.etaMaxMinutes} onChange={(e) => setForm({ ...form, etaMaxMinutes: e.target.value })} />
              </FormField>
            </div>
            <FormField label={`Envío gratis desde (${currency})`} htmlFor="z-free" hint="Opcional: pedidos desde este monto no pagan envío.">
              <Input id="z-free" inputMode="decimal" value={form.freeShippingFrom} onChange={(e) => setForm({ ...form, freeShippingFrom: e.target.value })} />
            </FormField>
            {formError ? (
              <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">
                {formError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {mode.type === "edit" ? (
                confirmDelete ? (
                  <span className="flex items-center gap-2 text-sm">
                    ¿Eliminar la zona?
                    <Button size="sm" variant="danger" onClick={() => void archive()} loading={busy}>Sí, eliminar</Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>No</Button>
                  </span>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)} leadingIcon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}>
                    Eliminar
                  </Button>
                )
              ) : (
                <span />
              )}
              <span className="flex gap-2">
                <Button variant="secondary" onClick={reset} disabled={busy}>Cancelar</Button>
                <Button variant="primary" onClick={() => void save()} loading={busy}>
                  {mode.type === "new" ? "Crear zona" : "Guardar cambios"}
                </Button>
              </span>
            </div>
          </Card>
        ) : null}

        <Card className="grid gap-3" padding="sm">
          <h3 className="flex items-center gap-2 px-1 text-sm font-semibold text-[color:var(--panel-text)]">
            <Layers className="h-4 w-4" aria-hidden="true" /> Tus zonas
          </h3>
          {zones.length === 0 ? (
            <p className="px-1 text-sm text-[color:var(--panel-text-muted)]">
              Todavía no hay zonas. Empezá con una “Zona por radio” alrededor de tu local.
            </p>
          ) : (
            <ol className="grid gap-2">
              {zones.map((zone, index) => {
                const selected = mode.type === "edit" && mode.zoneId === zone.id;
                return (
                  <li
                    key={zone.id}
                    className={`flex items-center gap-2 rounded-[var(--panel-radius-control)] border px-2.5 py-2 ${
                      selected ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)]" : "border-[color:var(--panel-border)]"
                    }`}
                  >
                    <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full" style={{ background: zone.color, opacity: zone.active ? 1 : 0.35 }} />
                    <button type="button" onClick={() => select(zone.id)} className="min-w-0 flex-1 text-left">
                      <span className="block truncate text-sm font-semibold text-[color:var(--panel-text)]">
                        {zone.name}
                        {zone.active ? "" : " · pausada"}
                      </span>
                      <span className="block truncate text-xs text-[color:var(--panel-text-muted)]">{zoneSummary(zone, currency)}</span>
                    </button>
                    <span className="flex shrink-0 items-center gap-1">
                      <button type="button" aria-label={`Subir ${zone.name}`} disabled={index === 0} onClick={() => move(index, -1)} className={ICON_BTN}>
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button type="button" aria-label={`Bajar ${zone.name}`} disabled={index === zones.length - 1} onClick={() => move(index, 1)} className={ICON_BTN}>
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <Switch
                        checked={zone.active}
                        label={zone.active ? `Pausar ${zone.name}` : `Activar ${zone.name}`}
                        onCheckedChange={() =>
                          void listAction(() =>
                            commerceRequest(`/zones/${zone.id}`, { method: "PATCH", body: { active: !zone.active } }),
                          )
                        }
                      />
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          {listError ? (
            <p role="alert" className="px-1 text-sm text-[color:var(--panel-danger-text)]">
              {listError}
            </p>
          ) : null}
          {overlapNotes.length > 0 ? (
            <ul className="grid gap-1 px-1 text-xs text-[color:var(--panel-warning-text)]">
              {overlapNotes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : zones.length > 1 ? (
            <p className="px-1 text-xs text-[color:var(--panel-text-muted)]">
              Si dos zonas se superponen, se usa la de más arriba en la lista.
            </p>
          ) : null}
          {zones.length > 0 ? (
            <button type="button" onClick={() => setFitKey(String(Date.now()))} className="px-1 text-left text-xs font-semibold text-[color:var(--panel-accent)] hover:underline">
              Ver todas las zonas en el mapa
            </button>
          ) : null}
        </Card>
      </div>
    </div>
  );
}

const ICON_BTN =
  "inline-flex h-7 w-7 items-center justify-center rounded-[8px] text-[color:var(--panel-text-secondary)] hover:bg-[color:var(--panel-surface-muted)] disabled:opacity-30 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]";
