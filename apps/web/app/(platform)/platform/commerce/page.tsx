"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, CheckCircle2, RefreshCw } from "lucide-react";
import {
  ageLabel,
  OWNER_ACTION,
  repairFor,
  totalProblems,
  type IntegrityReport,
  type OpsSnapshot,
  type ProblemItem,
  type ProblemsResponse,
  type Repair,
} from "./problems-model";

/**
 * C3.5 — Flikker admin → Commerce: pedidos con problemas, salud del motor
 * y reparaciones explícitas (confirmadas, auditadas, idempotentes, por el motor).
 * Sin datos personales de compradores: solo números de pedido y motivos.
 */

interface BusinessRow {
  id: string;
  name: string;
}

function Metric({ label, value, warn }: { label: string; value: number | string; warn?: boolean }) {
  return (
    <div className={`rounded-xl border bg-white px-4 py-3 ${warn ? "border-amber-300" : "border-[#E8EAF0]"}`}>
      <p className="text-xs font-semibold uppercase tracking-wide text-[#64748B]">{label}</p>
      <p className={`mt-1 text-2xl font-bold tabular-nums ${warn ? "text-amber-700" : "text-[#0D1B2A]"}`}>{value}</p>
    </div>
  );
}

export default function PlatformCommercePage() {
  const [problems, setProblems] = useState<ProblemsResponse | null>(null);
  const [ops, setOps] = useState<OpsSnapshot | null>(null);
  const [integrity, setIntegrity] = useState<IntegrityReport | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [includeTest, setIncludeTest] = useState(false);
  const [confirming, setConfirming] = useState<{ repair: Repair; item: ProblemItem } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [p, o, i] = await Promise.all([
        fetch("/api/proxy/platform/commerce/problems", { cache: "no-store" }),
        fetch("/api/proxy/platform/commerce/ops", { cache: "no-store" }),
        fetch("/api/proxy/platform/commerce/integrity", { cache: "no-store" }),
      ]);
      if (!p.ok || !o.ok || !i.ok) throw new Error(String(p.status));
      setProblems((await p.json()) as ProblemsResponse);
      setOps((await o.json()) as OpsSnapshot);
      setIntegrity((await i.json()) as IntegrityReport);
    } catch {
      setError("No pudimos cargar el estado de Commerce. Probá de nuevo.");
    }
  }, []);

  useEffect(() => {
    void load();
    void fetch("/api/proxy/platform/businesses", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<BusinessRow[] | { businesses: BusinessRow[] }>) : []))
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : rows.businesses ?? [];
        setNames(Object.fromEntries(list.map((b) => [b.id, b.name])));
      })
      .catch(() => undefined);
  }, [load]);

  const groups = useMemo(
    () => (problems?.groups ?? []).map((g) => ({ ...g, items: g.items.filter((i) => includeTest || !i.test) })),
    [problems, includeTest],
  );
  const total = problems ? totalProblems(problems.groups, includeTest) : 0;

  async function run() {
    if (!confirming) return;
    setBusy(true);
    try {
      const res = await fetch(confirming.repair.path, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      setResult(
        res.ok
          ? `${confirming.repair.label} · pedido #${confirming.item.number}: ${JSON.stringify(body)}`
          : `No se pudo: ${typeof body.message === "string" ? body.message : res.status}`,
      );
      setConfirming(null);
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1180px]">
      <Link href="/platform" className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#5C6BC0] hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Volver
      </Link>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[#0D1B2A]">Commerce · Pedidos con problemas</h1>
          <p className="mt-1 max-w-[70ch] text-sm text-[#64748B]">
            Lo que el motor no pudo resolver solo. Cada reparación pasa por las reglas del motor, queda auditada y se puede repetir sin efectos dobles.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-[#334155]">
            <input type="checkbox" checked={includeTest} onChange={(e) => setIncludeTest(e.target.checked)} />
            Incluir pedidos de prueba
          </label>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#E8EAF0] bg-white px-3 text-sm font-semibold text-[#334155] hover:bg-[#F8FAFC]"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Actualizar
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      ) : null}
      {result ? (
        <p role="status" className="mt-4 break-words rounded-lg bg-[#EEF2FF] px-4 py-3 text-sm text-[#3730A3]">
          {result}
        </p>
      ) : null}

      {ops ? (
        <section aria-label="Salud del motor" className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">
          <Metric label="Problemas abiertos" value={total} warn={total > 0} />
          <Metric label="Outbox pendiente" value={ops.outbox.pending} warn={ops.outbox.lagging} />
          <Metric label="Atraso outbox" value={`${ops.outbox.oldestPendingSeconds} s`} warn={ops.outbox.lagging} />
          <Metric label="Eventos agotados" value={ops.outbox.dead} warn={ops.outbox.dead > 0} />
          <Metric label="Avisos 24 h (enviados)" value={ops.notifications24h.sent} />
          <Metric label="Avisos agotados 24 h" value={ops.notifications24h.dead} warn={ops.notifications24h.dead > 0} />
        </section>
      ) : null}

      {integrity ? (
        <section
          aria-label="Invariantes"
          className={`mt-4 flex items-start gap-2 rounded-xl border px-4 py-3 text-sm ${
            integrity.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          {integrity.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
          <span>
            {integrity.ok
              ? "Invariantes OK: ningún pedido con estados de pedido, pago y entrega contradictorios."
              : `Invariantes rotas: ${Object.entries(integrity.violations)
                  .map(([rule, ids]) => `${rule} (${ids.length})`)
                  .join(", ")}`}
          </span>
        </section>
      ) : null}

      <div className="mt-5 grid gap-4">
        {problems === null && !error ? <div className="h-40 animate-pulse rounded-xl bg-white" aria-busy="true" aria-label="Cargando" /> : null}
        {groups.map((g) => (
          <section key={g.key} aria-labelledby={`g-${g.key}`} className="rounded-xl border border-[#E8EAF0] bg-white">
            <header className="flex items-center justify-between gap-3 border-b border-[#E8EAF0] px-4 py-3">
              <h2 id={`g-${g.key}`} className="text-sm font-bold text-[#0D1B2A]">
                {g.title}
              </h2>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${g.items.length ? "bg-amber-100 text-amber-800" : "bg-[#F1F5F9] text-[#64748B]"}`}>
                {g.items.length}
              </span>
            </header>
            {g.items.length === 0 ? (
              <p className="px-4 py-3 text-sm text-[#64748B]">Nada pendiente.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="flk-table w-full text-sm">
                  <thead>
                    <tr className="text-left text-[12px] uppercase tracking-wide text-[#64748B]">
                      <th className="px-4 py-2">Negocio</th>
                      <th className="px-4 py-2">Pedido</th>
                      <th className="px-4 py-2">Hace</th>
                      <th className="px-4 py-2">Detalle</th>
                      <th className="px-4 py-2 text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.items.map((item) => {
                      const repair = repairFor(g.key, item);
                      return (
                        <tr key={`${item.orderId}-${item.refId ?? ""}`} className="border-t border-[#F1F5F9]">
                          <td className="px-4 py-2.5">{names[item.businessId] ?? item.businessId.slice(0, 8)}</td>
                          <td className="px-4 py-2.5 font-semibold tabular-nums">
                            #{item.number}
                            {item.test ? <span className="ml-1.5 rounded bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-800">prueba</span> : null}
                          </td>
                          <td className="px-4 py-2.5 tabular-nums text-[#475569]">{ageLabel(item.since, problems!.generatedAt)}</td>
                          <td className="max-w-[360px] px-4 py-2.5 text-[#475569]">{item.detail}</td>
                          <td className="px-4 py-2.5 text-right">
                            {repair ? (
                              <button
                                type="button"
                                onClick={() => setConfirming({ repair, item })}
                                className="inline-flex h-8 items-center rounded-lg bg-[#0D1B2A] px-3 text-xs font-semibold text-white hover:bg-[#1E293B]"
                              >
                                {repair.label}
                              </button>
                            ) : (
                              <span className="text-xs text-[#64748B]">{OWNER_ACTION[g.key] ?? "—"}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
      </div>

      {confirming ? (
        <div role="dialog" aria-modal="true" aria-labelledby="confirm-t" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-[440px] rounded-2xl bg-white p-5 shadow-xl">
            <h2 id="confirm-t" className="text-lg font-bold text-[#0D1B2A]">
              {confirming.repair.label} · pedido #{confirming.item.number}
            </h2>
            <p className="mt-2 text-sm text-[#475569]">{confirming.repair.explain}</p>
            <p className="mt-2 text-xs text-[#64748B]">Queda registrado en la auditoría con tu usuario.</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirming(null)} disabled={busy} className="h-9 rounded-lg border border-[#E8EAF0] px-4 text-sm font-semibold">
                Cancelar
              </button>
              <button type="button" onClick={() => void run()} disabled={busy} autoFocus className="h-9 rounded-lg bg-[#0D1B2A] px-4 text-sm font-semibold text-white disabled:opacity-50">
                {busy ? "Ejecutando…" : "Confirmar"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
