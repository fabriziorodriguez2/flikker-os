import { BadRequestException } from '@nestjs/common';
import { ActivityGranularity } from './dto/jarvis-query.dto';
import { JarvisIntegrationService } from './jarvis-integration.service';

describe('JarvisIntegrationService', () => {
  let prisma: any;
  let service: JarvisIntegrationService;

  beforeEach(() => {
    prisma = {
      business: {
        findUnique: jest.fn().mockResolvedValue({ id: 'business-a' }),
        count: jest.fn(),
        findMany: jest.fn(),
      },
      subscription: { count: jest.fn(), findMany: jest.fn() },
      visit: { findMany: jest.fn(), groupBy: jest.fn(), count: jest.fn() },
      customer: { findMany: jest.fn(), count: jest.fn() },
      rewardGoalBonusStamp: { findMany: jest.fn() },
      customerRewardGoal: { findMany: jest.fn() },
      benefitParticipation: { findMany: jest.fn() },
      googleReview: { findMany: jest.fn() },
      campaign: { findMany: jest.fn() },
      campaignExecution: { findMany: jest.fn() },
      branch: { groupBy: jest.fn() },
    };
    service = new JarvisIntegrationService(prisma);
  });

  it('calculates aggregate activity without returning customer identity', async () => {
    prisma.visit.findMany
      .mockResolvedValueOnce([
        {
          occurredAt: new Date('2026-11-01T10:00:00Z'),
          customerId: 'c1',
          isReturn: false,
        },
        {
          occurredAt: new Date('2026-11-02T10:00:00Z'),
          customerId: 'c1',
          isReturn: true,
        },
      ])
      .mockResolvedValueOnce([]);
    prisma.customer.findMany
      .mockResolvedValueOnce([
        { createdAt: new Date('2026-11-01T09:00:00Z'), id: 'c1' },
      ])
      .mockResolvedValueOnce([]);
    prisma.rewardGoalBonusStamp.findMany.mockResolvedValue([]);
    prisma.customerRewardGoal.findMany.mockResolvedValue([]);
    prisma.benefitParticipation.findMany.mockResolvedValue([]);
    prisma.googleReview.findMany.mockResolvedValue([]);
    prisma.campaign.findMany.mockResolvedValue([]);
    prisma.campaignExecution.findMany.mockResolvedValue([]);

    const result = await service.activity('business-a', {
      from: '2026-11-01T00:00:00Z',
      to: '2026-11-08T00:00:00Z',
      granularity: ActivityGranularity.DAY,
    });
    expect(result.totals).toMatchObject({
      checkins: 2,
      newCustomers: 1,
      activeCustomers: 1,
      recurringCustomers: 1,
      stampsAwarded: null,
    });
    expect(JSON.stringify(result)).not.toContain('customerId');
    expect(JSON.stringify(result)).not.toContain('c1');
  });

  it('distinguishes unavailable stamp data from zero', async () => {
    prisma.visit.findMany.mockResolvedValue([]);
    prisma.customer.findMany.mockResolvedValue([]);
    prisma.rewardGoalBonusStamp.findMany.mockResolvedValue([]);
    prisma.customerRewardGoal.findMany.mockResolvedValue([]);
    prisma.benefitParticipation.findMany.mockResolvedValue([]);
    prisma.googleReview.findMany.mockResolvedValue([]);
    prisma.campaign.findMany.mockResolvedValue([]);
    prisma.campaignExecution.findMany.mockResolvedValue([]);
    const result = await service.activity('business-a', {
      from: '2026-11-01T00:00:00Z',
      to: '2026-11-02T00:00:00Z',
      granularity: ActivityGranularity.DAY,
    });
    expect(result.totals.stampsAwarded).toBeNull();
    expect(result.totals.checkins).toBe(0);
  });

  it('rejects reversed and excessive date ranges', async () => {
    await expect(
      service.activity('business-a', {
        from: '2026-11-08T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
        granularity: ActivityGranularity.DAY,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.activity('business-a', {
        from: '2024-01-01T00:00:00Z',
        to: '2026-01-01T00:00:00Z',
        granularity: ActivityGranularity.DAY,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('applies bounded pagination and returns no consumer PII', async () => {
    prisma.business.count.mockResolvedValue(1);
    prisma.business.findMany.mockResolvedValue([
      {
        id: 'business-a',
        name: 'Cafe Example',
        country: 'UY',
        industry: 'cafe',
        vertical: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        status: 'ACTIVE',
        isActive: true,
        branches: [{ city: 'Montevideo' }],
        _count: { branches: 1 },
        subscription: null,
        visits: [],
        googleReviews: [],
      },
    ]);
    const result = await service.businesses({ page: 2, pageSize: 10 });
    expect(prisma.business.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 10 }),
    );
    expect(result.pagination).toEqual({
      page: 2,
      pageSize: 10,
      total: 1,
      totalPages: 1,
    });
    expect(JSON.stringify(result)).not.toMatch(/phone|email|birthday|token/i);
  });

  it('reports SaaS billing facts as unavailable instead of inferring payment', async () => {
    prisma.subscription.count.mockResolvedValue(1);
    prisma.subscription.findMany.mockResolvedValue([
      {
        id: 'sub-1',
        status: 'ACTIVE',
        currentPeriodStart: new Date('2026-11-01T00:00:00Z'),
        currentPeriodEnd: new Date('2026-12-01T00:00:00Z'),
        trialEndsAt: null,
        canceledAt: null,
        createdAt: new Date('2026-11-01T00:00:00Z'),
        business: { id: 'business-a', name: 'Cafe Example' },
        plan: {
          id: 'plan-1',
          name: 'Pro',
          slug: 'pro',
          currency: 'UYU',
          priceAmount: 1000,
        },
      },
    ]);
    const result = await service.billing({ page: 1, pageSize: 25 });
    expect(result.availability.confirmedPayments).toBe(false);
    expect(result.invoices).toEqual([]);
    expect(result.confirmedPayments).toEqual([]);
    expect(result.upcomingRenewals[0].paymentStatus).toBeNull();
  });
});
