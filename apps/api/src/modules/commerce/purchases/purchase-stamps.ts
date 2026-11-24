import { Prisma } from '@prisma/client';

/**
 * C5.5 — Qué pasó con el sello de CADA compra, en palabras del cliente.
 *
 * No es otro motor: lee `commerce_loyalty_credits` (C5.1) y aplica la MISMA
 * derivación que `goal-progress-inputs.ts` (día local distinto, dentro de la
 * ventana de la tarjeta y sin visita presencial ese día). Un crédito puede
 * estar acreditado y aun así no haber sumado progreso; acá se distingue, para
 * no decir nunca "+1" cuando la tarjeta no avanzó.
 */
export type PurchaseStampKind =
  /** Sumó un sello real a una tarjeta. */
  | 'EFFECTIVE'
  /** Elegible, pero la visita presencial de ese día ya dio el sello. */
  | 'COVERED_BY_VISIT'
  /** Elegible, pero otra compra del mismo día ya dio el sello. */
  | 'SAME_DAY_PURCHASE'
  /** Elegible, pero no había una tarjeta en curso a la que sumarlo. */
  | 'NO_CARD'
  | 'PENDING'
  | 'NOT_ELIGIBLE'
  | 'REVERSED';

export interface PurchaseStamp {
  kind: PurchaseStampKind;
  /** Código de `loyalty-rules.ts` (para PENDING, NOT_ELIGIBLE y REVERSED). */
  reason: string | null;
  /** El comercio tiene que revisar una incidencia de este sello. */
  needsReview: boolean;
}

export interface StampOrder {
  id: string;
  status: string;
  paymentStatus: string;
}

type Db = Pick<Prisma.TransactionClient, '$queryRaw'>;
const CLOSED = ['CANCELLED', 'REJECTED', 'EXPIRED'];

export async function loadPurchaseStamps(
  db: Db,
  orders: StampOrder[],
): Promise<Map<string, PurchaseStamp>> {
  const result = new Map<string, PurchaseStamp>();
  if (orders.length === 0) return result;
  const rows = await db.$queryRaw<
    Array<{
      order_id: string;
      status: string;
      reason: string;
      review_status: string | null;
      has_card: boolean;
      has_visit: boolean;
      not_first: boolean;
    }>
  >(Prisma.sql`
    SELECT c.order_id, c.status::text AS status, c.reason, c.review_status,
      (g.id IS NOT NULL) AS has_card,
      (c.status = 'CREDITED' AND EXISTS (
        SELECT 1 FROM visits v
         WHERE v.business_id = c.business_id AND v.customer_id = c.customer_id
           AND v.visit_day_key = c.local_day)) AS has_visit,
      (g.id IS NOT NULL AND EXISTS (
        SELECT 1 FROM commerce_loyalty_credits o
         WHERE o.business_id = c.business_id AND o.customer_id = c.customer_id
           AND o.status = 'CREDITED' AND o.local_day = c.local_day
           AND o.occurred_at > g.activated_at
           AND (g.closed_at IS NULL OR (o.occurred_at <= g.closed_at AND o.credited_at <= g.closed_at))
           AND (o.credited_at, o.order_id) < (c.credited_at, c.order_id))) AS not_first
    FROM commerce_loyalty_credits c
    LEFT JOIN LATERAL (
      SELECT w.* FROM (
        SELECT rg.id, rg.activated_at,
          LEAST(rg.unlocked_at, rg.cancelled_at,
            CASE WHEN rg.status = 'EXPIRED' THEN rg.expires_at END) AS closed_at
        FROM customer_reward_goals rg
        WHERE rg.business_id = c.business_id AND rg.customer_id = c.customer_id
          AND rg.activated_at < c.occurred_at
      ) w
      -- Una tarjeta cerrada solo avanzó con lo acreditado ANTES de cerrarse.
      WHERE w.closed_at IS NULL
         OR (c.occurred_at <= w.closed_at AND c.credited_at <= w.closed_at)
      ORDER BY w.activated_at DESC
      LIMIT 1
    ) g ON c.status = 'CREDITED'
    WHERE c.order_id = ANY(${orders.map((o) => o.id)}::text[])`);

  const byOrder = new Map(rows.map((r) => [r.order_id, r]));
  for (const o of orders) {
    const r = byOrder.get(o.id);
    if (!r) {
      result.set(o.id, withoutCredit(o));
      continue;
    }
    const needsReview = r.review_status === 'OPEN';
    if (r.status !== 'CREDITED') {
      result.set(o.id, {
        kind: r.status as PurchaseStampKind,
        reason: r.reason,
        needsReview,
      });
      continue;
    }
    const kind: PurchaseStampKind = r.has_visit
      ? 'COVERED_BY_VISIT'
      : !r.has_card
        ? 'NO_CARD'
        : r.not_first
          ? 'SAME_DAY_PURCHASE'
          : 'EFFECTIVE';
    result.set(o.id, { kind, reason: null, needsReview });
  }
  return result;
}

/** Sin fila de crédito todavía: el motor aún no evaluó el pedido. */
function withoutCredit(o: StampOrder): PurchaseStamp {
  const base = { needsReview: false };
  if (CLOSED.includes(o.status)) {
    return { ...base, kind: 'NOT_ELIGIBLE', reason: 'ORDER_CLOSED' };
  }
  if (o.paymentStatus === 'REFUNDED') {
    return { ...base, kind: 'NOT_ELIGIBLE', reason: 'REFUNDED_BEFORE_CREDIT' };
  }
  return {
    ...base,
    kind: 'PENDING',
    reason: o.status === 'COMPLETED' ? 'NOT_EVALUATED' : 'NOT_COMPLETED',
  };
}
