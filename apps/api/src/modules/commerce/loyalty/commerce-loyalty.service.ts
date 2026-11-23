import { ConflictException, Injectable } from '@nestjs/common';
import {
  CommerceLoyaltyCreditStatus as Status,
  CommerceLoyaltyEntryType as EntryType,
  Prisma,
  RewardGoalStatus,
  type CommerceLoyaltyCredit,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { localDayKey } from '../../../common/utils/timezone.util';
import { RewardGoalOrchestratorService } from '../../reward-goals/reward-goal-orchestrator.service';
import {
  decideCredited,
  decideFirstCredit,
  fromCents,
  toCents,
  type OrderFacts,
  type ProgramFacts,
} from './loyalty-rules';
import { parseLoyaltySnapshot, programFromSnapshot } from './loyalty-snapshot';

/** Eventos del outbox de pedidos que pueden cambiar la elegibilidad. */
export const LOYALTY_TRIGGER_EVENTS = new Set([
  'order_completed',
  'payment_confirmed',
  'refund_required',
  'refund_completed',
  // C5.4 — Vinculado por reclamo: se evalúa el sello aunque el proceso que
  // vinculó se haya caído antes de hacerlo.
  'buyer_linked',
]);

export type ReconcileOutcome =
  | 'ORDER_NOT_FOUND'
  | 'PENDING'
  | 'NOT_ELIGIBLE'
  | 'CREDITED'
  | 'UNCHANGED'
  | 'ADJUSTED'
  | 'REVERSED'
  | 'FINAL';

export interface ReconcileResult {
  outcome: ReconcileOutcome;
  status: Status | null;
  reason: string | null;
  reviewOpened: boolean;
}

type Tx = Prisma.TransactionClient;

const ORDER_SELECT = {
  id: true,
  businessId: true,
  status: true,
  paymentStatus: true,
  test: true,
  customerId: true,
  completedAt: true,
  subtotal: true,
  discountTotal: true,
  refundedAmount: true,
  loyaltySnapshot: true,
  buyerLinkedAt: true,
  store: { select: { loyaltyStampsEnabled: true, loyaltyMinAmount: true } },
  business: { select: { timezone: true } },
} satisfies Prisma.CommerceOrderSelect;
type OrderRow = Prisma.CommerceOrderGetPayload<{ select: typeof ORDER_SELECT }>;

export const claimKeyFor = (orderId: string) =>
  `commerce_order_reward:${orderId}`;

/**
 * C5.1 — Compras online como fuente de sellos de Flikker Pass.
 *
 * `reconcileOrder` NO confía en el contenido del evento: lo usa solo como
 * aviso y relee el pedido. Por eso el orden de llegada de los eventos
 * (completado, cobro, devolución, reintentos, workers en paralelo) no cambia
 * el resultado: cada llamada lleva el registro al estado que corresponde al
 * pedido de AHORA, una sola vez.
 *
 * Idempotencia:
 *   - lock transaccional por pedido (`pg_advisory_xact_lock`): dos workers
 *     con eventos del mismo pedido se serializan;
 *   - `commerce_loyalty_credits.order_id` e `idempotency_key` únicos: una
 *     fila por compra;
 *   - transiciones solo desde el estado esperado (PENDING → CREDITED →
 *     REVERSED). Una reversión repetida no encuentra un CREDITED.
 *
 * Historial: cada cambio agrega un `CommerceLoyaltyEntry` (append-only, con
 * trigger en la base). Una reversión es un movimiento compensatorio −1.
 *
 * El sello en sí NO se escribe en ningún lado: el progreso se deriva de los
 * créditos vigentes (`goal-progress-inputs.ts`), que ya descuenta los días
 * con visita presencial. Revertir una compra de un día que también tuvo
 * visita deja el sello intacto, porque la visita sigue contando.
 */
@Injectable()
export class CommerceLoyaltyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orchestrator: RewardGoalOrchestratorService,
  ) {}

  async reconcileOrder(
    orderId: string,
    trigger: string,
    now: Date = new Date(),
  ): Promise<ReconcileResult> {
    const { result, unlock } = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`commerce-loyalty:${orderId}`}))`;
      const order = await tx.commerceOrder.findUnique({
        where: { id: orderId },
        select: ORDER_SELECT,
      });
      if (!order) {
        return {
          result: done('ORDER_NOT_FOUND', null, null),
          unlock: null,
        };
      }
      const credit = await tx.commerceLoyaltyCredit.findUnique({
        where: { orderId },
      });
      if (!credit || credit.status === Status.PENDING) {
        return this.firstDecision(tx, order, credit, trigger, now);
      }
      if (credit.status === Status.CREDITED) {
        return this.creditedDecision(tx, order, credit, trigger, now);
      }
      // NOT_ELIGIBLE y REVERSED son finales: ni un evento repetido ni uno
      // tardío las reabre.
      return {
        result: done('FINAL', credit.status, credit.reason),
        unlock: null,
      };
    });

    // Fuera de la transacción: el desbloqueo lee con su propia conexión y
    // tiene que ver el crédito ya confirmado. Si esto falla, el evento del
    // outbox se reintenta; el crédito ya está y el desbloqueo es idempotente
    // (transición guardada ACTIVE → UNLOCKED).
    if (unlock) await this.evaluateUnlock(unlock, now);
    return result;
  }

  private async firstDecision(
    tx: Tx,
    order: OrderRow,
    credit: CommerceLoyaltyCredit | null,
    trigger: string,
    now: Date,
  ) {
    const program = await this.programFacts(tx, order);
    const decision = decideFirstCredit(facts(order), program.facts);

    if (decision.kind === 'credit') {
      const occurredAt = order.completedAt!;
      const localDay = localDayKey(occurredAt, order.business.timezone);
      const data = {
        customerId: order.customerId,
        incentiveDefinitionId: program.incentiveDefinitionId,
        status: Status.CREDITED,
        reason: 'ELIGIBLE',
        occurredAt,
        localDay,
        eligibleAmount: fromCents(decision.amountCents),
        minAmountApplied:
          program.facts.minAmountCents === null
            ? null
            : fromCents(program.facts.minAmountCents),
        creditedAt: now,
      };
      const saved = credit
        ? await tx.commerceLoyaltyCredit.update({
            where: { id: credit.id },
            data,
          })
        : await tx.commerceLoyaltyCredit.create({
            data: {
              ...data,
              businessId: order.businessId,
              orderId: order.id,
              idempotencyKey: claimKeyFor(order.id),
            },
          });
      const sameDayVisit = await tx.visit.findFirst({
        where: {
          businessId: order.businessId,
          customerId: order.customerId!,
          visitDayKey: localDay,
        },
        select: { id: true },
      });
      await this.entry(tx, saved, {
        type: EntryType.CREDITED,
        reason: 'ELIGIBLE',
        delta: 1,
        trigger,
        // Informativo: si ese día ya hay una visita, el sello del día lo
        // cuenta la visita (O2). Se recalcula siempre al leer.
        metadata: { sameDayVisitId: sameDayVisit?.id ?? null },
      });
      return {
        result: done('CREDITED', Status.CREDITED, 'ELIGIBLE'),
        unlock: {
          creditId: saved.id,
          businessId: order.businessId,
          customerId: order.customerId!,
          timezone: order.business.timezone,
          occurredAt,
        },
      };
    }

    const status =
      decision.kind === 'pending' ? Status.PENDING : Status.NOT_ELIGIBLE;
    const reason = decision.reason;
    // Un evento repetido con la misma conclusión no agrega movimientos.
    if (credit && credit.status === status && credit.reason === reason) {
      return { result: done('UNCHANGED', status, reason), unlock: null };
    }
    const saved = credit
      ? await tx.commerceLoyaltyCredit.update({
          where: { id: credit.id },
          data: { status, reason, customerId: order.customerId },
        })
      : await tx.commerceLoyaltyCredit.create({
          data: {
            businessId: order.businessId,
            orderId: order.id,
            customerId: order.customerId,
            status,
            reason,
            idempotencyKey: claimKeyFor(order.id),
          },
        });
    await this.entry(tx, saved, {
      type: EntryType.EVALUATED,
      reason,
      delta: 0,
      trigger,
    });
    return {
      result: done(
        decision.kind === 'pending' ? 'PENDING' : 'NOT_ELIGIBLE',
        status,
        reason,
      ),
      unlock: null,
    };
  }

  private async creditedDecision(
    tx: Tx,
    order: OrderRow,
    credit: CommerceLoyaltyCredit,
    trigger: string,
    now: Date,
  ) {
    const decision = decideCredited(facts(order), {
      amountCents: toCents(credit.eligibleAmount),
      minAppliedCents:
        credit.minAmountApplied === null
          ? null
          : toCents(credit.minAmountApplied),
    });

    if (decision.kind === 'keep') {
      return {
        result: done('UNCHANGED', Status.CREDITED, credit.reason),
        unlock: this.unlockFor(order, credit),
      };
    }

    if (decision.kind === 'adjust') {
      const saved = await tx.commerceLoyaltyCredit.update({
        where: { id: credit.id },
        data: { eligibleAmount: fromCents(decision.amountCents) },
      });
      await this.entry(tx, saved, {
        type: EntryType.ADJUSTED,
        reason: 'PARTIAL_REFUND_KEPT',
        delta: 0,
        trigger,
      });
      return {
        result: done('ADJUSTED', Status.CREDITED, credit.reason),
        unlock: null,
      };
    }

    // Reversión: transición condicional (solo un CREDITED se revierte).
    const reversed = await tx.commerceLoyaltyCredit.updateMany({
      where: { id: credit.id, status: Status.CREDITED },
      data: {
        status: Status.REVERSED,
        reason: decision.reason,
        eligibleAmount: fromCents(decision.amountCents),
        reversedAt: now,
      },
    });
    if (reversed.count !== 1) {
      return { result: done('FINAL', Status.REVERSED, null), unlock: null };
    }
    const saved = { ...credit, eligibleAmount: credit.eligibleAmount };
    await this.entry(tx, saved, {
      type: EntryType.REVERSED,
      reason: decision.reason,
      delta: -1,
      trigger,
      eligibleAmount: fromCents(decision.amountCents),
    });

    const review = await this.reviewAfterReversal(tx, credit);
    if (review) {
      await tx.commerceLoyaltyCredit.update({
        where: { id: credit.id },
        data: {
          reviewStatus: 'OPEN',
          reviewReason: review.reason,
          reviewRewardGoalId: review.goalId,
        },
      });
      await this.entry(tx, saved, {
        type: EntryType.REVIEW_OPENED,
        reason: review.reason,
        delta: 0,
        trigger,
        metadata: { rewardGoalId: review.goalId },
      });
    }
    return {
      result: {
        ...done('REVERSED', Status.REVERSED, decision.reason),
        reviewOpened: Boolean(review),
      },
      unlock: null,
    };
  }

  /**
   * O4 — Si la compra devuelta ayudó a desbloquear un premio, el premio NO se
   * anula: se abre una incidencia para que decida el comercio. No hace falta
   * si ese día queda otra operación válida (visita u otra compra): el sello
   * del día sigue en pie.
   */
  private async reviewAfterReversal(
    tx: Tx,
    credit: CommerceLoyaltyCredit,
  ): Promise<{
    reason: 'REWARD_ALREADY_UNLOCKED' | 'REWARD_ALREADY_REDEEMED';
    goalId: string;
  } | null> {
    if (!credit.customerId || !credit.occurredAt || !credit.localDay) {
      return null;
    }
    const scope = {
      businessId: credit.businessId,
      customerId: credit.customerId,
    };
    const [visit, otherCredit] = await Promise.all([
      tx.visit.findFirst({
        where: { ...scope, visitDayKey: credit.localDay },
        select: { id: true },
      }),
      tx.commerceLoyaltyCredit.findFirst({
        where: {
          ...scope,
          localDay: credit.localDay,
          status: Status.CREDITED,
          id: { not: credit.id },
        },
        select: { id: true },
      }),
    ]);
    if (visit || otherCredit) return null;

    // La tarjeta cuya ventana contenía la compra y que ya se cerró con premio.
    const goal = await tx.customerRewardGoal.findFirst({
      where: {
        ...scope,
        activatedAt: { lt: credit.occurredAt },
        unlockedAt: { gte: credit.occurredAt },
        status: { in: [RewardGoalStatus.UNLOCKED, RewardGoalStatus.REDEEMED] },
      },
      orderBy: { activatedAt: 'desc' },
      select: {
        id: true,
        status: true,
        redeemedAt: true,
        benefitParticipation: { select: { redeemedAt: true } },
      },
    });
    if (!goal) return null;
    const redeemed =
      goal.status === RewardGoalStatus.REDEEMED ||
      goal.redeemedAt !== null ||
      Boolean(goal.benefitParticipation?.redeemedAt);
    return {
      reason: redeemed ? 'REWARD_ALREADY_REDEEMED' : 'REWARD_ALREADY_UNLOCKED',
      goalId: goal.id,
    };
  }

  /** Solo si el desbloqueo de este crédito todavía no se evaluó (marca persistente). */
  private unlockFor(order: OrderRow, credit: CommerceLoyaltyCredit) {
    if (!credit.customerId || !credit.occurredAt) return null;
    if (credit.unlockEvaluatedAt) return null;
    return {
      creditId: credit.id,
      businessId: order.businessId,
      customerId: credit.customerId,
      timezone: order.business.timezone,
      occurredAt: credit.occurredAt,
    };
  }

  /**
   * Evalúa el desbloqueo de la tarjeta para un crédito ya confirmado y deja
   * la marca `unlock_evaluated_at`. Idempotente: el desbloqueo es una
   * transición guardada (ACTIVE → UNLOCKED) y crear tarjeta tiene su índice
   * único; si dos procesos llegan a la vez, solo uno otorga.
   */
  private async evaluateUnlock(
    unlock: {
      creditId: string;
      businessId: string;
      customerId: string;
      timezone: string;
      occurredAt: Date;
    },
    now: Date,
  ) {
    await this.orchestrator.afterCommerceCredit(
      unlock.businessId,
      unlock.customerId,
      unlock.timezone,
      unlock.occurredAt,
      now,
    );
    await this.prisma.commerceLoyaltyCredit.updateMany({
      where: { id: unlock.creditId, unlockEvaluatedAt: null },
      data: { unlockEvaluatedAt: new Date() },
    });
  }

  /**
   * C5.1 — Recuperación: créditos confirmados cuyo desbloqueo no se llegó a
   * evaluar (el proceso se cayó entre la transacción del crédito y el
   * desbloqueo, o el evento quedó DEAD). Lo corre el worker de Commerce.
   * `graceMs` deja terminar a la llamada normal antes de "rescatarla".
   */
  async recoverPendingUnlocks(
    opts: {
      limit?: number;
      graceMs?: number;
      businessIds?: string[];
      now?: Date;
    } = {},
  ) {
    const now = opts.now ?? new Date();
    const pending = await this.prisma.commerceLoyaltyCredit.findMany({
      where: {
        status: Status.CREDITED,
        unlockEvaluatedAt: null,
        creditedAt: { lte: new Date(now.getTime() - (opts.graceMs ?? 60_000)) },
        ...(opts.businessIds ? { businessId: { in: opts.businessIds } } : {}),
      },
      orderBy: { creditedAt: 'asc' },
      take: opts.limit ?? 50,
      select: {
        id: true,
        businessId: true,
        customerId: true,
        occurredAt: true,
        business: { select: { timezone: true } },
      },
    });
    let evaluated = 0;
    for (const c of pending) {
      if (!c.customerId || !c.occurredAt) continue;
      await this.evaluateUnlock(
        {
          creditId: c.id,
          businessId: c.businessId,
          customerId: c.customerId,
          timezone: c.business.timezone,
          occurredAt: c.occurredAt,
        },
        now,
      );
      evaluated++;
    }
    return { evaluated };
  }

  /**
   * Flikker Pass activo = sellos prendidos + una recompensa elegible activa.
   * Se usan las reglas VIGENTES AL COMPLETAR (foto en el pedido); solo un
   * pedido anterior a la foto cae en la configuración actual.
   */
  private async programFacts(tx: Tx, order: OrderRow) {
    const snapshot = parseLoyaltySnapshot(order.loyaltySnapshot);
    if (snapshot) {
      const activeGoal = order.customerId
        ? await tx.customerRewardGoal.findFirst({
            where: {
              businessId: order.businessId,
              customerId: order.customerId,
              status: RewardGoalStatus.ACTIVE,
            },
            select: { incentiveDefinitionId: true },
          })
        : null;
      return {
        facts: programFromSnapshot(snapshot),
        incentiveDefinitionId:
          activeGoal?.incentiveDefinitionId ?? snapshot.incentiveDefinitionId,
      };
    }
    const [settings, activeGoal, incentive] = await Promise.all([
      tx.retentionSettings.findUnique({
        where: { businessId: order.businessId },
        select: { rewardGoalsEnabled: true },
      }),
      order.customerId
        ? tx.customerRewardGoal.findFirst({
            where: {
              businessId: order.businessId,
              customerId: order.customerId,
              status: RewardGoalStatus.ACTIVE,
            },
            select: { incentiveDefinitionId: true },
          })
        : null,
      tx.retentionIncentiveDefinition.findFirst({
        where: {
          businessId: order.businessId,
          rewardGoalEligible: true,
          active: true,
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      }),
    ]);
    const facts: ProgramFacts = {
      passActive: Boolean(settings?.rewardGoalsEnabled && incentive),
      onlineStampsEnabled: order.store.loyaltyStampsEnabled,
      minAmountCents:
        order.store.loyaltyMinAmount === null
          ? null
          : toCents(order.store.loyaltyMinAmount),
    };
    return {
      facts,
      incentiveDefinitionId:
        activeGoal?.incentiveDefinitionId ?? incentive?.id ?? null,
    };
  }

  private entry(
    tx: Tx,
    credit: Pick<
      CommerceLoyaltyCredit,
      | 'id'
      | 'businessId'
      | 'orderId'
      | 'customerId'
      | 'eligibleAmount'
      | 'localDay'
    >,
    input: {
      type: EntryType;
      reason: string;
      delta: -1 | 0 | 1;
      trigger: string;
      eligibleAmount?: string;
      actorUserId?: string;
      metadata?: Record<string, unknown>;
    },
  ) {
    return tx.commerceLoyaltyEntry.create({
      data: {
        businessId: credit.businessId,
        creditId: credit.id,
        orderId: credit.orderId,
        customerId: credit.customerId,
        type: input.type,
        reason: input.reason,
        delta: input.delta,
        eligibleAmount: input.eligibleAmount ?? credit.eligibleAmount,
        localDay: credit.localDay,
        trigger: input.trigger,
        actorUserId: input.actorUserId ?? null,
        metadata: (input.metadata ?? undefined) as
          | Prisma.InputJsonValue
          | undefined,
      },
    });
  }

  // ── Panel ──────────────────────────────────────────────────────────────

  /** Commerce → Fidelización: configuración, estado de Flikker Pass e incidencias. */
  async view(businessId: string) {
    const [store, settings, incentive, reviews] = await Promise.all([
      this.prisma.commerceStore.findUnique({
        where: { businessId },
        select: {
          loyaltyStampsEnabled: true,
          loyaltyMinAmount: true,
          currency: true,
        },
      }),
      this.prisma.retentionSettings.findUnique({
        where: { businessId },
        select: { rewardGoalsEnabled: true },
      }),
      this.prisma.retentionIncentiveDefinition.findFirst({
        where: { businessId, rewardGoalEligible: true, active: true },
        orderBy: { createdAt: 'asc' },
        select: { name: true },
      }),
      this.prisma.commerceLoyaltyCredit.findMany({
        where: { businessId, reviewStatus: 'OPEN' },
        orderBy: { reversedAt: 'desc' },
        take: 50,
        select: {
          id: true,
          reviewReason: true,
          reversedAt: true,
          localDay: true,
          reason: true,
          order: { select: { id: true, number: true, total: true } },
          customer: { select: { id: true, name: true } },
        },
      }),
    ]);
    return {
      store: store
        ? {
            stampsEnabled: store.loyaltyStampsEnabled,
            minAmount: store.loyaltyMinAmount?.toFixed(2) ?? null,
            currency: store.currency,
          }
        : null,
      pass: {
        active: Boolean(settings?.rewardGoalsEnabled && incentive),
        rewardName: incentive?.name ?? null,
      },
      reviews: reviews.map((r) => ({
        id: r.id,
        reason: r.reviewReason,
        reversalReason: r.reason,
        reversedAt: r.reversedAt?.toISOString() ?? null,
        localDay: r.localDay,
        order: {
          id: r.order.id,
          number: r.order.number,
          total: r.order.total.toFixed(2),
        },
        customer: r.customer
          ? { id: r.customer.id, name: r.customer.name }
          : null,
      })),
    };
  }

  /**
   * Activa o desactiva los sellos por compra y fija el mínimo. Rige para lo
   * que se complete desde ahora: nunca acredita ni revierte compras viejas.
   */
  async updateSettings(
    businessId: string,
    input: { stampsEnabled: boolean; minAmount: string | null },
  ) {
    if (input.stampsEnabled) {
      const view = await this.view(businessId);
      if (!view.pass.active) {
        throw new ConflictException({
          code: 'PASS_INACTIVE',
          message:
            'Activá Flikker Pass (tarjeta de sellos con una recompensa) para que las compras sumen sellos.',
        });
      }
    }
    const updated = await this.prisma.commerceStore.updateMany({
      where: { businessId },
      data: {
        loyaltyStampsEnabled: input.stampsEnabled,
        loyaltyMinAmount: input.minAmount,
      },
    });
    if (updated.count !== 1) return null;
    return this.view(businessId);
  }

  /** Estado de fidelización de un pedido y su historial de movimientos. */
  orderLoyalty(businessId: string, orderId: string) {
    return this.prisma.commerceLoyaltyCredit.findFirst({
      where: { orderId, businessId },
      select: {
        status: true,
        reason: true,
        localDay: true,
        eligibleAmount: true,
        reviewStatus: true,
        reviewReason: true,
        entries: {
          orderBy: { createdAt: 'asc' },
          select: {
            type: true,
            reason: true,
            delta: true,
            eligibleAmount: true,
            trigger: true,
            createdAt: true,
          },
        },
      },
    });
  }

  /** O4 — El comercio marca revisada una incidencia. Nunca toca el premio. */
  async resolveReview(
    businessId: string,
    creditId: string,
    actorUserId: string,
    note: string | null,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const credit = await tx.commerceLoyaltyCredit.findFirst({
        where: { id: creditId, businessId },
      });
      if (!credit) return null;
      const changed = await tx.commerceLoyaltyCredit.updateMany({
        where: { id: credit.id, businessId, reviewStatus: 'OPEN' },
        data: {
          reviewStatus: 'RESOLVED',
          reviewResolvedAt: new Date(),
          reviewResolvedById: actorUserId,
        },
      });
      if (changed.count === 1) {
        await this.entry(tx, credit, {
          type: EntryType.REVIEW_RESOLVED,
          reason: credit.reviewReason ?? 'REVIEWED',
          delta: 0,
          trigger: 'panel',
          actorUserId,
          metadata: note ? { note } : undefined,
        });
      }
      return tx.commerceLoyaltyCredit.findFirst({
        where: { id: credit.id, businessId },
        select: { id: true, reviewStatus: true },
      });
    });
  }
}

function facts(order: OrderRow): OrderFacts {
  return {
    status: order.status,
    paymentStatus: order.paymentStatus,
    test: order.test,
    customerId: order.customerId,
    completedAt: order.completedAt,
    subtotalCents: toCents(order.subtotal),
    discountCents: toCents(order.discountTotal),
    refundedCents: toCents(order.refundedAmount),
    linkedAt: order.buyerLinkedAt,
  };
}

function done(
  outcome: ReconcileOutcome,
  status: Status | null,
  reason: string | null,
): ReconcileResult {
  return { outcome, status, reason, reviewOpened: false };
}
