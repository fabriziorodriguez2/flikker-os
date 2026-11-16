"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArchiveRestore, ArrowLeft, Copy, ImageOff, LoaderCircle, Trash2 } from "lucide-react";
import Badge from "@/components/ui/badge";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import FormField from "@/components/ui/form-field";
import { Input, Textarea } from "@/components/ui/input";
import Switch from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { attachPhoto, CATALOG, commerceRequest, maxUploadBytes } from "../_catalogo/catalog-api";
import {
  availabilityBadge,
  draftToPayload,
  EMPTY_DRAFT,
  formatMoney,
  normalizePrice,
  productToDraft,
  validateDraft,
  type CatalogCategory,
  type CatalogProduct,
  type DraftErrors,
  type ProductDetail,
  type ProductDraft,
} from "../_catalogo/catalog-format";
import ConfirmDialog, { type ConfirmRequest } from "../_catalogo/confirm-dialog";
import { useUnsavedChangesGuard } from "../_catalogo/unsaved-changes";
import { SELECT_CLASS } from "../_catalogo/select-class";
import PhotoManager from "./photo-manager";
import ProductGroups from "./product-groups";
import VariantsEditor from "./variants-editor";
import SelectionPreview from "../_catalogo/selection-preview";

/** Alta y edición de un producto. `id === null` → producto nuevo. */
export default function ProductEditor({ id }: { id: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [draft, setDraft] = useState<ProductDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState<null | "draft" | "active" | "save">(null);
  const [busy, setBusy] = useState(false);
  const [maxBytes, setMaxBytes] = useState(10 * 1024 * 1024);
  const [pendingPhotos, setPendingPhotos] = useState<string[]>([]);
  const [primaryPreview, setPrimaryPreview] = useState<string | null>(null);
  const onPhotos = useCallback((ids: string[], preview: string | null) => {
    setPendingPhotos(ids);
    setPrimaryPreview(preview);
  }, []);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [confirming, setConfirming] = useState(false);

  const productRef = useRef<ProductDetail | null>(null);
  useEffect(() => {
    productRef.current = product;
  }, [product]);

  const refresh = useCallback(async () => {
    if (!id) return;
    const detail = await commerceRequest<ProductDetail>(`${CATALOG}/products/${id}`);
    const current = productRef.current;
    // Lo que el dueño está escribiendo (sin guardar) no se pisa.
    setDraft((d) =>
      current && JSON.stringify(productToDraft(current)) === JSON.stringify(d) ? productToDraft(detail) : d,
    );
    setProduct(detail);
  }, [id]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [cats, bytes, detail] = await Promise.all([
        commerceRequest<CatalogCategory[]>(`${CATALOG}/categories`),
        maxUploadBytes(),
        id ? commerceRequest<ProductDetail>(`${CATALOG}/products/${id}`) : Promise.resolve(null),
      ]);
      setCategories(cats);
      setMaxBytes(bytes);
      if (detail) {
        setProduct(detail);
        setDraft(productToDraft(detail));
      }
      setLoaded(true);
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : "No pudimos cargar el producto.");
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof ProductDraft>(key: K, value: ProductDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const dirty = useMemo(() => {
    if (!product) return true;
    return JSON.stringify(productToDraft(product)) !== JSON.stringify(draft);
  }, [product, draft]);

  // Producto nuevo: hay algo que perder si se escribió algo o se subieron fotos.
  const unsaved = product ? dirty : JSON.stringify(draft) !== JSON.stringify(EMPTY_DRAFT) || pendingPhotos.length > 0;
  const leaveGuard = useUnsavedChangesGuard(unsaved && !saving, "cambios en este producto");

  async function create(status: "DRAFT" | "ACTIVE") {
    const found = validateDraft(draft);
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(status === "ACTIVE" ? "active" : "draft");
    try {
      const created = await commerceRequest<CatalogProduct>(`${CATALOG}/products`, {
        method: "POST",
        body: { ...draftToPayload(draft), status },
      });
      // Las fotos ya subidas se asocian en el orden elegido.
      let failed = 0;
      for (const mediaId of pendingPhotos) {
        try {
          await attachPhoto(mediaId, created.id);
        } catch {
          failed++;
        }
      }
      if (failed) toast.warning(`Producto guardado, pero ${failed} foto(s) no se pudieron agregar.`);
      else toast.success(status === "ACTIVE" ? "Producto guardado y a la venta." : "Guardado como borrador.");
      router.replace(`/dashboard/commerce/productos/${created.id}`);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo guardar.");
      setSaving(null);
    }
  }

  async function save() {
    if (!product) return;
    const found = validateDraft(product.hasVariants ? { ...draft, trackStock: false } : draft);
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving("save");
    try {
      const updated = await commerceRequest<ProductDetail>(`${CATALOG}/products/${product.id}`, {
        method: "PATCH",
        body: (() => {
          const payload: Record<string, unknown> = { version: product.version, ...draftToPayload(draft) };
          if (product.hasVariants) {
            delete payload.trackStock;
            delete payload.stockQuantity;
          }
          return payload;
        })(),
      });
      setProduct(updated);
      setDraft(productToDraft(updated));
      toast.success("Cambios guardados.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo guardar.");
    } finally {
      setSaving(null);
    }
  }

  async function quick(path: string, body: unknown, message: string) {
    if (!product) return;
    setBusy(true);
    try {
      const updated = await commerceRequest<CatalogProduct>(`${CATALOG}/products/${product.id}/${path}`, {
        method: "POST",
        body,
      });
      setProduct((p) => (p ? { ...p, ...updated } : p));
      toast.success(message);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  async function duplicate() {
    if (!product) return;
    setBusy(true);
    try {
      const res = await commerceRequest<{ product: CatalogProduct; photosCopied: number; photosFailed: boolean }>(
        `${CATALOG}/products/${product.id}/duplicate`,
        { method: "POST" },
      );
      if (res.photosFailed) toast.warning(`Duplicado como borrador, pero se copiaron solo ${res.photosCopied} fotos.`);
      else toast.success("Duplicado como borrador. Ya estás editando la copia.");
      router.push(`/dashboard/commerce/productos/${res.product.id}`);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo duplicar.");
      setBusy(false);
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

  if (loadError) {
    return (
      <Card className="text-center">
        <p className="text-sm font-semibold text-[color:var(--panel-text)]">{loadError}</p>
        <Link
          href="/dashboard/commerce/productos"
          className="mt-3 inline-block text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
        >
          Volver a productos
        </Link>
      </Card>
    );
  }
  if (!loaded) {
    return (
      <div className="flex justify-center py-16">
        <LoaderCircle className="h-6 w-6 animate-spin text-[color:var(--panel-accent)]" aria-label="Cargando" />
      </div>
    );
  }

  const archived = product?.archived ?? false;
  const badge = product ? availabilityBadge(product.availability) : null;
  const liveCategories = categories.filter((c) => !c.archived);

  return (
    <div className="space-y-5 pb-24 lg:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/dashboard/commerce/productos"
            aria-label="Volver a productos"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] text-[color:var(--panel-text)] hover:border-[color:var(--panel-border-strong)]"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <h1 className="truncate text-xl font-semibold text-[color:var(--panel-text)]">
            {product ? product.name : "Nuevo producto"}
          </h1>
          {badge ? <Badge tone={badge.tone}>{badge.label}</Badge> : null}
        </div>
        {product ? (
          <div className="flex flex-wrap gap-2">
            {archived ? (
              <Button
                size="sm"
                loading={busy}
                onClick={() => void quick("restore", undefined, "Restaurado. Quedó pausado: activalo cuando quieras.")}
              >
                <ArchiveRestore className="mr-1.5 h-4 w-4" aria-hidden="true" /> Restaurar
              </Button>
            ) : (
              <>
                <Button size="sm" disabled={busy} onClick={() => void duplicate()}>
                  <Copy className="mr-1.5 h-4 w-4" aria-hidden="true" /> Duplicar
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({
                      title: "¿Archivar este producto?",
                      description:
                        "Deja de mostrarse y no se puede vender. No se borra nada: lo encontrás en Archivados y podés restaurarlo.",
                      confirmLabel: "Archivar",
                      onConfirm: async () => {
                        await commerceRequest(`${CATALOG}/products/${product.id}/archive`, { method: "POST" });
                        toast.success("Producto archivado.");
                        router.push("/dashboard/commerce/productos");
                      },
                    })
                  }
                >
                  <Archive className="mr-1.5 h-4 w-4" aria-hidden="true" /> Archivar
                </Button>
              </>
            )}
            {product.canDelete ? (
              <Button
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() =>
                  setConfirm({
                    title: "¿Borrar este borrador?",
                    description: "Nunca estuvo a la venta, así que se puede borrar del todo junto con sus fotos. No se puede deshacer.",
                    confirmLabel: "Borrar",
                    tone: "danger",
                    onConfirm: async () => {
                      await commerceRequest(`${CATALOG}/products/${product.id}`, { method: "DELETE" });
                      toast.success("Borrador borrado.");
                      router.push("/dashboard/commerce/productos");
                    },
                  })
                }
              >
                <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" /> Borrar
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {archived ? (
        <Card variant="muted">
          <p className="text-sm text-[color:var(--panel-text-secondary)]">
            Este producto está archivado: no se muestra ni se vende. Restauralo para editarlo.
          </p>
        </Card>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-5">
          <Card>
            <fieldset disabled={archived} className="grid gap-4">
              <FormField label="Nombre" htmlFor="p-name" required error={errors.name}>
                <Input
                  id="p-name"
                  autoFocus={!product}
                  value={draft.name}
                  maxLength={120}
                  onChange={(e) => set("name", e.target.value)}
                  placeholder="Ej. Hamburguesa clásica"
                  aria-invalid={Boolean(errors.name)}
                />
              </FormField>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  label={
                    product?.hasVariants
                      ? `Precio sin variantes (${product.currency})`
                      : `Precio (${product?.currency ?? "moneda de la tienda"})`
                  }
                  htmlFor="p-price"
                  required
                  error={errors.price}
                  hint={product?.hasVariants ? "Mientras haya variantes rige el precio de cada una; este queda guardado." : undefined}
                >
                  <Input
                    id="p-price"
                    inputMode="decimal"
                    value={draft.price}
                    onChange={(e) => set("price", e.target.value)}
                    placeholder="350"
                    aria-invalid={Boolean(errors.price)}
                  />
                </FormField>
                <FormField
                  label="Precio anterior (opcional)"
                  htmlFor="p-compare"
                  hint="Se muestra tachado, para ofertas."
                  error={errors.compareAtPrice}
                >
                  <Input
                    id="p-compare"
                    inputMode="decimal"
                    value={draft.compareAtPrice}
                    onChange={(e) => set("compareAtPrice", e.target.value)}
                    aria-invalid={Boolean(errors.compareAtPrice)}
                  />
                </FormField>
              </div>
              <FormField
                label="Categoría"
                htmlFor="p-category"
                hint={liveCategories.length === 0 ? "Todavía no tenés categorías. Son opcionales." : undefined}
              >
                <div className="flex gap-2">
                  <select
                    id="p-category"
                    value={draft.categoryId}
                    onChange={(e) => set("categoryId", e.target.value)}
                    className={SELECT_CLASS}
                  >
                    <option value="">Sin categoría</option>
                    {liveCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.visible ? "" : " (oculta)"}
                      </option>
                    ))}
                  </select>
                  <Link
                    href="/dashboard/commerce/categorias"
                    className="inline-flex h-10 shrink-0 items-center px-2 text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
                  >
                    Gestionar
                  </Link>
                </div>
              </FormField>
              <FormField label="Descripción (opcional)" htmlFor="p-desc" error={errors.description}>
                <Textarea
                  id="p-desc"
                  value={draft.description}
                  maxLength={2000}
                  onChange={(e) => set("description", e.target.value)}
                  placeholder="Ingredientes, tamaño, para cuántos alcanza…"
                />
              </FormField>
            </fieldset>
          </Card>

          {!archived ? (
            <Card>
              <PhotoManager
                productId={product?.id ?? null}
                initial={product?.photos ?? []}
                maxPhotos={product?.maxPhotos ?? 8}
                maxBytes={maxBytes}
                onReadyChange={onPhotos}
                onError={(message) => toast.error(message)}
                onAskRemove={(run) =>
                  setConfirm({
                    title: "¿Borrar esta foto?",
                    description: "Se quita del producto.",
                    confirmLabel: "Borrar foto",
                    tone: "danger",
                    onConfirm: run,
                  })
                }
              />
            </Card>
          ) : null}

          {product && !archived ? (
            <>
              <Card>
                <div className="mb-3 flex items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Variantes</h2>
                  <span className="text-xs text-[color:var(--panel-text-muted)]">Opcional</span>
                </div>
                <VariantsEditor product={product} onChanged={refresh} onConfirm={setConfirm} />
              </Card>
              <Card>
                <div className="mb-3 flex items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Adicionales</h2>
                  <span className="text-xs text-[color:var(--panel-text-muted)]">Opcional</span>
                </div>
                <ProductGroups product={product} onChanged={refresh} />
              </Card>
            </>
          ) : !product ? (
            <Card variant="muted">
              <p className="text-sm text-[color:var(--panel-text-secondary)]">
                ¿Tamaños, sabores o extras? Guardá el producto y después vas a poder agregar variantes y adicionales.
              </p>
            </Card>
          ) : null}

          <Card>
            <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Disponibilidad</h2>
            {product && !archived ? (
              <div className="mt-3 grid gap-3">
                <Row
                  title="A la venta"
                  description={
                    product.status === "ACTIVE"
                      ? "Se va a mostrar en tu tienda."
                      : product.status === "DRAFT"
                        ? "Borrador: no se muestra hasta que lo actives."
                        : "Pausado: no se muestra."
                  }
                >
                  <Switch
                    checked={product.status === "ACTIVE"}
                    disabled={busy}
                    label="A la venta"
                    onCheckedChange={() =>
                      void quick(
                        "status",
                        { status: product.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" },
                        product.status === "ACTIVE" ? "Producto pausado." : "Producto a la venta.",
                      )
                    }
                  />
                </Row>
                {product.status === "ACTIVE" ? (
                  <Row
                    title="Agotado hoy"
                    description="Vuelve a estar disponible solo, a la medianoche."
                  >
                    <Switch
                      checked={product.soldOutToday}
                      disabled={busy}
                      label="Agotado hoy"
                      onCheckedChange={() =>
                        void quick(
                          "sold-out",
                          { soldOut: !product.soldOutToday },
                          product.soldOutToday ? "Disponible de nuevo." : "Agotado hasta mañana.",
                        )
                      }
                    />
                  </Row>
                ) : null}
              </div>
            ) : null}
            {product?.hasVariants ? (
              <p className="mt-3 text-sm text-[color:var(--panel-text-secondary)]">
                El stock y “agotada hoy” se controlan en cada variante.
              </p>
            ) : (
            <fieldset disabled={archived} className="mt-3 grid gap-3">
              <Row title="Controlar stock" description="Opcional. Con 0 unidades se muestra agotado.">
                <Switch
                  checked={draft.trackStock}
                  label="Controlar stock"
                  onCheckedChange={() => set("trackStock", !draft.trackStock)}
                />
              </Row>
              {draft.trackStock ? (
                <FormField label="Unidades disponibles" htmlFor="p-stock" error={errors.stockQuantity}>
                  <Input
                    id="p-stock"
                    inputMode="numeric"
                    value={draft.stockQuantity}
                    onChange={(e) => set("stockQuantity", e.target.value.replace(/[^\d]/g, ""))}
                    className="max-w-40"
                    aria-invalid={Boolean(errors.stockQuantity)}
                  />
                </FormField>
              ) : null}
            </fieldset>
            )}
            {product?.issues?.length ? (
              <ul className="mt-3 space-y-1 text-sm text-[color:var(--panel-warning-text)]">
                {product.issues.map((issue) => (
                  <li key={issue}>• {issue}</li>
                ))}
              </ul>
            ) : null}
          </Card>
        </div>

        <aside className="space-y-3 lg:sticky lg:top-4 lg:self-start">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[color:var(--panel-text-muted)]">
            Así se va a ver
          </p>
          <Preview draft={draft} product={product} categories={categories} photo={primaryPreview} />
        </aside>
      </div>

      {!archived ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] py-3 pl-4 pr-20 sm:pr-4 lg:static lg:border-0 lg:bg-transparent lg:p-0">
          <div className="mx-auto flex max-w-[1230px] flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {product ? (
              <Button variant="primary" onClick={() => void save()} loading={saving === "save"} disabled={!dirty}>
                {dirty ? "Guardar cambios" : "Sin cambios"}
              </Button>
            ) : (
              <>
                <Button onClick={() => void create("DRAFT")} loading={saving === "draft"} disabled={saving !== null}>
                  Guardar borrador
                </Button>
                <Button
                  variant="primary"
                  onClick={() => void create("ACTIVE")}
                  loading={saving === "active"}
                  disabled={saving !== null}
                >
                  Guardar y poner a la venta
                </Button>
              </>
            )}
          </div>
        </div>
      ) : null}

      {leaveGuard}
      <ConfirmDialog
        request={confirm}
        busy={confirming}
        onConfirm={() => void runConfirm()}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

function Row({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[color:var(--panel-text)]">{title}</p>
        <p className="text-xs text-[color:var(--panel-text-muted)]">{description}</p>
      </div>
      {children}
    </div>
  );
}

/** Vista previa de la tarjeta del producto (lo que vería un cliente en C2.4). */
function Preview({
  draft,
  product,
  categories,
  photo,
}: {
  draft: ProductDraft;
  product: ProductDetail | null;
  categories: CatalogCategory[];
  photo: string | null;
}) {
  const price = normalizePrice(draft.price);
  const before = draft.compareAtPrice ? normalizePrice(draft.compareAtPrice) : null;
  const currency = product?.currency ?? "UYU";
  const category = categories.find((c) => c.id === draft.categoryId);
  const soldOut =
    product?.availability === "SOLD_OUT" ||
    (!product?.hasVariants && draft.trackStock && draft.stockQuantity.trim() === "0");
  const interactive = Boolean(
    product && ((product.hasVariants && (product.variants ?? []).some((v) => !v.archived)) || (product.modifierGroups ?? []).some((g) => !g.archived)),
  );
  return (
    <Card padding="none" className="overflow-hidden">
      <div className="relative aspect-[4/3] bg-[color:var(--panel-surface-muted)]">
        {photo ? (
          // eslint-disable-next-line @next/next/no-img-element -- URL firmada de vida corta
          <img src={photo} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full items-center justify-center text-[color:var(--panel-text-muted)]">
            <ImageOff className="h-6 w-6" aria-hidden="true" />
          </span>
        )}
        {soldOut ? (
          <span className="absolute left-2 top-2 rounded-full bg-[color:var(--panel-surface)] px-2.5 py-1 text-xs font-semibold text-[color:var(--panel-text)]">
            Agotado
          </span>
        ) : null}
      </div>
      <div className="space-y-1 p-4">
        {category ? (
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[color:var(--panel-text-muted)]">
            {category.name}
          </p>
        ) : null}
        <p className="text-base font-semibold text-[color:var(--panel-text)]">{draft.name.trim() || "Nombre del producto"}</p>
        {draft.description.trim() ? (
          <p className="line-clamp-3 text-sm text-[color:var(--panel-text-secondary)]">{draft.description}</p>
        ) : null}
        {interactive ? null : (
        <p className="flex items-baseline gap-2 pt-1">
          <span className="text-lg font-semibold text-[color:var(--panel-text)]">
            {price ? formatMoney(price, currency) : "—"}
          </span>
          {before ? (
            <s className="text-sm text-[color:var(--panel-text-muted)]">{formatMoney(before, currency)}</s>
          ) : null}
        </p>
        )}
      </div>
      {interactive && product ? (
        <div className="border-t border-[color:var(--panel-border)]">
          <SelectionPreview product={product} />
        </div>
      ) : null}
      {product && product.status !== "ACTIVE" ? (
        <p className="border-t border-[color:var(--panel-border)] px-4 py-2 text-xs text-[color:var(--panel-text-muted)]">
          Los clientes todavía no lo ven: {product.status === "DRAFT" ? "es un borrador" : "está pausado"}.
        </p>
      ) : null}
    </Card>
  );
}
