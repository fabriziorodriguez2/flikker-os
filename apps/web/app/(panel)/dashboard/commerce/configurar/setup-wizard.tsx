"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, CloudCheck, LoaderCircle } from "lucide-react";
import Button from "@/components/ui/button";
import { COMMERCE_SETUP_STEPS, type CommerceView } from "../commerce-view";
import { commerceRequest, type SaveState, saveStateLabel } from "./setup-api";
import {
  STEP_TITLES,
  canJumpTo,
  initialStep,
  nextStep,
  previousStep,
  stepApplies,
} from "./setup-steps";
import StepIdentity from "./step-identity";
import StepModes from "./step-modes";
import StepNeighborhoods from "./step-neighborhoods";
import StepOperation from "./step-operation";
import StepPayments from "./step-payments";
import StepSummary from "./step-summary";

export interface StepProps {
  view: CommerceView;
  /** Vuelve a pedir la tienda (después de guardar algo que cambia el resumen). */
  reload: () => Promise<CommerceView | null>;
  /** El paso registra cómo terminar de guardar antes de "Continuar". */
  registerFlush: (flush: (() => Promise<void>) | null) => void;
  onSaveState: (state: SaveState) => void;
  goTo: (step: number) => void;
}

export default function SetupWizard() {
  const router = useRouter();
  const params = useSearchParams();
  const [view, setView] = useState<CommerceView | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const flushRef = useRef<(() => Promise<void>) | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const reload = useCallback(async () => {
    try {
      const next = await commerceRequest<CommerceView>("");
      setView(next);
      return next;
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : "No pudimos cargar tu tienda.");
      return null;
    }
  }, []);

  useEffect(() => {
    void reload().then((loaded) => {
      if (!loaded) return;
      if (loaded.status === "DISABLED") {
        router.replace("/dashboard/commerce");
        return;
      }
      const requested = Number(params.get("paso"));
      setStep(initialStep(loaded, Number.isInteger(requested) ? requested : null));
    });
    // Solo al entrar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Al cambiar de paso, el foco va al título: teclado y lector de pantalla
  // saben dónde están.
  useEffect(() => {
    if (step !== null) headingRef.current?.focus();
  }, [step]);

  const registerFlush = useCallback((flush: (() => Promise<void>) | null) => {
    flushRef.current = flush;
  }, []);

  if (loadError) {
    return (
      <p role="alert" className="text-sm text-[color:var(--panel-danger-text)]">
        {loadError}
      </p>
    );
  }
  if (!view || step === null) {
    return (
      <div className="flex justify-center py-16">
        <LoaderCircle className="h-6 w-6 animate-spin text-[color:var(--panel-accent)]" aria-label="Cargando" />
      </div>
    );
  }

  const delivery = view.store?.deliveryEnabled ?? false;
  const configured = view.status !== "SETUP_IN_PROGRESS";
  const furthest = configured ? COMMERCE_SETUP_STEPS : view.setupStep;
  const visibleSteps = STEP_TITLES.map((title, index) => index + 1).filter((s) => stepApplies(s, delivery));
  const position = visibleSteps.indexOf(step) + 1;

  async function goNext() {
    if (step === null) return;
    setBusy(true);
    setError(null);
    try {
      await flushRef.current?.();
      if (step === COMMERCE_SETUP_STEPS) {
        await commerceRequest("/finalize", { method: "POST" });
        router.push("/dashboard/commerce");
        router.refresh();
        return;
      }
      await commerceRequest(`/steps/${step}/complete`, { method: "POST" });
      const fresh = await reload();
      setStep(nextStep(step, fresh?.store?.deliveryEnabled ?? delivery));
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No pudimos continuar.");
    } finally {
      setBusy(false);
    }
  }

  async function goTo(target: number) {
    setError(null);
    try {
      await flushRef.current?.();
    } catch {
      // Lo que no se guardó queda marcado en el paso; se puede volver igual.
    }
    setStep(target);
  }

  const stepProps: StepProps = {
    view,
    reload,
    registerFlush,
    onSaveState: setSaveState,
    goTo: (s) => void goTo(s),
  };

  return (
    <div className="space-y-6">
      <header className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/dashboard/commerce"
            onClick={() => void flushRef.current?.().catch(() => undefined)}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[color:var(--panel-text-secondary)] hover:text-[color:var(--panel-text)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Guardar y salir
          </Link>
          <span
            aria-live="polite"
            className="inline-flex min-h-5 items-center gap-1.5 text-xs font-medium text-[color:var(--panel-text-muted)]"
          >
            {saveState === "saved" ? <CloudCheck className="h-4 w-4" aria-hidden="true" /> : null}
            {saveStateLabel(saveState)}
          </span>
        </div>

        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[color:var(--panel-accent)]">
            Tu tienda online · Paso {position} de {visibleSteps.length}
          </p>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="mt-1 text-[24px] font-bold text-[color:var(--panel-text)] outline-none"
          >
            {STEP_HEADINGS[step - 1]}
          </h1>
        </div>

        <nav aria-label="Pasos de la configuración">
          <ol className="flex gap-1.5">
            {visibleSteps.map((s) => {
              const done = s < furthest || (configured && view.steps[s - 1]?.complete);
              const current = s === step;
              const reachable = canJumpTo(s, furthest, delivery);
              return (
                <li key={s} className="min-w-0 flex-1">
                  <button
                    type="button"
                    disabled={!reachable || busy}
                    onClick={() => void goTo(s)}
                    aria-current={current ? "step" : undefined}
                    className="group flex w-full flex-col gap-1.5 text-left disabled:cursor-default"
                  >
                    <span
                      className={`h-1.5 w-full rounded-full transition-colors ${
                        current
                          ? "bg-[color:var(--panel-accent)]"
                          : done
                            ? "bg-[color:var(--panel-accent)]/45"
                            : "bg-[color:var(--panel-surface-muted)]"
                      }`}
                    />
                    <span
                      className={`hidden items-center gap-1 truncate text-xs font-semibold sm:flex ${
                        current ? "text-[color:var(--panel-text)]" : "text-[color:var(--panel-text-muted)]"
                      }`}
                    >
                      {done && !current ? <Check className="h-3 w-3 shrink-0" aria-hidden="true" /> : null}
                      {STEP_TITLES[s - 1]}
                    </span>
                    <span className="sr-only">
                      {STEP_TITLES[s - 1]}
                      {current ? ", paso actual" : done ? ", completo" : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      </header>

      <section aria-labelledby="commerce-step-title" key={step}>
        <span id="commerce-step-title" className="sr-only">
          {STEP_HEADINGS[step - 1]}
        </span>
        {step === 1 ? <StepIdentity {...stepProps} /> : null}
        {step === 2 ? <StepModes {...stepProps} /> : null}
        {step === 3 ? <StepNeighborhoods {...stepProps} /> : null}
        {step === 4 ? <StepOperation {...stepProps} /> : null}
        {step === 5 ? <StepPayments {...stepProps} /> : null}
        {step === 6 ? <StepSummary {...stepProps} /> : null}
      </section>

      {/* Espacio para el botón flotante de ayuda (abajo a la derecha): nunca tapa "Continuar". */}
      <footer className="sticky bottom-0 z-10 -mx-4 border-t border-[color:var(--panel-border)] bg-[color:var(--panel-canvas)]/95 px-4 pb-[4.75rem] pt-3 backdrop-blur sm:pb-3 sm:pr-56 md:-mx-6 md:pl-6">
        {error ? (
          <p role="alert" className="mb-2 text-sm text-[color:var(--panel-danger-text)]">
            {error}
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-3">
          <Button
            variant="secondary"
            onClick={() => void goTo(previousStep(step, delivery))}
            disabled={step === visibleSteps[0] || busy}
            leadingIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
          >
            Atrás
          </Button>
          <Button variant="primary" onClick={() => void goNext()} loading={busy} className="h-10 px-4">
            {step === COMMERCE_SETUP_STEPS ? "Guardar configuración de mi tienda" : "Continuar"}
            {step === COMMERCE_SETUP_STEPS ? null : <ArrowRight className="h-4 w-4" aria-hidden="true" />}
          </Button>
        </div>
      </footer>
    </div>
  );
}

const STEP_HEADINGS = [
  "¿Cómo se va a ver tu tienda?",
  "¿Cómo reciben sus pedidos tus clientes?",
  "¿En qué barrios hacés delivery?",
  "¿Cuándo recibís pedidos?",
  "¿Cómo vas a cobrar?",
  "Revisá tu tienda",
] as const;
