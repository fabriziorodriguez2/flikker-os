import { Prisma } from '@prisma/client';

/**
 * C5.1 — Los insumos del progreso de una tarjeta de sellos, contados en UN
 * solo lugar.
 *
 * Antes cada pantalla contaba por su cuenta (desbloqueo, vista del cliente,
 * lista y detalle del panel, desafíos de vuelta). Con una tercera fuente
 * (compras online) eso garantizaba que alguna terminara mostrando otro
 * número, así que todas piden acá. La aritmética sigue en
 * `computeGoalProgress`.
 *
 * Las tres fuentes, sin mezclarlas nunca:
 *   - `visitProgress`: visitas reales con `occurredAt` dentro de la ventana
 *     (`> activatedAt` y, para una tarjeta ya cerrada, `<= closedAt`). Es
 *     EXACTAMENTE la regla histórica: no cambia ningún número existente.
 *   - `bonusStamps`: sellos bonus de la tarjeta (feedback, desafío de vuelta),
 *     igual que siempre.
 *   - `commerceStamps`: días locales distintos con al menos una compra online
 *     acreditada dentro de la ventana Y sin ninguna visita presencial ese
 *     mismo día local. Así una visita y una compra del mismo día suman un
 *     solo sello (O2), dos compras del mismo día también, y el resultado no
 *     depende del orden en que llegaron: se deriva al leer, no se escribe.
 */
export interface GoalWindow {
  id: string;
  businessId: string;
  customerId: string;
  activatedAt: Date;
  /** Cierre de una tarjeta ya terminada (desbloqueo o cancelación). */
  closedAt?: Date | null;
}

export interface GoalProgressInputs {
  visitProgress: number;
  bonusStamps: number;
  commerceStamps: number;
}

type Db = Pick<Prisma.TransactionClient, '$queryRaw'>;

const ZERO: GoalProgressInputs = {
  visitProgress: 0,
  bonusStamps: 0,
  commerceStamps: 0,
};

export async function loadGoalProgressInputs(
  db: Db,
  goals: GoalWindow[],
): Promise<Map<string, GoalProgressInputs>> {
  const result = new Map<string, GoalProgressInputs>();
  if (goals.length === 0) return result;

  // Las columnas son `timestamp(3)` sin zona y guardan UTC: un ISO con "Z"
  // casteado a `timestamp` conserva la misma hora UTC.
  const ids = goals.map((g) => g.id);
  const businessIds = goals.map((g) => g.businessId);
  const customerIds = goals.map((g) => g.customerId);
  const activated = goals.map((g) => g.activatedAt.toISOString());
  const closed = goals.map((g) => g.closedAt?.toISOString() ?? null);

  const rows = await db.$queryRaw<
    Array<{
      id: string;
      visit_progress: number;
      bonus_stamps: number;
      commerce_stamps: number;
    }>
  >(Prisma.sql`
    WITH g AS (
      SELECT * FROM unnest(
        ${ids}::text[], ${businessIds}::text[], ${customerIds}::text[],
        ${activated}::text[], ${closed}::text[]
      ) AS t(id, business_id, customer_id, activated_at, closed_at)
    )
    SELECT g.id,
      (SELECT count(*)::int FROM visits v
        WHERE v.business_id = g.business_id AND v.customer_id = g.customer_id
          AND v.occurred_at > g.activated_at::timestamp
          AND (g.closed_at IS NULL OR v.occurred_at <= g.closed_at::timestamp)
      ) AS visit_progress,
      (SELECT count(*)::int FROM reward_goal_bonus_stamps b
        WHERE b.reward_goal_id = g.id
      ) AS bonus_stamps,
      (SELECT count(DISTINCT c.local_day)::int FROM commerce_loyalty_credits c
        WHERE c.business_id = g.business_id AND c.customer_id = g.customer_id
          AND c.status = 'CREDITED'
          AND c.occurred_at > g.activated_at::timestamp
          AND (g.closed_at IS NULL OR c.occurred_at <= g.closed_at::timestamp)
          AND NOT EXISTS (
            SELECT 1 FROM visits v2
             WHERE v2.business_id = c.business_id
               AND v2.customer_id = c.customer_id
               AND v2.visit_day_key = c.local_day)
      ) AS commerce_stamps
    FROM g`);

  for (const row of rows) {
    result.set(row.id, {
      visitProgress: Number(row.visit_progress),
      bonusStamps: Number(row.bonus_stamps),
      commerceStamps: Number(row.commerce_stamps),
    });
  }
  for (const id of ids) if (!result.has(id)) result.set(id, { ...ZERO });
  return result;
}

export async function loadGoalProgressInput(
  db: Db,
  goal: GoalWindow,
): Promise<GoalProgressInputs> {
  const map = await loadGoalProgressInputs(db, [goal]);
  return map.get(goal.id) ?? { ...ZERO };
}
