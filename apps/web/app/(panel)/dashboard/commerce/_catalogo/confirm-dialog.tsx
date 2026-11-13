"use client";

import { useEffect, useId } from "react";
import Button from "@/components/ui/button";

export interface ConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  tone?: "primary" | "danger";
  onConfirm: () => Promise<void> | void;
}

/** Confirmación para acciones importantes (archivar, borrar). */
export default function ConfirmDialog({
  request,
  busy,
  onConfirm,
  onCancel,
}: {
  request: ConfirmRequest | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  useEffect(() => {
    if (!request) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !busy) onCancel();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, busy, onCancel]);

  if (!request) return null;
  return (
    <div
      role="presentation"
      onClick={busy ? undefined : onCancel}
      className="fixed inset-0 z-50 flex items-end justify-center bg-[color:var(--panel-text)]/30 sm:items-center sm:p-4"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-d`}
        onClick={(event) => event.stopPropagation()}
        className="w-full rounded-t-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-5 sm:max-w-sm sm:rounded-[var(--panel-radius-card)]"
      >
        <h2 id={`${id}-t`} className="text-base font-semibold text-[color:var(--panel-text)]">
          {request.title}
        </h2>
        <p id={`${id}-d`} className="mt-1.5 text-sm leading-6 text-[color:var(--panel-text-muted)]">
          {request.description}
        </p>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {/* Foco inicial en Cancelar: Enter nunca dispara la acción. */}
          <Button autoFocus onClick={onCancel} disabled={busy}>
            Cancelar
          </Button>
          <Button variant={request.tone === "danger" ? "danger" : "primary"} onClick={onConfirm} loading={busy}>
            {request.confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
