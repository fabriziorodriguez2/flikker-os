"use client";

import { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronUp, TriangleAlert, X } from "lucide-react";
import Button from "@/components/ui/button";
import FormField from "@/components/ui/form-field";
import { Input, Textarea } from "@/components/ui/input";
import Switch from "@/components/ui/switch";
import { CATALOG, commerceRequest } from "./catalog-api";
import {
  draftToGroupPayload,
  groupDraftProblem,
  groupToDraft,
  moveItem,
  ruleLabel,
  type GroupDraft,
  type GroupImpact,
  type ModifierGroup,
} from "./catalog-format";

const EMPTY: GroupDraft = {
  name: "",
  description: "",
  multiple: false,
  minSelect: 1,
  maxSelect: 1,
  options: [
    { key: "o1", name: "", priceDelta: "0", enabled: true },
    { key: "o2", name: "", priceDelta: "0", enabled: true },
  ],
};

/**
 * Crear o editar un grupo de adicionales. Si el grupo lo usan varios
 * productos y el cambio toca precios, disponibilidad o reglas, primero se
 * muestra a cuáles afecta y se pide confirmación (el backend lo exige igual).
 */
export default function GroupEditor({
  group,
  onClose,
  onSaved,
}: {
  /** null = grupo nuevo. */
  group: ModifierGroup | null;
  onClose: () => void;
  onSaved: (group: ModifierGroup) => void | Promise<void>;
}) {
  const id = useId();
  const [d, setD] = useState<GroupDraft>(() => (group ? groupToDraft(group) : EMPTY));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [impact, setImpact] = useState<GroupImpact | null>(null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, onClose]);

  const setOption = (key: string, patch: Partial<GroupDraft["options"][number]>) =>
    setD((x) => ({ ...x, options: x.options.map((o) => (o.key === key ? { ...o, ...patch } : o)) }));
  const required = d.minSelect > 0;

  async function save(confirmImpact = false) {
    const problem = groupDraftProblem(d);
    if (problem) return setError(problem);
    setError(null);
    setSaving(true);
    try {
      const body = draftToGroupPayload(d);
      let saved: ModifierGroup;
      if (!group) {
        saved = await commerceRequest<ModifierGroup>(`${CATALOG}/modifier-groups`, { method: "POST", body });
      } else {
        const payload = { ...body, version: group.version };
        if (!confirmImpact) {
          const preview = await commerceRequest<GroupImpact>(`${CATALOG}/modifier-groups/${group.id}/preview`, {
            method: "POST",
            body: payload,
          });
          if (preview.requiresConfirmation) {
            setImpact(preview);
            setSaving(false);
            return;
          }
        }
        saved = await commerceRequest<ModifierGroup>(`${CATALOG}/modifier-groups/${group.id}`, {
          method: "PUT",
          body: { ...payload, confirmImpact },
        });
      }
      await onSaved(saved);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo guardar.");
      setImpact(null);
      setSaving(false);
    }
  }

  return (
    <div role="presentation" className="fixed inset-0 z-50 flex items-end justify-center bg-[color:var(--panel-text)]/30 sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        className="flex max-h-[92vh] w-full flex-col rounded-t-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] sm:max-w-lg sm:rounded-[var(--panel-radius-card)]"
      >
        <div className="flex items-center justify-between border-b border-[color:var(--panel-border)] px-5 py-3">
          <h2 id={`${id}-t`} className="text-base font-semibold text-[color:var(--panel-text)]">
            {group ? "Editar grupo de adicionales" : "Nuevo grupo de adicionales"}
          </h2>
          <Button size="sm" variant="ghost" aria-label="Cerrar" onClick={onClose} disabled={saving}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        {impact ? (
          <div className="space-y-3 overflow-y-auto px-5 py-4">
            <div className="flex items-start gap-2 rounded-[var(--panel-radius-control)] bg-[color:var(--panel-warning-bg)] p-3 text-sm text-[color:var(--panel-warning-text)]">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>
                Este grupo lo usan {impact.affectedProducts.length} productos. El cambio se aplica en todos.
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[color:var(--panel-text-muted)]">Qué cambia</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-[color:var(--panel-text)]">
                {impact.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[color:var(--panel-text-muted)]">Productos afectados</p>
              <ul className="mt-1 space-y-0.5 text-sm text-[color:var(--panel-text)]">
                {impact.affectedProducts.map((p) => (
                  <li key={p.id}>{p.name}</li>
                ))}
              </ul>
            </div>
            <p className="text-xs text-[color:var(--panel-text-muted)]">Los pedidos que ya existan no cambian.</p>
          </div>
        ) : (
          <div className="space-y-4 overflow-y-auto px-5 py-4">
            {group && (group.usedByCount ?? 0) > 0 ? (
              <p className="text-xs text-[color:var(--panel-text-muted)]">
                Lo usan {group.usedByCount} {group.usedByCount === 1 ? "producto" : "productos"}
                {group.usedBy?.length ? `: ${group.usedBy.map((p) => p.name).join(", ")}` : ""}.
              </p>
            ) : null}
            <FormField label="Nombre" htmlFor={`${id}-n`} required>
              <Input id={`${id}-n`} autoFocus value={d.name} maxLength={60} placeholder="Ej. Tipo de leche" onChange={(e) => setD({ ...d, name: e.target.value })} />
            </FormField>
            <FormField label="Descripción (opcional)" htmlFor={`${id}-d`}>
              <Textarea id={`${id}-d`} value={d.description} maxLength={300} className="min-h-14" onChange={(e) => setD({ ...d, description: e.target.value })} />
            </FormField>

            <fieldset>
              <legend className="text-xs font-medium text-[color:var(--panel-text-secondary)]">Cómo se elige</legend>
              <div className="mt-1.5 grid grid-cols-2 gap-2">
                {[
                  { multiple: false, label: "Una sola opción" },
                  { multiple: true, label: "Varias opciones" },
                ].map((t) => (
                  <button
                    key={t.label}
                    type="button"
                    aria-pressed={d.multiple === t.multiple}
                    onClick={() =>
                      setD({
                        ...d,
                        multiple: t.multiple,
                        maxSelect: t.multiple ? Math.max(2, Math.min(d.options.length, 3)) : 1,
                        minSelect: Math.min(d.minSelect, 1),
                      })
                    }
                    className={`h-10 rounded-[var(--panel-radius-control)] border text-sm font-semibold ${d.multiple === t.multiple ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)] text-[color:var(--panel-accent)]" : "border-[color:var(--panel-border)] text-[color:var(--panel-text-secondary)]"}`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {d.multiple ? (
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <FormField label="Mínimo" htmlFor={`${id}-min`} hint="0 = opcional">
                    <Input id={`${id}-min`} inputMode="numeric" value={String(d.minSelect)} onChange={(e) => setD({ ...d, minSelect: Number(e.target.value.replace(/\D/g, "") || 0) })} />
                  </FormField>
                  <FormField label="Máximo" htmlFor={`${id}-max`}>
                    <Input id={`${id}-max`} inputMode="numeric" value={String(d.maxSelect)} onChange={(e) => setD({ ...d, maxSelect: Number(e.target.value.replace(/\D/g, "") || 0) })} />
                  </FormField>
                </div>
              ) : (
                <label className="mt-3 flex items-center justify-between gap-3">
                  <span className="text-sm text-[color:var(--panel-text)]">Obligatorio</span>
                  <Switch checked={required} label="Obligatorio" onCheckedChange={() => setD({ ...d, minSelect: required ? 0 : 1 })} />
                </label>
              )}
              <p className="mt-2 text-xs text-[color:var(--panel-text-muted)]">El cliente ve: “{ruleLabel({ minSelect: d.minSelect, maxSelect: d.multiple ? d.maxSelect : 1 })}”.</p>
            </fieldset>

            <div>
              <p className="text-xs font-medium text-[color:var(--panel-text-secondary)]">Opciones y precio adicional</p>
              <ul className="mt-1.5 space-y-2">
                {d.options.map((o, index) => (
                  <li key={o.key} className="flex flex-wrap items-center gap-1.5 border-b border-[color:var(--panel-border)] pb-2 last:border-0 sm:flex-nowrap sm:border-0 sm:pb-0">
                    <Input aria-label={`Opción ${index + 1}`} value={o.name} maxLength={60} placeholder={["Entera", "Descremada", "Almendra"][index] ?? "Opción"} onChange={(e) => setOption(o.key, { name: e.target.value })} className="basis-full sm:basis-auto" />
                    <Input aria-label={`Precio adicional de la opción ${index + 1}`} value={o.priceDelta} inputMode="decimal" className="max-w-24 shrink-0" onChange={(e) => setOption(o.key, { priceDelta: e.target.value })} />
                    <Switch checked={o.enabled} label={`Ofrecer opción ${index + 1}`} onCheckedChange={() => setOption(o.key, { enabled: !o.enabled })} />
                    <span className="ml-auto flex shrink-0">
                      <Button size="sm" variant="ghost" aria-label="Subir" disabled={index === 0} onClick={() => setD({ ...d, options: moveItem(d.options, index, index - 1) })}>
                        <ChevronUp className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button size="sm" variant="ghost" aria-label="Bajar" disabled={index === d.options.length - 1} onClick={() => setD({ ...d, options: moveItem(d.options, index, index + 1) })}>
                        <ChevronDown className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      <Button size="sm" variant="ghost" aria-label="Quitar opción" disabled={d.options.length === 1} onClick={() => setD({ ...d, options: d.options.filter((x) => x.key !== o.key) })}>
                        <X className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="mt-2 text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
                onClick={() => setD({ ...d, options: [...d.options, { key: String(Date.now()), name: "", priceDelta: "0", enabled: true }] })}
              >
                + Otra opción
              </button>
              <p className="mt-1 text-xs text-[color:var(--panel-text-muted)]">Las opciones apagadas se muestran como agotadas.</p>
            </div>
          </div>
        )}

        {error ? <p className="px-5 pb-2 text-sm text-[color:var(--panel-danger-text)]">{error}</p> : null}
        <div className="flex flex-col-reverse gap-2 border-t border-[color:var(--panel-border)] px-5 py-3 sm:flex-row sm:justify-end">
          {impact ? (
            <>
              <Button onClick={() => setImpact(null)} disabled={saving}>
                Volver
              </Button>
              <Button variant="primary" loading={saving} onClick={() => void save(true)}>
                Aplicar en {impact.affectedProducts.length} productos
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onClose} disabled={saving}>
                Cancelar
              </Button>
              <Button variant="primary" loading={saving} onClick={() => void save(false)}>
                {group ? "Guardar" : "Crear grupo"}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
