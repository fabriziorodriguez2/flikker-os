"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Info, MapPinned, Search, X } from "lucide-react";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supportWhatsAppHref } from "@/src/config/support";
import type { CommerceZone } from "../commerce-view";
import AddressSearch from "./address-search";
import NeighborhoodMap, { type NeighborhoodCollection } from "./neighborhood-map";
import {
  applyCommonToAll,
  buildItems,
  clearSelection,
  type ConditionField,
  EMPTY_CONDITIONS,
  effective,
  feeLabel,
  filterNeighborhoods,
  type SavedSelection,
  selectAll,
  type SelectionState,
  setOverride,
  stateFromSaved,
  toggle,
} from "./neighborhood-selection";
import { commerceRequest } from "./setup-api";
import type { StepProps } from "./setup-wizard";

interface NeighborhoodsResponse {
  city: {
    id: string;
    name: string;
    bounds: [number, number, number, number];
    source: { name: string; publisher: string; license: string; url: string };
  } | null;
  reason: "NO_DATA_FOR_CITY" | "NO_LOCATION" | null;
  store: { lat: number; lng: number } | null;
  storeNeighborhoodId: string | null;
  neighborhoods: NeighborhoodCollection | null;
  selection: SavedSelection[];
  legacyZones: CommerceZone[];
}

const COMMON_FIELDS: { field: ConditionField; label: string; hint?: string; money: boolean }[] = [
  { field: "fee", label: "Tarifa de envío", hint: "0 = envío gratis", money: true },
  { field: "minOrderAmount", label: "Pedido mínimo", money: true },
  { field: "freeShippingFrom", label: "Envío gratis desde", money: true },
  { field: "etaMinMinutes", label: "Entrega desde (min)", money: false },
  { field: "etaMaxMinutes", label: "Entrega hasta (min)", money: false },
];

export default function StepNeighborhoods({ view, registerFlush, onSaveState }: StepProps) {
  const currency = view.store?.currency ?? view.prefill.currency;
  const [data, setData] = useState<NeighborhoodsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [state, setState] = useState<SelectionState>({ selected: [], common: EMPTY_CONDITIONS, overrides: {} });
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<string | null>(null);
  const [migrating, setMigrating] = useState(false);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    commerceRequest<NeighborhoodsResponse>("/neighborhoods")
      .then((res) => {
        setData(res);
        if (res.selection.length > 0) setState(stateFromSaved(res.selection));
      })
      .catch((e) => setLoadError(e instanceof Error ? e.message : "No pudimos cargar los barrios."));
  }, []);

  const neighborhoods = useMemo(
    () =>
      (data?.neighborhoods?.features ?? [])
        .map((f) => f.properties)
        .sort((a, b) => a.name.localeCompare(b.name, "es")),
    [data],
  );
  const names = useMemo(() => Object.fromEntries(neighborhoods.map((n) => [n.id, n.name])), [neighborhoods]);

  const save = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (!dirty.current || !data?.city) return;
    const built = buildItems(stateRef.current, names);
    if (!built.ok) {
      setProblem(built.error);
      onSaveState("error");
      throw new Error(built.error);
    }
    setProblem(null);
    onSaveState("saving");
    try {
      const res = await commerceRequest<{ selection: SavedSelection[]; legacyZones: CommerceZone[] }>(
        "/neighborhood-zones",
        { method: "PUT", body: { cityId: data.city.id, items: built.items } },
      );
      dirty.current = false;
      setData((d) => (d ? { ...d, selection: res.selection, legacyZones: res.legacyZones } : d));
      onSaveState("saved");
    } catch (caught) {
      onSaveState("error");
      setProblem(caught instanceof Error ? caught.message : "No se pudo guardar.");
      throw caught;
    }
  }, [data, names, onSaveState]);

  useEffect(() => {
    registerFlush(() => save());
    return () => registerFlush(null);
  }, [registerFlush, save]);

  // Cada cambio se guarda solo, después de una pausa corta.
  function change(next: SelectionState) {
    setState(next);
    stateRef.current = next;
    dirty.current = true;
    const built = buildItems(next, names);
    setProblem(built.ok ? null : built.error);
    if (timer.current) clearTimeout(timer.current);
    if (built.ok) timer.current = setTimeout(() => void save().catch(() => undefined), 700);
  }

  async function migrateLegacy() {
    setMigrating(true);
    try {
      const suggestion = await commerceRequest<{ items: SavedSelection[] }>("/neighborhood-zones/legacy-suggestion");
      if (suggestion.items.length === 0) {
        setProblem("Tus zonas anteriores no tocan ningún barrio. Elegí los barrios en el mapa.");
        return;
      }
      change(stateFromSaved(suggestion.items));
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : "No pudimos leer tus zonas anteriores.");
    } finally {
      setMigrating(false);
    }
  }

  const labelFor = useCallback(
    (id: string) => {
      const name = names[id] ?? "";
      return stateRef.current.selected.includes(id)
        ? `${name} · ${feeLabel(currency, effective(stateRef.current, id).fee)}`
        : name;
    },
    [names, currency],
  );

  if (loadError) {
    return <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">{loadError}</p>;
  }
  if (!data) {
    return <div className="aspect-[16/10] w-full animate-pulse rounded-[22px] bg-[#F1F1F7]" aria-label="Cargando barrios" />;
  }

  if (!data.city || !data.neighborhoods) {
    return (
      <Card className="grid max-w-2xl gap-3">
        <h3 className="flex items-center gap-2 text-[15px] font-semibold text-[#000441]">
          <MapPinned className="h-5 w-5 text-[#9188F5]" aria-hidden="true" />
          {data.reason === "NO_LOCATION"
            ? "Primero ubicá tu local"
            : "Todavía no tenemos los barrios de tu zona"}
        </h3>
        <p className="text-sm leading-6 text-[color:var(--panel-text-secondary)]">
          {data.reason === "NO_LOCATION"
            ? "Volvé al paso Identidad y marcá tu local en el mapa: así sabemos qué barrios mostrarte."
            : "Solo usamos límites oficiales de barrios, y para tu ciudad todavía no los tenemos. Mientras tanto podés ofrecer retiro en el local (desactivá el delivery en el paso Entregas). Escribinos y la sumamos."}
        </p>
        {data.reason === "NO_DATA_FOR_CITY" ? (
          <a
            href={supportWhatsAppHref("Hola, quiero configurar delivery por barrios y mi ciudad todavía no está disponible.")}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-semibold text-[#9188F5] hover:underline"
          >
            Pedir mi ciudad por WhatsApp
          </a>
        ) : null}
      </Card>
    );
  }

  const visible = filterNeighborhoods(neighborhoods, query);
  const count = state.selected.length;

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 content-start gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p aria-live="polite" className="text-sm text-[color:var(--panel-text-secondary)]">
            <span className="inline-flex min-w-7 items-center justify-center rounded-full bg-[#9188F5] px-2 py-0.5 text-xs font-bold text-white transition-transform">
              {count}
            </span>{" "}
            {count === 1 ? "barrio elegido" : "barrios elegidos"} en {data.city.name}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => change(selectAll(state, neighborhoods.map((n) => n.id)))}
              disabled={count === neighborhoods.length}
            >
              Seleccionar todos
            </Button>
            <Button size="sm" variant="ghost" onClick={() => change(clearSelection(state))} disabled={count === 0}>
              Limpiar selección
            </Button>
          </div>
        </div>

        <NeighborhoodMap
          collection={data.neighborhoods}
          bounds={data.city.bounds}
          selected={state.selected}
          store={data.store}
          onToggle={(id) => change(toggle(stateRef.current, id))}
          labelFor={labelFor}
        />
        <p className="flex items-center gap-1.5 text-xs text-[color:var(--panel-text-muted)]">
          <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Tocá un barrio para sumarlo o sacarlo. Límites oficiales: {data.city.source.publisher}.
        </p>

        {data.legacyZones.length > 0 && count === 0 ? (
          <Card variant="muted" className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-[color:var(--panel-text)]">
              Tenías {data.legacyZones.length === 1 ? "una zona" : `${data.legacyZones.length} zonas`} del editor anterior. Siguen
              funcionando hasta que elijas barrios.
            </p>
            <Button variant="secondary" size="sm" loading={migrating} onClick={() => void migrateLegacy()}>
              Pasar a barrios
            </Button>
          </Card>
        ) : null}

        <Card className="grid gap-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[#000441]">
            <Search className="h-4 w-4" aria-hidden="true" /> Probá una dirección
          </h3>
          <AddressSearch
            label="¿Llega el delivery a esta dirección?"
            onPick={(result) => {
              setCoverage("Revisando…");
              void save()
                .catch(() => undefined)
                .then(() =>
                  commerceRequest<{
                    covered: boolean;
                    reason: string | null;
                    neighborhood: { name: string } | null;
                    zone: { fee: number } | null;
                  }>("/coverage", { method: "POST", body: { lat: result.lat, lng: result.lng } }),
                )
                .then((r) =>
                  setCoverage(
                    r.covered && r.zone
                      ? `Sí: queda en ${r.neighborhood?.name ?? "tu zona"}, envío ${feeLabel(currency, String(r.zone.fee))}.`
                      : r.reason === "NEIGHBORHOOD_NOT_COVERED"
                        ? `No: queda en ${r.neighborhood?.name}, que no está en tu cobertura.`
                        : r.reason === "DELIVERY_DISABLED"
                          ? "El delivery está desactivado."
                          : "No: esa dirección queda fuera de los barrios del mapa.",
                  ),
                )
                .catch(() => setCoverage("No pudimos revisar esa dirección."));
            }}
          />
          {coverage ? (
            <p role="status" className="text-sm text-[#000441]">
              {coverage}
            </p>
          ) : null}
        </Card>
      </div>

      <div className="grid min-w-0 content-start gap-4">
        <Card className="grid gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#000441]">Condiciones de envío</h3>
            <p className="mt-0.5 text-xs text-[color:var(--panel-text-muted)]">
              Valen para todos los barrios elegidos. Si un barrio necesita otra tarifa, cambiala en la lista.
            </p>
          </div>
          <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
            {COMMON_FIELDS.map(({ field, label, hint, money }) => (
              <label key={field} className="grid gap-1">
                <span className="text-xs font-medium text-[color:var(--panel-text-secondary)]">
                  {label}
                  {money ? ` (${currency})` : ""}
                  {field === "fee" ? <span className="text-[color:var(--panel-danger-text)]"> *</span> : null}
                </span>
                <Input
                  inputMode={money ? "decimal" : "numeric"}
                  value={state.common[field]}
                  onChange={(e) => change({ ...state, common: { ...state.common, [field]: e.target.value } })}
                />
                {hint ? <span className="text-[11px] text-[color:var(--panel-text-muted)]">{hint}</span> : null}
              </label>
            ))}
          </div>
          {Object.values(state.overrides).some((o) => o.fee !== undefined) ? (
            <button
              type="button"
              onClick={() => change(applyCommonToAll(state, "fee"))}
              className="justify-self-start text-xs font-semibold text-[#7C72EC] hover:underline"
            >
              Usar la tarifa común en todos los barrios
            </button>
          ) : null}
          {problem ? (
            <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">
              {problem}
            </p>
          ) : null}
        </Card>

        <Card className="grid gap-3" padding="sm">
          <label className="relative block">
            <span className="sr-only">Buscar barrio</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[color:var(--panel-text-muted)]" aria-hidden="true" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar barrio" className="pl-9" />
          </label>
          <ul aria-label="Barrios" className="grid max-h-[460px] gap-1 overflow-y-auto pr-1">
            {visible.map((n) => {
              const on = state.selected.includes(n.id);
              const own = state.overrides[n.id] ?? {};
              const open = expanded === n.id;
              const isStore = data.storeNeighborhoodId === n.id;
              return (
                <li
                  key={n.id}
                  className={`rounded-[14px] border transition-colors ${on ? "border-[#9188F5]/50 bg-[#F4F3FF]" : "border-transparent hover:bg-[color:var(--panel-surface-subtle)]"}`}
                >
                  <div className="flex items-center gap-2.5 px-2.5 py-2">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => change(toggle(state, n.id))}
                        className="peer sr-only"
                      />
                      <span
                        aria-hidden="true"
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] border-2 transition-all peer-focus-visible:ring-[3px] peer-focus-visible:ring-[#9188F5]/40 ${on ? "scale-100 border-[#9188F5] bg-[#9188F5] text-white" : "border-[#CFD0DC] bg-white"}`}
                      >
                        {on ? <Check className="h-3.5 w-3.5" /> : null}
                      </span>
                      <span className="min-w-0">
                        <span className={`block truncate text-sm ${on ? "font-semibold text-[#000441]" : "text-[color:var(--panel-text)]"}`}>
                          {n.name}
                        </span>
                        {isStore ? <span className="block text-[11px] text-[color:var(--panel-text-muted)]">Tu local está acá</span> : null}
                      </span>
                    </label>
                    {on ? (
                      <>
                        <label className="flex items-center gap-1">
                          <span className="sr-only">Tarifa de envío para {n.name}</span>
                          <Input
                            inputMode="decimal"
                            value={own.fee ?? ""}
                            placeholder={state.common.fee || "Tarifa"}
                            onChange={(e) => change(setOverride(state, n.id, "fee", e.target.value))}
                            className="h-8 w-[84px] text-right"
                          />
                        </label>
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-label={`Más condiciones para ${n.name}`}
                          onClick={() => setExpanded(open ? null : n.id)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-[color:var(--panel-text-muted)] hover:bg-white"
                        >
                          <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Sacar ${n.name}`}
                          onClick={() => change(toggle(state, n.id))}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-[color:var(--panel-text-muted)] hover:bg-white"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </>
                    ) : null}
                  </div>
                  {on && open ? (
                    <div className="grid grid-cols-2 gap-2 border-t border-[#9188F5]/20 px-3 py-2.5 sm:grid-cols-4">
                      {COMMON_FIELDS.filter((f) => f.field !== "fee").map(({ field, label }) => (
                        <label key={field} className="grid gap-1">
                          <span className="text-[11px] text-[color:var(--panel-text-muted)]">{label}</span>
                          <Input
                            inputMode="decimal"
                            value={own[field] ?? ""}
                            placeholder={state.common[field] || "—"}
                            onChange={(e) => change(setOverride(state, n.id, field, e.target.value))}
                            className="h-8"
                          />
                        </label>
                      ))}
                      <p className="col-span-full text-[11px] text-[color:var(--panel-text-muted)]">
                        Vacío = usa la condición común.
                      </p>
                    </div>
                  ) : null}
                </li>
              );
            })}
            {visible.length === 0 ? (
              <li className="px-2 py-3 text-sm text-[color:var(--panel-text-muted)]">Ningún barrio coincide con “{query}”.</li>
            ) : null}
          </ul>
        </Card>
      </div>
    </div>
  );
}
