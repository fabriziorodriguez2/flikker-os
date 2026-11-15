"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Archive, ArchiveRestore, ListPlus, LoaderCircle, Pencil, Plus, TriangleAlert } from "lucide-react";
import Badge from "@/components/ui/badge";
import Button from "@/components/ui/button";
import Card from "@/components/ui/card";
import EmptyState from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { CATALOG, commerceRequest } from "../_catalogo/catalog-api";
import { formatMoney, type ModifierGroup } from "../_catalogo/catalog-format";
import ConfirmDialog, { type ConfirmRequest } from "../_catalogo/confirm-dialog";
import GroupEditor from "../_catalogo/group-editor";

/** Grupos de adicionales reutilizables: dónde se usa cada uno, editar y archivar. */
export default function ModifiersClient() {
  const toast = useToast();
  const [groups, setGroups] = useState<ModifierGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ModifierGroup | "new" | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setGroups(await commerceRequest<ModifierGroup[]>(`${CATALOG}/modifier-groups?includeArchived=true`));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos cargar los adicionales.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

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

  const live = (groups ?? []).filter((g) => !g.archived);
  const archived = (groups ?? []).filter((g) => g.archived);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-[color:var(--panel-text)]">Adicionales</h1>
          <p className="mt-1 text-sm text-[color:var(--panel-text-muted)]">
            Grupos de opciones que se reutilizan en varios productos. Un cambio acá se aplica en todos los que lo usan.
          </p>
        </div>
        <Button variant="primary" onClick={() => setEditing("new")}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Nuevo grupo
        </Button>
      </div>

      {error ? (
        <Card className="text-center">
          <p className="text-sm font-semibold text-[color:var(--panel-text)]">{error}</p>
          <button type="button" onClick={() => void load()} className="mt-3 text-sm font-semibold text-[color:var(--panel-accent)] hover:underline">
            Reintentar
          </button>
        </Card>
      ) : !groups ? (
        <div className="flex justify-center py-16">
          <LoaderCircle className="h-6 w-6 animate-spin text-[color:var(--panel-accent)]" aria-label="Cargando adicionales" />
        </div>
      ) : live.length === 0 ? (
        <EmptyState
          icon={ListPlus}
          title="Sin grupos todavía"
          description='Por ejemplo "Tipo de leche" (elegir 1) o "Extras" (hasta 3, con precio). Los creás una vez y los usás en todos los productos que quieras.'
          ctaLabel="Crear el primero"
          onCta={() => setEditing("new")}
        />
      ) : (
        <ul className="space-y-3">
          {live.map((g) => (
            <li key={g.id}>
              <Card padding="sm">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
                      {g.name}
                      <Badge tone={g.required ? "info" : "neutral"}>{g.rule}</Badge>
                    </p>
                    <p className="mt-1 text-xs text-[color:var(--panel-text-muted)]">
                      {g.options
                        .map((o) => `${o.name}${o.priceDelta !== "0.00" ? ` +${formatMoney(o.priceDelta, "UYU")}` : ""}${o.available ? "" : " (agotada)"}`)
                        .join(" · ")}
                    </p>
                    <p className="mt-1.5 text-xs text-[color:var(--panel-text-secondary)]">
                      {g.usedByCount ? (
                        <>
                          En {g.usedByCount} {g.usedByCount === 1 ? "producto" : "productos"}:{" "}
                          {g.usedBy?.map((p, i) => (
                            <span key={p.id}>
                              {i > 0 ? ", " : ""}
                              <Link href={`/dashboard/commerce/productos/${p.id}`} className="font-semibold text-[color:var(--panel-accent)] hover:underline">
                                {p.name}
                              </Link>
                            </span>
                          ))}
                        </>
                      ) : (
                        "Todavía no lo usa ningún producto."
                      )}
                    </p>
                    {g.issue ? (
                      <p className="mt-1 flex items-start gap-1 text-xs text-[color:var(--panel-warning-text)]">
                        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {g.issue}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0">
                    <Button size="sm" variant="ghost" aria-label={`Editar ${g.name}`} onClick={() => setEditing(g)}>
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Archivar ${g.name}`}
                      onClick={() =>
                        setConfirm({
                          title: `¿Archivar "${g.name}"?`,
                          description: g.usedByCount
                            ? `Deja de ofrecerse en ${g.usedByCount} ${g.usedByCount === 1 ? "producto" : "productos"} (${g.usedBy?.map((p) => p.name).join(", ")}). No se borra: lo podés restaurar.`
                            : "Deja de mostrarse. No se borra: lo podés restaurar.",
                          confirmLabel: "Archivar",
                          onConfirm: async () => {
                            await commerceRequest(`${CATALOG}/modifier-groups/${g.id}/archive`, {
                              method: "POST",
                              body: { confirmImpact: true },
                            });
                            toast.success("Grupo archivado.");
                            await load();
                          },
                        })
                      }
                    >
                      <Archive className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {archived.length ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold text-[color:var(--panel-accent)]">Archivados ({archived.length})</summary>
          <ul className="mt-2 space-y-2">
            {archived.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-3 rounded-[var(--panel-radius-control)] border border-dashed border-[color:var(--panel-border)] px-3 py-2">
                <span className="truncate text-sm text-[color:var(--panel-text-secondary)]">{g.name}</span>
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      await commerceRequest(`${CATALOG}/modifier-groups/${g.id}/restore`, { method: "POST" });
                      toast.success("Grupo restaurado.");
                      await load();
                    } catch (caught) {
                      toast.error(caught instanceof Error ? caught.message : "No se pudo restaurar.");
                    }
                  }}
                >
                  <ArchiveRestore className="mr-1.5 h-4 w-4" aria-hidden="true" /> Restaurar
                </Button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {editing ? (
        <GroupEditor
          group={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            toast.success("Grupo guardado.");
            await load();
          }}
        />
      ) : null}
      <ConfirmDialog request={confirm} busy={confirming} onConfirm={() => void runConfirm()} onCancel={() => setConfirm(null)} />
    </div>
  );
}
