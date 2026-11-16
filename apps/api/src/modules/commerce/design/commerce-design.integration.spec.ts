/* eslint-disable @typescript-eslint/no-unsafe-return --
   Test de integración: lee cuerpos HTTP sin tipar (supertest). */
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import {
  CommerceStatus,
  ExperienceVersion,
  MembershipRole,
} from '@prisma/client';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../../../prisma/prisma.service';
import { PrismaModule } from '../../../prisma/prisma.module';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { HttpExceptionFilter } from '../../../common/filters/http-exception.filter';
import {
  createTestBusiness,
  createTestMembership,
  createTestUser,
  makeTestSuffix,
} from '../../reviews/reviews.test-helpers';
import { StorefrontModule } from '../storefront/storefront.module';
import { LocalObjectStorage } from '../storage/local-object-storage';
import { OBJECT_STORAGE } from '../storage/object-storage';
import { DEFAULT_SETTINGS } from './design-rules';

class FakeJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const userId = req.headers['x-test-user-id'];
    if (!userId) return false;
    req.user = {
      id: userId,
      email: 'd@test.local',
      firstName: 'D',
      lastName: 'T',
      isActive: true,
      isPlatformAdmin: req.headers['x-test-admin'] === '1',
    };
    return true;
  }
}

type Body = Record<string, any>;

describe('Flikker Commerce — diseño, destacados y temas (C2.5, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let dir: string;
  let cover: string;
  const s = makeTestSuffix();
  const sub = (label: string) =>
    `d${s
      .replace(/[^a-z0-9]/gi, '')
      .toLowerCase()
      .slice(-10)}${label}`.slice(0, 30);
  const users: string[] = [];
  const businesses: string[] = [];
  const http = () => request(app.getHttpServer());
  type Ctx = {
    biz: string;
    owner: string;
    storeId: string;
    subdomain: string;
    h: Record<string, string>;
  };
  const D = '/commerce/design';
  const C = '/commerce/catalog';

  async function store(label: string): Promise<Ctx> {
    const b = await createTestBusiness(prisma, `${s}-${label}`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2 },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `${s}-${label}-o`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, b.id, MembershipRole.OWNER);
    const h = { 'x-test-user-id': u.id, 'x-business-id': b.id };
    await http().post('/commerce/enable').set(h).expect(200);
    const subdomain = sub(label);
    const row = await prisma.commerceStore.update({
      where: { businessId: b.id },
      data: {
        subdomain,
        publicName: `Tienda ${label}`,
        primaryColor: '#2e5e4e',
      },
    });
    return { biz: b.id, owner: u.id, storeId: row.id, subdomain, h };
  }
  const publish = (ctx: Ctx) =>
    prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { status: CommerceStatus.ACTIVE },
    });
  const product = async (ctx: Ctx, body: Body = {}) =>
    (
      await http()
        .post(`${C}/products`)
        .set(ctx.h)
        .send({ name: 'Café', price: '120', status: 'ACTIVE', ...body })
        .expect(201)
    ).body as Body;
  const get = async (ctx: Ctx) =>
    (await http().get(D).set(ctx.h).expect(200)).body as Body;
  const save = (ctx: Ctx, body: Body) => http().put(D).set(ctx.h).send(body);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flk-design-'));
    const moduleRef = await Test.createTestingModule({
      imports: [
        PrismaModule,
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10_000 }]),
        StorefrontModule,
      ],
    })
      .overrideGuard(JwtGuard)
      .useClass(FakeJwtGuard)
      .overrideProvider(OBJECT_STORAGE)
      .useValue(
        new LocalObjectStorage(
          dir,
          'secreto-test',
          'http://api.test',
          'commerce-private',
          'commerce-public',
        ),
      )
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
    const jpg = await sharp({
      create: { width: 1200, height: 600, channels: 3, background: '#8a6a4a' },
    })
      .jpeg()
      .toBuffer();
    cover = `data:image/jpeg;base64,${jpg.toString('base64')}`;
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceThemeGrant.deleteMany({ where });
    await prisma.commerceMedia.deleteMany({ where });
    await prisma.commerceProduct.deleteMany({ where });
    await prisma.commerceCategory.deleteMany({ where });
    await prisma.commerceStore.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('guardar y recuperar: una sola escritura, identidad reutilizada, versión y sin publicar', async () => {
    const ctx = await store('save');
    const first = await get(ctx);
    expect(first).toMatchObject({
      version: 0,
      theme: { key: 'standard' },
      settings: DEFAULT_SETTINGS,
    });
    expect(first.availableThemes.map((t: Body) => t.key)).toEqual(['standard']);

    const settings = {
      ...DEFAULT_SETTINGS,
      background: 'sand',
      typography: 'modern',
      hero: { layout: 'split', align: 'center' },
      cards: 'editorial',
      catalog: { layout: 'list', density: 'compact' },
      sections: { ...DEFAULT_SETTINGS.sections, about: false },
    };
    const saved = (
      await save(ctx, {
        version: 0,
        themeKey: 'standard',
        settings,
        identity: {
          publicName: '  Café Nuevo ',
          description: 'Tostado propio.',
          primaryColor: '#1B4D3E',
          coverImageUrl: cover,
        },
      }).expect(200)
    ).body;
    expect(saved.version).toBe(1);
    expect(saved.settings).toEqual(settings);
    // Los campos de identidad son los de C1 (no una copia).
    const row = await prisma.commerceStore.findUniqueOrThrow({
      where: { id: ctx.storeId },
    });
    expect(row).toMatchObject({
      publicName: 'Café Nuevo',
      description: 'Tostado propio.',
      primaryColor: '#1b4d3e',
      coverImageUrl: cover,
    });
    expect(row.status).not.toBe(CommerceStatus.ACTIVE);
    expect(await get(ctx)).toMatchObject({ version: 1, settings });

    // Versión vieja → 409 (otra pestaña guardó antes).
    await save(ctx, { version: 0, themeKey: 'standard', settings }).expect(409);
    // Solo opciones: la identidad no se toca si no viene.
    await save(ctx, {
      version: 1,
      themeKey: 'standard',
      settings: DEFAULT_SETTINGS,
    }).expect(200);
    const after = await prisma.commerceStore.findUniqueOrThrow({
      where: { id: ctx.storeId },
    });
    expect(after.publicName).toBe('Café Nuevo');
    expect(after.coverImageUrl).toBe(cover);
    expect(after.designVersion).toBe(2);
  });

  it('valida opciones, colores ilegibles, portadas inválidas y temas no habilitados', async () => {
    const ctx = await store('validate');
    const base = {
      version: 0,
      themeKey: 'standard',
      settings: DEFAULT_SETTINGS,
    };
    await save(ctx, {
      ...base,
      settings: { ...DEFAULT_SETTINGS, typography: 'Comic Sans' },
    }).expect(400);
    await save(ctx, {
      ...base,
      settings: { ...DEFAULT_SETTINGS, customCss: 'body{}' },
    }).expect(400);
    await save(ctx, {
      ...base,
      settings: { ...DEFAULT_SETTINGS, sections: { fulfillment: false } },
    }).expect(400);
    const gray = await save(ctx, {
      ...base,
      identity: { primaryColor: '#777777' },
    }).expect(400);
    expect(gray.body.message).toMatch(/no se leería/);
    const pale = await save(ctx, {
      ...base,
      settings: { ...DEFAULT_SETTINGS, background: 'white' },
      identity: { primaryColor: '#fff1a8' },
    }).expect(400);
    expect(pale.body.message).toMatch(/se confunde con el fondo/);
    await save(ctx, { ...base, identity: { primaryColor: 'red' } }).expect(400);
    await save(ctx, {
      ...base,
      identity: { coverImageUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
    }).expect(400);
    await save(ctx, {
      ...base,
      identity: { publicName: 'x'.repeat(81) },
    }).expect(400);
    await save(ctx, { ...base, themeKey: 'atelier' }).expect(400);
    await save(ctx, { ...base, themeKey: 'no-existe' }).expect(400);
    // Nada de eso se guardó.
    expect((await get(ctx)).version).toBe(0);
  });

  it('permisos y multi-tenancy: solo dueño o admin del negocio activo', async () => {
    const a = await store('perm-a');
    const b = await store('perm-b');
    const op = await createTestUser(prisma, `${s}-perm-op`);
    users.push(op.id);
    await createTestMembership(prisma, op.id, a.biz, MembershipRole.OPERATOR);
    await http()
      .get(D)
      .set({ 'x-test-user-id': op.id, 'x-business-id': a.biz })
      .expect(403);
    await http()
      .put(D)
      .set({ 'x-test-user-id': b.owner, 'x-business-id': a.biz })
      .send({ version: 0, themeKey: 'standard', settings: DEFAULT_SETTINGS })
      .expect(403);
    // Destacar un producto de OTRA tienda: 404.
    const foreign = await product(b, { name: 'Ajeno' });
    await http()
      .put(`${D}/featured`)
      .set(a.h)
      .send({ productIds: [foreign.id] })
      .expect(404);
    // Temas a medida: solo administradores de Flikker.
    await http().get('/platform/commerce/themes').set(a.h).expect(403);
    await http()
      .post('/platform/commerce/themes/atelier/grants')
      .set(a.h)
      .send({ businessId: a.biz })
      .expect(403);
  });

  it('destacados: hasta 8, orden estable, sin archivados, y en la tienda solo los visibles', async () => {
    const ctx = await store('featured');
    await publish(ctx);
    const hidden = (
      await http()
        .post(`${C}/categories`)
        .set(ctx.h)
        .send({ name: 'Oculta', visible: false })
        .expect(201)
    ).body;
    const ps: Body[] = [];
    for (let i = 0; i < 10; i++)
      ps.push(await product(ctx, { name: `Producto ${i}` }));
    const inHidden = await product(ctx, {
      name: 'En oculta',
      categoryId: hidden.id,
    });
    await http()
      .put(`${D}/featured`)
      .set(ctx.h)
      .send({ productIds: ps.slice(0, 9).map((p) => p.id) })
      .expect(400);
    await http()
      .put(`${D}/featured`)
      .set(ctx.h)
      .send({ productIds: [ps[0].id, ps[0].id] })
      .expect(400);
    await prisma.commerceProduct.update({
      where: { id: ps[9].id },
      data: { status: 'ARCHIVED', archivedAt: new Date() },
    });
    await http()
      .put(`${D}/featured`)
      .set(ctx.h)
      .send({ productIds: [ps[9].id] })
      .expect(400);

    const order = [ps[3], ps[1], inHidden, ps[2], ps[4]].map((p) => p.id);
    const res = (
      await http()
        .put(`${D}/featured`)
        .set(ctx.h)
        .send({ productIds: order })
        .expect(200)
    ).body;
    expect(res.map((p: Body) => p.id)).toEqual(order);
    expect(res.find((p: Body) => p.id === inHidden.id).hiddenReason).toMatch(
      /categoría está oculta/,
    );

    // Pausado y agotado.
    await prisma.commerceProduct.update({
      where: { id: ps[2].id },
      data: { status: 'INACTIVE' },
    });
    await prisma.commerceProduct.update({
      where: { id: ps[4].id },
      data: { soldOutUntil: new Date(Date.now() + 3_600_000) },
    });
    const home = (
      await http().get(`/public/stores/${ctx.subdomain}`).expect(200)
    ).body;
    expect(home.featured.map((p: Body) => p.name)).toEqual([
      'Producto 3',
      'Producto 1',
      'Producto 4',
    ]);
    expect(
      home.featured.find((p: Body) => p.name === 'Producto 4').available,
    ).toBe(false);
    expect(home.design).toMatchObject({
      theme: { key: 'standard', version: 1 },
    });

    // Reordenar y quitar: la lista reemplaza a la anterior.
    await http()
      .put(`${D}/featured`)
      .set(ctx.h)
      .send({ productIds: [ps[1].id, ps[3].id] })
      .expect(200);
    const again = (
      await http().get(`/public/stores/${ctx.subdomain}`).expect(200)
    ).body;
    expect(again.featured.map((p: Body) => p.name)).toEqual([
      'Producto 1',
      'Producto 3',
    ]);
    expect(
      await prisma.commerceProduct.count({
        where: { storeId: ctx.storeId, featuredPosition: { not: null } },
      }),
    ).toBe(2);
    // Vaciar: sin destacados (la tienda no inventa ninguno).
    await http()
      .put(`${D}/featured`)
      .set(ctx.h)
      .send({ productIds: [] })
      .expect(200);
    expect(
      (await http().get(`/public/stores/${ctx.subdomain}`).expect(200)).body
        .featured,
    ).toEqual([]);
  });

  it('tema a medida: se habilita por negocio, se usa, se revoca y vuelve al estándar sin tocar otras tiendas', async () => {
    const ctx = await store('theme');
    const other = await store('theme-other');
    await publish(ctx);
    await publish(other);
    const admin = { 'x-test-user-id': ctx.owner, 'x-test-admin': '1' };
    await http()
      .post('/platform/commerce/themes/standard/grants')
      .set(admin)
      .send({ businessId: ctx.biz })
      .expect(404);
    await http()
      .post('/platform/commerce/themes/atelier/grants')
      .set(admin)
      .send({ businessId: ctx.biz, note: 'Diseño a medida' })
      .expect(201);
    const list = (
      await http().get('/platform/commerce/themes').set(admin).expect(200)
    ).body;
    expect(
      list
        .find((t: Body) => t.key === 'atelier')
        .grants.map((g: Body) => g.businessId),
    ).toContain(ctx.biz);

    const d = await get(ctx);
    expect(d.availableThemes.map((t: Body) => t.key)).toEqual([
      'standard',
      'atelier',
    ]);
    await save(ctx, {
      version: 0,
      themeKey: 'atelier',
      settings: { ...DEFAULT_SETTINGS, typography: 'warm' },
    }).expect(200);
    expect(
      (await http().get(`/public/stores/${ctx.subdomain}`).expect(200)).body
        .design,
    ).toMatchObject({
      theme: { key: 'atelier', version: 1 },
      settings: { typography: 'warm' },
    });
    // La otra tienda no lo ve ni lo puede elegir.
    expect((await get(other)).availableThemes.map((t: Body) => t.key)).toEqual([
      'standard',
    ]);
    await save(other, {
      version: 0,
      themeKey: 'atelier',
      settings: DEFAULT_SETTINGS,
    }).expect(400);
    expect(
      (await http().get(`/public/stores/${other.subdomain}`).expect(200)).body
        .design.theme.key,
    ).toBe('standard');

    // Revocar: vuelve sola al estándar y conserva sus opciones.
    await http()
      .delete(`/platform/commerce/themes/atelier/grants/${ctx.biz}`)
      .set(admin)
      .expect(200);
    const back = (
      await http().get(`/public/stores/${ctx.subdomain}`).expect(200)
    ).body.design;
    expect(back).toMatchObject({
      theme: { key: 'standard' },
      settings: { typography: 'warm' },
    });
    expect((await get(ctx)).themeFallback).toBe(true);
    // Volver al estándar a mano también funciona.
    await save(ctx, {
      version: 1,
      themeKey: 'standard',
      settings: DEFAULT_SETTINGS,
    }).expect(200);
    expect((await get(ctx)).themeFallback).toBe(false);
  });

  it('tienda sin productos y tienda con muchos productos', async () => {
    const empty = await store('empty');
    await publish(empty);
    const e = (
      await http().get(`/public/stores/${empty.subdomain}`).expect(200)
    ).body;
    expect(e).toMatchObject({ products: [], featured: [], categories: [] });

    const big = await store('big');
    await publish(big);
    const cat = (
      await http()
        .post(`${C}/categories`)
        .set(big.h)
        .send({ name: 'Todo' })
        .expect(201)
    ).body;
    await prisma.commerceProduct.createMany({
      data: Array.from({ length: 150 }, (_, i) => ({
        businessId: big.biz,
        storeId: big.storeId,
        categoryId: cat.id,
        name: `Artículo ${i}`,
        slug: `articulo-${i}`,
        price: '100.00',
        currency: 'UYU',
        status: 'ACTIVE' as const,
        position: i,
        featuredPosition: i < 8 ? 7 - i : null,
      })),
    });
    const started = Date.now();
    const res = (
      await http().get(`/public/stores/${big.subdomain}`).expect(200)
    ).body;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(res.products).toHaveLength(150);
    expect(res.featured.map((p: Body) => p.name)).toEqual([
      'Artículo 7',
      'Artículo 6',
      'Artículo 5',
      'Artículo 4',
      'Artículo 3',
      'Artículo 2',
      'Artículo 1',
      'Artículo 0',
    ]);
  });

  it('la vista previa trae el diseño guardado; nunca publica', async () => {
    const ctx = await store('preview');
    await save(ctx, {
      version: 0,
      themeKey: 'standard',
      settings: { ...DEFAULT_SETTINGS, cards: 'minimal' },
    }).expect(200);
    const p = (
      await http().get('/commerce/storefront/preview').set(ctx.h).expect(200)
    ).body;
    expect(p.design.settings.cards).toBe('minimal');
    await http().get(`/public/stores/${ctx.subdomain}`).expect(404);
  });
});
