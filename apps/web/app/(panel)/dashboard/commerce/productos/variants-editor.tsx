"use client";

import { useState } from "react";
import { Archive, ArchiveRestore, ChevronDown, ChevronUp, Layers, Plus, X } from "lucide-react";
import Badge from "@/components/ui/badge";
import Button from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Switch from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { CATALOG, commerceRequest } from "../_catalogo/catalog-api";
import {
  AXIS_SUGGESTIONS,
  formatMoney,
  moveItem,
  normalizePrice,
  type ProductDetail,
  type Variant,
} from "../_catalogo/catalog-format";
import type { ConfirmRequest } from "../_catalogo/confirm-dialog";

interface Props {
  product: ProductDetail;
  onChanged: () => Promise<void>;
  onConfirm: (request: ConfirmRequest) => void;
}

const priceInput = (v: string) => v.replace(".", ",");

/**
 * Variantes del producto (C2.3). Activarlas no borra nada: el precio y el
 * stock del producto quedan guardados, y al desactivarlas las variantes
 * también quedan guardadas para volver a usarlas.
 */
export default function VariantsEditor({ product, onChanged, onConfirm }: Props) {
  const toast = useToast();
  const variants = product.variants ?? [];
  const live = variants.filter((v) => !v.archived);
  const archived = variants.filter((v) => v.archived);
  const base = `${CATALOG}/products/${product.id}`;
  const max = product.limits?.maxVariants ?? 20;

  async function run(task: () => Promise<unknown>, success?: string) {
    try {
      await task();
      if (success) toast.success(success);
      await onChanged();
      return true;
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo guardar.");
      return false;
    }
  }

  if (!product.hasVariants) {
    return <EnableVariants product={product} storedCount={live.length} run={run} />;
  }

  return (
    <div className="space-y-4">
      <AxisName product={product} run={run} />
      <ul className="space-y-2">
        {live.map((v, index) => (
          <VariantRow
            key={`${v.id}-${v.version}`}
            variant={v}
            currency={product.currency}
            first={index === 0}
            last={index === live.length - 1}
            onSave={(patch) =>
              run(
                () => commerceRequest(`${base}/variants/${v.id}`, { method: "PATCH", body: { version: v.version, ...patch } }),
                "Variante guardada.",
              )
            }
            onMove={(dir) =>
              void run(() =>
                commerceRequest(`${base}/variants/reorder`, {
                  method: "POST",
                  body: { ids: moveItem(live, index, index + dir).map((x) => x.id) },
                }),
              )
            }
            onSoldOut={() =>
              void run(
                () =>
                  commerceRequest(`${base}/variants/${v.id}/sold-out`, { method: "POST", body: { soldOut: !v.soldOutToday } }),
                v.soldOutToday ? "Disponible de nuevo." : "Agotada hasta mañana.",
              )
            }
            onArchive={() =>
              onConfirm({
                title: `¿Archivar "${v.name}"?`,
                description: "Deja de ofrecerse. No se borra: la podés restaurar cuando quieras.",
                confirmLabel: "Archivar",
                onConfirm: async () => {
                  await commerceRequest(`${base}/variants/${v.id}/archive`, { method: "POST" });
                  toast.success("Variante archivada.");
                  await onChanged();
                },
              })
            }
          />
        ))}
      </ul>
      {live.length < max ? (
        <NewVariant currency={product.currency} onAdd={(body) => run(() => commerceRequest(`${base}/variants`, { method: "POST", body }), "Variante agregada.")} />
      ) : (
        <p className="text-xs text-[color:var(--panel-text-muted)]">Llegaste al máximo de {max} variantes.</p>
      )}

      {archived.length ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold text-[color:var(--panel-accent)]">
            Archivadas ({archived.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {archived.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2 rounded-[var(--panel-radius-control)] border border-dashed border-[color:var(--panel-border)] px-3 py-1.5">
                <span className="text-[color:var(--panel-text-secondary)]">
                  {v.name} · {formatMoney(v.price, product.currency)}
                </span>
                <Button size="sm" variant="ghost" onClick={() => void run(() => commerceRequest(`${base}/variants/${v.id}/restore`, { method: "POST" }), "Variante restaurada.")}>
                  <ArchiveRestore className="mr-1 h-4 w-4" aria-hidden="true" /> Restaurar
                </Button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <div className="border-t border-[color:var(--panel-border)] pt-3">
        <button
          type="button"
          className="text-sm font-semibold text-[color:var(--panel-text-muted)] hover:text-[color:var(--panel-text)] hover:underline"
          onClick={() =>
            onConfirm({
              title: "¿Desactivar las variantes?",
              description: `Vuelve a regir el precio del producto (${formatMoney(product.price, product.currency)}) y su stock. Las variantes quedan guardadas por si las volvés a activar.`,
              confirmLabel: "Desactivar variantes",
              onConfirm: async () => {
                await commerceRequest(`${base}/variants/disable`, { method: "POST", body: { version: product.version } });
                toast.success("Variantes desactivadas. Se conservaron.");
                await onChanged();
              },
            })
          }
        >
          Desactivar variantes
        </button>
      </div>
    </div>
  );
}

function EnableVariants({
  product,
  storedCount,
  run,
}: {
  product: ProductDetail;
  storedCount: number;
  run: (task: () => Promise<unknown>, success?: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [axis, setAxis] = useState(product.variantAxis?.name ?? "");
  const [rows, setRows] = useState([
    { key: "a", name: "", price: priceInput(product.price) },
    { key: "b", name: "", price: "" },
  ]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const base = `${CATALOG}/products/${product.id}`;

  if (storedCount > 0 && !open) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-[color:var(--panel-text-secondary)]">
          Tenés {storedCount} {storedCount === 1 ? "variante guardada" : "variantes guardadas"} de {product.variantAxis?.name ?? "este producto"}.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => void run(() => commerceRequest(`${base}/variants/enable`, { method: "POST", body: { version: product.version } }), "Variantes activadas.")}
          >
            Volver a activarlas
          </Button>
        </div>
      </div>
    );
  }

  if (!open) {
    return (
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-[color:var(--panel-text-secondary)]">
          ¿Lo vendés en distintas versiones? Tamaños, talles, sabores o presentaciones, cada una con su precio y stock.
        </p>
        <Button size="sm" onClick={() => setOpen(true)}>
          <Layers className="mr-1.5 h-4 w-4" aria-hidden="true" /> Agregar variantes
        </Button>
      </div>
    );
  }

  async function submit() {
    const filled = rows.filter((r) => r.name.trim() || r.price.trim());
    if (!axis.trim()) return setError("Poné qué cambia entre las variantes (por ejemplo Tamaño).");
    if (filled.length === 0) return setError("Agregá al menos una variante.");
    for (const r of filled) {
      if (!r.name.trim()) return setError("Hay una variante sin nombre.");
      if (normalizePrice(r.price) === null) return setError(`El precio de "${r.name}" no es válido.`);
    }
    setError(null);
    setSaving(true);
    await run(
      () =>
        commerceRequest(`${base}/variants/enable`, {
          method: "POST",
          body: {
            version: product.version,
            axisName: axis.trim(),
            variants: filled.map((r) => ({ name: r.name.trim(), price: normalizePrice(r.price) })),
          },
        }),
      "Variantes activadas.",
    );
    setSaving(false);
  }

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="axis-name" className="text-xs font-medium text-[color:var(--panel-text-secondary)]">
          ¿Qué cambia entre las variantes?
        </label>
        <Input id="axis-name" value={axis} maxLength={40} onChange={(e) => setAxis(e.target.value)} placeholder="Tamaño" className="mt-1.5" />
        <div className="mt-2 flex flex-wrap gap-1.5">
          {AXIS_SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setAxis(s)}
              className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${axis === s ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)] text-[color:var(--panel-accent)]" : "border-[color:var(--panel-border)] text-[color:var(--panel-text-secondary)] hover:border-[color:var(--panel-border-strong)]"}`}
            >
              {s}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-2">
        <p className="text-xs font-medium text-[color:var(--panel-text-secondary)]">Variantes y su precio final</p>
        {rows.map((r, i) => (
          <div key={r.key} className="flex gap-2">
            <Input
              aria-label={`Nombre de la variante ${i + 1}`}
              value={r.name}
              maxLength={60}
              placeholder={["Chico", "Mediano", "Grande"][i] ?? "Otra"}
              onChange={(e) => setRows(rows.map((x) => (x.key === r.key ? { ...x, name: e.target.value } : x)))}
            />
            <Input
              aria-label={`Precio de la variante ${i + 1}`}
              value={r.price}
              inputMode="decimal"
              placeholder="Precio"
              className="max-w-32"
              onChange={(e) => setRows(rows.map((x) => (x.key === r.key ? { ...x, price: e.target.value } : x)))}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label="Quitar fila"
              disabled={rows.length === 1}
              onClick={() => setRows(rows.filter((x) => x.key !== r.key))}
              className="h-10"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        ))}
        <button
          type="button"
          className="text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
          onClick={() => setRows([...rows, { key: String(Date.now()), name: "", price: "" }])}
        >
          + Otra variante
        </button>
      </div>
      <p className="text-xs text-[color:var(--panel-text-muted)]">
        El precio de cada variante es el precio final. El precio y el stock actuales del producto quedan guardados y vuelven si
        desactivás las variantes.
      </p>
      {error ? <p className="text-sm text-[color:var(--panel-danger-text)]">{error}</p> : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button onClick={() => setOpen(false)} disabled={saving}>
          Cancelar
        </Button>
        <Button variant="primary" onClick={() => void submit()} loading={saving}>
          Activar variantes
        </Button>
      </div>
    </div>
  );
}

function AxisName({ product, run }: { product: ProductDetail; run: (task: () => Promise<unknown>, success?: string) => Promise<boolean> }) {
  const [name, setName] = useState(product.variantAxis?.name ?? "");
  const dirty = name.trim() !== (product.variantAxis?.name ?? "");
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <label htmlFor="axis-edit" className="text-xs font-medium text-[color:var(--panel-text-secondary)]">
          Qué cambia entre variantes
        </label>
        <Input id="axis-edit" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className="mt-1.5" />
      </div>
      {dirty ? (
        <Button
          size="sm"
          className="h-10"
          onClick={() =>
            void run(
              () =>
                commerceRequest(`${CATALOG}/products/${product.id}/variant-axis`, {
                  method: "PATCH",
                  body: { version: product.version, name: name.trim() },
                }),
              "Guardado.",
            )
          }
        >
          Guardar
        </Button>
      ) : null}
    </div>
  );
}

function VariantRow({
  variant: v,
  currency,
  first,
  last,
  onSave,
  onMove,
  onSoldOut,
  onArchive,
}: {
  variant: Variant;
  currency: string;
  first: boolean;
  last: boolean;
  onSave: (patch: Record<string, unknown>) => Promise<boolean>;
  onMove: (dir: -1 | 1) => void;
  onSoldOut: () => void;
  onArchive: () => void;
}) {
  const initial = {
    name: v.name,
    price: priceInput(v.price),
    sku: v.sku ?? "",
    trackStock: v.trackStock,
    stock: v.stockQuantity === null ? "" : String(v.stockQuantity),
    enabled: v.enabled,
  };
  const [d, setD] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(d) !== JSON.stringify(initial);

  async function save() {
    if (!d.name.trim()) return setError("Poné un nombre.");
    const price = normalizePrice(d.price);
    if (price === null) return setError("Precio no válido.");
    if (d.trackStock && !/^\d{1,7}$/.test(d.stock)) return setError("Stock: un número entero.");
    setError(null);
    setSaving(true);
    await onSave({
      name: d.name.trim(),
      price,
      sku: d.sku.trim() || null,
      enabled: d.enabled,
      trackStock: d.trackStock,
      stockQuantity: d.trackStock ? Number(d.stock) : null,
    });
    setSaving(false);
  }

  return (
    <li className="rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Nombre de la variante"
          value={d.name}
          maxLength={60}
          onChange={(e) => setD({ ...d, name: e.target.value })}
          className="min-w-0 flex-1 basis-32"
        />
        <Input
          aria-label={`Precio de ${v.name} (${currency})`}
          value={d.price}
          inputMode="decimal"
          onChange={(e) => setD({ ...d, price: e.target.value })}
          className="max-w-28"
        />
        <div className="flex items-center gap-0.5">
          <Button size="sm" variant="ghost" aria-label={`Subir ${v.name}`} disabled={first} onClick={() => onMove(-1)}>
            <ChevronUp className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button size="sm" variant="ghost" aria-label={`Bajar ${v.name}`} disabled={last} onClick={() => onMove(1)}>
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button size="sm" variant="ghost" aria-label={`Archivar ${v.name}`} onClick={onArchive}>
            <Archive className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="flex items-center gap-2">
          <Switch checked={d.enabled} label={`Ofrecer ${v.name}`} onCheckedChange={() => setD({ ...d, enabled: !d.enabled })} />
          <span className="text-[color:var(--panel-text-secondary)]">Se ofrece</span>
        </label>
        <label className="flex items-center gap-2">
          <Switch checked={d.trackStock} label={`Controlar stock de ${v.name}`} onCheckedChange={() => setD({ ...d, trackStock: !d.trackStock })} />
          <span className="text-[color:var(--panel-text-secondary)]">Stock</span>
        </label>
        {d.trackStock ? (
          <Input
            aria-label={`Unidades de ${v.name}`}
            value={d.stock}
            inputMode="numeric"
            onChange={(e) => setD({ ...d, stock: e.target.value.replace(/[^\d]/g, "") })}
            className="h-8 max-w-20"
          />
        ) : null}
        <Input
          aria-label={`SKU de ${v.name} (opcional)`}
          placeholder="SKU (opcional)"
          value={d.sku}
          maxLength={60}
          onChange={(e) => setD({ ...d, sku: e.target.value })}
          className="h-8 max-w-36"
        />
        {v.enabled ? (
          <button type="button" onClick={onSoldOut} className="text-xs font-semibold text-[color:var(--panel-accent)] hover:underline">
            {v.soldOutToday ? "Hay de nuevo" : "Agotada hoy"}
          </button>
        ) : null}
        {!v.available ? <Badge tone="warning">{!v.enabled ? "No se ofrece" : "Agotada"}</Badge> : null}
      </div>
      {error ? <p className="mt-2 text-xs text-[color:var(--panel-danger-text)]">{error}</p> : null}
      {dirty ? (
        <div className="mt-2 flex justify-end gap-2">
          <Button size="sm" onClick={() => setD(initial)} disabled={saving}>
            Descartar
          </Button>
          <Button size="sm" variant="primary" onClick={() => void save()} loading={saving}>
            Guardar
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function NewVariant({ currency, onAdd }: { currency: string; onAdd: (body: Record<string, unknown>) => Promise<boolean> }) {
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function add() {
    if (!name.trim()) return setError("Poné un nombre.");
    const p = normalizePrice(price);
    if (p === null) return setError("Precio no válido.");
    setError(null);
    setSaving(true);
    if (await onAdd({ name: name.trim(), price: p })) {
      setName("");
      setPrice("");
    }
    setSaving(false);
  }
  return (
    <form
      className="space-y-1"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <div className="flex gap-2">
        <Input aria-label="Nueva variante" placeholder="Nueva variante" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <Input aria-label={`Precio (${currency})`} placeholder="Precio" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} className="max-w-28" />
        <Button type="submit" size="sm" className="h-10" loading={saving} aria-label="Agregar variante">
          <Plus className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      {error ? <p className="text-xs text-[color:var(--panel-danger-text)]">{error}</p> : null}
    </form>
  );
}
