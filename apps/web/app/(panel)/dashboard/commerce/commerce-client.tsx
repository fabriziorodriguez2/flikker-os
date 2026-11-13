"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, LoaderCircle, Store } from "lucide-react";
import Card from "@/components/ui/card";
import CommercePresentation from "./commerce-presentation";
import CommerceAdmin from "./commerce-admin";
import CommerceSubnav from "./_catalogo/commerce-subnav";
import {
  commerceScreen,
  readApiError,
  setupProgress,
  type CommerceView,
} from "./commerce-view";

const BASE = "/api/proxy/commerce";

export default function CommerceClient() {
  const router = useRouter();
  const [view, setView] = useState<CommerceView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const introMarked = useRef(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const response = await fetch(BASE, { cache: "no-store" });
      if (!response.ok) throw new Error(await readApiError(response));
      setView((await response.json()) as CommerceView);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : "No pudimos cargar tu tienda.",
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Ver la presentación una vez alcanza: el menú deja de destacarla.
  useEffect(() => {
    if (!view || view.status !== "DISABLED" || view.introSeen) return;
    if (introMarked.current) return;
    introMarked.current = true;
    void fetch(`${BASE}/intro-seen`, { method: "POST" }).then((response) => {
      if (response.ok) router.refresh();
    });
  }, [view, router]);

  async function start() {
    setStarting(true);
    setStartError(null);
    try {
      const response = await fetch(`${BASE}/enable`, { method: "POST" });
      if (!response.ok) throw new Error(await readApiError(response));
      router.push("/dashboard/commerce/configurar");
      router.refresh();
    } catch (error) {
      setStartError(
        error instanceof Error ? error.message : "No pudimos empezar. Probá de nuevo.",
      );
      setStarting(false);
    }
  }

  if (loadError) {
    return (
      <Card className="text-center">
        <p className="text-sm font-semibold text-[color:var(--panel-text)]">
          {loadError}
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-3 text-sm font-semibold text-[color:var(--panel-accent)] hover:underline"
        >
          Reintentar
        </button>
      </Card>
    );
  }

  if (!view) {
    return (
      <div className="flex justify-center py-16" aria-live="polite">
        <LoaderCircle
          className="h-6 w-6 animate-spin text-[color:var(--panel-accent)]"
          aria-label="Cargando tu tienda"
        />
      </div>
    );
  }

  const screen = commerceScreen(view.status);
  if (screen === "presentation") {
    return (
      <CommercePresentation
        offer={view.entitlement.offer}
        starting={starting}
        error={startError}
        onStart={() => void start()}
      />
    );
  }
  // Con la tienda activada (aunque falte configurar), el catálogo ya se puede cargar.
  return (
    <div className="space-y-5">
      <CommerceSubnav />
      {screen === "setup" ? <SetupInProgress view={view} /> : <CommerceAdmin view={view} />}
    </div>
  );
}

function SetupInProgress({ view }: { view: CommerceView }) {
  const progress = setupProgress(view.setupStep);
  return (
    <Card className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-[color:var(--panel-accent-soft)] text-[color:var(--panel-accent)]">
          <Store className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-[color:var(--panel-text)]">
            Estás configurando tu tienda
          </h2>
          <p className="mt-1 text-sm text-[color:var(--panel-text-secondary)]">
            Quedó guardado todo hasta acá. Seguí desde donde lo dejaste.
          </p>
          <div className="mt-3 flex items-center gap-3">
            <div
              role="progressbar"
              aria-label="Progreso de la configuración"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress.percent}
              aria-valuetext={progress.label}
              className="h-2 w-40 overflow-hidden rounded-full bg-[color:var(--panel-surface-muted)]"
            >
              <div
                className="h-full rounded-full bg-[color:var(--panel-accent)]"
                style={{ width: `${Math.max(progress.percent, 6)}%` }}
              />
            </div>
            <span className="text-xs font-semibold text-[color:var(--panel-text-muted)]">
              {progress.label}
            </span>
          </div>
        </div>
      </div>
      <Link
        href="/dashboard/commerce/configurar"
        className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-[var(--panel-radius-control)] bg-[color:var(--panel-accent)] px-4 text-sm font-semibold text-white hover:bg-[color:var(--panel-accent-hover)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
      >
        Continuar configuración
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Link>
    </Card>
  );
}
