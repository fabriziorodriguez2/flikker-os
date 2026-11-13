"use client";

import { useId, useState } from "react";
import { MapPin, Search, TriangleAlert } from "lucide-react";
import Button from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { commerceRequest } from "./setup-api";

export interface GeocodeResult {
  label: string;
  lat: number;
  lng: number;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  /** EXACT: se usa tal cual. APPROXIMATE: hay que confirmar o ajustar el pin. */
  precision?: "EXACT" | "APPROXIMATE";
  kind?: "ADDRESS" | "INTERSECTION";
  /** Barrio oficial donde cae el punto (si la ciudad tiene barrios cargados). */
  neighborhood?: { id: string; name: string } | null;
  /** false = el barrio que informa el proveedor no coincide con el oficial. */
  neighborhoodConsistent?: boolean;
}

/** ¿Este resultado se puede usar sin que la persona confirme el pin? */
export function needsConfirmation(result: GeocodeResult): boolean {
  return result.precision !== "EXACT" || result.neighborhoodConsistent === false;
}

/** Texto corto de calidad para cada resultado. */
export function qualityLabel(result: GeocodeResult): string {
  if (result.kind === "INTERSECTION") return "Esquina aproximada: confirmá el pin";
  if (result.neighborhoodConsistent === false) return "El barrio no coincide: revisá el pin";
  return result.precision === "EXACT" ? "Dirección exacta" : "Aproximada: confirmá el pin";
}

/** Mensaje cuando la búsqueda no dio nada usable. */
export function emptySearchMessage(flags: {
  provider: string;
  limitReached?: boolean;
  unavailable?: boolean;
  intersectionUnresolved?: boolean;
}): string {
  if (flags.provider === "none") return "La búsqueda de direcciones no está disponible. Marcá el punto tocando el mapa.";
  if (flags.limitReached) return "La búsqueda de direcciones llegó a su límite por hoy. Marcá el punto tocando el mapa.";
  if (flags.unavailable) return "No pudimos buscar ahora. Probá de nuevo o marcá el punto en el mapa.";
  if (flags.intersectionUnresolved) {
    return "No pudimos ubicar esa esquina con precisión. Marcala tocando el mapa, o buscá una dirección con número de puerta.";
  }
  return "No encontramos una dirección precisa. Agregá el número de puerta, o marcá el punto en el mapa.";
}

/**
 * Buscador de direcciones. Busca al confirmar (Enter o botón), no mientras
 * se escribe: los proveedores gratuitos prohíben autocompletar y los pagos
 * cobran por búsqueda. El resultado es una sugerencia: el pin se ajusta a
 * mano después.
 */
export default function AddressSearch({
  label,
  placeholder = "Ej.: Av. Brasil 2800, Montevideo",
  onPick,
}: {
  label: string;
  placeholder?: string;
  onPick: (result: GeocodeResult) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [attribution, setAttribution] = useState<string | null>(null);

  async function search() {
    const q = query.trim();
    if (q.length < 3) {
      setMessage("Escribí al menos 3 letras.");
      return;
    }
    setSearching(true);
    setMessage(null);
    try {
      const data = await commerceRequest<{
        provider: string;
        results: GeocodeResult[];
        unavailable?: boolean;
        limitReached?: boolean;
        intersectionUnresolved?: boolean;
        attribution?: string | null;
      }>(`/geocode?q=${encodeURIComponent(q)}`);
      setResults(data.results);
      setAttribution(data.attribution ?? null);
      if (data.provider === "none" || data.results.length === 0) setMessage(emptySearchMessage(data));
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No pudimos buscar.");
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="grid gap-2">
      <label htmlFor={id} className="text-xs font-medium text-[color:var(--panel-text-secondary)]">
        {label}
      </label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={query}
          placeholder={placeholder}
          autoComplete="street-address"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void search();
            }
          }}
        />
        <Button
          variant="secondary"
          onClick={() => void search()}
          loading={searching}
          leadingIcon={<Search className="h-4 w-4" aria-hidden="true" />}
          className="h-10"
        >
          Buscar
        </Button>
      </div>
      {message ? (
        <p role="status" className="text-xs text-[color:var(--panel-text-muted)]">
          {message}
        </p>
      ) : null}
      {results && results.length > 0 ? (
        <ul aria-label="Resultados de la búsqueda" className="grid gap-1">
          {results.map((result) => (
            <li key={`${result.lat},${result.lng},${result.label}`}>
              <button
                type="button"
                onClick={() => {
                  onPick(result);
                  setResults(null);
                }}
                className="flex w-full items-start gap-2 rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] px-3 py-2 text-left text-sm text-[color:var(--panel-text)] hover:border-[color:var(--panel-accent)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
              >
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--panel-accent)]" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block">{result.label}</span>
                  <span
                    className={`mt-0.5 flex items-center gap-1 text-xs ${needsConfirmation(result) ? "text-[color:var(--panel-warning-text)]" : "text-[color:var(--panel-text-muted)]"}`}
                  >
                    {needsConfirmation(result) ? <TriangleAlert className="h-3 w-3 shrink-0" aria-hidden="true" /> : null}
                    {qualityLabel(result)}
                    {result.neighborhood ? ` · ${result.neighborhood.name}` : ""}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {attribution && results && results.length > 0 ? (
        // Atribución obligatoria del proveedor (p. ej. Geoapify + OpenStreetMap).
        <p className="text-[11px] text-[color:var(--panel-text-muted)]">{attribution}</p>
      ) : null}
    </div>
  );
}
