"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  FolderOpen,
  GripVertical,
  ImagePlus,
  LoaderCircle,
  Pencil,
  Plus,
} from "lucide-react";
import Badge from "@/components/ui/badge";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import EmptyState from "@/components/ui/empty-state";
import FormField from "@/components/ui/form-field";
import { Input, Textarea } from "@/components/ui/input";
import Switch from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { CATALOG, commerceRequest, uploadPhoto } from "../_catalogo/catalog-api";
import { ACCEPTED_IMAGE_TYPES, moveItem, photoProblem, type CatalogCategory } from "../_catalogo/catalog-format";
import ConfirmDialog, { type ConfirmRequest } from "../_catalogo/confirm-dialog";

interface Form {
  id: string | null;
  version: number;
  name: string;
  description: string;
  visible: boolean;
}

const EMPTY: Form = { id: null, version: 0, name: "", description: "", visible: true };

export default function CategoriesClient() {
  const toast = useToast();
  const [items, setItems] = useState<CatalogCategory[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [confirming, setConfirming] = useState(false);
  const imageFor = useRef<CatalogCategory | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setItems(
        await commerceRequest<CatalogCategory[]>(
          `${CATALOG}/categories${showArchived ? "?includeArchived=true" : ""}`,
        ),
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos cargar las categorías.");
    }
  }, [showArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  const live = (items ?? []).filter((c) => !c.archived);
  const archived = (items ?? []).filter((c) => c.archived);

  async function submit() {
    if (!form) return;
    const name = form.name.trim();
    if (!name) {
      setFormError("Poné un nombre.");
      return;
    }
    setSaving(true);
    try {
      const body = { name, description: form.description.trim() || null, visible: form.visible };
      if (form.id) {
        await commerceRequest(`${CATALOG}/categories/${form.id}`, {
          method: "PATCH",
          body: { version: form.version, ...body },
        });
        toast.success("Categoría guardada.");
      } else {
        await commerceRequest(`${CATALOG}/categories`, { method: "POST", body });
        toast.success("Categoría creada.");
      }
      setForm(null);
      await load();
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "No se pudo guardar.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleVisible(c: CatalogCategory) {
    setBusyId(c.id);
    try {
      await commerceRequest(`${CATALOG}/categories/${c.id}`, {
        method: "PATCH",
        body: { version: c.version, visible: !c.visible },
      });
      toast.success(c.visible ? "Categoría oculta: sus productos no se muestran." : "Categoría visible.");
      await load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo guardar.");
    } finally {
      setBusyId(null);
    }
  }

  async function reorder(next: CatalogCategory[]) {
    const previous = items;
    setItems([...next, ...archived]);
    try {
      await commerceRequest(`${CATALOG}/categories/reorder`, {
        method: "POST",
        body: { ids: next.map((c) => c.id) },
      });
    } catch (caught) {
      setItems(previous);
      toast.error(caught instanceof Error ? caught.message : "No se pudo guardar el orden.");
    }
  }

  async function restore(c: CatalogCategory) {
    setBusyId(c.id);
    try {
      await commerceRequest(`${CATALOG}/categories/${c.id}/restore`, { method: "POST" });
      toast.success("Categoría restaurada.");
      await load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo restaurar.");
    } finally {
      setBusyId(null);
    }
  }

  async function setImage(file: File) {
    const c = imageFor.current;
    if (!c) return;
    const problem = photoProblem(file, 10 * 1024 * 1024);
    if (problem) {
      toast.error(problem);
      return;
    }
    setBusyId(c.id);
    try {
      const media = await uploadPhoto(file);
      // Una sola imagen por categoría: la nueva reemplaza a la anterior.
      if (c.imageMediaId) {
        await commerceRequest(`/media/${c.imageMediaId}/replace`, { method: "POST", body: { newMediaId: media.id } });
      } else {
        await commerceRequest(`/media/${media.id}/attach`, {
          method: "POST",
          body: { ownerType: "CATEGORY", ownerId: c.id },
        });
      }
      toast.success("Imagen guardada.");
      await load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo subir la imagen.");
    } finally {
      setBusyId(null);
    }
  }

  async function runConfirm() {
    if (!confirm) return;
    setConfirming(true);
    try {
      await confirm.onConfirm();
      setConfirm(null);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo completar.");
    } finally {
      setConfirming(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-[color:var(--panel-text)]">Categorías</h1>
          <p className="mt-1 text-sm text-[color:var(--panel-text-muted)]">
            Agrupan tus productos en la tienda. Son opcionales; el orden de acá es el de la tienda.
          </p>
        </div>
        <Button
          variant="primary"
          onClick={() => {
            setForm(EMPTY);
            setFormError(null);
          }}
        >
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Nueva categoría
        </Button>
      </div>

      {form ? (
        <Card>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">
              {form.id ? "Editar categoría" : "Nueva categoría"}
            </h2>
            <FormField label="Nombre" htmlFor="c-name" required error={formError ?? undefined}>
              <Input
                id="c-name"
                autoFocus
                maxLength={60}
                value={form.name}
                onChange={(e) => {
                  setForm({ ...form, name: e.target.value });
                  setFormError(null);
                }}
                placeholder="Ej. Hamburguesas"
              />
            </FormField>
            <FormField label="Descripción (opcional)" htmlFor="c-desc">
              <Textarea
                id="c-desc"
                maxLength={500}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="min-h-16"
              />
            </FormField>
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-[color:var(--panel-text)]">Visible en la tienda</p>
                <p className="text-xs text-[color:var(--panel-text-muted)]">
                  Si la ocultás, sus productos tampoco se muestran.
                </p>
              </div>
              <Switch
                checked={form.visible}
                label="Visible en la tienda"
                onCheckedChange={() => setForm({ ...form, visible: !form.visible })}
              />
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" onClick={() => setForm(null)} disabled={saving}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" loading={saving}>
                {form.id ? "Guardar" : "Crear categoría"}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {error ? (
        <Card className="text-center">
          <p className="text-sm font-semibold text-[color:var(--panel-text)]">{error}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
          >
            Reintentar
          </button>
        </Card>
      ) : !items ? (
        <div className="flex justify-center py-16">
          <LoaderCircle className="h-6 w-6 animate-spin text-[color:var(--panel-accent)]" aria-label="Cargando categorías" />
        </div>
      ) : live.length === 0 && !form ? (
        <EmptyState
          icon={FolderOpen}
          title="Sin categorías todavía"
          description='Por ejemplo "Hamburguesas", "Bebidas" o "Postres". Ayudan a encontrar rápido lo que buscan.'
          ctaLabel="Crear la primera"
          onCta={() => setForm(EMPTY)}
        />
      ) : live.length > 0 ? (
        <ul className="divide-y divide-[color:var(--panel-border)] overflow-hidden rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)]">
          {live.map((c, index) => (
            <li
              key={c.id}
              draggable
              onDragStart={() => setDragId(c.id)}
              onDragEnd={() => setDragId(null)}
              onDragOver={(e) => {
                if (dragId) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (!dragId) return;
                const from = live.findIndex((x) => x.id === dragId);
                setDragId(null);
                const next = moveItem(live, from, index);
                if (next !== live) void reorder(next);
              }}
              className={`flex flex-wrap items-center gap-3 px-3 py-3 sm:flex-nowrap sm:px-4 ${dragId === c.id ? "opacity-40" : ""}`}
            >
              <GripVertical className="hidden h-4 w-4 shrink-0 cursor-grab text-[color:var(--panel-text-muted)] sm:block" aria-hidden="true" />
              <button
                type="button"
                onClick={() => {
                  imageFor.current = c;
                  fileInput.current?.click();
                }}
                aria-label={c.imageUrl ? `Cambiar imagen de ${c.name}` : `Agregar imagen a ${c.name}`}
                className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-[color:var(--panel-surface-muted)] text-[color:var(--panel-text-muted)] hover:text-[color:var(--panel-accent)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
              >
                {busyId === c.id ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : c.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- URL firmada de vida corta
                  <img src={c.imageUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 truncate text-sm font-semibold text-[color:var(--panel-text)]">
                  {c.name}
                  {!c.visible ? <Badge tone="warning">Oculta</Badge> : null}
                </p>
                <p className="text-xs text-[color:var(--panel-text-muted)]">
                  {c.productCount ?? 0} {c.productCount === 1 ? "producto" : "productos"}
                </p>
              </div>
              <div className="flex w-full items-center justify-end gap-0.5 sm:w-auto">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Subir ${c.name}`}
                  disabled={index === 0}
                  onClick={() => void reorder(moveItem(live, index, index - 1))}
                >
                  <ChevronUp className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Bajar ${c.name}`}
                  disabled={index === live.length - 1}
                  onClick={() => void reorder(moveItem(live, index, index + 1))}
                >
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={c.visible ? `Ocultar ${c.name}` : `Mostrar ${c.name}`}
                  title={c.visible ? "Ocultar" : "Mostrar"}
                  disabled={busyId === c.id}
                  onClick={() => void toggleVisible(c)}
                >
                  {c.visible ? <Eye className="h-4 w-4" aria-hidden="true" /> : <EyeOff className="h-4 w-4" aria-hidden="true" />}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Editar ${c.name}`}
                  onClick={() => {
                    setForm({ id: c.id, version: c.version, name: c.name, description: c.description ?? "", visible: c.visible });
                    setFormError(null);
                  }}
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Archivar ${c.name}`}
                  onClick={() =>
                    setConfirm({
                      title: `¿Archivar "${c.name}"?`,
                      description:
                        (c.productCount ?? 0) > 0
                          ? `Sus ${c.productCount} productos siguen existiendo pero no se muestran en la tienda mientras la categoría esté archivada. Podés restaurarla cuando quieras.`
                          : "Deja de mostrarse. Podés restaurarla cuando quieras.",
                      confirmLabel: "Archivar",
                      onConfirm: async () => {
                        await commerceRequest(`${CATALOG}/categories/${c.id}/archive`, { method: "POST" });
                        toast.success("Categoría archivada.");
                        await load();
                      },
                    })
                  }
                >
                  <Archive className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {items ? (
        <div>
          <button
            type="button"
            onClick={() => setShowArchived((s) => !s)}
            className="text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
          >
            {showArchived ? "Ocultar archivadas" : "Ver archivadas"}
          </button>
          {showArchived ? (
            archived.length === 0 ? (
              <p className="mt-2 text-sm text-[color:var(--panel-text-muted)]">No hay categorías archivadas.</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {archived.map((c) => (
                  <li
                    key={c.id}
                    className="flex items-center justify-between gap-3 rounded-[var(--panel-radius-control)] border border-dashed border-[color:var(--panel-border)] px-3 py-2"
                  >
                    <span className="truncate text-sm text-[color:var(--panel-text-secondary)]">{c.name}</span>
                    <Button size="sm" loading={busyId === c.id} onClick={() => void restore(c)}>
                      <ArchiveRestore className="mr-1.5 h-4 w-4" aria-hidden="true" /> Restaurar
                    </Button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </div>
      ) : null}

      <input
        ref={fileInput}
        type="file"
        accept={ACCEPTED_IMAGE_TYPES.join(",")}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void setImage(file);
          e.target.value = "";
        }}
      />

      <ConfirmDialog
        request={confirm}
        busy={confirming}
        onConfirm={() => void runConfirm()}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
