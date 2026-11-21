import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BusinessStatus,
  ExperienceVersion,
  Prisma,
  SubscriptionStatus,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { JARVIS_CONTRACT_VERSION } from './jarvis.constants';
import {
  ActivityGranularity,
  ActivityQueryDto,
  BusinessesQueryDto,
  MetricsQueryDto,
  SubscriptionsQueryDto,
} from './dto/jarvis-query.dto';

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;

@Injectable()
export class JarvisIntegrationService {
  constructor(private readonly prisma: PrismaService) {}

  health() {
    return {
      status: 'ok',
      integration: 'jarvis',
      contractVersion: JARVIS_CONTRACT_VERSION,
      readOnly: true,
      generatedAt: new Date().toISOString(),
    };
  }

  async businesses(query: BusinessesQueryDto) {
    const where: Prisma.BusinessWhereInput = { archivedAt: null };
    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: 'insensitive' } },
        { legalName: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    if (query.country) where.country = query.country;
    if (query.industry) where.industry = query.industry;
    if (query.status) where.status = query.status;
    if (query.subscriptionStatus) {
      where.subscription = {
        is: { status: query.subscriptionStatus },
      };
    }

    const skip = (query.page - 1) * query.pageSize;
    const [total, rows] = await Promise.all([
      this.prisma.business.count({ where }),
      this.prisma.business.findMany({
        where,
        skip,
        take: query.pageSize,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        select: {
          id: true,
          name: true,
          country: true,
          industry: true,
          vertical: true,
          createdAt: true,
          status: true,
          isActive: true,
          branches: {
            where: { isActive: true },
            orderBy: { createdAt: 'asc' },
            take: 1,
            select: { city: true },
          },
          _count: { select: { branches: true } },
          subscription: {
            select: {
              status: true,
              plan: { select: { name: true, slug: true } },
            },
          },
          visits: {
            orderBy: { occurredAt: 'desc' },
            take: 1,
            select: { occurredAt: true },
          },
          googleReviews: {
            orderBy: { detectedAt: 'desc' },
            take: 1,
            select: { detectedAt: true },
          },
        },
      }),
    ]);

    return {
      data: rows.map((row) => ({
        id: row.id,
        name: row.name,
        country: row.country,
        city: row.branches[0]?.city ?? null,
        industry: row.industry ?? row.vertical ?? null,
        registeredAt: row.createdAt,
        status: row.status,
        enabled: row.isActive,
        branchCount: row._count.branches,
        plan: row.subscription?.plan ?? null,
        subscriptionStatus: row.subscription?.status ?? null,
        lastRelevantActivityAt: latestDate([
          row.visits[0]?.occurredAt,
          row.googleReviews[0]?.detectedAt,
        ]),
      })),
      pagination: pagination(query.page, query.pageSize, total),
      dataUpdatedAt: new Date().toISOString(),
    };
  }

  async businessSummary(id: string) {
    const business = await this.prisma.business.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        country: true,
        industry: true,
        vertical: true,
        status: true,
        isActive: true,
        createdAt: true,
        onboardingCompletedAt: true,
        experienceVersion: true,
        retentionEngineV2Enabled: true,
        subscription: {
          select: {
            status: true,
            currentPeriodStart: true,
            currentPeriodEnd: true,
            trialEndsAt: true,
            canceledAt: true,
            plan: {
              select: {
                name: true,
                slug: true,
                currency: true,
                priceAmount: true,
              },
            },
          },
        },
        _count: {
          select: {
            branches: true,
            customers: true,
            visits: true,
            campaigns: true,
            googleReviews: true,
            benefits: true,
            rewardGoals: true,
          },
        },
      },
    });
    if (!business) throw new NotFoundException('Business not found');

    const [activeCustomers, recurringCustomers, redeemedBenefits] =
      await Promise.all([
        this.prisma.visit.groupBy({
          by: ['customerId'],
          where: { businessId: id },
        }),
        this.prisma.visit.groupBy({
          by: ['customerId'],
          where: { businessId: id, isReturn: true },
        }),
        this.prisma.benefitParticipation.count({
          where: { businessId: id, redeemedAt: { not: null } },
        }),
      ]);

    const available = {
      checkins: business.experienceVersion === ExperienceVersion.CHECKIN_V2,
      rewardGoals: business.experienceVersion === ExperienceVersion.CHECKIN_V2,
      retentionV2: business.retentionEngineV2Enabled,
      reviews: true,
      campaigns: true,
      benefits: true,
    };
    return {
      business: {
        id: business.id,
        name: business.name,
        country: business.country,
        industry: business.industry ?? business.vertical ?? null,
        status: business.status,
        enabled: business.isActive,
        registeredAt: business.createdAt,
        ageDays: Math.floor(
          (Date.now() - business.createdAt.getTime()) / DAY_MS,
        ),
      },
      onboarding: {
        available: true,
        completed: business.onboardingCompletedAt !== null,
        completedAt: business.onboardingCompletedAt,
      },
      features: {
        available,
        used: {
          checkins: business._count.visits > 0,
          rewardGoals: business._count.rewardGoals > 0,
          reviews: business._count.googleReviews > 0,
          campaigns: business._count.campaigns > 0,
          benefits: business._count.benefits > 0,
        },
      },
      subscription: business.subscription,
      metrics: {
        branches: business._count.branches,
        customersRegistered: business._count.customers,
        customersWithVisits: activeCustomers.length,
        recurringCustomers: recurringCustomers.length,
        checkins: business._count.visits,
        reviews: business._count.googleReviews,
        rewardsCreated: business._count.rewardGoals,
        benefitsRedeemed: redeemedBenefits,
      },
      dataUpdatedAt: new Date().toISOString(),
    };
  }

  async activity(id: string, query: ActivityQueryDto) {
    await this.assertBusiness(id);
    const { from, to } = parseRange(query.from, query.to);
    const previousFrom = new Date(
      from.getTime() - (to.getTime() - from.getTime()),
    );
    const previousTo = new Date(from);
    const [current, previous] = await Promise.all([
      this.activityWindow(id, from, to, query.granularity, true),
      this.activityWindow(
        id,
        previousFrom,
        previousTo,
        query.granularity,
        false,
      ),
    ]);
    return {
      businessId: id,
      range: { from, to, granularity: query.granularity },
      totals: current.totals,
      previousPeriod: {
        from: previousFrom,
        to: previousTo,
        totals: previous.totals,
      },
      series: current.series,
      unavailable: {
        stampsAwarded:
          'Visit-based stamps are derived against goal lifecycles and are not stored as independent events.',
        invoices: 'No Flikker SaaS invoice model exists.',
      },
      dataUpdatedAt: new Date().toISOString(),
    };
  }

  private async activityWindow(
    businessId: string,
    from: Date,
    to: Date,
    granularity: ActivityGranularity,
    includeSeries: boolean,
  ) {
    const date = { gte: from, lt: to };
    const [
      visits,
      customers,
      bonusStamps,
      earned,
      redeemed,
      benefits,
      reviews,
      campaigns,
      campaignExecutions,
    ] = await Promise.all([
      this.prisma.visit.findMany({
        where: { businessId, occurredAt: date },
        select: { occurredAt: true, customerId: true, isReturn: true },
      }),
      this.prisma.customer.findMany({
        where: { businessId, createdAt: date },
        select: { createdAt: true, id: true },
      }),
      this.prisma.rewardGoalBonusStamp.findMany({
        where: { businessId, createdAt: date },
        select: { createdAt: true },
      }),
      this.prisma.customerRewardGoal.findMany({
        where: { businessId, unlockedAt: date },
        select: { unlockedAt: true },
      }),
      this.prisma.customerRewardGoal.findMany({
        where: { businessId, redeemedAt: date },
        select: { redeemedAt: true },
      }),
      this.prisma.benefitParticipation.findMany({
        where: { businessId, redeemedAt: date },
        select: { redeemedAt: true },
      }),
      this.prisma.googleReview.findMany({
        where: { businessId, postedAt: date },
        select: { postedAt: true },
      }),
      this.prisma.campaign.findMany({
        where: { businessId, createdAt: date },
        select: { createdAt: true },
      }),
      this.prisma.campaignExecution.findMany({
        where: { businessId, executedAt: date },
        select: { executedAt: true },
      }),
    ]);

    const totals = {
      checkins: visits.length,
      newCustomers: customers.length,
      activeCustomers: new Set(visits.map((v) => v.customerId)).size,
      recurringCustomers: new Set(
        visits.filter((v) => v.isReturn).map((v) => v.customerId),
      ).size,
      bonusStampsAwarded: bonusStamps.length,
      stampsAwarded: null,
      rewardsEarned: earned.length,
      rewardsRedeemed: redeemed.length,
      benefitsRedeemed: benefits.length,
      reviewsPublished: reviews.length,
      campaignsCreated: campaigns.length,
      campaignExecutions: campaignExecutions.length,
    };
    if (!includeSeries) return { totals, series: [] };

    const buckets = makeBuckets(from, to, granularity);
    for (const visit of visits) {
      const bucket = buckets.get(bucketKey(visit.occurredAt, granularity));
      if (bucket) {
        bucket.checkins++;
        bucket.activeCustomerIds.add(visit.customerId);
        if (visit.isReturn) bucket.recurringCustomerIds.add(visit.customerId);
      }
    }
    addDates(
      buckets,
      customers.map((x) => x.createdAt),
      granularity,
      'newCustomers',
    );
    addDates(
      buckets,
      bonusStamps.map((x) => x.createdAt),
      granularity,
      'bonusStampsAwarded',
    );
    addDates(
      buckets,
      earned.map((x) => x.unlockedAt),
      granularity,
      'rewardsEarned',
    );
    addDates(
      buckets,
      redeemed.map((x) => x.redeemedAt),
      granularity,
      'rewardsRedeemed',
    );
    addDates(
      buckets,
      benefits.map((x) => x.redeemedAt),
      granularity,
      'benefitsRedeemed',
    );
    addDates(
      buckets,
      reviews.map((x) => x.postedAt),
      granularity,
      'reviewsPublished',
    );
    addDates(
      buckets,
      campaigns.map((x) => x.createdAt),
      granularity,
      'campaignsCreated',
    );
    addDates(
      buckets,
      campaignExecutions.map((x) => x.executedAt),
      granularity,
      'campaignExecutions',
    );

    return {
      totals,
      series: [...buckets.values()].map(serializeBucket),
    };
  }

  async metrics(query: MetricsQueryDto) {
    const defaultTo = new Date();
    const defaultFrom = new Date(defaultTo.getTime() - 90 * DAY_MS);
    const { from, to } = parseRange(
      query.from ?? defaultFrom.toISOString(),
      query.to ?? defaultTo.toISOString(),
    );
    const last30 = new Date(to.getTime() - 30 * DAY_MS);
    const [
      registered,
      enabled,
      subscribed,
      recent,
      customers,
      checkins,
      businessesWithActivity,
      usedLast30,
      countries,
      cities,
      industries,
      businesses,
      visits,
    ] = await Promise.all([
      this.prisma.business.count({ where: { archivedAt: null } }),
      this.prisma.business.count({
        where: {
          archivedAt: null,
          isActive: true,
          status: BusinessStatus.ACTIVE,
        },
      }),
      this.prisma.subscription.count({
        where: {
          status: {
            in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIALING],
          },
        },
      }),
      this.prisma.business.count({
        where: { createdAt: { gte: from, lt: to } },
      }),
      this.prisma.customer.count(),
      this.prisma.visit.count(),
      this.prisma.visit.groupBy({
        by: ['businessId'],
        where: { occurredAt: { gte: from, lt: to } },
      }),
      this.prisma.visit.groupBy({
        by: ['businessId'],
        where: { occurredAt: { gte: last30, lt: to } },
      }),
      this.prisma.business.groupBy({
        by: ['country'],
        where: { archivedAt: null },
        _count: { _all: true },
      }),
      this.prisma.branch.groupBy({
        by: ['city'],
        where: { isActive: true, business: { archivedAt: null } },
        _count: { _all: true },
      }),
      this.prisma.business.groupBy({
        by: ['industry'],
        where: { archivedAt: null },
        _count: { _all: true },
      }),
      this.prisma.business.findMany({
        where: { createdAt: { gte: from, lt: to } },
        select: { createdAt: true },
      }),
      this.prisma.visit.findMany({
        where: { occurredAt: { gte: from, lt: to } },
        select: { occurredAt: true },
      }),
    ]);

    const [
      checkinAdoption,
      rewardsAdoption,
      campaignsAdoption,
      reviewsAdoption,
    ] = await Promise.all([
      this.prisma.business.count({
        where: {
          archivedAt: null,
          experienceVersion: ExperienceVersion.CHECKIN_V2,
        },
      }),
      this.prisma.customerRewardGoal.groupBy({ by: ['businessId'] }),
      this.prisma.campaign.groupBy({ by: ['businessId'] }),
      this.prisma.googleReview.groupBy({ by: ['businessId'] }),
    ]);

    const buckets = makeBuckets(
      from,
      to,
      query.granularity as ActivityGranularity,
    );
    addDates(
      buckets,
      businesses.map((x) => x.createdAt),
      query.granularity as ActivityGranularity,
      'businessesRegistered',
    );
    addDates(
      buckets,
      visits.map((x) => x.occurredAt),
      query.granularity as ActivityGranularity,
      'checkins',
    );
    return {
      businesses: {
        registered,
        enabledActiveStatus: enabled,
        activeSubscription: subscribed,
        registeredInRange: recent,
        withActivityInRange: businessesWithActivity.length,
        usingProductLast30Days: usedLast30.length,
      },
      totals: { checkins, customersRegistered: customers },
      featureAdoption: {
        checkinV2Available: checkinAdoption,
        rewardGoalsUsed: rewardsAdoption.length,
        campaignsUsed: campaignsAdoption.length,
        googleReviewsConnectedOrSynced: reviewsAdoption.length,
        denominator: registered,
      },
      geography: {
        byCountry: countries.map((x) => ({
          country: x.country,
          businesses: x._count._all,
        })),
        byBranchCity: cities.map((x) => ({
          city: x.city,
          branches: x._count._all,
        })),
        note: 'City is distributed by active branch because no canonical business city is stored.',
      },
      byIndustry: industries.map((x) => ({
        industry: x.industry,
        businesses: x._count._all,
      })),
      evolution: [...buckets.values()].map(serializeBucket),
      range: { from, to, granularity: query.granularity },
      dataUpdatedAt: new Date().toISOString(),
    };
  }

  async subscriptions(query: SubscriptionsQueryDto) {
    const where: Prisma.SubscriptionWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.plan) where.plan = { is: { slug: query.plan } };
    const skip = (query.page - 1) * query.pageSize;
    const [total, rows] = await Promise.all([
      this.prisma.subscription.count({ where }),
      this.prisma.subscription.findMany({
        where,
        skip,
        take: query.pageSize,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        select: {
          id: true,
          status: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          trialEndsAt: true,
          canceledAt: true,
          createdAt: true,
          business: { select: { id: true, name: true } },
          plan: {
            select: {
              id: true,
              name: true,
              slug: true,
              currency: true,
              priceAmount: true,
            },
          },
        },
      }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id,
        business: row.business,
        plan: { id: row.plan.id, name: row.plan.name, slug: row.plan.slug },
        currency: row.plan.currency,
        priceAmount: row.plan.priceAmount,
        priceSource: 'current_plan_catalog_not_contract_snapshot',
        startedAt: row.currentPeriodStart,
        status: row.status,
        nextRenewalAt:
          row.status === SubscriptionStatus.ACTIVE
            ? row.currentPeriodEnd
            : null,
        currentPeriodEnd: row.currentPeriodEnd,
        trialEndsAt: row.trialEndsAt,
        canceledAt: row.canceledAt,
        createdAt: row.createdAt,
      })),
      pagination: pagination(query.page, query.pageSize, total),
      dataUpdatedAt: new Date().toISOString(),
    };
  }

  async billing(query: SubscriptionsQueryDto) {
    const subscriptions = await this.subscriptions(query);
    return {
      availability: {
        invoices: false,
        confirmedPayments: false,
        overdueStatus: false,
        reason:
          'The schema has subscriptions and plan catalog prices, but no Flikker SaaS invoice or payment ledger.',
      },
      invoices: [],
      confirmedPayments: [],
      upcomingRenewals: subscriptions.data.map((row) => ({
        subscriptionId: row.id,
        business: row.business,
        date: row.nextRenewalAt,
        amount: row.priceAmount,
        currency: row.currency,
        paymentStatus: null,
      })),
      pagination: subscriptions.pagination,
      dataUpdatedAt: new Date().toISOString(),
    };
  }

  async product() {
    const plans = await this.prisma.plan.findMany({
      where: { isActive: true },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        currency: true,
        priceAmount: true,
        trialDays: true,
        maxBranches: true,
        maxMembers: true,
        maxCampaigns: true,
        maxCustomers: true,
        messageQuotaMonthly: true,
      },
    });
    return {
      contractVersion: JARVIS_CONTRACT_VERSION,
      modules: [
        {
          key: 'checkins',
          implemented: true,
          availability: 'CHECKIN_V2 businesses',
        },
        {
          key: 'reward_goals',
          implemented: true,
          availability: 'feature-configured businesses',
        },
        {
          key: 'benefits',
          implemented: true,
          availability: 'plan and configuration dependent',
        },
        {
          key: 'retention_v2',
          implemented: true,
          availability: 'disabled per business by default',
        },
        {
          key: 'reviews',
          implemented: true,
          availability: 'all businesses; Google data requires connection',
        },
        {
          key: 'campaigns',
          implemented: true,
          availability: 'plan limits apply',
        },
        {
          key: 'commerce',
          implemented: true,
          availability: 'separate merchant storefront module',
        },
      ],
      plans,
      futureFeatures: null,
      futureFeaturesUnavailableReason:
        'No authoritative structured roadmap is stored in the runtime schema.',
      dataUpdatedAt: new Date().toISOString(),
    };
  }

  private async assertBusiness(id: string) {
    const business = await this.prisma.business.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!business) throw new NotFoundException('Business not found');
  }
}

type Bucket = {
  periodStart: string;
  checkins: number;
  newCustomers: number;
  bonusStampsAwarded: number;
  rewardsEarned: number;
  rewardsRedeemed: number;
  benefitsRedeemed: number;
  reviewsPublished: number;
  campaignsCreated: number;
  campaignExecutions: number;
  businessesRegistered: number;
  activeCustomerIds: Set<string>;
  recurringCustomerIds: Set<string>;
};

type BucketCountField =
  | 'checkins'
  | 'newCustomers'
  | 'bonusStampsAwarded'
  | 'rewardsEarned'
  | 'rewardsRedeemed'
  | 'benefitsRedeemed'
  | 'reviewsPublished'
  | 'campaignsCreated'
  | 'campaignExecutions'
  | 'businessesRegistered';

function parseRange(fromValue: string, toValue: string) {
  const from = new Date(fromValue);
  const to = new Date(toValue);
  if (
    !Number.isFinite(from.getTime()) ||
    !Number.isFinite(to.getTime()) ||
    from >= to
  )
    throw new BadRequestException('from must be before to');
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS)
    throw new BadRequestException(
      `Date range cannot exceed ${MAX_RANGE_DAYS} days`,
    );
  if (to.getTime() > Date.now() + DAY_MS)
    throw new BadRequestException(
      'to cannot be more than one day in the future',
    );
  return { from, to };
}

function pagination(page: number, pageSize: number, total: number) {
  return { page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
}

function latestDate(values: Array<Date | null | undefined>) {
  const dates = values.filter((x): x is Date => Boolean(x));
  return dates.length
    ? new Date(Math.max(...dates.map((x) => x.getTime())))
    : null;
}

function bucketKey(date: Date, granularity: ActivityGranularity) {
  const result = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  if (granularity === ActivityGranularity.MONTH) result.setUTCDate(1);
  if (granularity === ActivityGranularity.WEEK) {
    const day = result.getUTCDay() || 7;
    result.setUTCDate(result.getUTCDate() - day + 1);
  }
  return result.toISOString();
}

function makeBuckets(from: Date, to: Date, granularity: ActivityGranularity) {
  const buckets = new Map<string, Bucket>();
  let cursor = new Date(bucketKey(from, granularity));
  while (cursor < to) {
    const key = cursor.toISOString();
    buckets.set(key, {
      periodStart: key,
      checkins: 0,
      newCustomers: 0,
      bonusStampsAwarded: 0,
      rewardsEarned: 0,
      rewardsRedeemed: 0,
      benefitsRedeemed: 0,
      reviewsPublished: 0,
      campaignsCreated: 0,
      campaignExecutions: 0,
      businessesRegistered: 0,
      activeCustomerIds: new Set(),
      recurringCustomerIds: new Set(),
    });
    if (granularity === ActivityGranularity.MONTH)
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else
      cursor = new Date(
        cursor.getTime() +
          (granularity === ActivityGranularity.WEEK ? 7 : 1) * DAY_MS,
      );
  }
  return buckets;
}

function addDates(
  buckets: Map<string, Bucket>,
  dates: Array<Date | null>,
  granularity: ActivityGranularity,
  field: BucketCountField,
) {
  for (const date of dates) {
    if (!date) continue;
    const bucket = buckets.get(bucketKey(date, granularity));
    if (bucket) bucket[field] += 1;
  }
}

function serializeBucket(bucket: Bucket) {
  const { activeCustomerIds, recurringCustomerIds, ...counts } = bucket;
  return {
    ...counts,
    activeCustomers: activeCustomerIds.size,
    recurringCustomers: recurringCustomerIds.size,
    stampsAwarded: null,
  };
}
