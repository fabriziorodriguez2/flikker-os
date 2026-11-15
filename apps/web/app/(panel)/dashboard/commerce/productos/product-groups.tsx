"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Pencil, Plus, TriangleAlert, X } from "lucide-react";
import Badge from "@/components/ui/badge";
import Button from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { CATALOG, commerceRequest } from "../_catalogo/catalog-api";
import { formatMoney, moveItem, type ModifierGroup, type ProductDetail } from "../_catalogo/catalog-format";
import GroupEditor from "../_catalogo/group-editor";
import { SELECT_CLASS } from "../_catalogo/select-class";

/**
 * Adicionales del producto: elegir grupos reutilizables (o crear uno), su
 * orden, y ver en qué otros productos se usan.
 */
export default function ProductGroups({ product, onChanged }: { product: ProductDetail; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const attached = product.modifierGroups ?? [];
  const [all, setAll] = useState<ModifierGroup[] | null>(null);
  const [pick, setPick] = useState("");
  const [editing, setEditing] = useState<ModifierGroup | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const max = product.limits?.maxGroups ?? 10;

  const loadAll = useCallback(async () => {
    try {
      setAll(await commerceRequest<ModifierGroup[]>(`${CATALOG}/modifier-groups`));
    } catch {
      setAll([]);
    }
  }, []);
  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function setGroups(groupIds: string[], message?: string) {
    setBusy(true);
    try {
      await commerceRequest(`${CATALOG}/products/${product.id}/modifier-groups`, {
        method: "PUT",
        body: { version: product.version, groupIds },
      });
      if (message) toast.success(message);
      await onChanged();
      await loadAll();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  const ids = attached.map((g) => g.id);
  const available = (all ?? []).filter((g) => !ids.includes(g.id));
  const fullGroup = (id: string) => all?.find((g) => g.id === id);

  return (
    <div className="space-y-3">
      {attached.length === 0 ? (
        <p className="text-sm text-[color:var(--panel-text-secondary)]">
          Opciones que el cliente elige, con o sin costo extra. Por ejemplo “Tipo de leche” o “Extras”. Un mismo grupo se puede usar
          en varios productos.
        </p>
      ) : (
        <ul className="space-y-2">
          {attached.map((g, index) => {
            const others = (g.usedByCount ?? 1) - 1;
            return (
              <li key={g.id} className="rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] p-3">
                <div className="flex flex-wrap items-start gap-2 sm:flex-nowrap">
                  <div className="min-w-0 flex-1 basis-full sm:basis-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
                      {g.name}
                      <Badge tone={g.required ? "info" : "neutral"}>{g.rule}</Badge>
                      {g.archived ? <Badge tone="warning">Archivado: no se ofrece</Badge> : null}
                    </p>
                    <p className="mt-1 truncate text-xs text-[color:var(--panel-text-muted)]">
                      {g.options
                        .map((o) => `${o.name}${o.priceDelta !== "0.00" ? ` +${formatMoney(o.priceDelta, product.currency)}` : ""}${o.available ? "" : " (agotada)"}`)
                        .join(" · ")}
                    </p>
                    {others > 0 ? (
                      <p className="mt-1 text-xs text-[color:var(--panel-text-muted)]">
                        También en {others} {others === 1 ? "producto más" : "productos más"}
                        {fullGroup(g.id)?.usedBy
                          ? `: ${fullGroup(g.id)!.usedBy!.filter((p) => p.id !== product.id).map((p) => p.name).join(", ")}`
                          : ""}
                      </p>
                    ) : null}
                    {g.issue ? (
                      <p className="mt-1 flex items-start gap-1 text-xs text-[color:var(--panel-warning-text)]">
                        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {g.issue}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex w-full shrink-0 items-center justify-end sm:w-auto">
                    <Button size="sm" variant="ghost" aria-label={`Subir ${g.name}`} disabled={index === 0 || busy} onClick={() => void setGroups(moveItem(ids, index, index - 1))}>
                      <ChevronUp className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button size="sm" variant="ghost" aria-label={`Bajar ${g.name}`} disabled={index === ids.length - 1 || busy} onClick={() => void setGroups(moveItem(ids, index, index + 1))}>
                      <ChevronDown className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button size="sm" variant="ghost" aria-label={`Editar ${g.name}`} onClick={() => setEditing(fullGroup(g.id) ?? g)}>
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Quitar ${g.name} de este producto`}
                      disabled={busy}
                      onClick={() => void setGroups(ids.filter((id) => id !== g.id), "Grupo quitado de este producto (sigue existiendo).")}
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {attached.length < max ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          {available.length ? (
            <div className="flex min-w-0 flex-1 gap-2">
              <select aria-label="Grupo existente" value={pick} onChange={(e) => setPick(e.target.value)} className={SELECT_CLASS}>
                <option value="">Usar un grupo existente…</option>
                {available.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} · {g.rule}
                    {g.usedByCount ? ` · en ${g.usedByCount} productos` : ""}
                  </option>
                ))}
              </select>
              <Button
                className="h-10"
                disabled={!pick || busy}
                onClick={() => {
                  const id = pick;
                  setPick("");
                  void setGroups([...ids, id], "Grupo agregado.");
                }}
              >
                Agregar
              </Button>
            </div>
          ) : null}
          <Button className="h-10" onClick={() => setEditing("new")}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Crear grupo
          </Button>
        </div>
      ) : (
        <p className="text-xs text-[color:var(--panel-text-muted)]">Llegaste al máximo de {max} grupos por producto.</p>
      )}

      {editing ? (
        <GroupEditor
          group={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (saved) => {
            const isNew = editing === "new";
            setEditing(null);
            if (isNew) await setGroups([...ids, saved.id], "Grupo creado y agregado.");
            else {
              toast.success("Grupo guardado.");
              await onChanged();
              await loadAll();
            }
          }}
        />
      ) : null}
    </div>
  );
}
