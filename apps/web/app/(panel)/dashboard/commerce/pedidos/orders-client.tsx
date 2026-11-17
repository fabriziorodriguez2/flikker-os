"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Banknote,
  Bike,
  CircleCheck,
  Clock,
  FlaskConical,
  MapPin,
  PauseCircle,
  Phone,
  PlayCircle,
  RefreshCw,
  Search,
  Settings2,
  ShoppingBag,
  Store,
  Undo2,
  Link2,
} from "lucide-react";
import Button from "@/components/ui/button";
import Switch from "@/components/ui/switch";
import { useRole } from "@/app/(panel)/role-context";
import { commerceRequest, COMMERCE_API } from "../configurar/setup-api";
import AlertsCenter, { LiveStatus } from "./alerts-center";
import {
  loadPlayed,
  mergeAlerts,
  savePlayed,
  saveSoundPreference,
  shouldPlay,
  unseenOrderIds,
  useSoundHint,
  type AlertsList,
  type OrderAlert,
} from "./alerts-model";
import { playChime, useOrderEvents } from "./use-order-events";
import {
  actOnOrder,
  confirmCash,
  decideRequest,
  getOrder,
  listOrders,
  markRefunded,
  OrdersApiError,
  updateOrderSettings,
} from "./orders-api";
import {
  actorLabel,
  ATTENTION_HELP,
  ATTENTION_LABELS,
  CLOSE_REASONS,
  dateTimeLabel,
  DECLINE_REASONS,
  eventLabel,
  money,
  PAYMENT_METHOD_LABELS,
  paidCloseWarning,
  paymentTone,
  splitActions,
  statusTone,
  timeLabel,
  VIEWS,
  waitingLabel,
  type OrderAction,
  type OrderDetail,
  type OrderRequest,
  type OrderSettings,
  type OrdersList,
  type OrderSummary,
  type OrderView,
  type Tone,
} from "./orders-model";

/** Respaldo por consulta: cada 15 s sin tiempo real; cada 60 s con él. */
const POLL_MS = 15_000;
const POLL_LIVE_MS = 60_000;

const TONE: Record<Tone, string> = {
  accent: "border-[color:var(--panel-accent)]/30 bg-[color:var(--panel-accent-soft)] text-[color:var(--panel-accent)]",
  info: "border-[color:var(--panel-info-border)] bg-[color:var(--panel-info-bg)] text-[color:var(--panel-info-text)]",
  success: "border-[color:var(--panel-success-border)] bg-[color:var(--panel-success-bg)] text-[color:var(--panel-success-text)]",
  warning: "border-[color:var(--panel-warning-border)] bg-[color:var(--panel-warning-bg)] text-[color:var(--panel-warning-text)]",
  danger: "border-[color:var(--panel-danger-border)] bg-[color:var(--panel-danger-bg)] text-[color:var(--panel-danger-text)]",
  neutral: "border-[color:var(--panel-border)] bg-[color:var(--panel-surface-muted)] text-[color:var(--panel-text-secondary)]",
};

function Chip({ tone, children, className = "" }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-semibold leading-5 ${TONE[tone]} ${className}`}>
      {children}
    </span>
  );
}

function Alert({ tone = "warning", children, role = "status" }: { tone?: "warning" | "danger" | "info"; children: ReactNode; role?: "status" | "alert" }) {
  return (
    <div role={role} className={`flex gap-2 rounded-[var(--panel-radius-control)] border px-3 py-2.5 text-sm leading-snug ${TONE[tone]}`}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

// ── Diálogo genérico ──────────────────────────────────────────────────────

function Dialog({
  title,
  children,
  onClose,
  busy,
  footer,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy: boolean;
  footer: ReactNode;
}) {
  const id = useId();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);
  return (
    <div
      role="presentation"
      onClick={busy ? undefined : onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-[color:var(--panel-text)]/30 sm:items-center sm:p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] w-full overflow-y-auto rounded-t-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-5 sm:max-w-md sm:rounded-[var(--panel-radius-card)]"
      >
        <h2 id={`${id}-t`} className="text-base font-semibold text-[color:var(--panel-text)]">
          {title}
        </h2>
        <div className="mt-3 grid gap-3 text-sm text-[color:var(--panel-text-secondary)]">{children}</div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{footer}</div>
      </div>
    </div>
  );
}

const selectClass =
  "h-10 w-full rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] px-3 text-sm text-[color:var(--panel-text)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]";

// ── Rechazar / cancelar ───────────────────────────────────────────────────

function CloseOrderDialog({
  detail,
  action,
  onDone,
  onClose,
}: {
  detail: OrderDetail;
  action: OrderAction;
  onDone: (next: OrderDetail) => void;
  onClose: () => void;
}) {
  const kind = action.action === "REJECT" ? "REJECT" : "CANCEL";
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [restock, setRestock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const warning = paidCloseWarning(detail, (v) => money(v, detail.totals.currency));

  async function submit() {
    if (!reason) {
      setError("Elegí un motivo.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onDone(await actOnOrder(detail.id, { action: action.action, version: detail.version, reason, note: note.trim() || undefined, restock }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo.");
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={kind === "REJECT" ? `Rechazar el pedido #${detail.number}` : `Cancelar el pedido #${detail.number}`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy} autoFocus>
            Volver
          </Button>
          <Button variant="danger" onClick={submit} loading={busy}>
            {kind === "REJECT" ? "Rechazar pedido" : "Cancelar pedido"}
          </Button>
        </>
      }
    >
      {warning ? <Alert tone="danger">{warning}</Alert> : null}
      <label htmlFor={`${id}-r`} className="font-semibold text-[color:var(--panel-text)]">
        Motivo
      </label>
      <select id={`${id}-r`} className={selectClass} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={Boolean(error && !reason)}>
        <option value="">Elegí un motivo</option>
        {CLOSE_REASONS.filter((r) => r.for.includes(kind)).map((r) => (
          <option key={r.code} value={r.code}>
            {r.label}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-n`} className="font-semibold text-[color:var(--panel-text)]">
        Nota interna (opcional)
      </label>
      <textarea
        id={`${id}-n`}
        rows={2}
        maxLength={300}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className={`${selectClass} h-auto py-2`}
      />
      {action.asksRestock ? (
        <label className="flex cursor-pointer items-start gap-2.5">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={restock} onChange={(e) => setRestock(e.target.checked)} />
          <span>
            <span className="font-semibold text-[color:var(--panel-text)]">Devolver las unidades al stock</span>
            <span className="block text-xs">Dejalo sin marcar si ya se prepararon (una comida hecha no vuelve).</span>
          </span>
        </label>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm font-medium text-[color:var(--panel-danger-text)]">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

// ── Solicitud del comprador ───────────────────────────────────────────────

function RequestCard({ detail, request, onDone }: { detail: OrderDetail; request: OrderRequest; onDone: (next: OrderDetail) => void }) {
  const [mode, setMode] = useState<"idle" | "decline">("idle");
  const [legalBasis, setLegalBasis] = useState("");
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const type = request.type === "CANCELLATION" ? "Cancelación" : request.type === "RETURN" ? "Devolución" : "Arrepentimiento";

  async function decide(decision: "ACCEPT" | "DECLINE") {
    if (decision === "DECLINE" && (!legalBasis || !response.trim())) {
      setError("Elegí el motivo y escribí la respuesta para el comprador.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onDone(
        await decideRequest(detail.id, request.id, {
          decision,
          version: detail.version,
          ...(decision === "DECLINE" ? { legalBasis, response: response.trim() } : response.trim() ? { response: response.trim() } : {}),
        }),
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="grid gap-2 rounded-[var(--panel-radius-control)] border border-[color:var(--panel-border)] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-[color:var(--panel-text)]">{type}</span>
        <Chip tone={request.status === "OPEN" ? "accent" : request.status === "ACCEPTED" ? "success" : "neutral"}>
          {request.status === "OPEN" ? "Pendiente" : request.status === "ACCEPTED" ? "Aceptada" : "Rechazada"}
        </Chip>
        {request.outOfTerm ? <Chip tone="warning">Fuera de plazo (solo informa)</Chip> : null}
        <span className="text-xs text-[color:var(--panel-text-muted)]">Comprobante {request.receiptNumber}</span>
      </div>
      {request.buyerMessage ? <p className="text-sm text-[color:var(--panel-text-secondary)]">“{request.buyerMessage}”</p> : null}
      {request.storeResponse ? <p className="text-xs text-[color:var(--panel-text-muted)]">Respuesta: {request.storeResponse}</p> : null}
      {request.canDecide ? (
        mode === "decline" ? (
          <div className="grid gap-2">
            <label htmlFor={`${id}-b`} className="text-xs font-semibold text-[color:var(--panel-text)]">
              Motivo del rechazo
            </label>
            <select id={`${id}-b`} className={selectClass} value={legalBasis} onChange={(e) => setLegalBasis(e.target.value)}>
              <option value="">Elegí un motivo</option>
              {DECLINE_REASONS.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </select>
            <label htmlFor={`${id}-m`} className="text-xs font-semibold text-[color:var(--panel-text)]">
              Respuesta para el comprador
            </label>
            <textarea id={`${id}-m`} rows={2} maxLength={500} className={`${selectClass} h-auto py-2`} value={response} onChange={(e) => setResponse(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setMode("idle")} disabled={busy}>
                Volver
              </Button>
              <Button size="sm" variant="danger" onClick={() => decide("DECLINE")} loading={busy}>
                Rechazar solicitud
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={() => decide("ACCEPT")} loading={busy}>
              Aceptar solicitud
            </Button>
            <Button size="sm" onClick={() => setMode("decline")} disabled={busy}>
              Rechazar…
            </Button>
          </div>
        )
      ) : null}
      {error ? (
        <p role="alert" className="text-xs font-medium text-[color:var(--panel-danger-text)]">
          {error}
        </p>
      ) : null}
    </li>
  );
}

// ── Tarjeta de la bandeja ─────────────────────────────────────────────────

export function OrderCard({
  order,
  serverTime,
  selected,
  onOpen,
  unseen = false,
}: {
  order: OrderSummary;
  serverTime: string;
  selected: boolean;
  onOpen: () => void;
  unseen?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={selected ? "true" : undefined}
      className={`grid w-full gap-2 rounded-[var(--panel-radius-card)] border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
        selected
          ? "border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)]"
          : order.late
            ? "border-[color:var(--panel-danger-border)] bg-[color:var(--panel-surface)] hover:bg-[color:var(--panel-surface-subtle)]"
            : "border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] hover:bg-[color:var(--panel-surface-subtle)]"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2">
            {unseen ? (
              <span className="inline-flex h-2.5 w-2.5 rounded-full bg-[color:var(--panel-danger-text)]" aria-hidden="true" />
            ) : null}
            <span className="text-lg font-bold tabular-nums text-[color:var(--panel-text)]">#{order.number}</span>
            {unseen ? <span className="sr-only">(aviso sin ver)</span> : null}
            {order.test ? (
              <Chip tone="neutral">
                <FlaskConical className="h-3 w-3" aria-hidden="true" />
                Prueba
              </Chip>
            ) : null}
          </p>
          <p className="truncate text-sm font-medium text-[color:var(--panel-text)]">{order.buyerName}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-sm font-semibold tabular-nums text-[color:var(--panel-text)]">{money(order.total, order.currency)}</p>
          <p className={`flex items-center justify-end gap-1 text-xs ${order.late ? "font-semibold text-[color:var(--panel-danger-text)]" : "text-[color:var(--panel-text-secondary)]"}`}>
            <Clock className="h-3 w-3" aria-hidden="true" />
            {waitingLabel(order.placedAt, serverTime)}
            {order.late ? <span className="sr-only"> (demorado)</span> : null}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Chip tone={statusTone(order.status)}>{order.statusLabel}</Chip>
        <Chip tone={paymentTone(order.paymentStatus)}>
          <Banknote className="h-3 w-3" aria-hidden="true" />
          {order.paymentLabel}
        </Chip>
        <Chip tone="neutral">
          {order.fulfillment === "PICKUP" ? <Store className="h-3 w-3" aria-hidden="true" /> : <Bike className="h-3 w-3" aria-hidden="true" />}
          {order.fulfillment === "PICKUP" ? "Retiro" : order.neighborhood ? `Delivery · ${order.neighborhood}` : "Delivery"}
        </Chip>
        {order.needsAttention ? (
          <Chip tone="danger">
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            {ATTENTION_LABELS[order.needsAttention] ?? "Revisar"}
          </Chip>
        ) : null}
      </div>
    </button>
  );
}

// ── Detalle ───────────────────────────────────────────────────────────────

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="grid gap-2 border-t border-[color:var(--panel-border)] pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[color:var(--panel-text)]">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function OrderDetailView({
  detail,
  role,
  onChange,
  onBack,
  onConflict,
}: {
  detail: OrderDetail;
  role: string | null;
  onChange: (next: OrderDetail) => void;
  onBack: () => void;
  onConflict: (message: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState<OrderAction | null>(null);
  const [cashOpen, setCashOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const { primary, secondary } = splitActions(detail.actions);
  const currency = detail.totals.currency;
  const m = (v: string) => money(v, currency);

  async function run(key: string, fn: () => Promise<OrderDetail>) {
    setBusy(key);
    setError(null);
    try {
      onChange(await fn());
    } catch (caught) {
      if (caught instanceof OrdersApiError && caught.code === "ORDER_CHANGED") onConflict(caught.message);
      else setError(caught instanceof Error ? caught.message : "No se pudo completar la acción.");
    } finally {
      setBusy(null);
    }
  }

  const address = detail.deliveryAddress;
  const attention = detail.needsAttention;

  return (
    <article aria-labelledby="order-detail-title" className="grid gap-4 pb-28 lg:pb-0">
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={onBack}
          className="mt-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[color:var(--panel-border)] lg:hidden"
          aria-label="Volver a la lista de pedidos"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 id="order-detail-title" className="flex flex-wrap items-center gap-2 text-xl font-bold text-[color:var(--panel-text)]">
            Pedido #{detail.number}
            {detail.test ? (
              <Chip tone="neutral">
                <FlaskConical className="h-3 w-3" aria-hidden="true" />
                De prueba
              </Chip>
            ) : null}
          </h2>
          <p className="text-sm text-[color:var(--panel-text-muted)]">
            Recibido {dateTimeLabel(detail.times.placedAt!)} · {detail.fulfillment === "PICKUP" ? "Retiro en el local" : "Delivery"}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Chip tone={statusTone(detail.status)}>{detail.statusLabel}</Chip>
            {detail.late ? <Chip tone="danger">Esperando respuesta</Chip> : null}
          </div>
        </div>
      </div>

      {attention ? (
        <Alert tone="danger" role="alert">
          <p className="font-semibold">{ATTENTION_LABELS[attention] ?? "Necesita atención"}</p>
          <p className="mt-0.5">{ATTENTION_HELP[attention] ?? "Revisá este pedido."}</p>
        </Alert>
      ) : null}
      {detail.close ? (
        <Alert tone="info">
          {detail.statusLabel}: {detail.close.label}
          {detail.close.note ? ` — ${detail.close.note}` : ""}
        </Alert>
      ) : null}
      {error ? (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      ) : null}

      {/* Acciones operativas: un botón principal por estado. En el celular quedan fijas abajo. */}
      {primary.length || secondary.length ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-3 pb-[max(12px,env(safe-area-inset-bottom))] lg:static lg:z-auto lg:border-0 lg:bg-transparent lg:p-0">
          <div className="mx-auto flex max-w-[640px] flex-wrap gap-2">
            {primary.map((a) => (
              <Button
                key={a.action}
                variant="primary"
                className="h-11 flex-1 text-base lg:h-9 lg:flex-none lg:text-sm"
                disabled={!a.enabled || busy !== null}
                loading={busy === a.action}
                title={!a.enabled && a.action === "COMPLETE" ? "Registrá el cobro antes de completar" : undefined}
                onClick={() => run(a.action, () => actOnOrder(detail.id, { action: a.action, version: detail.version }))}
              >
                {a.label}
              </Button>
            ))}
            {secondary.map((a) => (
              <Button key={a.action} variant="secondary" className="h-11 lg:h-9" disabled={busy !== null} onClick={() => setClosing(a)}>
                {a.action === "REJECT" ? "Rechazar…" : "Cancelar…"}
              </Button>
            ))}
          </div>
          {primary.some((a) => a.action === "COMPLETE" && !a.enabled) ? (
            <p className="mx-auto mt-1.5 max-w-[640px] text-xs text-[color:var(--panel-text-muted)]">Para completar, primero registrá el cobro.</p>
          ) : null}
        </div>
      ) : null}

      {/* El dinero, siempre aparte de la operación. */}
      <section aria-label="Pago" className="grid gap-2 rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface-subtle)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[color:var(--panel-text)]">
            <Banknote className="h-4 w-4" aria-hidden="true" />
            Pago
          </h3>
          <Chip tone={paymentTone(detail.payment.status)}>{detail.payment.label}</Chip>
        </div>
        <p className="text-sm text-[color:var(--panel-text-secondary)]">
          {PAYMENT_METHOD_LABELS[detail.payment.method] ?? detail.payment.method} · <span className="font-semibold tabular-nums">{m(detail.totals.total)}</span>
        </p>
        {detail.payment.paidAt ? (
          <p className="text-xs text-[color:var(--panel-text-muted)]">
            Cobrado {dateTimeLabel(detail.payment.paidAt)}
            {detail.payment.confirmedBy ? ` · registró ${detail.payment.confirmedBy}` : ""}
          </p>
        ) : null}
        {detail.payment.refundedAt ? (
          <p className="text-xs text-[color:var(--panel-text-muted)]">
            Devolución registrada {dateTimeLabel(detail.payment.refundedAt)}
            {detail.payment.refundedBy ? ` por ${detail.payment.refundedBy}` : ""}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {detail.payment.canConfirmCash ? (
            <Button size="sm" variant="primary" leadingIcon={<Banknote className="h-3.5 w-3.5" />} onClick={() => setCashOpen(true)} disabled={busy !== null}>
              Registrar cobro en efectivo
            </Button>
          ) : null}
          {detail.payment.canMarkRefunded ? (
            <Button size="sm" leadingIcon={<Undo2 className="h-3.5 w-3.5" />} onClick={() => setRefundOpen(true)} disabled={busy !== null}>
              Marcar devolución hecha
            </Button>
          ) : null}
        </div>
        {!detail.payment.canConfirmCash && detail.payment.cash && detail.payment.status === "PENDING" && detail.payment.cashBlockedReason ? (
          <p className="text-xs text-[color:var(--panel-text-muted)]">{detail.payment.cashBlockedReason}</p>
        ) : null}
      </section>

      <Section title={`Productos (${detail.items.reduce((n, i) => n + i.quantity, 0)})`}>
        <ul className="grid gap-2">
          {detail.items.map((i) => (
            <li key={i.id} className="flex justify-between gap-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-[color:var(--panel-text)]">
                  <span className="tabular-nums">{i.quantity} ×</span> {i.productName}
                  {i.variantName ? ` · ${i.variantName}` : ""}
                </p>
                {i.options.length ? <p className="text-xs text-[color:var(--panel-text-muted)]">{i.options.map((o) => o.name).join(" · ")}</p> : null}
              </div>
              <span className="shrink-0 tabular-nums text-[color:var(--panel-text)]">{m(i.lineTotal)}</span>
            </li>
          ))}
        </ul>
        <dl className="grid gap-1 border-t border-dashed border-[color:var(--panel-border)] pt-2 text-sm">
          <div className="flex justify-between">
            <dt className="text-[color:var(--panel-text-muted)]">Subtotal</dt>
            <dd className="tabular-nums">{m(detail.totals.subtotal)}</dd>
          </div>
          {detail.fulfillment === "DELIVERY" ? (
            <div className="flex justify-between">
              <dt className="text-[color:var(--panel-text-muted)]">Envío</dt>
              <dd className="tabular-nums">{Number(detail.totals.deliveryFee) ? m(detail.totals.deliveryFee) : "Gratis"}</dd>
            </div>
          ) : null}
          <div className="flex justify-between font-semibold text-[color:var(--panel-text)]">
            <dt>Total</dt>
            <dd className="tabular-nums">{m(detail.totals.total)}</dd>
          </div>
        </dl>
        {detail.notes ? (
          <p className="rounded-[var(--panel-radius-control)] bg-[color:var(--panel-warning-bg)] px-3 py-2 text-sm text-[color:var(--panel-warning-text)]">Nota del comprador: {detail.notes}</p>
        ) : null}
      </Section>

      <Section title="Comprador">
        <p className="text-sm font-medium text-[color:var(--panel-text)]">
          {detail.buyer.name}
          {detail.buyer.guest ? <span className="ml-2 text-xs font-normal text-[color:var(--panel-text-muted)]">Invitado</span> : null}
        </p>
        {detail.buyer.masked ? (
          <p className="text-sm text-[color:var(--panel-text-muted)]">{detail.buyer.phone} (tu rol ve el contacto oculto)</p>
        ) : (
          <a href={`tel:${detail.buyer.phone}`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-[color:var(--panel-accent)] underline-offset-2 hover:underline">
            <Phone className="h-3.5 w-3.5" aria-hidden="true" />
            {detail.buyer.phone}
          </a>
        )}
        {detail.buyer.email ? <p className="text-sm text-[color:var(--panel-text-secondary)]">{detail.buyer.email}</p> : null}
      </Section>

      {address ? (
        <Section title="Entrega">
          <p className="flex gap-1.5 text-sm text-[color:var(--panel-text)]">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {address.text}
              {address.apartment ? ` · ${address.apartment}` : ""}
              {address.neighborhood ? <span className="block text-[color:var(--panel-text-muted)]">Barrio {address.neighborhood.name}</span> : null}
            </span>
          </p>
          {address.instructions ? <p className="text-sm text-[color:var(--panel-text-secondary)]">Indicaciones: {address.instructions}</p> : null}
          <a
            href={`https://www.openstreetmap.org/?mlat=${address.lat}&mlon=${address.lng}#map=17/${address.lat}/${address.lng}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold text-[color:var(--panel-accent)] underline-offset-2 hover:underline"
          >
            Ver el punto en el mapa
          </a>
        </Section>
      ) : null}

      {detail.requests.length ? (
        <Section title="Solicitudes del comprador">
          <ul className="grid gap-2">
            {detail.requests.map((r) => (
              <RequestCard key={r.id} detail={detail} request={r} onDone={onChange} />
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Historial">
        <ol className="grid gap-2">
          {detail.events.map((e) => (
              <li key={e.id} className="flex gap-3 text-sm">
                <span className="w-12 shrink-0 tabular-nums text-[color:var(--panel-text-muted)]">{timeLabel(e.createdAt)}</span>
                <span className="min-w-0 text-[color:var(--panel-text)]">
                  {eventLabel(e, detail.fulfillment)}
                  <span className="text-[color:var(--panel-text-muted)]"> · {actorLabel(e)}</span>
                </span>
              </li>
          ))}
        </ol>
      </Section>

      {closing ? (
        <CloseOrderDialog
          detail={detail}
          action={closing}
          onClose={() => setClosing(null)}
          onDone={(next) => {
            setClosing(null);
            onChange(next);
          }}
        />
      ) : null}
      {cashOpen ? (
        <Dialog
          title={`¿Recibiste ${m(detail.totals.total)} en efectivo?`}
          busy={busy === "cash"}
          onClose={() => setCashOpen(false)}
          footer={
            <>
              <Button onClick={() => setCashOpen(false)} disabled={busy === "cash"} autoFocus>
                Todavía no
              </Button>
              <Button
                variant="primary"
                loading={busy === "cash"}
                onClick={async () => {
                  await run("cash", () => confirmCash(detail.id));
                  setCashOpen(false);
                }}
              >
                Sí, lo cobré
              </Button>
            </>
          }
        >
          <p>Confirmalo solo cuando tengas el dinero en la mano. Queda registrado con tu nombre y la hora, y no cambia el estado del pedido.</p>
        </Dialog>
      ) : null}
      {refundOpen ? (
        <Dialog
          title="¿Ya devolviste el dinero?"
          busy={busy === "refund"}
          onClose={() => setRefundOpen(false)}
          footer={
            <>
              <Button onClick={() => setRefundOpen(false)} disabled={busy === "refund"} autoFocus>
                Todavía no
              </Button>
              <Button
                variant="primary"
                loading={busy === "refund"}
                onClick={async () => {
                  await run("refund", () => markRefunded(detail.id, detail.version));
                  setRefundOpen(false);
                }}
              >
                Sí, ya lo devolví
              </Button>
            </>
          }
        >
          <p>Flikker no mueve dinero: registrá la devolución solo si ya se la hiciste al comprador ({m(detail.totals.total)}).</p>
        </Dialog>
      ) : null}
      {role !== "VIEWER" ? <TrackingLink orderId={detail.id} /> : null}
      {role === "VIEWER" ? <p className="text-xs text-[color:var(--panel-text-muted)]">Tu rol puede ver los pedidos, pero no cambiarlos.</p> : null}
    </article>
  );
}

// ── Cabecera: pausa y configuración ───────────────────────────────────────

function PauseControl({ settings, canManage, onChanged }: { settings: OrderSettings; canManage: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pause = settings.pause;

  async function send(body: { paused: boolean; minutes?: number | null }) {
    setBusy(true);
    setError(null);
    try {
      await commerceRequest("/orders-pause", { method: "PATCH", body });
      setOpen(false);
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative flex flex-wrap items-center gap-2">
      <Chip tone={pause.paused ? "warning" : "success"}>
        {pause.paused ? <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" /> : <PlayCircle className="h-3.5 w-3.5" aria-hidden="true" />}
        {pause.paused ? (pause.until ? `Pausado hasta las ${timeLabel(pause.until)}` : "Pedidos pausados") : "Recibiendo pedidos"}
      </Chip>
      {canManage ? (
        pause.paused ? (
          <Button size="sm" onClick={() => send({ paused: false })} loading={busy}>
            Reanudar
          </Button>
        ) : (
          <Button size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} disabled={busy}>
            Pausar…
          </Button>
        )
      ) : null}
      {open ? (
        <div className="absolute right-0 top-10 z-20 grid w-56 gap-1 rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-2 shadow-lg">
          {[
            { m: 30, l: "30 minutos" },
            { m: 60, l: "1 hora" },
            { m: 120, l: "2 horas" },
            { m: null, l: "Hasta que lo reactive" },
          ].map((o) => (
            <button
              key={o.l}
              type="button"
              disabled={busy}
              onClick={() => send({ paused: true, minutes: o.m })}
              className="rounded-[var(--panel-radius-control)] px-3 py-2 text-left text-sm hover:bg-[color:var(--panel-surface-muted)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)]"
            >
              {o.l}
            </button>
          ))}
          <p className="px-3 pb-1 text-xs text-[color:var(--panel-text-muted)]">Los pedidos ya recibidos siguen su curso.</p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="w-full text-xs text-[color:var(--panel-danger-text)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Enlace de seguimiento para reenviarle al comprador. Generarlo invalida el
 * anterior (el enlace es la llave del pedido): se muestra una sola vez.
 */
function TrackingLink({ orderId }: { orderId: string }) {
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <section className="grid gap-2 border-t border-[color:var(--panel-border)] pt-4">
      <h3 className="text-sm font-semibold text-[color:var(--panel-text)]">Seguimiento del comprador</h3>
      {link ? (
        <>
          <p className="break-all rounded-[var(--panel-radius-control)] bg-[color:var(--panel-surface-subtle)] px-3 py-2 font-mono text-xs text-[color:var(--panel-text)]">{link}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link);
                  setCopied(true);
                } catch {
                  setCopied(false);
                }
              }}
            >
              {copied ? "Copiado" : "Copiar enlace"}
            </Button>
            <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center text-xs font-semibold text-[color:var(--panel-accent)] hover:underline">
              Abrir
            </a>
          </div>
          <p className="text-xs text-[color:var(--panel-text-muted)]">El enlace anterior dejó de funcionar. Compartilo solo con el comprador.</p>
        </>
      ) : (
        <>
          <p className="text-xs text-[color:var(--panel-text-muted)]">Si el comprador perdió su enlace, generá uno nuevo y mandáselo. El anterior deja de funcionar. Antes, verificá que quien lo pide es el comprador (nombre, qué pidió y el teléfono del pedido): el enlace muestra el pedido.</p>
          <div>
            <Button
              size="sm"
              leadingIcon={<Link2 className="h-3.5 w-3.5" />}
              loading={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const res = await fetch(`${COMMERCE_API}/orders/${orderId}/tracking-link`, { method: "POST", cache: "no-store" });
                  if (!res.ok) throw new Error();
                  const data = (await res.json()) as { url: string };
                  setLink(data.url.startsWith("/") ? `${window.location.origin}${data.url}` : data.url);
                } catch {
                  setError("No pudimos generar el enlace.");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Generar enlace nuevo
            </Button>
          </div>
          {error ? <p role="alert" className="text-xs text-[color:var(--panel-danger-text)]">{error}</p> : null}
        </>
      )}
    </section>
  );
}

interface OpsSnapshot {
  outbox: { pending: number; processing: number; dead: number; reprocessed: number; oldestPendingSeconds: number; lagging: boolean };
  notifications24h: { sent: number; failed: number; dead: number; skipped: number; pending: number };
  orders: { needingIntervention: number; expired24h: number; waitingAcceptance: number };
  alertsOpen: number;
}

/** Salud de los avisos (dueño y administradores). */
function OpsCard() {
  const [ops, setOps] = useState<OpsSnapshot | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${COMMERCE_API}/orders/ops`, { cache: "no-store", signal: controller.signal })
      .then((r) => (r.ok ? (r.json() as Promise<OpsSnapshot>) : null))
      .then(setOps)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  if (!ops) return null;
  const rows: [string, string | number][] = [
    ["Eventos esperando", ops.outbox.pending + ops.outbox.processing],
    ["Avisos enviados (24 h)", ops.notifications24h.sent],
    ["Avisos fallidos (24 h)", ops.notifications24h.failed + ops.notifications24h.dead],
    ["Avisos no enviados a propósito (24 h)", ops.notifications24h.skipped],
    ["Pedidos que necesitan intervención", ops.orders.needingIntervention],
    ["Vencidos (24 h)", ops.orders.expired24h],
  ];
  return (
    <section className="grid gap-2 rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-4">
      <h2 className="text-sm font-semibold text-[color:var(--panel-text)]">Estado de los avisos</h2>
      {ops.outbox.lagging || ops.outbox.dead ? (
        <Alert tone="warning">
          {ops.outbox.lagging ? `Los avisos vienen atrasados (${Math.round(ops.outbox.oldestPendingSeconds / 60)} min). ` : ""}
          {ops.outbox.dead ? `${ops.outbox.dead} eventos necesitan revisión de Flikker.` : ""}
        </Alert>
      ) : (
        <p className="text-xs text-[color:var(--panel-success-text)]">Los avisos están al día.</p>
      )}
      <dl className="grid gap-1 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-[color:var(--panel-text-secondary)]">{label}</dt>
            <dd className="font-semibold tabular-nums text-[color:var(--panel-text)]">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-[color:var(--panel-text-muted)]">En esta etapa ningún email sale de verdad: se simulan.</p>
    </section>
  );
}

async function fetchAlerts(signal: AbortSignal): Promise<AlertsList | null> {
  try {
    const res = await fetch(`${COMMERCE_API}/orders/alerts`, { cache: "no-store", signal });
    return res.ok ? ((await res.json()) as AlertsList) : null;
  } catch {
    return null; // el respaldo vuelve a intentar
  }
}

function postRead(ids: string[] | "all") {
  return fetch(`${COMMERCE_API}/orders/alerts/read`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ids === "all" ? { all: true } : { ids }),
  }).catch(() => undefined);
}

function SettingsPanel({ settings, onSaved }: { settings: OrderSettings; onSaved: (s: OrderSettings) => void }) {
  const [timeout, setTimeoutMin] = useState(settings.acceptanceTimeoutMinutes);
  const [alert, setAlert] = useState(settings.attentionAlertMinutes);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const id = useId();

  async function save(patch: Parameters<typeof updateOrderSettings>[0]) {
    setBusy(true);
    setMessage(null);
    try {
      onSaved(await updateOrderSettings(patch));
      setMessage({ tone: "ok", text: "Guardado." });
    } catch (caught) {
      setMessage({ tone: "error", text: caught instanceof Error ? caught.message : "No se pudo guardar." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`${id}-t`} className="grid gap-3 rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-4">
      <h2 id={`${id}-t`} className="text-sm font-semibold text-[color:var(--panel-text)]">
        Tiempos y permisos de los pedidos
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          <span className="font-medium text-[color:var(--panel-text)]">Avisar si un pedido espera más de</span>
          <select className={selectClass} value={alert} onChange={(e) => setAlert(Number(e.target.value))}>
            {[3, 5, 10, 15].map((n) => (
              <option key={n} value={n}>
                {n} minutos
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-medium text-[color:var(--panel-text)]">Un pedido sin cobrar vence a los</span>
          <select className={selectClass} value={timeout} onChange={(e) => setTimeoutMin(Number(e.target.value))}>
            {[10, 15, 20, 30, 45, 60].map((n) => (
              <option key={n} value={n}>
                {n} minutos sin respuesta
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-xs text-[color:var(--panel-text-muted)]">Un pedido cobrado nunca vence solo. Cambiar los tiempos no afecta los pedidos ya recibidos.</p>
      <div>
        <Button size="sm" variant="primary" loading={busy} onClick={() => save({ acceptanceTimeoutMinutes: timeout, attentionAlertMinutes: alert })}>
          Guardar tiempos
        </Button>
      </div>
      <div className="flex items-start justify-between gap-3 border-t border-[color:var(--panel-border)] pt-3">
        <div>
          <p className="text-sm font-medium text-[color:var(--panel-text)]">Los operadores pueden registrar cobros en efectivo</p>
          <p className="text-xs text-[color:var(--panel-text-muted)]">Siempre pueden el dueño y los administradores. Cada cobro queda con nombre y hora.</p>
        </div>
        <Switch
          checked={settings.operatorsCanConfirmCash}
          disabled={busy}
          onCheckedChange={() => save({ operatorsCanConfirmCash: !settings.operatorsCanConfirmCash })}
          label="Los operadores pueden registrar cobros en efectivo"
        />
      </div>
      {message ? (
        <p role={message.tone === "error" ? "alert" : "status"} className={`text-xs ${message.tone === "error" ? "text-[color:var(--panel-danger-text)]" : "text-[color:var(--panel-success-text)]"}`}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}

// ── Pantalla ──────────────────────────────────────────────────────────────

export default function OrdersClient() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { role } = useRole();
  const canManage = role === "OWNER" || role === "ADMIN";
  const selectedId = params.get("pedido");

  const [view, setView] = useState<OrderView>("new");
  const [fulfillment, setFulfillment] = useState<"PICKUP" | "DELIVERY" | null>(null);
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [list, setList] = useState<OrdersList | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [tick, setTick] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const [alerts, setAlerts] = useState<AlertsList>({ alerts: [], unread: 0, open: 0, lastSeq: 0 });
  const [soundOn, setSoundOn] = useState(false);
  const [toast, setToast] = useState<OrderAlert | null>(null);
  const audio = useRef<AudioContext | null>(null);
  // Lo que ya sonó en esta pestaña (sobrevive a recargas de la misma sesión).
  const [played] = useState(() => loadPlayed());
  // El sonido arranca apagado: se activa expresamente (los navegadores exigen un clic).
  const soundHint = useSoundHint();

  const onAlert = useCallback(
    (alert: OrderAlert) => {
      setAlerts((prev) => {
        const merged = mergeAlerts(prev.alerts, [alert]);
        return { ...prev, alerts: merged, unread: merged.filter((a) => a.state === "NEW").length };
      });
      if (alert.state === "NEW") setToast(alert);
      if (shouldPlay(alert, played, soundOn && audio.current !== null)) {
        playChime(audio.current);
      }
      // Una alerta nunca suena dos veces (reconexión, respaldo o recarga de la pestaña).
      played.add(alert.id);
      savePlayed(played);
      setTick((t) => t + 1);
    },
    [soundOn, played],
  );

  const stream = useOrderEvents({
    onAlert,
    onOrdersChanged: () => setTick((t) => t + 1),
    onReconnect: () => {
      // Al reconectar se recupera el estado desde la base (bandeja y avisos).
      setTick((t) => t + 1);
    },
  });

  useEffect(() => {
    const controller = new AbortController();
    fetchAlerts(controller.signal).then((data) => {
      if (data) setAlerts(data);
    });
    return () => controller.abort();
  }, [tick]);

  const toggleSound = () => {
    const next = !soundOn;
    if (next && !audio.current) {
      try {
        audio.current = new AudioContext();
      } catch {
        audio.current = null;
      }
    }
    if (next) {
      void audio.current?.resume();
      playChime(audio.current);
    }
    setSoundOn(next);
    saveSoundPreference(next);
  };

  const markRead = useCallback((ids: string[] | "all") => {
    void postRead(ids).then(() => setTick((t) => t + 1));
  }, []);

  const select = useCallback(
    (id: string | null) => {
      const qs = new URLSearchParams(params.toString());
      if (id) qs.set("pedido", id);
      else qs.delete("pedido");
      router.replace(`${pathname}${qs.toString() ? `?${qs}` : ""}`, { scroll: false });
    },
    [params, pathname, router],
  );

  // Bandeja: se refresca sola cada 15 s (C3.4 suma avisos en tiempo real).
  useEffect(() => {
    const controller = new AbortController();
    listOrders({ view, fulfillment, q: view === "history" ? submittedQuery : undefined }, controller.signal)
      .then((data) => {
        setList(data);
        setListError(null);
      })
      .catch((caught: unknown) => {
        if ((caught as Error).name !== "AbortError") setListError(caught instanceof Error ? caught.message : "No pudimos cargar los pedidos.");
      });
    return () => controller.abort();
  }, [view, fulfillment, submittedQuery, tick]);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    getOrder(selectedId, controller.signal)
      .then((data) => {
        setDetail(data);
        setDetailError(null);
      })
      .catch((caught: unknown) => {
        if ((caught as Error).name !== "AbortError") setDetailError(caught instanceof Error ? caught.message : "No pudimos abrir el pedido.");
      });
    return () => controller.abort();
  }, [selectedId, tick]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setTick((t) => t + 1);
    }, stream === "live" ? POLL_LIVE_MS : POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") setTick((t) => t + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [stream]);

  // Abrir un pedido marca como vistos sus avisos.
  useEffect(() => {
    if (!selectedId) return;
    const ids = alerts.alerts.filter((a) => a.orderId === selectedId && a.state === "NEW").map((a) => a.id);
    if (ids.length) markRead(ids);
  }, [selectedId, alerts.alerts, markRead]);

  const refresh = () => setTick((t) => t + 1);
  const unseen = unseenOrderIds(alerts.alerts);
  const current = detail && detail.id === selectedId ? detail : null;
  const counts = list?.counts;
  const serverTime = list?.serverTime ?? new Date().toISOString();
  const empty = useMemo(() => {
    switch (view) {
      case "new":
        return "No hay pedidos nuevos. Cuando entre uno, aparece acá.";
      case "active":
        return "No hay pedidos en preparación.";
      case "ready":
        return "No hay pedidos listos ni en camino.";
      default:
        return "Todavía no hay pedidos cerrados.";
    }
  }, [view]);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[color:var(--panel-text)]">Pedidos</h1>
          <div className="mt-1">
            <LiveStatus status={stream} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AlertsCenter
            alerts={alerts.alerts}
            unread={alerts.unread}
            soundOn={soundOn}
            onToggleSound={toggleSound}
            soundHint={soundHint}
            onMarkAllRead={() => markRead("all")}
            onOpenOrder={(a) => {
              if (a.state === "NEW") markRead([a.id]);
              if (a.orderId) select(a.orderId);
            }}
          />
          {list ? <PauseControl settings={list.settings} canManage={canManage} onChanged={refresh} /> : null}
          <Button size="sm" variant="ghost" onClick={refresh} leadingIcon={<RefreshCw className="h-3.5 w-3.5" />}>
            Actualizar
          </Button>
          {canManage ? (
            <Button size="sm" variant="ghost" aria-expanded={showSettings} onClick={() => setShowSettings((s) => !s)} leadingIcon={<Settings2 className="h-3.5 w-3.5" />}>
              Tiempos y permisos
            </Button>
          ) : null}
        </div>
      </div>

      {showSettings && list ? (
        <>
          <SettingsPanel settings={list.settings} onSaved={(settings) => setList((l) => (l ? { ...l, settings } : l))} />
          <OpsCard />
        </>
      ) : null}
      {toast ? (
        <div role="status" aria-live="assertive" className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--panel-radius-card)] border border-[color:var(--panel-accent)] bg-[color:var(--panel-accent-soft)] px-4 py-3">
          <p className="text-sm font-semibold text-[color:var(--panel-text)]">{toast.message}</p>
          <div className="flex gap-2">
            {toast.orderId ? (
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  select(toast.orderId);
                  markRead([toast.id]);
                  setToast(null);
                }}
              >
                Ver pedido
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => setToast(null)}>
              Cerrar
            </Button>
          </div>
        </div>
      ) : null}
      {counts?.attention ? (
        <Alert tone="danger">
          {counts.attention === 1 ? "Hay 1 pedido que necesita atención (devolución o pago)." : `Hay ${counts.attention} pedidos que necesitan atención (devoluciones o pagos).`}
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone="warning" role="alert">
          {notice}{" "}
          <button type="button" className="font-semibold underline" onClick={() => setNotice(null)}>
            Entendido
          </button>
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(320px,400px)_minmax(0,1fr)] lg:items-start">
        <div ref={listRef} className={`grid gap-3 ${selectedId ? "hidden lg:grid" : ""}`}>
          <div role="tablist" aria-label="Pedidos por estado" className="flex flex-wrap gap-1">
            {VIEWS.map((v) => {
              const n = v.key === "history" ? null : counts?.[v.key];
              const active = view === v.key;
              return (
                <button
                  key={v.key}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => setView(v.key)}
                  className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[color:var(--panel-focus-ring)] ${
                    active
                      ? "border-[color:var(--panel-text)] bg-[color:var(--panel-text)] text-[color:var(--panel-surface)]"
                      : "border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] text-[color:var(--panel-text-secondary)] hover:border-[color:var(--panel-border-strong)]"
                  }`}
                >
                  {v.label}
                  {n ? (
                    <span className={`rounded-full px-1.5 text-xs tabular-nums ${active ? "bg-[color:var(--panel-surface)] text-[color:var(--panel-text)]" : v.key === "new" ? "bg-[color:var(--panel-accent)] text-white" : "bg-[color:var(--panel-surface-muted)]"}`}>
                      {n}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Modalidad" className="inline-flex rounded-full border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-0.5">
              {[
                { v: null, l: "Todas" },
                { v: "PICKUP" as const, l: "Retiro" },
                { v: "DELIVERY" as const, l: "Delivery" },
              ].map((o) => (
                <button
                  key={o.l}
                  type="button"
                  aria-pressed={fulfillment === o.v}
                  onClick={() => setFulfillment(o.v)}
                  className={`h-8 rounded-full px-3 text-xs font-semibold ${fulfillment === o.v ? "bg-[color:var(--panel-surface-muted)] text-[color:var(--panel-text)]" : "text-[color:var(--panel-text-muted)]"}`}
                >
                  {o.l}
                </button>
              ))}
            </div>
            {view === "history" ? (
              <form
                role="search"
                className="flex min-w-0 flex-1 items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  setSubmittedQuery(query);
                }}
              >
                <label htmlFor="orders-q" className="sr-only">
                  Buscar por número o nombre
                </label>
                <input
                  id="orders-q"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Número o nombre"
                  className={`${selectClass} h-8 min-w-0 flex-1 text-xs`}
                />
                <Button size="sm" type="submit" aria-label="Buscar">
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </form>
            ) : null}
          </div>

          {listError ? (
            <Alert tone="danger" role="alert">
              {listError}
            </Alert>
          ) : null}
          {!list && !listError ? <div className="h-40 animate-pulse rounded-[var(--panel-radius-card)] bg-[color:var(--panel-surface-muted)]" aria-busy="true" aria-label="Cargando pedidos" /> : null}
          {list && list.orders.length === 0 ? (
            <div className="grid justify-items-center gap-2 rounded-[var(--panel-radius-card)] border border-dashed border-[color:var(--panel-border)] px-6 py-10 text-center">
              <ShoppingBag className="h-7 w-7 text-[color:var(--panel-text-muted)]" aria-hidden="true" />
              <p className="text-sm text-[color:var(--panel-text-muted)]">{empty}</p>
            </div>
          ) : null}
          <ul className="grid gap-2" aria-label="Lista de pedidos">
            {list?.orders.map((o) => (
              <li key={o.id}>
                <OrderCard order={o} serverTime={serverTime} selected={o.id === selectedId} unseen={unseen.has(o.id)} onOpen={() => select(o.id)} />
              </li>
            ))}
          </ul>
        </div>

        <div className={`min-w-0 rounded-[var(--panel-radius-card)] border border-[color:var(--panel-border)] bg-[color:var(--panel-surface)] p-4 sm:p-5 ${selectedId ? "" : "hidden lg:block"}`}>
          {detailError && selectedId ? (
            <div className="grid gap-3">
              <Alert tone="danger" role="alert">
                {detailError}
              </Alert>
              <Button onClick={() => select(null)}>Volver a la lista</Button>
            </div>
          ) : current ? (
            <OrderDetailView
              detail={current}
              role={role}
              onBack={() => select(null)}
              onChange={(next) => {
                setDetail(next);
                refresh();
              }}
              onConflict={(message) => {
                setNotice(message);
                refresh();
              }}
            />
          ) : selectedId ? (
            <div className="h-60 animate-pulse rounded-[var(--panel-radius-card)] bg-[color:var(--panel-surface-muted)]" aria-busy="true" aria-label="Cargando el pedido" />
          ) : (
            <div className="grid justify-items-center gap-2 px-6 py-16 text-center">
              <CircleCheck className="h-8 w-8 text-[color:var(--panel-text-muted)]" aria-hidden="true" />
              <p className="text-sm text-[color:var(--panel-text-muted)]">Elegí un pedido para ver el detalle y gestionarlo.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
