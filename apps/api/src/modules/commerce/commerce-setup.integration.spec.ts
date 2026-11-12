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
import { GEOCODER, type GeocoderProvider } from './geo/geocoder';

class FakeJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const userId = req.headers['x-test-user-id'];
    if (!userId) return false;
    req.user = {
      id: userId,
      email: 's@test.local',
      firstName: 'S',
      lastName: 'T',
      isActive: true,
      isPlatformAdmin: false,
    };
    return true;
  }
}

// Ningún test sale a la red: el geocodificador es falso.
const geocodeSearch = jest.fn().mockResolvedValue([
  {
    label: 'Av. Brasil 2800, Montevideo, Uruguay',
    lat: -34.9105,
    lng: -56.1505,
    addressLine: 'Av. Brasil 2800',
    city: 'Montevideo',
    region: 'Montevideo',
    country: 'UY',
  },
]);
const fakeGeocoder: GeocoderProvider = { name: 'none', search: geocodeSearch };

const STORE = { lat: -34.9105, lng: -56.1505 };
const PNG = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]).toString('base64')}`;

/** Cuadrado alrededor de un punto, en grados. */
function square(lat: number, lng: number, half = 0.006) {
  return {
    type: 'Polygon',
    coordinates: [
      [
        [lng - half, lat - half],
        [lng + half, lat - half],
        [lng + half, lat + half],
        [lng - half, lat + half],
        [lng - half, lat - half],
      ],
    ],
  };
}

describe('Flikker Commerce — onboarding de la tienda (integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const s = makeTestSuffix();
  const sub = (label: string) =>
    `${label}-${s}`
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '')
      .slice(0, 30);
  const users: string[] = [];
  const businesses: string[] = [];

  const as = (userId: string, businessId: string) => ({
    'x-test-user-id': userId,
    'x-business-id': businessId,
  });
  const http = () => request(app.getHttpServer());

  async function business(label: string) {
    const b = await createTestBusiness(prisma, `${s}-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2 },
    });
    businesses.push(b.id);
    return b.id;
  }

  async function user(label: string, businessId: string, role: MembershipRole) {
    const u = await createTestUser(prisma, `${s}-${label}`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, businessId, role);
    return u.id;
  }

  async function enabledStore(label: string) {
    const biz = await business(label);
    const owner = await user(`${label}-owner`, biz, MembershipRole.OWNER);
    await http().post('/commerce/enable').set(as(owner, biz)).expect(200);
    return { biz, owner };
  }

  const identity = (label: string) => ({
    publicName: 'Bar Fraternidad',
    description: 'Cervezas y picadas.',
    phone: '+598 99 123 456',
    email: 'Pedidos@Bar.uy',
    addressLine: 'Av. Brasil 2800',
    city: 'Montevideo',
    region: 'Montevideo',
    country: 'UY',
    latitude: STORE.lat,
    longitude: STORE.lng,
    currency: 'UYU',
    timezone: 'America/Montevideo',
    subdomain: sub(label),
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommerceModule],
    })
      .overrideGuard(JwtGuard)
      .useClass(FakeJwtGuard)
      .overrideProvider(GEOCODER)
      .useValue(fakeGeocoder)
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
    await prisma.branch.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
  });

  it('no se puede configurar sin activar el módulo', async () => {
    const biz = await business('not-enabled');
    const owner = await user('ne-owner', biz, MembershipRole.OWNER);
    const res = await http()
      .patch('/commerce/identity')
      .set(as(owner, biz))
      .send({ publicName: 'X tienda' })
      .expect(409);
    expect(res.body.message).toContain('Activá Flikker Commerce');
  });

  describe('paso 1 — identidad, dirección y subdominio', () => {
    it('autoguarda parcial, precarga sugerencias y valida el paso con lo guardado', async () => {
      const { biz, owner } = await enabledStore('identity');
      const view = await http()
        .get('/commerce')
        .set(as(owner, biz))
        .expect(200);
      expect(view.body.prefill.publicName).toContain(s);
      expect(view.body.storeDomain).toBeTruthy();
      expect(view.body.steps[0]).toMatchObject({ step: 1, complete: false });

      // Guardado parcial: el paso todavía no está completo.
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ publicName: 'Bar Fraternidad' })
        .expect(200);
      const incomplete = await http()
        .post('/commerce/steps/1/complete')
        .set(as(owner, biz))
        .expect(400);
      expect(incomplete.body.message).toContain('Falta el teléfono comercial.');

      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ ...identity('identity'), logoUrl: PNG, coverImageUrl: PNG })
        .expect(200);
      const done = await http()
        .post('/commerce/steps/1/complete')
        .set(as(owner, biz))
        .expect(200);
      expect(done.body).toEqual({ setupStep: 2 });

      const store = await prisma.commerceStore.findUniqueOrThrow({
        where: { businessId: biz },
      });
      expect(store.email).toBe('pedidos@bar.uy');
      expect(store.subdomain).toBe(sub('identity'));
      expect(store.latitude).toBeCloseTo(STORE.lat);
    });

    it('volver a completar un paso anterior no hace retroceder el progreso', async () => {
      const { biz, owner } = await enabledStore('no-rewind');
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send(identity('no-rewind'))
        .expect(200);
      await http()
        .post('/commerce/steps/1/complete')
        .set(as(owner, biz))
        .expect(200);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ pickupEnabled: true })
        .expect(200);
      await http()
        .post('/commerce/steps/2/complete')
        .set(as(owner, biz))
        .expect(200);
      const again = await http()
        .post('/commerce/steps/1/complete')
        .set(as(owner, biz))
        .expect(200);
      expect(again.body.setupStep).toBe(3);
    });

    it('subdominio: formato, reservados, disponibilidad y unicidad', async () => {
      const a = await enabledStore('sub-a');
      const b = await enabledStore('sub-b');
      const name = sub('tomado');

      const bad = await http()
        .get('/commerce/subdomain-availability')
        .query({ name: 'Bar Fraternidad' })
        .set(as(a.owner, a.biz))
        .expect(200);
      expect(bad.body).toMatchObject({ available: false });
      const reserved = await http()
        .get('/commerce/subdomain-availability')
        .query({ name: 'www' })
        .set(as(a.owner, a.biz))
        .expect(200);
      expect(reserved.body.reason).toContain('reservado');

      await http()
        .patch('/commerce/identity')
        .set(as(a.owner, a.biz))
        .send({ subdomain: name.toUpperCase() })
        .expect(200);
      // Mi propio subdominio figura disponible para mí...
      const mine = await http()
        .get('/commerce/subdomain-availability')
        .query({ name })
        .set(as(a.owner, a.biz))
        .expect(200);
      expect(mine.body.available).toBe(true);
      // ...pero no para otro comercio, y la base lo impide aunque se saltee el chequeo.
      const theirs = await http()
        .get('/commerce/subdomain-availability')
        .query({ name })
        .set(as(b.owner, b.biz))
        .expect(200);
      expect(theirs.body).toMatchObject({ available: false });
      const clash = await http()
        .patch('/commerce/identity')
        .set(as(b.owner, b.biz))
        .send({ subdomain: name })
        .expect(409);
      expect(clash.body.message).toContain('ya lo usa otro comercio');
      await http()
        .patch('/commerce/identity')
        .set(as(b.owner, b.biz))
        .send({ subdomain: 'admin' })
        .expect(400);
    });

    it('dirección y coordenadas: valida rangos, pares y la sucursal del propio negocio', async () => {
      const { biz, owner } = await enabledStore('coords');
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ latitude: 95, longitude: -56 })
        .expect(400);
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ latitude: -34.9 })
        .expect(400);
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ country: 'Uruguay' })
        .expect(400);
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ timezone: 'Marte/Olympus' })
        .expect(400);

      const other = await business('coords-other');
      const foreignBranch = await prisma.branch.create({
        data: { businessId: other, name: 'Ajena', slug: `ajena-${s}` },
      });
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ branchId: foreignBranch.id })
        .expect(404);
      const ownBranch = await prisma.branch.create({
        data: { businessId: biz, name: 'Central', slug: `central-${s}` },
      });
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ branchId: ownBranch.id })
        .expect(200);
    });

    it('imágenes: rechaza SVG y archivos que no son lo que dicen', async () => {
      const { biz, owner } = await enabledStore('images');
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ coverImageUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })
        .expect(400);
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({
          logoUrl: `data:image/jpeg;base64,${Buffer.from('not an image').toString('base64')}`,
        })
        .expect(400);
    });

    it('buscar dirección pasa por el proveedor configurado, nunca por el browser', async () => {
      const { biz, owner } = await enabledStore('geocode');
      const res = await http()
        .get('/commerce/geocode')
        .query({ q: 'Av Brasil 2800' })
        .set(as(owner, biz))
        .expect(200);
      expect(res.body.results[0]).toMatchObject({
        city: 'Montevideo',
        lat: STORE.lat,
      });
      expect(geocodeSearch).toHaveBeenCalledWith('Av Brasil 2800', 'UY');
    });
  });

  describe('paso 2 — modalidades', () => {
    it('sin modalidad no continúa; solo retiro no exige zonas', async () => {
      const { biz, owner } = await enabledStore('modes');
      const none = await http()
        .post('/commerce/steps/2/complete')
        .set(as(owner, biz))
        .expect(400);
      expect(none.body.message).toContain('al menos una forma de entrega');
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ pickupEnabled: true })
        .expect(200);
      await http()
        .post('/commerce/steps/2/complete')
        .set(as(owner, biz))
        .expect(200);
      await http()
        .post('/commerce/steps/3/complete')
        .set(as(owner, biz))
        .expect(200);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ deliveryEnabled: true })
        .expect(200);
      await http()
        .post('/commerce/steps/3/complete')
        .set(as(owner, biz))
        .expect(400);
    });
  });

  describe('paso 3 — zonas de reparto', () => {
    let biz: string;
    let owner: string;

    beforeAll(async () => {
      ({ biz, owner } = await enabledStore('zones'));
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send(identity('zones'))
        .expect(200);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ deliveryEnabled: true })
        .expect(200);
    });

    it('zona por radio: la geometría la calcula el backend, no el cliente', async () => {
      const res = await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({
          name: 'Cerca',
          kind: 'RADIUS',
          radiusMeters: 1500,
          // Basura del cliente: se ignora para un radio.
          geometry: square(10, 10),
          fee: 80,
          minOrderAmount: 400,
          etaMinMinutes: 20,
          etaMaxMinutes: 35,
          freeShippingFrom: 1500,
        })
        .expect(201);
      const zone = res.body.zones.find(
        (z: { name: string }) => z.name === 'Cerca',
      );
      expect(zone).toMatchObject({
        kind: 'RADIUS',
        centerLat: STORE.lat,
        radiusMeters: 1500,
        fee: 80,
        minOrderAmount: 400,
        freeShippingFrom: 1500,
        active: true,
        priority: 0,
      });
      expect(zone.geometry.coordinates[0]).toHaveLength(65);
    });

    it('zona dibujada: valida geometría y la guarda normalizada', async () => {
      await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({
          name: 'Moño',
          kind: 'POLYGON',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-56.16, -34.92],
                [-56.15, -34.91],
                [-56.15, -34.92],
                [-56.16, -34.91],
              ],
            ],
          },
          fee: 100,
        })
        .expect(400)
        .expect((r) => expect(r.body.message).toContain('se cruza'));

      const res = await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({
          name: 'Punta Carretas',
          kind: 'POLYGON',
          geometry: square(STORE.lat - 0.01, STORE.lng),
          fee: 120,
        })
        .expect(201);
      const zone = res.body.zones.find(
        (z: { name: string }) => z.name === 'Punta Carretas',
      );
      expect(zone.priority).toBe(1);
      expect(res.body.overlaps).toEqual([
        expect.objectContaining({ winnerId: res.body.zones[0].id }),
      ]);
    });

    it('tarifas y pedidos mínimos: sin negativos, dos decimales, mínimo ≤ máximo', async () => {
      const base = { name: 'Rara', kind: 'RADIUS', radiusMeters: 800 };
      await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({ ...base, fee: -1 })
        .expect(400);
      await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({ ...base, fee: 10.555 })
        .expect(400);
      await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({ ...base, fee: 50, minOrderAmount: -5 })
        .expect(400);
      await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({ ...base, fee: 50, etaMinMinutes: 50, etaMaxMinutes: 20 })
        .expect(400);
      await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({ ...base, fee: 50, radiusMeters: 50 })
        .expect(400);
      await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({ ...base, name: 'cerca', fee: 50 })
        .expect(400);
    });

    it('superposición: la de arriba gana; reordenar cambia la tarifa de forma determinística', async () => {
      const inBoth = { lat: STORE.lat - 0.008, lng: STORE.lng };
      const first = await http()
        .post('/commerce/coverage')
        .set(as(owner, biz))
        .send(inBoth)
        .expect(200);
      expect(first.body).toMatchObject({
        covered: true,
        zone: { name: 'Cerca', fee: 80 },
      });

      const zones = (
        await http().get('/commerce/zones').set(as(owner, biz)).expect(200)
      ).body.zones as { id: string; name: string }[];
      await http()
        .post('/commerce/zones/reorder')
        .set(as(owner, biz))
        .send({ zoneIds: [...zones].reverse().map((z) => z.id) })
        .expect(200);
      const after = await http()
        .post('/commerce/coverage')
        .set(as(owner, biz))
        .send(inBoth)
        .expect(200);
      expect(after.body.zone.name).toBe('Punta Carretas');

      await http()
        .post('/commerce/zones/reorder')
        .set(as(owner, biz))
        .send({ zoneIds: [zones[0].id] })
        .expect(400);
      const outside = await http()
        .post('/commerce/coverage')
        .set(as(owner, biz))
        .send({ lat: -34.7, lng: -55.9 })
        .expect(200);
      expect(outside.body).toEqual({
        covered: false,
        reason: 'OUTSIDE_ZONES',
        zone: null,
      });
    });

    it('editar, desactivar y eliminar (archiva, no borra)', async () => {
      const zones = (
        await http().get('/commerce/zones').set(as(owner, biz)).expect(200)
      ).body.zones as { id: string; name: string }[];
      const target = zones.find((z) => z.name === 'Punta Carretas')!;
      const edited = await http()
        .patch(`/commerce/zones/${target.id}`)
        .set(as(owner, biz))
        .send({ fee: 150, active: false, name: 'Punta Carretas Sur' })
        .expect(200);
      expect(
        edited.body.zones.find((z: { id: string }) => z.id === target.id),
      ).toMatchObject({
        fee: 150,
        active: false,
        name: 'Punta Carretas Sur',
      });
      await http()
        .delete(`/commerce/zones/${target.id}`)
        .set(as(owner, biz))
        .expect(200);
      const row = await prisma.commerceDeliveryZone.findUniqueOrThrow({
        where: { id: target.id },
      });
      expect(row.archivedAt).not.toBeNull();
      const list = await http()
        .get('/commerce/zones')
        .set(as(owner, biz))
        .expect(200);
      expect(list.body.zones.map((z: { id: string }) => z.id)).not.toContain(
        target.id,
      );
      await http()
        .patch(`/commerce/zones/${target.id}`)
        .set(as(owner, biz))
        .send({ fee: 1 })
        .expect(404);
    });

    it('otro negocio no ve ni toca estas zonas', async () => {
      const intruder = await enabledStore('zones-intruder');
      const zones = (
        await http().get('/commerce/zones').set(as(owner, biz)).expect(200)
      ).body.zones as { id: string }[];
      await http()
        .patch(`/commerce/zones/${zones[0].id}`)
        .set(as(intruder.owner, intruder.biz))
        .send({ fee: 0 })
        .expect(404);
      await http()
        .delete(`/commerce/zones/${zones[0].id}`)
        .set(as(intruder.owner, intruder.biz))
        .expect(404);
      const theirs = await http()
        .get('/commerce/zones')
        .set(as(intruder.owner, intruder.biz))
        .expect(200);
      expect(theirs.body.zones).toEqual([]);
      // Y el dueño de este negocio no entra al otro por header.
      await http()
        .get('/commerce/zones')
        .set(as(owner, intruder.biz))
        .expect(403);
    });

    it('OPERATOR no configura zonas', async () => {
      const operator = await user('zones-op', biz, MembershipRole.OPERATOR);
      await http()
        .post('/commerce/zones')
        .set(as(operator, biz))
        .send({ name: 'Op', kind: 'RADIUS', radiusMeters: 500, fee: 10 })
        .expect(403);
    });
  });

  describe('cierre del onboarding', () => {
    it('sin método de pago no se puede guardar; completa queda Configurada y nunca publicada', async () => {
      const { biz, owner } = await enabledStore('finalize');
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send(identity('finalize'))
        .expect(200);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ pickupEnabled: true, deliveryEnabled: true })
        .expect(200);
      await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({ name: 'Todo', kind: 'RADIUS', radiusMeters: 3000, fee: 90 })
        .expect(201);
      await http()
        .patch('/commerce/operation')
        .set(as(owner, biz))
        .send({
          orderHours: {
            mon: [{ open: '11:00', close: '23:00' }],
            sat: [{ open: '19:00', close: '02:00' }],
          },
          closedDates: ['2026-12-25'],
          prepTimeMinutes: 25,
        })
        .expect(200);

      const noPayment = await http()
        .post('/commerce/finalize')
        .set(as(owner, biz))
        .expect(400);
      expect(noPayment.body.message).toContain('cómo te gustaría cobrar');

      await http()
        .patch('/commerce/payment-intent')
        .set(as(owner, biz))
        .send({ mercadoPago: true })
        .expect(200);
      const done = await http()
        .post('/commerce/finalize')
        .set(as(owner, biz))
        .expect(200);
      expect(done.body).toEqual({ status: 'CONFIGURED_UNPUBLISHED' });
      await http().post('/commerce/publish').set(as(owner, biz)).expect(409);

      // Editar después no obliga a repetir el onboarding, pero no deja la tienda a medias.
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ phone: '+598 2 123 4567' })
        .expect(200);
      const broken = await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ pickupEnabled: false, deliveryEnabled: false })
        .expect(400);
      expect(broken.body.message).toContain('quedaría incompleta');
      const zones = (
        await http().get('/commerce/zones').set(as(owner, biz)).expect(200)
      ).body.zones as { id: string }[];
      await http()
        .delete(`/commerce/zones/${zones[0].id}`)
        .set(as(owner, biz))
        .expect(400);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ deliveryEnabled: false })
        .expect(200);
      await http()
        .delete(`/commerce/zones/${zones[0].id}`)
        .set(as(owner, biz))
        .expect(200);

      const store = await prisma.commerceStore.findUniqueOrThrow({
        where: { businessId: biz },
      });
      expect(store.status).toBe('CONFIGURED_UNPUBLISHED');
      expect(store.paymentIntent).toEqual({
        mercadoPago: true,
        cash: false,
        custom: false,
      });
      expect(
        await prisma.auditLog.count({
          where: { businessId: biz, action: 'COMMERCE_CONFIGURED' },
        }),
      ).toBe(1);
    });

    it('horarios inválidos se rechazan en el backend', async () => {
      const { biz, owner } = await enabledStore('hours');
      await http()
        .patch('/commerce/operation')
        .set(as(owner, biz))
        .send({
          orderHours: {
            mon: [
              { open: '09:00', close: '14:00' },
              { open: '13:00', close: '18:00' },
            ],
          },
        })
        .expect(400);
      await http()
        .patch('/commerce/operation')
        .set(as(owner, biz))
        .send({ closedDates: ['2026-02-30'] })
        .expect(400);
      await http()
        .patch('/commerce/operation')
        .set(as(owner, biz))
        .send({ orderHours: null })
        .expect(400);
    });
  });
});
