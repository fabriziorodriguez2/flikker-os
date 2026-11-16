"use client";

import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import FormField from "@/components/ui/form-field";
import { Input, Textarea } from "@/components/ui/input";
import Switch from "@/components/ui/switch";
import {
  BACKGROUND_KEYS,
  BACKGROUND_LABELS,
  BACKGROUNDS,
  CARD_LABELS,
  CARD_STYLES,
  CATALOG_DENSITIES,
  CATALOG_LAYOUT_LABELS,
  CATALOG_LAYOUTS,
  DENSITY_LABELS,
  HERO_ALIGN_LABELS,
  HERO_ALIGNS,
  HERO_LAYOUT_LABELS,
  HERO_LAYOUTS,
  LOCKED_SECTIONS,
  OPTIONAL_SECTIONS,
  SECTION_LABELS,
  TYPOGRAPHY_KEYS,
  TYPOGRAPHY_LABELS,
  type ThemeSettings,
} from "@/src/storefront/design";

/** Bloque del panel de personalización. */
export function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-b border-[color:var(--panel-border)] pb-5 last:border-b-0">
      <div>
        <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">{title}</h2>
        {hint ? <p className="mt-0.5 text-xs text-[color:var(--panel-text-muted)]">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** Opciones excluyentes como botones (accesibles como grupo de radios). */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  columns = 3,
}: {
  label: string;
  value: T;
  options: { value: T; name: string; hint?: string; swatch?: string }[];
  onChange: (value: T) => void;
  columns?: 2 | 3;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`grid gap-2 ${columns === 2 ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-3"}`}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={`min-w-0 rounded-[10px] border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
              active
                ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft,#eef0fb)]"
                : "border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] hover:border-[color:var(--panel-border-strong)]"
            }`}
          >
            <span className="flex items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
              {o.swatch ? (
                <span aria-hidden="true" className="h-4 w-4 shrink-0 rounded-full border border-black/15" style={{ background: o.swatch }} />
              ) : null}
              <span className="truncate">{o.name}</span>
            </span>
            {o.hint ? <span className="mt-0.5 block text-xs leading-snug text-[color:var(--panel-text-muted)]">{o.hint}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Color con selector nativo + texto hex (sin colores libres en CSS: solo #RRGGBB). */
export function ColorField({
  id,
  label,
  value,
  placeholder,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string | null;
  placeholder: string;
  error?: string;
  onChange: (value: string | null) => void;
}) {
  return (
    <FormField label={label} htmlFor={id} error={error}>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label}: elegir`}
          value={value ?? "#2e5e4e"}
          onChange={(e) => onChange(e.target.value.toLowerCase())}
          className="h-10 w-12 shrink-0 cursor-pointer rounded-[8px] border border-[color:var(--panel-border)] bg-transparent p-1"
        />
        <Input
          id={id}
          value={value ?? ""}
          placeholder={placeholder}
          maxLength={7}
          onChange={(e) => {
            const v = e.target.value.trim().toLowerCase();
            onChange(v ? (v.startsWith("#") ? v : `#${v}`) : null);
          }}
          className="max-w-[9rem] font-mono"
        />
        {value ? (
          <button
            type="button"
            onClick={() => onChange(null)}
            className="text-xs font-semibold text-[color:var(--panel-text-muted)] hover:text-[color:var(--panel-text)]"
          >
            Quitar
          </button>
        ) : null}
      </div>
    </FormField>
  );
}

/** Opciones de diseño (sin identidad ni destacados, que tienen su propio bloque). */
export function SettingsControls({
  settings,
  onChange,
}: {
  settings: ThemeSettings;
  onChange: (next: ThemeSettings) => void;
}) {
  const set = (patch: Partial<ThemeSettings>) => onChange({ ...settings, ...patch });
  return (
    <>
      <Group title="Fondo" hint="Tonos claros pensados para que todo se lea bien.">
        <Choice
          label="Fondo"
          value={settings.background}
          options={BACKGROUND_KEYS.map((k) => ({ value: k, name: BACKGROUND_LABELS[k], swatch: BACKGROUNDS[k] }))}
          onChange={(background) => set({ background })}
        />
      </Group>

      <Group title="Tipografía" hint="Combinaciones profesionales; no se cargan fuentes propias.">
        <Choice
          label="Tipografía"
          value={settings.typography}
          columns={2}
          options={TYPOGRAPHY_KEYS.map((k) => ({ value: k, name: TYPOGRAPHY_LABELS[k].name, hint: TYPOGRAPHY_LABELS[k].hint }))}
          onChange={(typography) => set({ typography })}
        />
      </Group>

      <Group title="Composición de la portada">
        <Choice
          label="Composición"
          value={settings.hero.layout}
          options={HERO_LAYOUTS.map((k) => ({
            value: k,
            name: HERO_LAYOUT_LABELS[k],
            hint: k === "banner" ? "Foto ancha arriba" : k === "split" ? "Texto y foto al lado" : "Sin foto grande",
          }))}
          onChange={(layout) => set({ hero: { ...settings.hero, layout } })}
        />
        <Choice
          label="Alineación"
          value={settings.hero.align}
          columns={2}
          options={HERO_ALIGNS.map((k) => ({ value: k, name: HERO_ALIGN_LABELS[k] }))}
          onChange={(align) => set({ hero: { ...settings.hero, align } })}
        />
      </Group>

      <Group title="Tarjetas de productos">
        <Choice
          label="Estilo de tarjeta"
          value={settings.cards}
          options={CARD_STYLES.map((k) => ({ value: k, name: CARD_LABELS[k].name, hint: CARD_LABELS[k].hint }))}
          onChange={(cards) => set({ cards })}
        />
      </Group>

      <Group title="Catálogo">
        <Choice
          label="Distribución"
          value={settings.catalog.layout}
          columns={2}
          options={CATALOG_LAYOUTS.map((k) => ({
            value: k,
            name: CATALOG_LAYOUT_LABELS[k],
            hint: k === "grid" ? "Fotos grandes en columnas" : "Filas, ideal para menús",
          }))}
          onChange={(layout) => set({ catalog: { ...settings.catalog, layout } })}
        />
        <Choice
          label="Densidad"
          value={settings.catalog.density}
          columns={2}
          options={CATALOG_DENSITIES.map((k) => ({ value: k, name: DENSITY_LABELS[k] }))}
          onChange={(density) => set({ catalog: { ...settings.catalog, density } })}
        />
      </Group>

      <Group title="Secciones" hint="Mostrá u ocultá lo opcional. El nombre de tu tienda siempre se ve.">
        <ul className="space-y-1.5">
          {OPTIONAL_SECTIONS.map((k) => (
            <li key={k} className="flex items-center justify-between gap-3 text-sm text-[color:var(--panel-text)]">
              <span>{SECTION_LABELS[k]}</span>
              <Switch
                checked={settings.sections[k]}
                label={`Mostrar ${SECTION_LABELS[k].toLowerCase()}`}
                onCheckedChange={() => set({ sections: { ...settings.sections, [k]: !settings.sections[k] } })}
              />
            </li>
          ))}
          {LOCKED_SECTIONS.map((k) => (
            <li key={k} className="flex items-center justify-between gap-3 text-sm text-[color:var(--panel-text-muted)]">
              <span>{SECTION_LABELS[k]}</span>
              <span className="inline-flex items-center gap-1 text-xs">
                <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Siempre visible
              </span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-[color:var(--panel-text-muted)]">
          Horarios y condiciones de retiro y delivery siempre se muestran: quien compra los necesita.
        </p>
      </Group>
    </>
  );
}

export function IdentityText({
  publicName,
  description,
  fallbackName,
  errors,
  onChange,
}: {
  publicName: string | null;
  description: string | null;
  fallbackName: string;
  errors: { publicName?: string; description?: string };
  onChange: (patch: { publicName?: string | null; description?: string | null }) => void;
}) {
  return (
    <>
      <FormField label="Título" htmlFor="d-title" hint="El nombre que ven tus clientes." error={errors.publicName}>
        <Input id="d-title" value={publicName ?? ""} placeholder={fallbackName} maxLength={80} onChange={(e) => onChange({ publicName: e.target.value })} />
      </FormField>
      <FormField
        label="Descripción"
        htmlFor="d-desc"
        hint={`${(description ?? "").length}/400`}
        error={errors.description}
      >
        <Textarea id="d-desc" value={description ?? ""} maxLength={400} rows={3} onChange={(e) => onChange({ description: e.target.value })} />
      </FormField>
    </>
  );
}
