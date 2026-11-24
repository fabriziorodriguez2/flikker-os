import { RewardGoalStatus } from '@prisma/client';
import { MyFlikkerService } from './my-flikker.service';

function customerRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cust-a',
    businessId: 'biz-a',
    business: {
      name: 'Café A',
      logoUrl: null,
      primaryColor: '#5C6BC0',
      welcomeBenefitId: null,
      timezone: 'America/Montevideo',
    },
    ...overrides,
  };
}

/** Ninguna racha/desafío vivo — el "no hay nada" que la mayoría de los tests asume. */
const NO_STREAK = {
  currentWeeks: 0,
  state: 'BROKEN' as const,
  currentWeekStart: '2026-09-01',
  deadlineDayKey: '2026-09-07',
};

function makeDeps(
  options: {
    customers?: unknown[];
    customer?: unknown;
    visitsTotal?: number;
    lastVisit?: unknown;
    rewardView?: unknown;
    unlockedGoal?: unknown;
    otherBenefits?: unknown[];
    participations?: unknown[];
    account?: unknown;
  } = {},
) {
  const prisma = {
    customer: {
      findMany: jest
        .fn()
        .mockResolvedValue(options.customers ?? [customerRow()]),
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.customer === undefined ? customerRow() : options.customer,
        ),
    },
    flikkerAccount: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.account === undefined
            ? { phoneE164: '+59891624988' }
            : options.account,
        ),
    },
    benefitParticipation: {
      findMany: jest.fn().mockResolvedValue(options.participations ?? []),
    },
    visit: {
      count: jest.fn().mockResolvedValue(options.visitsTotal ?? 4),
      findFirst: jest.fn().mockResolvedValue(
        options.lastVisit ?? {
          occurredAt: new Date('2026-09-01T12:00:00.000Z'),
        },
      ),
    },
    customerRewardGoal: {
      findFirst: jest.fn().mockResolvedValue(options.unlockedGoal ?? null),
      count: jest.fn().mockResolvedValue(0),
    },
    commerceStore: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const rewardGoals = {
    currentView: jest
      .fn()
      .mockResolvedValue(
        options.rewardView ?? { goal: null, unlockedNow: false, benefit: null },
      ),
  };
  const benefits = {
    getOtherAvailableBenefits: jest
      .fn()
      .mockResolvedValue(options.otherBenefits ?? []),
  };
  const missions = { currentView: jest.fn().mockResolvedValue([]) };
  const streaks = {
    getStreaksForCustomers: jest.fn().mockResolvedValue(new Map()),
    getCurrentStreak: jest.fn().mockResolvedValue(NO_STREAK),
  };
  const returnChallenges = {
    currentViewForCustomers: jest.fn().mockResolvedValue(new Map()),
    currentView: jest.fn().mockResolvedValue(null),
  };
  return { prisma, rewardGoals, missions, streaks, returnChallenges, benefits };
}

function makeService(deps: ReturnType<typeof makeDeps>) {
  return new MyFlikkerService(
    deps.prisma as never,
    deps.rewardGoals as never,
    deps.missions as never,
    deps.streaks as never,
    deps.returnChallenges as never,
    deps.benefits as never,
  );
}

describe('MyFlikkerService.listPlaces — cross-business, but only this account’s own', () => {
  it('scopes the list strictly to this flikkerAccountId', async () => {
    const deps = makeDeps();
    const service = makeService(deps);

    await service.listPlaces('account-1');

    expect(deps.prisma.customer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { flikkerAccountId: 'account-1', isActive: true },
      }),
    );
  });

  it('returns one place per linked business, with visits and progress', async () => {
    const deps = makeDeps({
      customers: [
        customerRow({
          id: 'cust-a',
          businessId: 'biz-a',
          business: { name: 'Café A', logoUrl: null, primaryColor: null },
        }),
        customerRow({
          id: 'cust-b',
          businessId: 'biz-b',
          business: { name: 'Bar B', logoUrl: null, primaryColor: null },
        }),
      ],
    });
    const service = makeService(deps);

    const places = await service.listPlaces('account-1');

    expect(places).toHaveLength(2);
    expect(places.map((p) => p.businessId)).toEqual(['biz-a', 'biz-b']);
  });

  it('never queries any customer.findFirst without a businessId scope (no cross-tenant bleed)', async () => {
    const deps = makeDeps();
    const service = makeService(deps);

    await service.listPlaces('account-1');

    for (const call of deps.prisma.visit.count.mock.calls) {
      expect(call[0].where.businessId).toBeDefined();
      expect(call[0].where.customerId).toBeDefined();
    }
  });
});

describe('MyFlikkerService.placeDetail — per-business isolation (Fase E §38)', () => {
  it('404s instead of revealing whether the account has a relationship with a business it does not', async () => {
    const deps = makeDeps({ customer: null });
    const service = makeService(deps);

    await expect(service.placeDetail('account-1', 'biz-other')).rejects.toThrow(
      'Business not found',
    );
  });

  it('scopes the lookup to both the account AND the specific business', async () => {
    const deps = makeDeps();
    const service = makeService(deps);

    await service.placeDetail('account-1', 'biz-a');

    expect(deps.prisma.customer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          flikkerAccountId: 'account-1',
          businessId: 'biz-a',
          isActive: true,
        },
      }),
    );
  });

  it('reads visits and reward progress using the exact customerId this business owns', async () => {
    const deps = makeDeps({
      customer: customerRow({ id: 'cust-specific', businessId: 'biz-a' }),
    });
    const service = makeService(deps);

    await service.placeDetail('account-1', 'biz-a');

    expect(deps.prisma.visit.count).toHaveBeenCalledWith({
      where: { businessId: 'biz-a', customerId: 'cust-specific' },
    });
    expect(deps.rewardGoals.currentView).toHaveBeenCalledWith(
      'biz-a',
      'cust-specific',
    );
  });
});

describe('MyFlikkerService — customer-facing fields only (Fase E §20)', () => {
  it('never returns segment/assignment/experiment/uplift — only visits, progress, benefit', async () => {
    const deps = makeDeps({
      rewardView: {
        goal: {
          incentiveName: 'Upgrade gratis',
          progressVisits: 1,
          targetAdditionalVisits: 2,
          remainingVisits: 1,
        },
        unlockedNow: false,
        benefit: null,
      },
    });
    const service = makeService(deps);

    const place = await service.placeDetail('account-1', 'biz-a');

    expect(Object.keys(place)).toEqual([
      'businessId',
      'businessName',
      'logoUrl',
      'primaryColor',
      // Color de la experiencia pública: el mismo que ya ve el cliente en el
      // check-in, para que Mi Flikker no vuelva al fondo genérico.
      'checkinBackgroundColor',
      // Apariencia de la tarjeta: es cara-al-cliente por definición (el
      // cliente literalmente la ve), así que no viola §20 — lo que nunca
      // puede salir es segmento/assignment/experimento/uplift.
      'loyaltyCardColor',
      'loyaltyCardTextColor',
      'loyaltyCardBackgroundImage',
      'loyaltyStampAreaColor',
      'loyaltyStampColor',
      'loyaltyStampIcon',
      'loyaltyShowBusinessName',
      'loyaltyStampBackgroundPattern',
      'loyaltyStampBackgroundOpacity',
      'visitsTotal',
      'lastVisitAt',
      'rewardGoal',
      // C5.5: lo que el propio cliente ya ganó y la tienda pública del local.
      'rewardsUnlocked',
      'storeUrl',
      'benefitAvailable',
      // El premio de la tarjeta anterior ya vencido sin canjear — mismo
      // criterio de §20 que `benefitAvailable`: es la MISMA información,
      // solo que su ventana de canje ya cerró.
      'expiredBenefit',
      // Otros beneficios otorgados (ej. por una promoción manual), sin
      // canjear — cara-al-cliente por definición, mismo criterio que
      // `benefitAvailable` arriba.
      'otherBenefits',
      // Misiones: progreso y premio, ambos cosas que el cliente ya ve en la
      // pantalla de check-in. Nunca lleva participantes de otros clientes ni
      // nada de lo que §20 prohíbe.
      'missions',
      // Racha y desafío de vuelta: mismo criterio, cara-al-cliente por
      // definición — el cliente ya los ve en Desafíos, esto es el mismo dato
      // pero para ESTE lugar puntual.
      'streak',
      'returnChallenge',
    ]);
  });

  it('incluye la racha y el desafío de vuelta de ESTE negocio (no solo en la pestaña Desafíos)', async () => {
    const deps = makeDeps();
    deps.streaks.getCurrentStreak.mockResolvedValue({
      currentWeeks: 3,
      state: 'AT_RISK',
      currentWeekStart: '2026-08-31',
      deadlineDayKey: '2026-09-06',
    });
    deps.returnChallenges.currentView.mockResolvedValue({
      id: 'challenge-1',
      businessId: 'biz-a',
      expiresAt: '2026-09-10T03:00:00.000Z',
      deadlineDayKey: '2026-09-09',
    });
    const service = makeService(deps);

    const place = await service.placeDetail('account-1', 'biz-a');

    expect(deps.streaks.getCurrentStreak).toHaveBeenCalledWith({
      businessId: 'biz-a',
      customerId: 'cust-a',
      timezone: 'America/Montevideo',
    });
    expect(deps.returnChallenges.currentView).toHaveBeenCalledWith(
      'biz-a',
      'cust-a',
    );
    expect(place.streak).toEqual({
      currentWeeks: 3,
      state: 'AT_RISK',
      deadlineDayKey: '2026-09-06',
    });
    expect(place.returnChallenge).toEqual({
      challengeId: 'challenge-1',
      deadlineDayKey: '2026-09-09',
    });
  });

  it('una racha de una sola semana no aparece en el detalle del lugar (misma regla que Desafíos)', async () => {
    const deps = makeDeps();
    deps.streaks.getCurrentStreak.mockResolvedValue({
      currentWeeks: 1,
      state: 'ACTIVE',
      currentWeekStart: '2026-08-31',
      deadlineDayKey: '2026-09-06',
    });
    const service = makeService(deps);

    const place = await service.placeDetail('account-1', 'biz-a');

    expect(place.streak).toBeNull();
  });

  it('surfaces an UNLOCKED, not-yet-redeemed benefit as available', async () => {
    /*
      "Disponible" se decide comparando `expiresAt` contra la hora REAL
      (`new Date()` dentro de `placeDetail`), no contra un reloj inyectado.
      Con una fecha fija cercana, el test caduca: la que había acá era el
      2026-09-20 y empezó a fallar ese mismo día, cuando el beneficio pasó a
      estar vencido y el read-model —correctamente— devolvió `null`.

      Una fecha lejana mantiene el caso que este test quiere cubrir (un
      beneficio VIGENTE) sin depender del día en que se corra.
    */
    const expiresAt = new Date('2099-01-01T00:00:00.000Z');
    const deps = makeDeps({
      unlockedGoal: {
        incentiveDefinition: { name: 'Café gratis' },
        benefitParticipation: {
          redemptionCode: 'ABCD1234',
          expiresAt,
        },
      },
    });
    const service = makeService(deps);

    const place = await service.placeDetail('account-1', 'biz-a');

    expect(place.benefitAvailable).toEqual({
      name: 'Café gratis',
      code: 'ABCD1234',
      expiresAt: expiresAt.toISOString(),
    });
    expect(place.expiredBenefit).toBeNull();
    expect(deps.prisma.customerRewardGoal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: [RewardGoalStatus.UNLOCKED, RewardGoalStatus.EXPIRED] },
          benefitParticipationId: { not: null },
        }),
      }),
    );
  });

  it('reports no benefit available when nothing is unlocked', async () => {
    const deps = makeDeps({ unlockedGoal: null });
    const service = makeService(deps);

    const place = await service.placeDetail('account-1', 'biz-a');

    expect(place.benefitAvailable).toBeNull();
    expect(place.expiredBenefit).toBeNull();
  });

  /**
   * Punto 7 de la auditoría: causa raíz exacta del "el beneficio ya venció y
   * sigue mostrándose el QR". El chequeo es en TIEMPO REAL contra
   * `expiresAt`, no solo contra el `status` guardado — así no depende de que
   * el barrido diario (`expireOverdueUnlocked`) ya haya corrido.
   */
  it('un premio UNLOCKED con expiresAt ya pasado se muestra como vencido, NO como disponible', async () => {
    const deps = makeDeps({
      unlockedGoal: {
        incentiveDefinition: { name: 'Café gratis' },
        benefitParticipation: {
          benefitId: 'benefit-reward-goal',
          redemptionCode: 'ABCD1234',
          expiresAt: new Date('2020-01-01T00:00:00.000Z'), // bien en el pasado
        },
      },
    });
    const service = makeService(deps);

    const place = await service.placeDetail('account-1', 'biz-a');

    expect(place.benefitAvailable).toBeNull();
    expect(place.expiredBenefit).toEqual({
      name: 'Café gratis',
      expiredAt: '2020-01-01T00:00:00.000Z',
    });
  });

  it('un ciclo ya EXPIRED (post-barrido) también se muestra como vencido', async () => {
    const deps = makeDeps({
      unlockedGoal: {
        incentiveDefinition: { name: 'Café gratis' },
        benefitParticipation: {
          benefitId: 'benefit-reward-goal',
          redemptionCode: 'ABCD1234',
          expiresAt: new Date('2020-01-01T00:00:00.000Z'),
        },
      },
    });
    const service = makeService(deps);

    const place = await service.placeDetail('account-1', 'biz-a');

    // La query ya pide `status IN (UNLOCKED, EXPIRED)` — el mock representa
    // cualquiera de los dos, lo que importa es el resultado según expiresAt.
    expect(place.expiredBenefit?.name).toBe('Café gratis');
    expect(place.benefitAvailable).toBeNull();
  });

  it('sin ningún premio desbloqueado ni vencido, los dos campos son null', async () => {
    const deps = makeDeps({ unlockedGoal: null });
    const service = makeService(deps);

    const place = await service.placeDetail('account-1', 'biz-a');

    expect(place.benefitAvailable).toBeNull();
    expect(place.expiredBenefit).toBeNull();
  });

  it('surfaces a promotion-granted benefit as otherBenefits, independent of the reward-goal one', async () => {
    const deps = makeDeps({
      otherBenefits: [
        {
          benefitId: 'benefit-promo',
          type: 'discount',
          title: '10% off',
          description: null,
          terms: null,
          code: 'PROMO123',
          expiresAt: null,
        },
      ],
    });
    const service = makeService(deps);

    const place = await service.placeDetail('account-1', 'biz-a');

    expect(place.otherBenefits).toEqual([
      {
        title: '10% off',
        description: null,
        terms: null,
        code: 'PROMO123',
        expiresAt: null,
      },
    ]);
  });

  it('excludes the reward-goal benefit and the welcome gift when asking for other benefits', async () => {
    const deps = makeDeps({
      customer: customerRow({
        business: {
          name: 'Café A',
          logoUrl: null,
          primaryColor: null,
          welcomeBenefitId: 'benefit-welcome',
        },
      }),
      unlockedGoal: {
        incentiveDefinition: { name: 'Café gratis' },
        benefitParticipation: {
          benefitId: 'benefit-reward-goal',
          redemptionCode: 'ABCD1234',
          expiresAt: null,
        },
      },
    });
    const service = makeService(deps);

    await service.placeDetail('account-1', 'biz-a');

    expect(deps.benefits.getOtherAvailableBenefits).toHaveBeenCalledWith(
      'biz-a',
      'cust-a',
      ['benefit-reward-goal', 'benefit-welcome'],
    );
  });
});

describe('MyFlikkerService.listChallenges — misiones y rachas juntas', () => {
  function makeChallengeDeps() {
    const deps = makeDeps();
    deps.prisma.customer.findMany = jest.fn().mockResolvedValue([
      {
        id: 'cust-a',
        businessId: 'biz-a',
        business: {
          name: 'Bar Fraternidad',
          logoUrl: null,
          timezone: 'America/Montevideo',
        },
      },
    ]);
    return deps;
  }

  it('pide las rachas de TODOS los lugares en un solo llamado', async () => {
    const deps = makeChallengeDeps();
    const service = makeService(deps);

    await service.listChallenges('account-1');

    // Una llamada al batch, no una por negocio.
    expect(deps.streaks.getStreaksForCustomers).toHaveBeenCalledTimes(1);
    expect(deps.streaks.getStreaksForCustomers).toHaveBeenCalledWith(
      [
        {
          customerId: 'cust-a',
          businessId: 'biz-a',
          timezone: 'America/Montevideo',
        },
      ],
      expect.any(Date),
    );
  });

  it('una racha que vale la pena se convierte en tarjeta', async () => {
    const deps = makeChallengeDeps();
    deps.streaks.getStreaksForCustomers.mockResolvedValue(
      new Map([
        [
          // El Map viene clavado por customerId, no por businessId: una
          // cuenta puede tener dos Customer del mismo negocio.
          'cust-a',
          {
            currentWeeks: 3,
            state: 'AT_RISK',
            currentWeekStart: '2026-09-21',
            deadlineDayKey: '2026-09-27',
          },
        ],
      ]),
    );
    const service = makeService(deps);

    const challenges = await service.listChallenges('account-1');

    expect(challenges).toEqual([
      {
        kind: 'streak',
        businessId: 'biz-a',
        businessName: 'Bar Fraternidad',
        logoUrl: null,
        currentWeeks: 3,
        state: 'AT_RISK',
        timezone: 'America/Montevideo',
        deadlineDayKey: '2026-09-27',
      },
    ]);
  });

  it('una racha de una sola semana NO llega a la pantalla', async () => {
    const deps = makeChallengeDeps();
    deps.streaks.getStreaksForCustomers.mockResolvedValue(
      new Map([
        [
          // El Map viene clavado por customerId, no por businessId: una
          // cuenta puede tener dos Customer del mismo negocio.
          'cust-a',
          {
            currentWeeks: 1,
            state: 'ACTIVE',
            currentWeekStart: '2026-09-21',
            deadlineDayKey: '2026-09-27',
          },
        ],
      ]),
    );

    expect(await makeService(deps).listChallenges('account-1')).toEqual([]);
  });

  it('una racha rota tampoco', async () => {
    const deps = makeChallengeDeps();
    deps.streaks.getStreaksForCustomers.mockResolvedValue(
      new Map([
        [
          // El Map viene clavado por customerId, no por businessId: una
          // cuenta puede tener dos Customer del mismo negocio.
          'cust-a',
          {
            currentWeeks: 0,
            state: 'BROKEN',
            currentWeekStart: '2026-09-21',
            deadlineDayKey: '2026-09-27',
          },
        ],
      ]),
    );

    expect(await makeService(deps).listChallenges('account-1')).toEqual([]);
  });

  it('las misiones activas van antes que las rachas', async () => {
    const deps = makeChallengeDeps();
    deps.missions.currentView.mockResolvedValue([
      {
        missionId: 'm-1',
        name: 'Vení 3 veces',
        status: 'ACTIVE',
        endsAt: '2026-10-01T03:00:00.000Z',
        progress: { current: 1, target: 3, remaining: 2, complete: false },
      },
    ]);
    deps.streaks.getStreaksForCustomers.mockResolvedValue(
      new Map([
        [
          // El Map viene clavado por customerId, no por businessId: una
          // cuenta puede tener dos Customer del mismo negocio.
          'cust-a',
          {
            currentWeeks: 3,
            state: 'AT_RISK',
            currentWeekStart: '2026-09-21',
            deadlineDayKey: '2026-09-27',
          },
        ],
      ]),
    );

    const challenges = await makeService(deps).listChallenges('account-1');

    expect(challenges.map((c) => c.kind)).toEqual(['mission', 'streak']);
  });

  it('sin misiones ni rachas la lista queda vacía, no rota', async () => {
    const deps = makeChallengeDeps();

    expect(await makeService(deps).listChallenges('account-1')).toEqual([]);
  });
});

/**
 * Mi Flikker → Premios. Una fila por `BenefitParticipation`, de todos los
 * negocios de la cuenta, con el estado derivado de los datos reales:
 * `redeemedAt` manda sobre `expiresAt`, y sin ninguno de los dos el premio
 * está disponible.
 */
describe('MyFlikkerService.listRewards', () => {
  const NOW = new Date('2026-09-10T12:00:00.000Z');

  function participation(over: Record<string, unknown> = {}) {
    return {
      id: 'part-1',
      businessId: 'biz-a',
      source: 'REWARD_GOAL',
      redemptionCode: 'ABCD1234',
      expiresAt: null,
      redeemedAt: null,
      benefitTitleSnapshot: 'Café gratis',
      benefit: { title: 'Café gratis (renombrado)' },
      business: { name: 'Café A', logoUrl: null },
      ...over,
    };
  }

  it('AVAILABLE: sin canjear y sin vencer, con su código', async () => {
    const deps = makeDeps({ participations: [participation()] });

    const [reward] = await makeService(deps).listRewards('account-1', NOW);

    expect(reward).toMatchObject({
      participationId: 'part-1',
      status: 'AVAILABLE',
      redemptionCode: 'ABCD1234',
      businessName: 'Café A',
      href: '/beneficio/part-1',
    });
  });

  it('REDEEMED: canjeado, y el código NO viaja en el payload', async () => {
    const deps = makeDeps({
      participations: [
        participation({ redeemedAt: new Date('2026-09-08T18:30:00.000Z') }),
      ],
    });

    const [reward] = await makeService(deps).listRewards('account-1', NOW);

    expect(reward.status).toBe('REDEEMED');
    expect(reward.redemptionCode).toBeNull();
    expect(reward.redeemedAt).toBe('2026-09-08T18:30:00.000Z');
  });

  it('EXPIRED: vencido sin canjear, y el código NO viaja en el payload', async () => {
    const deps = makeDeps({
      participations: [
        participation({ expiresAt: new Date('2026-09-09T00:00:00.000Z') }),
      ],
    });

    const [reward] = await makeService(deps).listRewards('account-1', NOW);

    expect(reward.status).toBe('EXPIRED');
    expect(reward.redemptionCode).toBeNull();
    expect(reward.expiresAt).toBe('2026-09-09T00:00:00.000Z');
  });

  it('canjeado gana sobre vencido: si se canjeó, es REDEEMED aunque la fecha ya pasó', async () => {
    const deps = makeDeps({
      participations: [
        participation({
          redeemedAt: new Date('2026-09-01T10:00:00.000Z'),
          expiresAt: new Date('2026-09-05T00:00:00.000Z'),
        }),
      ],
    });

    const [reward] = await makeService(deps).listRewards('account-1', NOW);

    expect(reward.status).toBe('REDEEMED');
  });

  it('usa el título prometido en ESA emisión, no el actual del catálogo', async () => {
    const deps = makeDeps({ participations: [participation()] });

    const [reward] = await makeService(deps).listRewards('account-1', NOW);

    expect(reward.benefitTitle).toBe('Café gratis');
  });

  it('dos emisiones con el MISMO título siguen siendo dos premios distintos', async () => {
    const deps = makeDeps({
      participations: [
        participation({ id: 'part-1', redemptionCode: 'AAA11111' }),
        participation({ id: 'part-2', redemptionCode: 'BBB22222' }),
      ],
    });

    const rewards = await makeService(deps).listRewards('account-1', NOW);

    expect(rewards).toHaveLength(2);
    expect(rewards.map((r) => r.participationId)).toEqual(['part-1', 'part-2']);
    expect(rewards.map((r) => r.redemptionCode)).toEqual([
      'AAA11111',
      'BBB22222',
    ]);
  });

  it('cruza negocios: cada premio lleva el suyo', async () => {
    const deps = makeDeps({
      participations: [
        participation({
          id: 'p-a',
          businessId: 'biz-a',
          business: { name: 'Café A', logoUrl: null },
        }),
        participation({
          id: 'p-b',
          businessId: 'biz-b',
          business: { name: 'Bar B', logoUrl: 'https://logo/b.png' },
        }),
      ],
    });

    const rewards = await makeService(deps).listRewards('account-1', NOW);

    expect(rewards.map((r) => r.businessName).sort()).toEqual([
      'Bar B',
      'Café A',
    ]);
    expect(rewards.find((r) => r.businessId === 'biz-b')?.businessLogo).toBe(
      'https://logo/b.png',
    );
  });

  it('prioriza disponibles, después canjeados, después vencidos', async () => {
    const deps = makeDeps({
      participations: [
        participation({
          id: 'vencido',
          expiresAt: new Date('2026-09-09T00:00:00.000Z'),
        }),
        participation({
          id: 'canjeado',
          redeemedAt: new Date('2026-09-08T00:00:00.000Z'),
        }),
        participation({ id: 'disponible' }),
      ],
    });

    const rewards = await makeService(deps).listRewards('account-1', NOW);

    expect(rewards.map((r) => r.participationId)).toEqual([
      'disponible',
      'canjeado',
      'vencido',
    ]);
  });

  it('solo pide participaciones de los Customer de ESTA cuenta, y con código', async () => {
    const deps = makeDeps({
      customers: [{ id: 'cust-a' }, { id: 'cust-b' }],
      participations: [],
    });

    await makeService(deps).listRewards('account-1', NOW);

    expect(deps.prisma.customer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { flikkerAccountId: 'account-1', isActive: true },
      }),
    );
    expect(deps.prisma.benefitParticipation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          customerId: { in: ['cust-a', 'cust-b'] },
          redemptionCode: { not: null },
        },
      }),
    );
  });

  it('una cuenta sin ningún Customer no consulta premios y devuelve vacío', async () => {
    const deps = makeDeps({ customers: [], participations: [] });

    expect(await makeService(deps).listRewards('account-1', NOW)).toEqual([]);
    expect(deps.prisma.benefitParticipation.findMany).not.toHaveBeenCalled();
  });
});

describe('MyFlikkerService.getAccountProfile', () => {
  it('devuelve el teléfono de la cuenta y el nombre del Customer más reciente', async () => {
    const deps = makeDeps({ customer: { name: 'Fabrizio' } });

    expect(await makeService(deps).getAccountProfile('account-1')).toEqual({
      phone: '+59891624988',
      name: 'Fabrizio',
    });
  });

  it('sin ningún nombre cargado, `name` es null — no se inventa', async () => {
    const deps = makeDeps({ customer: null });

    expect(await makeService(deps).getAccountProfile('account-1')).toEqual({
      phone: '+59891624988',
      name: null,
    });
  });
});
