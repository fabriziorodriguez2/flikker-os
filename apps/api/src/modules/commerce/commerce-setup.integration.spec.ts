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
    confidence: 1,
    precision: 'EXACT',
    resultType: 'building',
    suburb: 'Pocitos',
    kind: 'ADDRESS',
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
      // Sin ubicación todavía: sin sesgo de cercanía.
      expect(geocodeSearch).toHaveBeenCalledWith('Av Brasil 2800', 'UY', null);
    });
  });

  describe('C2.0 — ubicación aproximada y cobertura por dirección', () => {
    const exact = {
      label: 'Av. Brasil 2800, Montevideo, Uruguay',
      lat: -34.9105,
      lng: -56.1505,
      addressLine: 'Av. Brasil 2800',
      city: 'Montevideo',
      region: 'Montevideo',
      country: 'UY',
      confidence: 1,
      precision: 'EXACT',
      resultType: 'building',
      suburb: 'Pocitos',
      kind: 'ADDRESS',
    };

    it('un pin aproximado no deja completar el paso 1 hasta confirmarlo', async () => {
      const { biz, owner } = await enabledStore('approx');
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ ...identity('approx'), locationSource: 'GEOCODE_APPROXIMATE' })
        .expect(200);
      const blocked = await http()
        .post('/commerce/steps/1/complete')
        .set(as(owner, biz))
        .expect(400);
      expect(blocked.body.message).toContain(
        'Confirmá la ubicación de tu local',
      );
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ locationSource: 'CONFIRMED' })
        .expect(200);
      await http()
        .post('/commerce/steps/1/complete')
        .set(as(owner, biz))
        .expect(200);
      // Arrastrar el pin también lo confirma.
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({
          latitude: -34.911,
          longitude: -56.151,
          locationSource: 'MANUAL_PIN',
        })
        .expect(200);
      const store = await prisma.commerceStore.findUniqueOrThrow({
        where: { businessId: biz },
      });
      expect(store.locationConfirmedAt).not.toBeNull();
    });

    it('"Confirmar" sin pin se rechaza', async () => {
      const { biz, owner } = await enabledStore('approx-nopin');
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send({ locationSource: 'CONFIRMED' })
        .expect(400);
    });

    it('cada resultado trae el barrio oficial y si coincide con el del proveedor', async () => {
      const { biz, owner } = await enabledStore('annotate');
      geocodeSearch.mockResolvedValueOnce([
        exact,
        { ...exact, suburb: 'Punta Carretas', label: 'mismatch' },
      ]);
      const res = await http()
        .get('/commerce/geocode')
        .query({ q: 'Avenida Brasil 2800' })
        .set(as(owner, biz))
        .expect(200);
      expect(res.body.results[0]).toMatchObject({
        cityId: 'uy-montevideo',
        neighborhood: { name: 'Pocitos' },
        neighborhoodConsistent: true,
      });
      expect(res.body.results[1].neighborhoodConsistent).toBe(false);
    });

    describe('POST /commerce/coverage/address', () => {
      let biz: string;
      let owner: string;
      beforeAll(async () => {
        ({ biz, owner } = await enabledStore('addr-coverage'));
        await http()
          .patch('/commerce/identity')
          .set(as(owner, biz))
          .send(identity('addr-coverage'))
          .expect(200);
        await http()
          .patch('/commerce/delivery-modes')
          .set(as(owner, biz))
          .send({ deliveryEnabled: true })
          .expect(200);
        const nbs = await http()
          .get('/commerce/neighborhoods')
          .set(as(owner, biz))
          .expect(200);
        const pocitos = (
          nbs.body.neighborhoods.features as {
            properties: { id: string; name: string };
          }[]
        ).find((f) => f.properties.name === 'Pocitos')!.properties.id;
        await http()
          .put('/commerce/neighborhood-zones')
          .set(as(owner, biz))
          .send({
            cityId: 'uy-montevideo',
            items: [{ neighborhoodId: pocitos, fee: 80 }],
          })
          .expect(200);
      });
      const ask = (q: string) =>
        http()
          .post('/commerce/coverage/address')
          .set(as(owner, biz))
          .send({ q, orderAmount: 500 });

      it('dirección exacta y coherente → decide la cobertura con su tarifa', async () => {
        geocodeSearch.mockResolvedValueOnce([exact]);
        const res = await ask('Avenida Brasil 2800').expect(200);
        expect(res.body).toMatchObject({
          status: 'RESOLVED',
          candidate: { neighborhood: { name: 'Pocitos' } },
          coverage: { covered: true, zone: { fee: 80 } },
        });
      });

      it('resultado aproximado → pide confirmar el punto, sin decidir', async () => {
        geocodeSearch.mockResolvedValueOnce([
          { ...exact, precision: 'APPROXIMATE', confidence: 0.75 },
        ]);
        const res = await ask('Brasil 2800').expect(200);
        expect(res.body).toMatchObject({
          status: 'NEEDS_CONFIRMATION',
          coverage: null,
        });
      });

      it('el barrio del proveedor contradice al oficial → pide confirmar', async () => {
        geocodeSearch.mockResolvedValueOnce([
          { ...exact, suburb: 'Punta Carretas' },
        ]);
        const res = await ask('Avenida Brasil 2801').expect(200);
        expect(res.body.status).toBe('NEEDS_CONFIRMATION');
      });

      it('una esquina que no se puede resolver lo dice; nunca usa el centro de la ciudad', async () => {
        const res = await ask('Rambla Gandhi y Ellauri, Montevideo').expect(
          200,
        );
        expect(res.body).toEqual({
          status: 'INTERSECTION_UNRESOLVED',
          candidate: null,
          coverage: null,
        });
      });

      it('sin resultados útiles → NOT_FOUND', async () => {
        geocodeSearch.mockResolvedValueOnce([]);
        const res = await ask('Calle que no existe 9999').expect(200);
        expect(res.body.status).toBe('NOT_FOUND');
      });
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

  describe('paso 3 — barrios de reparto', () => {
    let biz: string;
    let owner: string;
    let ids: Record<string, string>;

    const save = (items: unknown[], userId = owner, businessId = biz) =>
      http()
        .put('/commerce/neighborhood-zones')
        .set(as(userId, businessId))
        .send({ cityId: 'uy-montevideo', items });
    const coverage = (lat: number, lng: number, orderAmount?: number) =>
      http()
        .post('/commerce/coverage')
        .set(as(owner, biz))
        .send({
          lat,
          lng,
          ...(orderAmount !== undefined ? { orderAmount } : {}),
        });

    beforeAll(async () => {
      ({ biz, owner } = await enabledStore('barrios'));
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send(identity('barrios'))
        .expect(200);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ deliveryEnabled: true })
        .expect(200);
      const res = await http()
        .get('/commerce/neighborhoods')
        .set(as(owner, biz))
        .expect(200);
      expect(res.body.city).toMatchObject({
        id: 'uy-montevideo',
        name: 'Montevideo',
      });
      expect(res.body.neighborhoods.features).toHaveLength(62);
      // El local (Av. Brasil 2800) queda en Pocitos.
      ids = Object.fromEntries(
        (
          res.body.neighborhoods.features as {
            properties: { id: string; name: string };
          }[]
        ).map((f) => [f.properties.name, f.properties.id]),
      );
      expect(res.body.storeNeighborhoodId).toBe(ids['Pocitos']);
    });

    it('elegir barrios con tarifa común y tarifas propias; se guarda en el backend', async () => {
      const res = await save([
        {
          neighborhoodId: ids['Pocitos'],
          fee: 80,
          minOrderAmount: 400,
          etaMinMinutes: 20,
          etaMaxMinutes: 35,
        },
        {
          neighborhoodId: ids['Punta Carretas'],
          fee: 80,
          freeShippingFrom: 2000,
        },
        { neighborhoodId: ids['Cordón'], fee: 120 },
        { neighborhoodId: ids['Centro'], fee: 140 },
      ]).expect(200);
      expect(res.body.selection).toHaveLength(4);
      expect(res.body.selection).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Cordón', fee: 120 }),
          expect.objectContaining({
            name: 'Pocitos',
            fee: 80,
            minOrderAmount: 400,
          }),
        ]),
      );
      const reload = await http()
        .get('/commerce/neighborhoods')
        .set(as(owner, biz))
        .expect(200);
      expect(reload.body.selection).toHaveLength(4);
      await http()
        .post('/commerce/steps/3/complete')
        .set(as(owner, biz))
        .expect(200);
    });

    it('checkout: identifica el barrio, aplica tarifa, mínimo y envío gratis', async () => {
      const pocitos = await coverage(-34.9105, -56.1505, 300).expect(200);
      expect(pocitos.body).toMatchObject({
        covered: true,
        neighborhood: { name: 'Pocitos' },
        zone: { fee: 80, minOrderAmount: 400 },
        quote: { fee: 80, meetsMinimum: false, freeShippingApplied: false },
      });
      const freeShipping = await coverage(-34.9235, -56.159, 2500).expect(200);
      expect(freeShipping.body.quote).toEqual({
        fee: 0,
        meetsMinimum: true,
        freeShippingApplied: true,
      });
      const centro = await coverage(-34.9036, -56.1866).expect(200);
      expect(centro.body).toMatchObject({
        covered: true,
        neighborhood: { name: 'Centro' },
        zone: { fee: 140 },
      });
    });

    it('barrio no elegido → fuera de cobertura (diciendo cuál es); fuera de la ciudad → también', async () => {
      const ciudadVieja = await coverage(-34.9067, -56.199).expect(200);
      expect(ciudadVieja.body).toMatchObject({
        covered: false,
        reason: 'NEIGHBORHOOD_NOT_COVERED',
        neighborhood: { name: 'Ciudad Vieja' },
        zone: null,
      });
      const sea = await coverage(-34.93, -56.17).expect(200);
      expect(sea.body).toMatchObject({
        covered: false,
        reason: 'OUTSIDE_CITY',
      });
    });

    it('deseleccionar un barrio lo saca de la cobertura (archiva, no borra)', async () => {
      await save([
        { neighborhoodId: ids['Pocitos'], fee: 80 },
        { neighborhoodId: ids['Punta Carretas'], fee: 80 },
        { neighborhoodId: ids['Cordón'], fee: 120 },
      ]).expect(200);
      const centro = await coverage(-34.9036, -56.1866).expect(200);
      expect(centro.body.reason).toBe('NEIGHBORHOOD_NOT_COVERED');
      const archived = await prisma.commerceDeliveryZone.findFirst({
        where: { businessId: biz, neighborhoodId: ids['Centro'] },
      });
      expect(archived?.archivedAt).not.toBeNull();
      // Volver a elegirlo lo trae con la tarifa nueva, sin duplicar filas activas.
      await save([
        { neighborhoodId: ids['Pocitos'], fee: 80 },
        { neighborhoodId: ids['Centro'], fee: 150 },
      ]).expect(200);
      expect(
        (await coverage(-34.9036, -56.1866).expect(200)).body.zone.fee,
      ).toBe(150);
      expect(
        await prisma.commerceDeliveryZone.count({
          where: { businessId: biz, archivedAt: null, kind: 'NEIGHBORHOOD' },
        }),
      ).toBe(2);
    });

    it('no se pueden pintar áreas: barrio inexistente, repetido, otra ciudad o tarifas inválidas', async () => {
      await save([{ neighborhoodId: 'mvd-999', fee: 80 }]).expect(400);
      await save([
        { neighborhoodId: ids['Pocitos'], fee: 80 },
        { neighborhoodId: ids['Pocitos'], fee: 90 },
      ]).expect(400);
      await http()
        .put('/commerce/neighborhood-zones')
        .set(as(owner, biz))
        .send({ cityId: 'ar-buenos-aires', items: [] })
        .expect(400);
      await save([{ neighborhoodId: ids['Pocitos'], fee: -1 }]).expect(400);
      await save([{ neighborhoodId: ids['Pocitos'], fee: 10.555 }]).expect(400);
      await save([
        {
          neighborhoodId: ids['Pocitos'],
          fee: 10,
          etaMinMinutes: 50,
          etaMaxMinutes: 20,
        },
      ]).expect(400);
      // El editor viejo ya no crea zonas.
      await http()
        .post('/commerce/zones')
        .set(as(owner, biz))
        .send({ name: 'X', kind: 'RADIUS', radiusMeters: 1000, fee: 10 })
        .expect(409);
    });

    it('otro negocio no ve ni cambia esta selección; OPERATOR no configura', async () => {
      const intruder = await enabledStore('barrios-intruder');
      const theirs = await http()
        .get('/commerce/neighborhoods')
        .set(as(intruder.owner, intruder.biz))
        .expect(200);
      expect(theirs.body.selection).toEqual([]);
      await http()
        .get('/commerce/neighborhoods')
        .set(as(owner, intruder.biz))
        .expect(403);
      const operator = await user('barrios-op', biz, MembershipRole.OPERATOR);
      await save([{ neighborhoodId: ids['Pocitos'], fee: 1 }], operator).expect(
        403,
      );
      expect(
        (await coverage(-34.9105, -56.1505).expect(200)).body.zone.fee,
      ).toBe(80);
    });

    it('un local fuera de Montevideo no ve sus barrios por cercanía; puede elegir la ciudad a mano', async () => {
      const far = await enabledStore('barrios-costa');
      await http()
        .patch('/commerce/identity')
        .set(as(far.owner, far.biz))
        .send({ latitude: -34.82, longitude: -55.95 }) // Ciudad de la Costa
        .expect(200);
      const before = await http()
        .get('/commerce/neighborhoods')
        .set(as(far.owner, far.biz))
        .expect(200);
      expect(before.body).toMatchObject({
        city: null,
        reason: 'CHOOSE_CITY',
        detectedCityId: null,
        neighborhoods: null,
        availableCities: [{ id: 'uy-montevideo', name: 'Montevideo' }],
      });
      // Sin elegir la ciudad, no puede guardar barrios de Montevideo.
      await save(
        [{ neighborhoodId: ids['Carrasco'], fee: 150 }],
        far.owner,
        far.biz,
      )
        .expect(400)
        .expect((r) =>
          expect(r.body.message).toContain('Elegí primero la ciudad'),
        );

      await http()
        .put('/commerce/delivery-city')
        .set(as(far.owner, far.biz))
        .send({ cityId: 'uy-montevideo' })
        .expect(200);
      const after = await http()
        .get('/commerce/neighborhoods')
        .set(as(far.owner, far.biz))
        .expect(200);
      expect(after.body.city.id).toBe('uy-montevideo');
      expect(after.body.storeNeighborhoodId).toBeNull();
      await save(
        [{ neighborhoodId: ids['Carrasco'], fee: 150 }],
        far.owner,
        far.biz,
      ).expect(200);

      await http()
        .put('/commerce/delivery-city')
        .set(as(far.owner, far.biz))
        .send({ cityId: 'ar-cordoba' })
        .expect(400);
    });

    it('"otra ciudad" sin barrios: lo dice y permite seguir solo con retiro', async () => {
      const other = await enabledStore('barrios-other');
      await http()
        .patch('/commerce/identity')
        .set(as(other.owner, other.biz))
        .send(identity('barrios-other'))
        .expect(200);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(other.owner, other.biz))
        .send({ pickupEnabled: true, deliveryEnabled: true })
        .expect(200);
      await http()
        .put('/commerce/delivery-city')
        .set(as(other.owner, other.biz))
        .send({ cityId: null })
        .expect(200);
      const res = await http()
        .get('/commerce/neighborhoods')
        .set(as(other.owner, other.biz))
        .expect(200);
      // El local está en Pocitos, pero eligió otra ciudad: no se le impone Montevideo.
      expect(res.body).toMatchObject({
        city: null,
        reason: 'NO_DATA_FOR_CITY',
        otherCity: true,
        detectedCityId: 'uy-montevideo',
        deliveryCityId: null,
      });
      await http()
        .post('/commerce/steps/3/complete')
        .set(as(other.owner, other.biz))
        .expect(400);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(other.owner, other.biz))
        .send({ deliveryEnabled: false })
        .expect(200);
      await http()
        .post('/commerce/steps/2/complete')
        .set(as(other.owner, other.biz))
        .expect(200);
      await http()
        .post('/commerce/steps/3/complete')
        .set(as(other.owner, other.biz))
        .expect(200);
    });

    it('cambiar de ciudad archiva los barrios de la anterior (no se borran)', async () => {
      const c = await enabledStore('barrios-switch');
      await http()
        .patch('/commerce/identity')
        .set(as(c.owner, c.biz))
        .send(identity('barrios-switch'))
        .expect(200);
      await save(
        [{ neighborhoodId: ids['Pocitos'], fee: 80 }],
        c.owner,
        c.biz,
      ).expect(200);
      const res = await http()
        .put('/commerce/delivery-city')
        .set(as(c.owner, c.biz))
        .send({ cityId: null })
        .expect(200);
      expect(res.body).toEqual({
        deliveryCityId: null,
        archivedNeighborhoods: 1,
      });
      const row = await prisma.commerceDeliveryZone.findFirstOrThrow({
        where: { businessId: c.biz, kind: 'NEIGHBORHOOD' },
      });
      expect(row.archivedAt).not.toBeNull();
    });
  });

  describe('compatibilidad con zonas del editor anterior', () => {
    it('vista previa con % cubierto: no habilita barrios apenas rozados; nada se activa sin confirmar; quedan de respaldo', async () => {
      const { biz, owner } = await enabledStore('legacy');
      await http()
        .patch('/commerce/identity')
        .set(as(owner, biz))
        .send(identity('legacy'))
        .expect(200);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ deliveryEnabled: true })
        .expect(200);
      const store = await prisma.commerceStore.findUniqueOrThrow({
        where: { businessId: biz },
      });
      const nbs = await http()
        .get('/commerce/neighborhoods')
        .set(as(owner, biz))
        .expect(200);
      const nbIds = Object.fromEntries(
        (
          nbs.body.neighborhoods.features as {
            properties: { id: string; name: string };
          }[]
        ).map((f) => [f.properties.name, f.properties.id]),
      );
      // Zona vieja grande sobre Pocitos (lo cubre casi entero y roza vecinos).
      await prisma.commerceDeliveryZone.create({
        data: {
          businessId: biz,
          storeId: store.id,
          name: 'Zona vieja',
          kind: 'POLYGON',
          geometry: square(-34.9105, -56.152, 0.012),
          color: '#5C6BC0',
          fee: 95,
        },
      });
      const before = await http()
        .post('/commerce/coverage')
        .set(as(owner, biz))
        .send({ lat: STORE.lat, lng: STORE.lng })
        .expect(200);
      expect(before.body).toMatchObject({
        covered: true,
        zone: { name: 'Zona vieja', fee: 95 },
      });

      const preview = await http()
        .get('/commerce/neighborhood-zones/legacy-suggestion')
        .set(as(owner, biz))
        .expect(200);
      type Item = {
        name: string;
        neighborhoodId: string;
        coveragePercent: number;
        recommended: boolean;
        fee: number;
      };
      const items = preview.body.items as Item[];
      const pocitos = items.find((i) => i.name === 'Pocitos')!;
      expect(pocitos).toMatchObject({
        fee: 95,
        recommended: true,
        fromZone: 'Zona vieja',
      });
      expect(pocitos.coveragePercent).toBeGreaterThanOrEqual(50);
      const grazed = items.filter((i) => !i.recommended);
      expect(grazed.length).toBeGreaterThan(0);
      expect(grazed.every((i) => i.coveragePercent < 50)).toBe(true);
      // Ordenado de mayor a menor cobertura.
      expect(items.map((i) => i.coveragePercent)).toEqual(
        [...items.map((i) => i.coveragePercent)].sort((a, b) => b - a),
      );
      // La vista previa no guarda nada.
      const still = await http()
        .get('/commerce/neighborhoods')
        .set(as(owner, biz))
        .expect(200);
      expect(still.body.selection).toEqual([]);
      expect(still.body.legacyZones).toHaveLength(1);

      // El dueño confirma solo Pocitos.
      await http()
        .put('/commerce/neighborhood-zones')
        .set(as(owner, biz))
        .send({
          cityId: 'uy-montevideo',
          items: [{ neighborhoodId: nbIds['Pocitos'], fee: 95 }],
        })
        .expect(200);
      const backup = await prisma.commerceDeliveryZone.findFirstOrThrow({
        where: { businessId: biz, name: 'Zona vieja' },
      });
      expect(backup.archivedAt).not.toBeNull();
      expect(backup.geometry).not.toBeNull();
      const after = await http()
        .post('/commerce/coverage')
        .set(as(owner, biz))
        .send({ lat: STORE.lat, lng: STORE.lng })
        .expect(200);
      expect(after.body).toMatchObject({
        covered: true,
        neighborhood: { name: 'Pocitos' },
        zone: { fee: 95 },
      });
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
      const nbs = await http()
        .get('/commerce/neighborhoods')
        .set(as(owner, biz))
        .expect(200);
      const pocitosId = (
        nbs.body.neighborhoods.features as {
          properties: { id: string; name: string };
        }[]
      ).find((f) => f.properties.name === 'Pocitos')!.properties.id;
      const saveNb = (items: unknown[]) =>
        http()
          .put('/commerce/neighborhood-zones')
          .set(as(owner, biz))
          .send({ cityId: 'uy-montevideo', items });
      await saveNb([{ neighborhoodId: pocitosId, fee: 90 }]).expect(200);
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
      // Con delivery, no puede quedar sin barrios; sin delivery, sí.
      await saveNb([]).expect(400);
      await http()
        .patch('/commerce/delivery-modes')
        .set(as(owner, biz))
        .send({ deliveryEnabled: false })
        .expect(200);
      await saveNb([]).expect(200);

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
