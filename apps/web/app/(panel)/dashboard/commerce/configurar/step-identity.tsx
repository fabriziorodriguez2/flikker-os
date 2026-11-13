"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ImagePlus, Trash2, XCircle } from "lucide-react";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import FormField from "@/components/ui/form-field";
import { Input, Textarea } from "@/components/ui/input";
import type { CommerceStoreFields } from "../commerce-view";
import AddressSearch, { needsConfirmation } from "./address-search";
import CommerceMap from "./commerce-map";
import { commerceRequest, useAutosave } from "./setup-api";
import type { StepProps } from "./setup-wizard";
import { identityFieldProblem } from "./identity-rules";

type Identity = { locationSource?: "GEOCODE_EXACT" | "GEOCODE_APPROXIMATE" | "MANUAL_PIN" | "CONFIRMED" } & Pick<
  CommerceStoreFields,
  | "publicName"
  | "description"
  | "logoUrl"
  | "coverImageUrl"
  | "primaryColor"
  | "secondaryColor"
  | "phone"
  | "email"
  | "branchId"
  | "addressLine"
  | "city"
  | "region"
  | "country"
  | "latitude"
  | "longitude"
  | "locationConfirmedAt"
  | "currency"
  | "timezone"
  | "subdomain"
>;

export const COUNTRIES = [
  { code: "UY", name: "Uruguay" },
  { code: "AR", name: "Argentina" },
  { code: "BR", name: "Brasil" },
  { code: "PY", name: "Paraguay" },
  { code: "CL", name: "Chile" },
];

export const UY_DEPARTMENTS = [
  "Artigas", "Canelones", "Cerro Largo", "Colonia", "Durazno", "Flores", "Florida",
  "Lavalleja", "Maldonado", "Montevideo", "Paysandú", "Río Negro", "Rivera", "Rocha",
  "Salto", "San José", "Soriano", "Tacuarembó", "Treinta y Tres",
];

const CURRENCIES = ["UYU", "USD", "ARS", "BRL", "PYG", "CLP"];
const TIMEZONES = [
  "America/Montevideo",
  "America/Argentina/Buenos_Aires",
  "America/Sao_Paulo",
  "America/Asuncion",
  "America/Santiago",
];

const LOGO_MAX = 1_500_000;
const COVER_MAX = 2_500_000;

function readImage(file: File, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      reject(new Error("Subí una imagen PNG, JPG o WebP."));
      return;
    }
    if (file.size > max) {
      reject(new Error(`La imagen pesa demasiado (máximo ${max / 1_000_000} MB).`));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("No pudimos leer la imagen."));
    reader.readAsDataURL(file);
  });
}

export default function StepIdentity({ view, registerFlush, onSaveState }: StepProps) {
  const prefill = view.prefill;
  const initial = useMemo<Identity>(() => {
    const s = view.store;
    return {
      publicName: s?.publicName ?? prefill.publicName,
      description: s?.description ?? prefill.description,
      logoUrl: s?.logoUrl ?? null,
      coverImageUrl: s?.coverImageUrl ?? null,
      primaryColor: s?.primaryColor ?? prefill.primaryColor ?? "#5C6BC0",
      secondaryColor: s?.secondaryColor ?? prefill.secondaryColor ?? "#FFFFFF",
      phone: s?.phone ?? prefill.phone,
      email: s?.email ?? prefill.email,
      branchId: s?.branchId ?? prefill.branches[0]?.id ?? null,
      addressLine: s?.addressLine ?? prefill.branches[0]?.address ?? null,
      city: s?.city ?? prefill.branches[0]?.city ?? null,
      region: s?.region ?? prefill.branches[0]?.state ?? null,
      country: s?.country ?? (prefill.country?.length === 2 ? prefill.country : "UY"),
      latitude: s?.latitude ?? null,
      longitude: s?.longitude ?? null,
      locationConfirmedAt: s?.locationConfirmedAt ?? null,
      currency: s?.currency ?? prefill.currency ?? "UYU",
      timezone: s?.timezone ?? prefill.timezone ?? "America/Montevideo",
      subdomain: s?.subdomain ?? (view.suggestedSubdomain || null),
    };
    // Solo al montar: después manda lo que escribe el dueño.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [form, setForm] = useState<Identity>(initial);
  const [imageError, setImageError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof Identity, string>>>({});
  const savedSubdomain = useRef(view.store?.subdomain ?? null);
  const [subdomainCheck, setSubdomainCheck] = useState<{ name: string; available: boolean; reason: string | null } | null>(null);

  const autosave = useAutosave<Identity>((patch) => commerceRequest("/identity", { method: "PATCH", body: patch }));
  const { queue, flush } = autosave;
  useEffect(() => onSaveState(autosave.state), [autosave.state, onSaveState]);
  useEffect(() => {
    registerFlush(() => flush());
    return () => registerFlush(null);
  }, [flush, registerFlush]);

  // Lo que Flikker ya sabe se guarda de entrada (precarga real, no solo visual).
  const prefillSaved = useRef(false);
  useEffect(() => {
    if (prefillSaved.current) return;
    prefillSaved.current = true;
    const s = view.store;
    const patch: Partial<Identity> = {};
    for (const key of Object.keys(initial) as (keyof Identity)[]) {
      // El subdominio sugerido se reserva recién cuando se confirma libre.
      if (
        ["latitude", "longitude", "logoUrl", "coverImageUrl", "subdomain", "locationSource", "locationConfirmedAt"].includes(key)
      ) {
        continue;
      }
      if (identityFieldProblem(key, initial[key])) continue;
      const saved = (s as Record<string, unknown> | null)?.[key] ?? null;
      if (saved === null && initial[key] !== null && initial[key] !== "") {
        (patch as Record<string, unknown>)[key] = initial[key];
      }
    }
    if (Object.keys(patch).length > 0) queue(patch);
  }, [queue, initial, view.store]);

  function update(patch: Partial<Identity>) {
    setForm((current) => ({ ...current, ...patch }));
    const valid: Partial<Identity> = {};
    const errors: Partial<Record<keyof Identity, string>> = {};
    for (const [key, value] of Object.entries(patch) as [keyof Identity, unknown][]) {
      const problem = identityFieldProblem(key, value);
      if (problem) errors[key] = problem;
      // El subdominio se guarda cuando la API confirma que está libre.
      // El subdominio se guarda cuando la API confirma que está libre; la
      // marca de confirmación la decide el servidor a partir de locationSource.
      else if (key !== "subdomain" && key !== "locationConfirmedAt") {
        (valid as Record<string, unknown>)[key] = value;
      }
    }
    setFieldErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch) as (keyof Identity)[]) delete next[key];
      return { ...next, ...errors };
    });
    if (Object.keys(valid).length > 0) queue(valid);
  }

  // Disponibilidad del subdominio, mientras escribe (con pausa).
  useEffect(() => {
    const name = form.subdomain?.trim().toLowerCase() ?? "";
    if (!name || identityFieldProblem("subdomain", name)) {
      setSubdomainCheck(null);
      return;
    }
    const timer = setTimeout(() => {
      void commerceRequest<{ name: string; available: boolean; reason: string | null }>(
        `/subdomain-availability?name=${encodeURIComponent(name)}`,
      )
        .then((result) => {
          setSubdomainCheck(result);
          if (result.available && result.name !== savedSubdomain.current) {
            savedSubdomain.current = result.name;
            queue({ subdomain: result.name });
          }
        })
        .catch(() => setSubdomainCheck(null));
    }, 450);
    return () => clearTimeout(timer);
  }, [form.subdomain, queue]);

  const businessLogo = prefill.logoUrl;
  const shownLogo = form.logoUrl ?? businessLogo;
  const store = form.latitude !== null && form.longitude !== null ? { lat: form.latitude, lng: form.longitude } : null;
  const [fitKey, setFitKey] = useState("initial");

  async function pickImage(field: "logoUrl" | "coverImageUrl", file: File | undefined) {
    if (!file) return;
    setImageError(null);
    try {
      const dataUrl = await readImage(file, field === "logoUrl" ? LOGO_MAX : COVER_MAX);
      update({ [field]: dataUrl });
    } catch (caught) {
      setImageError(caught instanceof Error ? caught.message : "No pudimos usar esa imagen.");
    }
  }

  const text = (key: keyof Identity) => ({
    value: (form[key] as string | null) ?? "",
    onChange: (event: { target: { value: string } }) => update({ [key]: event.target.value } as Partial<Identity>),
  });

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 content-start gap-5">
        <Card className="grid gap-4">
          <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Tu tienda</h2>
          <FormField label="Nombre público de la tienda" htmlFor="c-name" required error={fieldErrors.publicName}>
            <Input id="c-name" maxLength={80} {...text("publicName")} />
          </FormField>
          <FormField
            label="Descripción breve"
            htmlFor="c-desc"
            hint={`${(form.description ?? "").length}/280 · Aparece debajo del nombre en tu tienda.`}
          >
            <Textarea id="c-desc" maxLength={280} className="min-h-20" {...text("description")} />
          </FormField>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <span className="text-xs font-medium text-[color:var(--panel-text-secondary)]">Logo</span>
              <div className="flex items-center gap-3">
                <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-[12px] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface-subtle)]">
                  {shownLogo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={shownLogo} alt="Logo de la tienda" className="h-full w-full object-contain" />
                  ) : (
                    <ImagePlus className="h-5 w-5 text-[color:var(--panel-text-muted)]" aria-hidden="true" />
                  )}
                </div>
                <div className="grid gap-1">
                  <label className="cursor-pointer text-sm font-semibold text-[color:var(--panel-accent)] hover:underline">
                    {form.logoUrl ? "Cambiar" : businessLogo ? "Usar otro logo" : "Subir logo"}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      onChange={(event) => void pickImage("logoUrl", event.target.files?.[0])}
                    />
                  </label>
                  {form.logoUrl && businessLogo ? (
                    <button
                      type="button"
                      onClick={() => update({ logoUrl: null })}
                      className="text-left text-xs text-[color:var(--panel-text-muted)] hover:underline"
                    >
                      Usar el logo de mi negocio
                    </button>
                  ) : !form.logoUrl && businessLogo ? (
                    <span className="text-xs text-[color:var(--panel-text-muted)]">El de tu negocio</span>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="grid gap-2">
              <span className="text-xs font-medium text-[color:var(--panel-text-secondary)]">
                Imagen de portada <span className="text-[color:var(--panel-text-muted)]">(opcional)</span>
              </span>
              <div className="flex items-center gap-3">
                <div className="h-14 w-24 overflow-hidden rounded-[12px] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface-subtle)]">
                  {form.coverImageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={form.coverImageUrl} alt="Portada de la tienda" className="h-full w-full object-cover" />
                  ) : null}
                </div>
                <div className="grid gap-1">
                  <label className="cursor-pointer text-sm font-semibold text-[color:var(--panel-accent)] hover:underline">
                    {form.coverImageUrl ? "Cambiar" : "Subir portada"}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      onChange={(event) => void pickImage("coverImageUrl", event.target.files?.[0])}
                    />
                  </label>
                  {form.coverImageUrl ? (
                    <button
                      type="button"
                      onClick={() => update({ coverImageUrl: null })}
                      className="inline-flex items-center gap-1 text-left text-xs text-[color:var(--panel-text-muted)] hover:underline"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" /> Quitar
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
          {imageError ? (
            <p role="alert" className="text-xs text-[color:var(--panel-danger-text)]">
              {imageError}
            </p>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            {(["primaryColor", "secondaryColor"] as const).map((key) => (
              <FormField key={key} label={key === "primaryColor" ? "Color principal" : "Color secundario"} htmlFor={`c-${key}`}>
                <div className="flex items-center gap-2">
                  <input
                    id={`c-${key}`}
                    type="color"
                    value={form[key] ?? "#5C6BC0"}
                    onChange={(event) => update({ [key]: event.target.value.toUpperCase() })}
                    className="h-10 w-12 cursor-pointer rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] bg-transparent p-1"
                  />
                  <span className="font-mono text-xs text-[color:var(--panel-text-secondary)]">{form[key]}</span>
                </div>
              </FormField>
            ))}
          </div>
        </Card>

        <Card className="grid gap-4">
          <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Contacto</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Teléfono comercial" htmlFor="c-phone" required error={fieldErrors.phone}>
              <Input id="c-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+598 99 123 456" {...text("phone")} />
            </FormField>
            <FormField label="Email operativo" htmlFor="c-email" required error={fieldErrors.email} hint="Ahí te avisamos de pedidos cuando la tienda esté publicada.">
              <Input id="c-email" type="email" autoComplete="email" {...text("email")} />
            </FormField>
          </div>
        </Card>

        <Card className="grid gap-4">
          <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Moneda y zona horaria</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Moneda" htmlFor="c-currency" required>
              <select id="c-currency" value={form.currency ?? ""} onChange={(e) => update({ currency: e.target.value })} className={SELECT}>
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </FormField>
            <FormField label="Zona horaria" htmlFor="c-tz" required hint="Tus horarios de pedidos se guardan en esta hora.">
              <select id="c-tz" value={form.timezone ?? ""} onChange={(e) => update({ timezone: e.target.value })} className={SELECT}>
                {[...new Set([form.timezone, ...TIMEZONES].filter(Boolean) as string[])].map((tz) => (
                  <option key={tz} value={tz}>{tz.replace("America/", "").replace("Argentina/", "").replace("_", " ")}</option>
                ))}
              </select>
            </FormField>
          </div>
        </Card>

        <Card className="grid gap-3">
          <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Dirección de tu tienda online</h2>
          <FormField label="Subdominio" htmlFor="c-sub" required error={fieldErrors.subdomain} hint="Solo letras minúsculas, números y guiones. La tienda pública se activa más adelante.">
            <div className="flex items-stretch overflow-hidden rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] focus-within:border-[color:var(--panel-accent)] focus-within:ring-[3px] focus-within:ring-[color:var(--panel-focus-ring)]">
              <input
                id="c-sub"
                value={form.subdomain ?? ""}
                onChange={(event) => update({ subdomain: event.target.value.toLowerCase().replace(/\s+/g, "") })}
                maxLength={30}
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby="c-sub-status"
                className="h-10 min-w-0 flex-1 bg-[color:var(--panel-surface)] px-3 text-sm text-[color:var(--panel-text)] outline-none"
              />
              <span className="flex items-center bg-[color:var(--panel-surface-subtle)] px-3 text-sm text-[color:var(--panel-text-muted)]">
                .{view.storeDomain}
              </span>
            </div>
          </FormField>
          <p id="c-sub-status" aria-live="polite" className="flex min-h-5 items-center gap-1.5 text-xs">
            {subdomainCheck ? (
              subdomainCheck.available ? (
                <>
                  <CheckCircle2 className="h-4 w-4 text-[color:var(--panel-success-text)]" aria-hidden="true" />
                  <span className="text-[color:var(--panel-success-text)]">
                    {subdomainCheck.name}.{view.storeDomain} está disponible y queda reservado para vos.
                  </span>
                </>
              ) : (
                <>
                  <XCircle className="h-4 w-4 text-[color:var(--panel-danger-text)]" aria-hidden="true" />
                  <span className="text-[color:var(--panel-danger-text)]">{subdomainCheck.reason}</span>
                </>
              )
            ) : null}
          </p>
        </Card>
      </div>

      <div className="grid min-w-0 content-start gap-5">
        <Card className="grid gap-4">
          <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Dónde está tu local</h2>
          {prefill.branches.length > 0 ? (
            <FormField label="Sucursal principal" htmlFor="c-branch">
              <select
                id="c-branch"
                value={form.branchId ?? ""}
                onChange={(event) => update({ branchId: event.target.value || null })}
                className={SELECT}
              >
                <option value="">Sin sucursal</option>
                {prefill.branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </FormField>
          ) : null}
          <AddressSearch
            label="Buscá tu dirección"
            onPick={(result) => {
              const confirmed = !needsConfirmation(result);
              update({
                latitude: result.lat,
                longitude: result.lng,
                locationSource: confirmed ? "GEOCODE_EXACT" : "GEOCODE_APPROXIMATE",
                locationConfirmedAt: confirmed ? new Date().toISOString() : null,
                ...(result.addressLine ? { addressLine: result.addressLine } : {}),
                ...(result.city ? { city: result.city } : {}),
                ...(result.region ? { region: result.region } : {}),
                ...(result.country && COUNTRIES.some((c) => c.code === result.country) ? { country: result.country } : {}),
              });
              setFitKey(`${result.lat},${result.lng}`);
            }}
          />
          <CommerceMap
            store={store}
            storeDraggable
            onStoreMove={(p) =>
              update({
                latitude: round6(p.lat),
                longitude: round6(p.lng),
                locationSource: "MANUAL_PIN",
                locationConfirmedAt: new Date().toISOString(),
              })
            }
            onMapClick={(p) => {
              // Sin pin todavía: tocar el mapa lo pone. Con pin, se arrastra.
              if (!store) {
                update({
                  latitude: round6(p.lat),
                  longitude: round6(p.lng),
                  locationSource: "MANUAL_PIN",
                  locationConfirmedAt: new Date().toISOString(),
                });
              }
            }}
            fitKey={fitKey}
            ariaLabel="Mapa para ubicar tu local. Buscá la dirección o tocá el mapa; después arrastrá el pin para ajustarlo."
            className="h-[300px] sm:h-[340px]"
          />
          <p className="text-xs text-[color:var(--panel-text-muted)]">
            {store
              ? form.locationConfirmedAt
                ? "Arrastrá el pin si no quedó exactamente sobre tu local."
                : "La búsqueda dio una ubicación aproximada. Arrastrá el pin hasta tu local o confirmá que está bien."
              : "Buscá tu dirección o tocá el mapa donde está tu local."}
          </p>
          {store && !form.locationConfirmedAt ? (
            <Button
              size="sm"
              variant="primary"
              className="justify-self-start"
              onClick={() => update({ locationSource: "CONFIRMED", locationConfirmedAt: new Date().toISOString() })}
            >
              Confirmar ubicación
            </Button>
          ) : null}
          <FormField label="Dirección" htmlFor="c-address" required>
            <Input id="c-address" autoComplete="address-line1" {...text("addressLine")} />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="Ciudad" htmlFor="c-city" required>
              <Input id="c-city" autoComplete="address-level2" {...text("city")} />
            </FormField>
            <FormField label="Departamento" htmlFor="c-region" required>
              <Input id="c-region" list={form.country === "UY" ? "c-uy-deps" : undefined} autoComplete="address-level1" {...text("region")} />
              <datalist id="c-uy-deps">
                {UY_DEPARTMENTS.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
            </FormField>
            <FormField label="País" htmlFor="c-country" required>
              <select id="c-country" value={form.country ?? ""} onChange={(e) => update({ country: e.target.value })} className={SELECT}>
                {COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>{c.name}</option>
                ))}
              </select>
            </FormField>
          </div>
        </Card>
      </div>
    </div>
  );
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export const SELECT =
  "h-10 w-full rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] px-3 text-sm text-[color:var(--panel-text)] outline-none focus:border-[color:var(--panel-accent)] focus:ring-[3px] focus:ring-[color:var(--panel-focus-ring)]";
