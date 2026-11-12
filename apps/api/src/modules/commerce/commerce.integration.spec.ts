import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ExperienceVersion, MembershipRole } from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../../prisma/prisma.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import {
  createTestBusiness,
  createTestMembership,
  createTestUser,
  makeTestSuffix,
} from '../reviews/reviews.test-helpers';
import { CommerceModule } from './commerce.module';

class FakeJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const userId = req.headers['x-test-user-id'];
    if (!userId) return false;
    req.user = {
      id: userId,
      email: 'c@test.local',
      firstName: 'C',
      lastName: 'T',
      isActive: true,
      isPlatformAdmin: false,
    };
    return true;
  }
}

/**
 * Commerce C1 por HTTP contra Postgres real: activación desde un negocio
 * existente, preservación de datos al desactivar, publicación imposible,
 * roles y aislamiento entre negocios.
 */
describe('Flikker Commerce — activación (integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const s = makeTestSuffix();
  const users: string[] = [];
  const businesses: string[] = [];

  const as = (userId: string, businessId: string) => ({
    'x-test-user-id': userId,
    'x-business-id': businessId,
  });

  async function business(label: string, v2 = true) {
    const b = await createTestBusiness(prisma, `${s}-${label}`);
    if (v2) {
      await prisma.business.update({
        where: { id: b.id },
        data: { experienceVersion: ExperienceVersion.CHECKIN_V2 },
      });
    }
    businesses.push(b.id);
    return b.id;
  }

  async function user(label: string, businessId: string, role: MembershipRole) {
    const u = await createTestUser(prisma, `${s}-${label}`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, businessId, role);
    return u.id;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommerceModule],
    })
      .overrideGuard(JwtGuard)
      .useClass(FakeJwtGuard)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceDeliveryZone.deleteMany({ where });
    await prisma.commerceStore.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
  });

  describe('comercio existente que activa Commerce desde el sidebar', () => {
    let biz: string;
    let owner: string;

    beforeAll(async () => {
      biz = await business('existing');
      owner = await user('owner', biz, MembershipRole.OWNER);
    });

    it('sin activar: desactivado, sin fila, con datos para precargar', async () => {
      const res = await request(app.getHttpServer())
        .get('/commerce')
        .set(as(owner, biz))
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'DISABLED',
        enabled: false,
        introSeen: false,
        store: null,
        entitlement: { canConfigure: true, offer: null },
        publication: { canPublish: false },
      });
      expect(res.body.prefill.publicName).toContain(s);
      expect(
        await prisma.commerceStore.findUnique({ where: { businessId: biz } }),
      ).toBeNull();
    });

    it('ver la presentación apaga el destaque, sin activar el módulo', async () => {
      const res = await request(app.getHttpServer())
        .post('/commerce/intro-seen')
        .set(as(owner, biz))
        .expect(200);
      expect(res.body).toMatchObject({ status: 'DISABLED', introSeen: true });
    });

    it('"Crear mi tienda" activa y deja la configuración en curso, con auditoría', async () => {
      const res = await request(app.getHttpServer())
        .post('/commerce/enable')
        .set(as(owner, biz))
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'SETUP_IN_PROGRESS',
        setupStep: 1,
      });
      const log = await prisma.auditLog.findFirst({
        where: { businessId: biz, action: 'COMMERCE_ENABLED' },
      });
      expect(log?.actorUserId).toBe(owner);
      // Activar otra vez no duplica nada.
      await request(app.getHttpServer())
        .post('/commerce/enable')
        .set(as(owner, biz))
        .expect(200);
      expect(
        await prisma.auditLog.count({
          where: { businessId: biz, action: 'COMMERCE_ENABLED' },
        }),
      ).toBe(1);
    });

    it('desactivar conserva configuración y zonas; reactivar retoma igual', async () => {
      const store = await prisma.commerceStore.update({
        where: { businessId: biz },
        data: {
          status: 'CONFIGURED_UNPUBLISHED',
          publicName: 'Mi tienda',
          subdomain: `tienda-${s}`.toLowerCase().slice(0, 30),
          setupStep: 6,
        },
      });
      await prisma.commerceDeliveryZone.create({
        data: {
          businessId: biz,
          storeId: store.id,
          name: 'Centro',
          kind: 'RADIUS',
          centerLat: -34.9,
          centerLng: -56.16,
          radiusMeters: 1500,
          geometry: { type: 'Polygon', coordinates: [] },
          color: '#5C6BC0',
          fee: 80,
        },
      });

      await request(app.getHttpServer())
        .post('/commerce/disable')
        .set(as(owner, biz))
        .expect(200);
      const off = await prisma.commerceStore.findUniqueOrThrow({
        where: { businessId: biz },
        include: { zones: true },
      });
      expect(off.status).toBe('DISABLED');
      expect(off.publicName).toBe('Mi tienda');
      expect(off.subdomain).toBe(store.subdomain);
      expect(off.zones).toHaveLength(1);
      expect(off.zones[0].archivedAt).toBeNull();

      const res = await request(app.getHttpServer())
        .post('/commerce/enable')
        .set(as(owner, biz))
        .expect(200);
      expect(res.body.status).toBe('CONFIGURED_UNPUBLISHED');
      expect(res.body.setupStep).toBe(6);
    });

    it('publicar es imposible en C1 (sin venta ni medio de pago)', async () => {
      const res = await request(app.getHttpServer())
        .post('/commerce/publish')
        .set(as(owner, biz))
        .expect(409);
      expect(res.body.message).toContain('todavía no se puede publicar');
      expect(res.body.message).toContain('método de pago');
      const view = await request(app.getHttpServer())
        .get('/commerce')
        .set(as(owner, biz))
        .expect(200);
      expect(view.body.publication.canPublish).toBe(false);
      const codes = view.body.publication.blockers.map(
        (b: { code: string }) => b.code,
      );
      expect(codes).toEqual(
        expect.arrayContaining([
          'SALES_NOT_AVAILABLE',
          'PAYMENT_METHOD_NOT_CONNECTED',
        ]),
      );
      const store = await prisma.commerceStore.findUniqueOrThrow({
        where: { businessId: biz },
      });
      expect(store.status).toBe('CONFIGURED_UNPUBLISHED');
    });
  });

  describe('Configuración → Módulos', () => {
    it('muestra los tres módulos y prende/apaga Commerce sin tocar los otros', async () => {
      const biz = await business('modules');
      const owner = await user('mod-owner', biz, MembershipRole.OWNER);
      await prisma.retentionSettings.create({
        data: {
          businessId: biz,
          benefitsEnabled: true,
          rewardGoalsEnabled: false,
        },
      });

      const before = await request(app.getHttpServer())
        .get('/modules')
        .set(as(owner, biz))
        .expect(200);
      expect(before.body).toEqual({
        benefits: { enabled: true },
        pass: { enabled: false },
        commerce: { enabled: false, status: 'DISABLED' },
      });

      const on = await request(app.getHttpServer())
        .post('/modules/commerce/enable')
        .set(as(owner, biz))
        .expect(200);
      expect(on.body.commerce).toEqual({
        enabled: true,
        status: 'SETUP_IN_PROGRESS',
      });
      expect(on.body.benefits).toEqual({ enabled: true });

      const off = await request(app.getHttpServer())
        .post('/modules/commerce/disable')
        .set(as(owner, biz))
        .expect(200);
      expect(off.body.commerce.enabled).toBe(false);
      const settings = await prisma.retentionSettings.findUniqueOrThrow({
        where: { businessId: biz },
      });
      expect(settings.benefitsEnabled).toBe(true);
      await prisma.retentionSettings.delete({ where: { businessId: biz } });
    });
  });

  describe('roles y aislamiento entre negocios', () => {
    let a: string;
    let b: string;
    let ownerA: string;
    let adminA: string;
    let operatorA: string;

    beforeAll(async () => {
      a = await business('tenant-a');
      b = await business('tenant-b');
      ownerA = await user('own-a', a, MembershipRole.OWNER);
      adminA = await user('adm-a', a, MembershipRole.ADMIN);
      operatorA = await user('op-a', a, MembershipRole.OPERATOR);
    });

    it('ADMIN gestiona; OPERATOR no ve ni cambia nada', async () => {
      await request(app.getHttpServer())
        .post('/commerce/enable')
        .set(as(adminA, a))
        .expect(200);
      await request(app.getHttpServer())
        .get('/commerce')
        .set(as(operatorA, a))
        .expect(403);
      await request(app.getHttpServer())
        .post('/commerce/disable')
        .set(as(operatorA, a))
        .expect(403);
      await request(app.getHttpServer())
        .get('/modules')
        .set(as(operatorA, a))
        .expect(403);
      const store = await prisma.commerceStore.findUniqueOrThrow({
        where: { businessId: a },
      });
      expect(store.status).toBe('SETUP_IN_PROGRESS');
    });

    it('el dueño de A no puede operar la tienda de B mandando su id', async () => {
      await request(app.getHttpServer())
        .get('/commerce')
        .set(as(ownerA, b))
        .expect(403);
      await request(app.getHttpServer())
        .post('/commerce/enable')
        .set(as(ownerA, b))
        .expect(403);
      expect(
        await prisma.commerceStore.findUnique({ where: { businessId: b } }),
      ).toBeNull();
    });

    it('un negocio LEGACY no tiene Commerce', async () => {
      const legacy = await business('legacy', false);
      const owner = await user('legacy-owner', legacy, MembershipRole.OWNER);
      await request(app.getHttpServer())
        .post('/commerce/enable')
        .set(as(owner, legacy))
        .expect(404);
    });
  });
});
