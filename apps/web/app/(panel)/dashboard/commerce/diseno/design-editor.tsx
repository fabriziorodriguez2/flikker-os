"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink, ImagePlus, Monitor, Plus, Smartphone, X } from "lucide-react";
import Button from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { DRAFT_MESSAGE, READY_MESSAGE } from "@/src/storefront/design-draft";
import ConfirmDialog, { type ConfirmRequest } from "../_catalogo/confirm-dialog";
import { commerceRequest } from "../_catalogo/catalog-api";
import { SELECT_CLASS } from "../_catalogo/select-class";
import { COVER_MAX, readImage } from "../configurar/identity-rules";
import { Choice, ColorField, Group, IdentityText, SettingsControls } from "./design-controls";
import {
  designChanged,
  draftFrom,
  draftProblems,
  featuredChanged,
  isDirty,
  moveId,
  previewDraft,
  resetToDefaults,
  savePayload,
  type DesignResponse,
  type EditorDraft,
} from "./design-state";

interface Candidate {
  id: string;
  name: string;
  thumbnailUrl: string | null;
}

type Device = "desktop" | "mobile";

/**
 * Commerce → Diseño (C2.5). Los cambios viven en esta pestaña y se ven al
 * instante en la vista previa; recién "Guardar" escribe (una vez). Guardar
 * nunca publica la tienda.
 */
export default function DesignEditor() {
  const toast = useToast();
  const [saved, setSaved] = useState<DesignResponse | null>(null);
  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [device, setDevice] = useState<Device>("desktop");
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [pick, setPick] = useState("");
  const [imageError, setImageError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await commerceRequest<DesignResponse>("/design");
      setSaved(data);
      setDraft(draftFrom(data));
      setLoadError(null);
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : "No pudimos cargar el diseño.");
    }
  }, []);

  useEffect(() => {
    void load();
    void commerceRequest<{ items: Candidate[] }>("/catalog/products?status=ACTIVE&pageSize=100")
      .then((r) => setCandidates(r.items))
      .catch(() => setCandidates([]));
  }, [load]);

  const savedDraft = useMemo(() => (saved ? draftFrom(saved) : null), [saved]);
  const dirty = Boolean(savedDraft && draft && isDirty(savedDraft, draft));
  const problems = draft ? draftProblems(draft) : {};
  const blocked = Object.keys(problems).length > 0;

  // Aviso al cerrar o recargar con cambios sin guardar.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  // Vista previa en vivo: se le manda el borrador (nunca se guarda por esto).
  const postDraft = useCallback(() => {
    const target = frame.current?.contentWindow;
    if (!target || !draft || !saved) return;
    target.postMessage({ type: DRAFT_MESSAGE, draft: previewDraft(draft, saved) }, window.location.origin);
  }, [draft, saved]);

  useEffect(() => {
    const timer = window.setTimeout(postDraft, 120);
    return () => window.clearTimeout(timer);
  }, [postDraft]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      if ((event.data as { type?: string } | null)?.type === READY_MESSAGE) postDraft();
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [postDraft]);

  if (loadError) {
    return (
      <div className="rounded-[16px] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-6 text-sm">
        <p className="font-semibold text-[color:var(--panel-text)]">{loadError}</p>
        <Button className="mt-3" onClick={() => void load()}>
          Reintentar
        </Button>
      </div>
    );
  }
  if (!saved || !draft || !savedDraft) {
    return <p className="text-sm text-[color:var(--panel-text-muted)]">Cargando diseño…</p>;
  }

  const update = (patch: Partial<EditorDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const updateIdentity = (patch: Partial<EditorDraft["identity"]>) =>
    setDraft((d) => (d ? { ...d, identity: { ...d.identity, ...patch } } : d));
  const theme = saved.availableThemes.find((t) => t.key === draft.themeKey) ?? saved.availableThemes[0];
  const names = new Map<string, Candidate | DesignResponse["featured"][number]>([
    ...candidates.map((c) => [c.id, c] as const),
    ...saved.featured.map((f) => [f.id, f] as const),
  ]);
  const hidden = new Map(saved.featured.map((f) => [f.id, f.hiddenReason]));
  const addable = candidates.filter((c) => !draft.featuredIds.includes(c.id));

  async function save() {
    if (!saved || !draft || !savedDraft) return;
    setSaving(true);
    try {
      let next = saved;
      if (designChanged(savedDraft, draft)) {
        next = await commerceRequest<DesignResponse>("/design", { method: "PUT", body: savePayload(saved.version, savedDraft, draft) });
      }
      if (featuredChanged(savedDraft, draft)) {
        const featured = await commerceRequest<DesignResponse["featured"]>("/design/featured", {
          method: "PUT",
          body: { productIds: draft.featuredIds },
        });
        next = { ...next, featured };
      }
      setSaved(next);
      setDraft(draftFrom(next));
      toast.success("Diseño guardado. Tu tienda sigue sin publicar.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo guardar.");
    } finally {
      setSaving(false);
    }
  }

  async function pickCover(file: File | undefined) {
    if (!file) return;
    setImageError(null);
    try {
      updateIdentity({ coverImageUrl: await readImage(file, COVER_MAX) });
    } catch (caught) {
      setImageError(caught instanceof Error ? caught.message : "No pudimos usar esa imagen.");
    }
  }

  const controls = (
    <div className="space-y-5">
      {saved.themeFallback ? (
        <p className="rounded-[10px] bg-[color:var(--panel-warning-soft,#fff7e6)] px-3 py-2 text-xs text-[color:var(--panel-warning-text)]">
          Tu tema a medida ya no está habilitado: la tienda usa el estándar. Tus opciones se conservan.
        </p>
      ) : null}
      {saved.availableThemes.length > 1 ? (
        <Group title="Tema" hint="Temas a medida hechos por Flikker para tu negocio.">
          <Choice
            label="Tema"
            value={draft.themeKey}
            columns={2}
            options={saved.availableThemes.map((t) => ({ value: t.key, name: t.name, hint: t.custom ? "A medida" : "Predeterminado" }))}
            onChange={(themeKey) => update({ themeKey })}
          />
        </Group>
      ) : null}

      <Group title="Colores" hint="Usamos tus colores en botones y detalles. Si un color no se lee bien, te avisamos.">
        <ColorField
          id="d-primary"
          label="Color principal"
          value={draft.identity.primaryColor}
          placeholder="#2e5e4e"
          error={problems.primaryColor}
          onChange={(primaryColor) => updateIdentity({ primaryColor })}
        />
        <ColorField
          id="d-secondary"
          label="Color secundario"
          value={draft.identity.secondaryColor}
          placeholder="#c9a27e"
          error={problems.secondaryColor}
          onChange={(secondaryColor) => updateIdentity({ secondaryColor })}
        />
      </Group>

      <Group title="Portada" hint="Imagen, título y descripción. Son los mismos de la configuración de tu tienda.">
        <div className="flex items-center gap-3">
          <div className="h-16 w-28 shrink-0 overflow-hidden rounded-[10px] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface-subtle)]">
            {draft.identity.coverImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- imagen del propio dueño (data URI)
              <img src={draft.identity.coverImageUrl} alt="Portada actual" className="h-full w-full object-cover" />
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] px-3 text-sm font-semibold text-[color:var(--panel-text)] has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-[color:var(--panel-focus-ring)]">
              <ImagePlus className="h-4 w-4" aria-hidden="true" />
              {draft.identity.coverImageUrl ? "Cambiar imagen" : "Subir imagen"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => {
                  void pickCover(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
            {draft.identity.coverImageUrl ? (
              <Button size="sm" variant="ghost" onClick={() => updateIdentity({ coverImageUrl: null })}>
                Quitar
              </Button>
            ) : null}
          </div>
        </div>
        {imageError ? <p className="text-xs text-[color:var(--panel-danger-text,#b42318)]">{imageError}</p> : null}
        <IdentityText
          publicName={draft.identity.publicName}
          description={draft.identity.description}
          fallbackName={saved.identity.fallbackName}
          errors={problems}
          onChange={updateIdentity}
        />
      </Group>

      <SettingsControls settings={draft.settings} onChange={(settings) => update({ settings })} />

      <Group
        title={`Productos destacados (${draft.featuredIds.length}/${saved.limits.maxFeatured})`}
        hint="Aparecen arriba del catálogo, en este orden. Sin destacados, la sección no se muestra."
      >
        {draft.featuredIds.length ? (
          <ol className="space-y-1.5">
            {draft.featuredIds.map((id, i) => {
              const item = names.get(id);
              const reason = hidden.get(id);
              return (
                <li key={id} className="flex items-center gap-2 rounded-[10px] border border-[color:var(--panel-border)] px-2 py-1.5">
                  <span className="w-5 shrink-0 text-center text-xs tabular-nums text-[color:var(--panel-text-muted)]">{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-[color:var(--panel-text)]">{item?.name ?? "Producto"}</span>
                    {reason ? <span className="block text-xs text-[color:var(--panel-warning-text)]">{reason}</span> : null}
                  </span>
                  <Button size="sm" variant="ghost" aria-label={`Subir ${item?.name ?? ""}`} disabled={i === 0} onClick={() => update({ featuredIds: moveId(draft.featuredIds, i, i - 1) })}>
                    <ChevronUp className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Bajar ${item?.name ?? ""}`}
                    disabled={i === draft.featuredIds.length - 1}
                    onClick={() => update({ featuredIds: moveId(draft.featuredIds, i, i + 1) })}
                  >
                    <ChevronDown className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Quitar ${item?.name ?? ""} de destacados`} onClick={() => update({ featuredIds: draft.featuredIds.filter((x) => x !== id) })}>
                    <X className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="text-xs text-[color:var(--panel-text-muted)]">Todavía no destacaste productos.</p>
        )}
        {draft.featuredIds.length < saved.limits.maxFeatured && addable.length ? (
          <div className="flex gap-2">
            <select aria-label="Producto para destacar" value={pick} onChange={(e) => setPick(e.target.value)} className={SELECT_CLASS}>
              <option value="">Elegí un producto a la venta…</option>
              {addable.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <Button
              className="h-10"
              disabled={!pick}
              onClick={() => {
                update({ featuredIds: [...draft.featuredIds, pick] });
                setPick("");
              }}
            >
              <Plus className="mr-1 h-4 w-4" aria-hidden="true" /> Agregar
            </Button>
          </div>
        ) : null}
      </Group>
    </div>
  );

  const preview = (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div role="group" aria-label="Tamaño de pantalla" className="inline-flex rounded-[10px] border border-[color:var(--panel-border)] p-0.5">
          {(
            [
              { key: "desktop", label: "Escritorio", icon: Monitor },
              { key: "mobile", label: "Celular", icon: Smartphone },
            ] as const
          ).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={device === key}
              onClick={() => setDevice(key)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
                device === key ? "bg-[color:var(--panel-accent)] text-white" : "text-[color:var(--panel-text-muted)] hover:text-[color:var(--panel-text)]"
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        <a
          href="/vista-previa-tienda"
          target="_blank"
          rel="noopener"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[color:var(--panel-text-muted)] hover:text-[color:var(--panel-text)]"
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" /> Lo guardado
        </a>
      </div>
      <div className="flex justify-center rounded-[18px] bg-[color:var(--panel-surface-muted,#eef0f6)] p-2 sm:p-3">
        <div
          className={`w-full overflow-hidden bg-white ${
            device === "mobile"
              ? "max-w-[390px] rounded-[34px] border-[10px] border-[#1a1714] shadow-xl"
              : "rounded-[12px] border border-[color:var(--panel-border)] shadow-sm"
          }`}
        >
          <iframe
            ref={frame}
            src="/vista-previa-tienda"
            title="Vista previa del diseño (con cambios sin guardar)"
            onLoad={postDraft}
            className={`block w-full ${device === "mobile" ? "h-[720px]" : "h-[calc(100vh-240px)] min-h-[560px]"}`}
          />
        </div>
      </div>
    </div>
  );

  return (
    <div>
      {/* Arriba y fija: abajo a la derecha está el asistente flotante del panel. */}
      <div
        role="region"
        aria-label="Guardar diseño"
        className="sticky top-2 z-30 mb-4 rounded-[14px] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)]/95 px-3 py-2 shadow-sm backdrop-blur sm:px-4 sm:py-3"
      >
        <div className="flex items-center justify-between gap-2">
          <p aria-live="polite" className="min-w-0 text-xs sm:text-sm">
            {blocked ? (
              <span className="font-semibold text-[color:var(--panel-danger-text,#b42318)]">Revisá los colores<span className="hidden sm:inline"> marcados para poder guardar</span>.</span>
            ) : dirty ? (
              <span className="font-semibold text-[color:var(--panel-warning-text)]">Sin guardar<span className="hidden sm:inline"> (cambios en edición)</span></span>
            ) : (
              <span className="text-[color:var(--panel-text-muted)]">Todo guardado<span className="hidden sm:inline"> · Tu tienda sigue sin publicar</span></span>
            )}
          </p>
          <div className="flex shrink-0 gap-1.5 sm:gap-2">
            <Button
              size="sm"
              variant="ghost"
              aria-label="Restaurar diseño predeterminado"
              onClick={() =>
                setConfirm({
                  title: "¿Restaurar el diseño predeterminado?",
                  description: "Vuelven las opciones de fondo, tipografía, portada, tarjetas, catálogo y secciones del tema. Tus colores, textos, portada y destacados no cambian. No se guarda hasta que toques Guardar.",
                  confirmLabel: "Restaurar",
                  onConfirm: () => {
                    if (theme) setDraft((d) => (d ? resetToDefaults(d, theme.defaults) : d));
                    setConfirm(null);
                  },
                })
              }
            >
              Restaurar<span className="hidden sm:inline">&nbsp;predeterminado</span>
            </Button>
            <Button size="sm" disabled={!dirty || saving} onClick={() => setDraft(savedDraft)}>
              Descartar<span className="hidden sm:inline">&nbsp;cambios</span>
            </Button>
            <Button size="sm" variant="primary" disabled={!dirty || saving || blocked} onClick={() => void save()}>
              {saving ? "Guardando…" : "Guardar"}
            </Button>
          </div>
        </div>
      </div>

      <div className="mb-4 flex rounded-[10px] border border-[color:var(--panel-border)] p-0.5 lg:hidden" role="tablist" aria-label="Diseño">
        {(["edit", "preview"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`h-9 flex-1 rounded-[8px] text-sm font-semibold ${tab === t ? "bg-[color:var(--panel-accent)] text-white" : "text-[color:var(--panel-text-muted)]"}`}
          >
            {t === "edit" ? "Editar" : "Vista previa"}
          </button>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-[380px_minmax(0,1fr)]">
        <div className={`min-w-0 rounded-[16px] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-4 lg:block ${tab === "edit" ? "" : "hidden"}`}>
          {theme ? <p className="mb-4 text-xs text-[color:var(--panel-text-muted)]">Tema: {theme.name}</p> : null}
          {controls}
        </div>
        <div className={`min-w-0 lg:sticky lg:top-4 lg:block lg:self-start ${tab === "preview" ? "" : "hidden"}`}>{preview}</div>
      </div>

      <ConfirmDialog
        request={confirm}
        busy={false}
        onConfirm={() => void confirm?.onConfirm()}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
