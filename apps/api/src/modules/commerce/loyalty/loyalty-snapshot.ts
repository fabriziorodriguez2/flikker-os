import { Prisma } from '@prisma/client';
import type { ProgramFacts } from './loyalty-rules';
import { toCents } from './loyalty-rules';

/**
 * C5.1 — Reglas de fidelización vigentes en el momento de completar un
 * pedido. Se guardan en `commerce_orders.loyalty_snapshot` en la MISMA
 * transacción que lo completa: cambiar el interruptor o el mínimo después
 * nunca altera pedidos ya completados, aunque el worker los procese tarde.
 */
export interface LoyaltySnapshot {
  v: 1;
  passActive: boolean;
  stampsEnabled: boolean;
  /** "250.00" o null (sin mínimo). */
  minAmount: string | null;
  incentiveDefinitionId: string | null;
}

type Db = Pick<
  Prisma.TransactionClient,
  'commerceStore' | 'retentionSettings' | 'retentionIncentiveDefinition'
>;

export async function loyaltySnapshotFor(
  db: Db,
  businessId: string,
): Promise<LoyaltySnapshot> {
  const [store, settings, incentive] = await Promise.all([
    db.commerceStore.findUnique({
      where: { businessId },
      select: { loyaltyStampsEnabled: true, loyaltyMinAmount: true },
    }),
    db.retentionSettings.findUnique({
      where: { businessId },
      select: { rewardGoalsEnabled: true },
    }),
    db.retentionIncentiveDefinition.findFirst({
      where: { businessId, rewardGoalEligible: true, active: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    }),
  ]);
  return {
    v: 1,
    passActive: Boolean(settings?.rewardGoalsEnabled && incentive),
    stampsEnabled: store?.loyaltyStampsEnabled ?? false,
    minAmount: store?.loyaltyMinAmount?.toFixed(2) ?? null,
    incentiveDefinitionId: incentive?.id ?? null,
  };
}

/** Lee una foto guardada; cualquier forma inesperada se ignora (null). */
export function parseLoyaltySnapshot(value: unknown): LoyaltySnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.v !== 1) return null;
  if (typeof v.passActive !== 'boolean' || typeof v.stampsEnabled !== 'boolean')
    return null;
  if (v.minAmount !== null && typeof v.minAmount !== 'string') return null;
  return {
    v: 1,
    passActive: v.passActive,
    stampsEnabled: v.stampsEnabled,
    minAmount: v.minAmount,
    incentiveDefinitionId:
      typeof v.incentiveDefinitionId === 'string'
        ? v.incentiveDefinitionId
        : null,
  };
}

export function programFromSnapshot(s: LoyaltySnapshot): ProgramFacts {
  return {
    passActive: s.passActive,
    onlineStampsEnabled: s.stampsEnabled,
    minAmountCents: s.minAmount === null ? null : toCents(s.minAmount),
  };
}
