import { randomUUID } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { ExperienceVersion, MembershipRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { VisitSourcesRepository } from '../visit-sources/visit-sources.repository';
import { BenefitsRepository } from '../benefits/benefits.repository';
import { BenefitsService } from '../benefits/benefits.service';
import { ProgramAuditService } from '../program-audit/program-audit.service';
import { RetentionSettingsService } from '../retention-v2/retention-settings.service';
import { RetentionExperimentsAdminService } from '../retention-v2/retention-experiments-admin.service';
import { RetentionV2BootstrapService } from '../retention-v2/retention-v2-bootstrap.service';
import { LoyaltyProgramService } from '../reward-goals/loyalty-program.service';
import { PlansService } from '../plans/plans.service';
import { PlansRepository } from '../plans/plans.repository';
import { OnboardingService } from './onboarding.service';
import { RegistrationCompletedService } from './registration-completed.service';
import { DomainEventClaimService } from '../domain-events/domain-event-claim.service';
import { EmailService } from '../../jobs/email.service';
import { WhatsAppBspService } from '../../jobs/whatsapp-bsp.service';
import { SubscriptionPaidNotificationService } from '../webhooks/subscription-paid-notification.service';
import { CommerceService } from '../commerce/commerce.service';
import { AuditService } from '../../common/services/audit.service';
import { ONBOARDING_DEFAULTS } from './onboarding.defaults';
import { CheckoutLeadStatus, CheckoutPlan } from '@prisma/client';

/**
 * End-to-end del onboarding NUEVO (2 pasos) contra DB real, sin mocks.
 *
 * La pregunta que responde no es "¿corrieron los endpoints?" sino "¿el
 * negocio quedó REALMENTE listo para recibir un cliente?" — por eso verifica
 * el estado final campo por campo para los dos caminos del paso 2
 * (Beneficios / Beneficios + sellos), y que los defaults de cierre (kill
 * switch, recordatorio de progreso) queden como pide el producto.
 *
 * `saveWelcomeGift`/`saveDesign`/`saveGoogle`/`saveNotifications` ya no
 * forman parte del recorrido self-service (se sacaron del wizard a pedido
 * explícito), pero el backend se mantiene — el bloque final de este archivo
 * los sigue ejercitando directamente, sin pasar por `getState`.
 */
describe('Onboarding self-service — end to end (integration)', () => {
  let prisma: PrismaService;
  let onboarding: OnboardingService;
  let benefits: BenefitsService;
  let loyaltyProgram: LoyaltyProgramService;
  let userId: string;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        PrismaService,
        VisitSourcesRepository,
        BenefitsRepository,
        BenefitsService,
        ProgramAuditService,
        RetentionSettingsService,
        RetentionExperimentsAdminService,
        RetentionV2BootstrapService,
        OnboardingService,
        LoyaltyProgramService,
        PlansService,
        PlansRepository,
        // Parte 5 — REGISTRATION_COMPLETED, disparado al final de
        // `saveBusiness`. Reales (no mocks): sin credenciales configuradas
        // en el entorno de test, `EmailService`/`WhatsAppBspService` se
        // omiten solas (`isAvailable()`/sin `notificationWhatsapp`), así que
        // esto nunca golpea una red real.
        RegistrationCompletedService,
        DomainEventClaimService,
        EmailService,
        WhatsAppBspService,
        // Parte 5D — SUBSCRIPTION_PAID cuando se asocia un CheckoutLead
        // pre-onboarding ya pagado. Mismo motivo que arriba: sin
        // credenciales configuradas, nunca golpea una red real.
        SubscriptionPaidNotificationService,
        // Opción "Flikker completo": activa Commerce (sin red, solo base).
        CommerceService,
        AuditService,
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    onboarding = moduleRef.get(OnboardingService);
    benefits = moduleRef.get(BenefitsService);
    loyaltyProgram = moduleRef.get(LoyaltyProgramService);
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    const user = await prisma.user.create({
      data: {
        id: randomUUID(),
        email: `onb-${randomUUID().slice(0, 8)}@test.local`,
        passwordHash: 'x',
        firstName: 'Dueño',
        lastName: 'Test',
      },
    });
    userId = user.id;
  });

  afterEach(async () => {
    const businesses = await prisma.business.findMany({
      where: { memberships: { some: { userId } } },
      select: { id: true },
    });
    for (const { id } of businesses) {
      await prisma.rewardGoalBonusStamp
        .deleteMany({ where: { businessId: id } })
        .catch(() => undefined);
      await prisma.checkinFeedback
        .deleteMany({ where: { businessId: id } })
        .catch(() => undefined);
      await prisma.benefitParticipation.deleteMany({
        where: { businessId: id },
      });
      await prisma.customerRewardGoal.deleteMany({ where: { businessId: id } });
      await prisma.visit.deleteMany({ where: { businessId: id } });
      await prisma.customer.deleteMany({ where: { businessId: id } });
      await prisma.visitSource.deleteMany({ where: { businessId: id } });
      await prisma.retentionIncentiveDefinition.deleteMany({
        where: { businessId: id },
      });
      await prisma.retentionSettings.deleteMany({ where: { businessId: id } });
      // El paso 2 (cualquiera de los dos caminos) ahora da de alta una
      // Subscription self-service (FREE sellos o trial Beneficios).
      await prisma.subscription
        .deleteMany({ where: { businessId: id } })
        .catch(() => undefined);
      await prisma.business.update({
        where: { id },
        data: { welcomeBenefitId: null },
      });
      await prisma.benefit.deleteMany({ where: { businessId: id } });
      await prisma.membership.deleteMany({ where: { businessId: id } });
      // "Flikker completo" deja auditoría de la activación de Commerce.
      await prisma.auditLog.deleteMany({ where: { businessId: id } });
      await prisma.business.delete({ where: { id } });
    }
    await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
  });

  describe('Camino "Beneficios + sellos"', () => {
    async function runWizard(options: { feedbackBonus?: boolean } = {}) {
      await onboarding.saveBusiness(userId, {
        name: 'Panadería E2E',
        category: 'panaderia',
      });
      await onboarding.saveProgram(userId, {
        rewardTitle: '3 medialunas gratis',
        rewardType: 'gift',
        stampsRequired: 5,
        feedbackBonusEnabled: options.feedbackBonus ?? true,
      });
      return onboarding.complete(userId);
    }

    it('deja el negocio REALMENTE listo para recibir un cliente', async () => {
      await runWizard({ feedbackBonus: true });

      const business = await prisma.business.findFirst({
        where: { memberships: { some: { userId } } },
        include: {
          memberships: true,
          visitSources: true,
          retentionSettings: true,
        },
      });
      if (!business) throw new Error('no business');

      // ── Experiencia y tenancy ─────────────────────────────────────────
      expect(business.experienceVersion).toBe(ExperienceVersion.CHECKIN_V2);
      expect(business.country).toBe(ONBOARDING_DEFAULTS.country);
      expect(business.currency).toBe(ONBOARDING_DEFAULTS.currency);
      expect(business.timezone).toBe(ONBOARDING_DEFAULTS.timezone);
      expect(business.memberships).toHaveLength(1);
      expect(business.memberships[0]).toMatchObject({
        userId,
        role: MembershipRole.OWNER,
        status: 'ACTIVE',
      });

      // ── QR: existe y es la fuente principal, silenciosamente ───────────
      const principal = business.visitSources.find((s) => s.isDefault);
      expect(principal).toBeDefined();
      expect(principal!.name).toBe('Principal');
      expect(principal!.isActive).toBe(true);

      // ── Programa ────────────────────────────────────────────────────
      expect(business.retentionSettings?.rewardGoalsEnabled).toBe(true);
      expect(business.retentionSettings?.rewardGoalMinVisits).toBe(5);
      expect(business.retentionSettings?.rewardGoalFeedbackBonusEnabled).toBe(
        true,
      );

      const reward = await prisma.retentionIncentiveDefinition.findFirst({
        where: { businessId: business.id, rewardGoalEligible: true },
      });
      expect(reward).toBeTruthy();
      expect(reward!.name).toBe('3 medialunas gratis');
      expect(reward!.active).toBe(true);

      // ── Defaults de cierre ──────────────────────────────────────────
      // Reactivación ON por defecto, y el recordatorio de progreso también
      // porque este negocio SÍ tiene tarjeta de sellos.
      expect(business.retentionEngineV2Enabled).toBe(true);
      expect(business.retentionSettings?.automaticCampaignsEnabled).toBe(true);
      expect(business.retentionSettings?.progressReminderEnabled).toBe(true);

      // Ningún beneficio autorizado para reactivación por defecto — es
      // válido: la retención puede mandar recordatorios sin beneficio.
      expect(
        await prisma.retentionIncentiveDefinition.count({
          where: { businessId: business.id, automationEligible: true },
        }),
      ).toBe(0);

      expect(business.onboardingCompletedAt).toBeInstanceOf(Date);
    });

    it('feedback bonus OFF queda OFF — se respeta la elección', async () => {
      await runWizard({ feedbackBonus: false });

      const settings = await prisma.retentionSettings.findFirst({
        where: { business: { memberships: { some: { userId } } } },
      });
      expect(settings?.rewardGoalFeedbackBonusEnabled).toBe(false);
    });

    /**
     * §4 test C — "refresh después de onboarding: el setting sigue ON".
     *
     * `GET /onboarding/state` deja de ser la superficie correcta para esto:
     * `findDraft` filtra `onboardingCompletedAt: null` a propósito (un
     * negocio ya terminado no es un "borrador" para reanudar), así que
     * después de `complete()` esa lectura vuelve `{businessId: null, steps:
     * {}}` sin `program` — el dueño nunca vuelve a `/comenzar` para verlo. La
     * pantalla que SÍ se recarga de verdad es Programa, así que el refresh
     * real se prueba contra `LoyaltyProgramService.getOverview()` — la misma
     * lectura que usa `/dashboard/programa` en cada visita, independiente del
     * estado de onboarding.
     */
    it('ON sobrevive un "refresh": Programa lo sigue mostrando ON después de completar', async () => {
      await runWizard({ feedbackBonus: true });

      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });
      const overview = await loyaltyProgram.getOverview(business.id);
      expect(overview.feedbackBonusEnabled).toBe(true);
    });

    it('OFF sobrevive un "refresh": Programa lo sigue mostrando OFF después de completar', async () => {
      await runWizard({ feedbackBonus: false });

      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });
      const overview = await loyaltyProgram.getOverview(business.id);
      expect(overview.feedbackBonusEnabled).toBe(false);
    });

    it('REANUDACIÓN: paso 1 listo y paso 2 pendiente hasta elegir un camino', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Panadería E2E',
        category: 'panaderia',
      });

      let state = await onboarding.getState(userId);
      expect(state.steps.business).toBe(true);
      expect(state.steps.program).toBe(false);
      expect(state.program?.mode).toBeNull();

      await onboarding.saveProgram(userId, {
        rewardTitle: '3 medialunas gratis',
        stampsRequired: 5,
      });

      state = await onboarding.getState(userId);
      expect(state.steps.program).toBe(true);
      expect(state.program?.mode).toBe('benefits_stamps');
    });
  });

  describe('Camino "Beneficios" (sin tarjeta de sellos)', () => {
    it('0 beneficios es válido: el negocio queda listo igual, sin tarjeta', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Barbería E2E',
        category: 'barberia',
      });
      await onboarding.saveBenefitsOnlyProgram(userId, {});
      await onboarding.complete(userId);

      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
        include: { retentionSettings: true, visitSources: true },
      });

      expect(business.experienceVersion).toBe(ExperienceVersion.CHECKIN_V2);
      expect(business.visitSources.some((s) => s.isDefault)).toBe(true);
      expect(business.retentionSettings?.rewardGoalsEnabled).toBe(false);
      // Reactivación sigue ON por defecto aunque no haya tarjeta de sellos...
      expect(business.retentionEngineV2Enabled).toBe(true);
      // ...pero el recordatorio de progreso NO, porque no hay tarjeta.
      expect(business.retentionSettings?.progressReminderEnabled).toBe(false);
      expect(business.onboardingCompletedAt).toBeInstanceOf(Date);
    });

    it('crea los beneficios elegidos, sin duplicar por título si se reenvía', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Barbería E2E',
        category: 'barberia',
      });
      await onboarding.saveBenefitsOnlyProgram(userId, {
        benefits: [
          { title: '2x1 en corte', type: 'promotion' },
          { title: '10% de descuento', type: 'discount' },
        ],
      });
      await onboarding.saveBenefitsOnlyProgram(userId, {
        benefits: [{ title: '2x1 en corte', type: 'promotion' }],
      });

      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });
      const titles = (
        await prisma.benefit.findMany({
          where: { businessId: business.id },
          select: { title: true },
        })
      ).map((b) => b.title);
      expect(titles.sort()).toEqual(['10% de descuento', '2x1 en corte']);
    });

    it('REANUDACIÓN: getState refleja el camino "Beneficios" elegido', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Barbería E2E',
        category: 'barberia',
      });
      await onboarding.saveBenefitsOnlyProgram(userId, {
        benefits: [{ title: 'Café de cortesía', type: 'gift' }],
      });

      const state = await onboarding.getState(userId);
      expect(state.steps.program).toBe(true);
      expect(state.program?.mode).toBe('benefits');
      expect(state.benefitCount).toBe(1);
    });
  });

  it('IDEMPOTENTE: repetir el wizard entero no duplica negocio, QR ni beneficio', async () => {
    await onboarding.saveBusiness(userId, {
      name: 'Panadería E2E',
      category: 'panaderia',
    });
    await onboarding.saveBusiness(userId, {
      name: 'Panadería E2E',
      category: 'panaderia',
    });
    await onboarding.saveProgram(userId, {
      rewardTitle: '3 medialunas gratis',
      stampsRequired: 5,
    });
    await onboarding.saveProgram(userId, {
      rewardTitle: '3 medialunas gratis',
      stampsRequired: 5,
    });

    const businesses = await prisma.business.findMany({
      where: { memberships: { some: { userId } } },
    });
    expect(businesses).toHaveLength(1);

    const sources = await prisma.visitSource.count({
      where: { businessId: businesses[0].id },
    });
    expect(sources).toBe(1);

    const benefitRows = await prisma.benefit.count({
      where: { businessId: businesses[0].id },
    });
    expect(benefitRows).toBe(1);
  });

  it('onboardingCompletedAt se setea SOLO al finalizar, nunca antes', async () => {
    await onboarding.saveBusiness(userId, {
      name: 'Panadería E2E',
      category: 'panaderia',
    });

    let business = await prisma.business.findFirstOrThrow({
      where: { memberships: { some: { userId } } },
    });
    expect(business.onboardingCompletedAt).toBeNull();

    await onboarding.saveProgram(userId, {
      rewardTitle: 'Recompensa',
      stampsRequired: 3,
    });
    business = await prisma.business.findFirstOrThrow({
      where: { memberships: { some: { userId } } },
    });
    expect(business.onboardingCompletedAt).toBeNull();

    await onboarding.complete(userId);
    business = await prisma.business.findFirstOrThrow({
      where: { memberships: { some: { userId } } },
    });
    expect(business.onboardingCompletedAt).toBeInstanceOf(Date);
  });

  /**
   * Los pasos viejos ya no forman parte del recorrido self-service, pero el
   * backend se mantiene funcional — lo ejercita directamente, sin pasar por
   * `getState` (que ya no expone estos campos).
   */
  describe('Backend legado que se mantiene (fuera del wizard nuevo)', () => {
    it('saveWelcomeGift, saveDesign y saveGoogle siguen escribiendo lo que reciben', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Panadería E2E',
        category: 'panaderia',
      });
      await onboarding.saveWelcomeGift(userId, {
        wantsGift: true,
        title: 'Café de bienvenida',
      });
      await onboarding.saveDesign(userId, {
        loyaltyCardColor: '#1A1040',
        loyaltyStampColor: '#FFAB76',
        loyaltyStampIcon: 'coffee',
      });
      await onboarding.saveGoogle(userId, {
        googleBusinessProfileUrl: 'https://g.page/panaderia-e2e',
      });

      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });
      expect(business.welcomeBenefitId).toBeTruthy();
      expect(business.welcomeGiftDecided).toBe(true);
      expect(business.loyaltyCardColor).toBe('#1A1040');
      expect(business.googleBusinessProfileUrl).toBe(
        'https://g.page/panaderia-e2e',
      );
    });

    it('con regalo de bienvenida configurado a mano: se entrega MÁXIMO UNA VEZ', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Panadería E2E',
        category: 'panaderia',
      });
      await onboarding.saveWelcomeGift(userId, {
        wantsGift: true,
        title: 'Café de bienvenida',
      });

      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });

      const customer = await prisma.customer.create({
        data: {
          id: randomUUID(),
          businessId: business.id,
          name: 'Cliente E2E',
          phoneE164: `+59891${randomUUID().slice(0, 6)}`,
        },
      });

      const first = await benefits.grantWelcomeGift(business.id, customer.id);
      const second = await benefits.grantWelcomeGift(business.id, customer.id);
      expect(first?.code).toBeTruthy();
      expect(second?.code).toBe(first?.code);

      expect(
        await prisma.benefitParticipation.count({
          where: { businessId: business.id, customerId: customer.id },
        }),
      ).toBe(1);
    });

    it('saveNotifications sigue autorizando SOLO los beneficios elegidos', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Panadería E2E',
        category: 'panaderia',
      });
      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });
      const extra = await prisma.benefit.create({
        data: {
          businessId: business.id,
          title: '10% de descuento',
          type: 'discount',
          active: false,
        },
      });

      await onboarding.saveNotifications(userId, {
        reactivateInactive: true,
        reactivationBenefitIds: [extra.id],
      });

      const authorized = await prisma.retentionIncentiveDefinition.findMany({
        where: { businessId: business.id, automationEligible: true },
        select: { benefitId: true },
      });
      expect(authorized).toHaveLength(1);
      expect(authorized[0].benefitId).toBe(extra.id);
    });
  });

  /**
   * Parte 5D — "PRO paga ANTES del onboarding", contra Postgres real. Lo
   * que un mock no puede probar: que el `updateMany` guardado que asocia
   * el CheckoutLead al Business recién creado sea real race-safe (bloqueo
   * de fila de Postgres), no solo "llamado con los argumentos correctos".
   */
  describe('Parte 5D — pago antes del onboarding', () => {
    const createdCheckoutLeadIds: string[] = [];

    afterEach(async () => {
      if (createdCheckoutLeadIds.length > 0) {
        await prisma.checkoutLead.deleteMany({
          where: { id: { in: createdCheckoutLeadIds } },
        });
        createdCheckoutLeadIds.length = 0;
      }
    });

    async function makePaidLead(forUserId: string, plan: CheckoutPlan) {
      const lead = await prisma.checkoutLead.create({
        data: {
          requestedByUserId: forUserId,
          businessId: null,
          email: `pago-${randomUUID()}@test.local`,
          plan,
          status: CheckoutLeadStatus.PAID,
          paidAt: new Date(),
          providerSubscriptionId: `SUB-${randomUUID()}`,
        },
      });
      createdCheckoutLeadIds.push(lead.id);
      return lead;
    }

    it('con un CheckoutLead PAID (MONTHLY): el Business nace directamente PRO, el lead se asocia y pendingUpgradePlan se limpia', async () => {
      await prisma.user.update({
        where: { id: userId },
        data: { pendingUpgradePlan: CheckoutPlan.MONTHLY },
      });
      const lead = await makePaidLead(userId, CheckoutPlan.MONTHLY);

      await onboarding.saveBusiness(userId, {
        name: 'Café Pro E2E',
        category: 'cafeteria',
      });

      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });
      const subscription = await prisma.subscription.findUniqueOrThrow({
        where: { businessId: business.id },
        include: { plan: true },
      });
      expect(subscription.plan.slug).toBe('pro-selfservice');

      const refreshedLead = await prisma.checkoutLead.findUniqueOrThrow({
        where: { id: lead.id },
      });
      expect(refreshedLead.businessId).toBe(business.id);

      const refreshedUser = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
      });
      expect(refreshedUser.pendingUpgradePlan).toBeNull();

      const event = await prisma.domainEvent.findUnique({
        where: {
          eventType_entityId: {
            eventType: 'SUBSCRIPTION_PAID',
            entityId: lead.id,
          },
        },
      });
      expect(event).not.toBeNull();
    });

    it('con un CheckoutLead PAID (YEARLY): activa Pro con ciclo de 12 meses', async () => {
      await prisma.user.update({
        where: { id: userId },
        data: { pendingUpgradePlan: CheckoutPlan.YEARLY },
      });
      await makePaidLead(userId, CheckoutPlan.YEARLY);

      await onboarding.saveBusiness(userId, {
        name: 'Café Anual E2E',
        category: 'cafeteria',
      });

      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });
      const subscription = await prisma.subscription.findUniqueOrThrow({
        where: { businessId: business.id },
      });
      const monthsDiff =
        (subscription.currentPeriodEnd.getFullYear() -
          subscription.currentPeriodStart.getFullYear()) *
          12 +
        (subscription.currentPeriodEnd.getMonth() -
          subscription.currentPeriodStart.getMonth());
      expect(monthsDiff).toBe(12);
    });

    it('sin ningún CheckoutLead pagado: el Business nace FREE como siempre', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Café Free E2E',
        category: 'cafeteria',
      });

      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });
      const subscription = await prisma.subscription.findUnique({
        where: { businessId: business.id },
        include: { plan: true },
      });
      expect(subscription?.plan.slug).not.toBe('pro-selfservice');
    });

    it('IDEMPOTENCIA real: reanudar el mismo borrador dos veces A LA VEZ nunca vuelve a activar Pro ni reasocia el lead', async () => {
      await prisma.user.update({
        where: { id: userId },
        data: { pendingUpgradePlan: CheckoutPlan.MONTHLY },
      });
      const lead = await makePaidLead(userId, CheckoutPlan.MONTHLY);

      // Primera llamada real: crea el Business, asocia el lead, activa Pro.
      await onboarding.saveBusiness(userId, {
        name: 'Carrera E2E',
        category: 'cafeteria',
      });
      const business = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
      });

      // Reanudar el MISMO borrador dos veces A LA VEZ (doble-click, retry de
      // red) — el lead ya está asociado; esto nunca debe reactivar Pro ni
      // reasociarlo a otro Business.
      await Promise.all([
        onboarding.saveBusiness(userId, {
          name: 'Carrera E2E',
          category: 'cafeteria',
        }),
        onboarding.saveBusiness(userId, {
          name: 'Carrera E2E',
          category: 'cafeteria',
        }),
      ]);

      const subscription = await prisma.subscription.findUniqueOrThrow({
        where: { businessId: business.id },
        include: { plan: true },
      });
      expect(subscription.plan.slug).toBe('pro-selfservice');

      const refreshedLead = await prisma.checkoutLead.findUniqueOrThrow({
        where: { id: lead.id },
      });
      expect(refreshedLead.businessId).toBe(business.id);
    });
  });

  describe('Opción "Flikker completo" (Beneficios + Pass + Commerce)', () => {
    async function businessId() {
      const b = await prisma.business.findFirstOrThrow({
        where: { memberships: { some: { userId } } },
        select: { id: true },
      });
      return b.id;
    }

    it('activa Commerce en configuración, sin tocar el resto del programa', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Bar Completo E2E',
        category: 'restaurante',
      });
      const state = await onboarding.saveProgram(userId, {
        rewardTitle: 'Una cerveza gratis',
        rewardType: 'gift',
        stampsRequired: 6,
        includeCommerce: true,
      });
      expect(state.program?.mode).toBe('full');
      await onboarding.complete(userId);

      const id = await businessId();
      const store = await prisma.commerceStore.findUniqueOrThrow({
        where: { businessId: id },
      });
      expect(store.status).toBe('SETUP_IN_PROGRESS');
      // Nunca queda publicada ni aceptando pedidos.
      expect(['ACTIVE', 'PAUSED']).not.toContain(store.status);
      const settings = await prisma.retentionSettings.findUniqueOrThrow({
        where: { businessId: id },
      });
      expect(settings.rewardGoalsEnabled).toBe(true);
    });

    it('volver atrás y elegir otra opción desactiva Commerce sin borrar la fila', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Bar Arrepentido E2E',
        category: 'restaurante',
      });
      await onboarding.saveProgram(userId, {
        rewardTitle: 'Postre gratis',
        stampsRequired: 5,
        includeCommerce: true,
      });
      const id = await businessId();
      await prisma.commerceStore.update({
        where: { businessId: id },
        data: { publicName: 'Ya escrito' },
      });

      const state = await onboarding.saveBenefitsOnlyProgram(userId, {});
      expect(state.program?.mode).toBe('benefits');
      const store = await prisma.commerceStore.findUniqueOrThrow({
        where: { businessId: id },
      });
      expect(store.status).toBe('DISABLED');
      expect(store.statusBeforeDisable).toBe('SETUP_IN_PROGRESS');
      expect(store.publicName).toBe('Ya escrito');
    });

    it('"Beneficios + sellos" no crea nada de Commerce', async () => {
      await onboarding.saveBusiness(userId, {
        name: 'Sin Commerce E2E',
        category: 'cafeteria',
      });
      const state = await onboarding.saveProgram(userId, {
        rewardTitle: 'Café gratis',
        stampsRequired: 5,
      });
      expect(state.program?.mode).toBe('benefits_stamps');
      expect(
        await prisma.commerceStore.findUnique({
          where: { businessId: await businessId() },
        }),
      ).toBeNull();
    });
  });
});
