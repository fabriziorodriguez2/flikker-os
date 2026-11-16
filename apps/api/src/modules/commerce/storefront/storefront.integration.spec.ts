/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument --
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
  BusinessStatus,
  CommerceStatus,
  ExperienceVersion,
  MembershipRole,
} from '@prisma/client';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs';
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
import { StorefrontModule } from './storefront.module';
import { LocalObjectStorage } from '../storage/local-object-storage';
import { OBJECT_STORAGE } from '../storage/object-storage';
import { STORE_NOT_AVAILABLE } from './storefront.service';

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

type Body = Record<string, any>;

describe('Flikker Commerce — tienda pública y vista previa (C2.4, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let dir: string;
  let jpeg: Buffer;
  const s = makeTestSuffix();
  // Subdominios válidos y únicos por corrida (solo minúsculas, números y guiones).
  const sub = (label: string) =>
    `t${s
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
  const C = '/commerce/catalog';
  const P = '/commerce/storefront/preview';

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
        description: 'Café de especialidad',
        primaryColor: '#1F6F5C',
        pickupEnabled: true,
        email: 'hola@tienda.test',
        orderHours: { mon: [{ open: '08:00', close: '20:00' }] },
      },
    });
    return { biz: b.id, owner: u.id, storeId: row.id, subdomain, h };
  }

  /** Publicar a mano: la API todavía no deja (C3). Solo para probar la ruta pública. */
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
  /** Pausar (la alta no acepta INACTIVE). */
  const pause = (p: Body) =>
    prisma.commerceProduct.update({
      where: { id: p.id },
      data: { status: 'INACTIVE' },
    });
  const category = async (ctx: Ctx, body: Body) =>
    (await http().post(`${C}/categories`).set(ctx.h).send(body).expect(201))
      .body as Body;
  const group = async (ctx: Ctx, body: Body) =>
    (
      await http()
        .post(`${C}/modifier-groups`)
        .set(ctx.h)
        .send(body)
        .expect(201)
    ).body as Body;
  const attachGroups = async (
    ctx: Ctx,
    productId: string,
    groupIds: string[],
  ) => {
    const p = await prisma.commerceProduct.findUniqueOrThrow({
      where: { id: productId },
    });
    await http()
      .put(`${C}/products/${productId}/modifier-groups`)
      .set(ctx.h)
      .send({ version: p.version, groupIds })
      .expect(200);
  };
  const pub = (path: string) => http().get(`/public/stores${path}`);

  async function photo(ctx: Ctx, productId: string) {
    const res = await http()
      .post('/commerce/media/uploads')
      .set(ctx.h)
      .send({ contentType: 'image/jpeg', sizeBytes: jpeg.length })
      .expect(201);
    const url = new URL(res.body.upload.url as string);
    await http()
      .put(url.pathname)
      .set('Content-Type', 'image/jpeg')
      .send(jpeg)
      .expect(200);
    await http()
      .post(`/commerce/media/${res.body.mediaId}/complete`)
      .set(ctx.h)
      .expect(200);
    await http()
      .post(`/commerce/media/${res.body.mediaId}/attach`)
      .set(ctx.h)
      .send({ ownerType: 'PRODUCT', ownerId: productId })
      .expect(200);
    return res.body.mediaId as string;
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flk-storefront-'));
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
    jpeg = await sharp({
      create: { width: 500, height: 400, channels: 3, background: '#C9A27E' },
    })
      .jpeg()
      .toBuffer();
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceMedia.deleteMany({ where });
    await prisma.commerceProduct.deleteMany({ where });
    await prisma.commerceModifierGroup.deleteMany({ where });
    await prisma.commerceCategory.deleteMany({ where });
    await prisma.commerceDeliveryZone.deleteMany({ where });
    await prisma.commerceStore.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // ── Resolución y publicación ─────────────────────────────────────────

  it('una tienda no publicada responde igual que una inexistente, sin filtrar nada', async () => {
    const ctx = await store('draft');
    await product(ctx, { name: 'Secreto de la casa' });
    const unpublished = await pub(`/${ctx.subdomain}`).expect(404);
    const missing = await pub('/noexiste-esta-tienda').expect(404);
    expect(unpublished.body.message).toBe(STORE_NOT_AVAILABLE);
    expect(missing.body.message).toBe(STORE_NOT_AVAILABLE);
    expect(JSON.stringify(unpublished.body)).not.toContain('Secreto');
    expect(JSON.stringify(unpublished.body)).not.toContain('Tienda draft');
    // También el detalle, la cotización y la marca.
    await pub(`/${ctx.subdomain}/products/secreto-de-la-casa`).expect(404);
    await http()
      .post(`/public/stores/${ctx.subdomain}/products/secreto-de-la-casa/quote`)
      .send({})
      .expect(404);
    await pub(`/${ctx.subdomain}/brand/logo`).expect(404);
  });

  it('subdominios reservados, inválidos o con mayúsculas raras nunca resuelven otra tienda', async () => {
    const ctx = await store('resolve');
    await publish(ctx);
    for (const bad of [
      'www',
      'api',
      'admin',
      'a',
      '-x-',
      'ab--cd',
      '%2e%2e',
      'x'.repeat(40),
    ]) {
      const res = await pub(`/${bad}`);
      expect(res.status).toBe(404);
    }
    // Mayúsculas y espacios se normalizan al mismo subdominio (no a otro).
    const upper = await pub(`/${ctx.subdomain.toUpperCase()}`).expect(200);
    expect(upper.body.store.subdomain).toBe(ctx.subdomain);
  });

  it('un negocio suspendido o dado de baja no tiene tienda pública aunque esté ACTIVE', async () => {
    const ctx = await store('suspended');
    await publish(ctx);
    await pub(`/${ctx.subdomain}`).expect(200);
    await prisma.business.update({
      where: { id: ctx.biz },
      data: { status: BusinessStatus.SUSPENDED },
    });
    await pub(`/${ctx.subdomain}`).expect(404);
    await prisma.business.update({
      where: { id: ctx.biz },
      data: { status: BusinessStatus.ACTIVE, isActive: false },
    });
    await pub(`/${ctx.subdomain}`).expect(404);
  });

  // ── Catálogo público y aislamiento ───────────────────────────────────

  it('muestra solo productos activos de categorías visibles, sin campos internos ni datos de otra tienda', async () => {
    const a = await store('cat-a');
    const b = await store('cat-b');
    await publish(a);
    await publish(b);
    const visible = await category(a, { name: 'Cafés' });
    const hidden = await category(a, { name: 'Secretos', visible: false });
    await category(a, { name: 'Vacía' });
    await product(a, {
      name: 'Latte',
      categoryId: visible.id,
      trackStock: true,
      stockQuantity: 7,
    });
    await product(a, { name: 'Suelto' });
    await product(a, { name: 'Borrador', status: 'DRAFT' });
    await pause(await product(a, { name: 'Pausado' }));
    await product(a, { name: 'Oculto', categoryId: hidden.id });
    const archived = await product(a, { name: 'Archivado' });
    await prisma.commerceProduct.update({
      where: { id: archived.id },
      data: { status: 'ARCHIVED', archivedAt: new Date() },
    });
    await product(b, { name: 'De la otra tienda' });

    const res = await pub(`/${a.subdomain}`).expect(200);
    expect(res.headers['cache-control']).toBe('public, no-cache');
    const names = res.body.products.map((p: Body) => p.name).sort();
    expect(names).toEqual(['Latte', 'Suelto']);
    expect(res.body.categories.map((c: Body) => c.name)).toEqual(['Cafés']);
    expect(res.body.mode).toBe('public');
    expect(res.body.preview).toBeNull();
    // C3.1: la tienda pública todavía no tiene carrito.
    expect(res.body.ordering).toEqual({
      enabled: false,
      cart: 'off',
      cartScope: `public:${a.storeId}`,
    });
    expect(res.body.store).toMatchObject({
      name: 'Tienda cat-a',
      colors: { primary: '#1f6f5c' },
      currency: expect.any(String),
    });
    // `design.theme.version` es la versión pública del tema (C2.5), no un dato interno.
    const json = JSON.stringify({ ...res.body, design: undefined });
    for (const internal of [
      'businessId',
      'storeId',
      'stockQuantity',
      'trackStock',
      '"sku"',
      '"version"',
      'statusBeforeArchive',
      'createdById',
      'paymentIntent',
      'operationalContact',
      a.biz,
      'De la otra tienda',
    ]) {
      expect(json).not.toContain(internal);
    }
    // Slug de otra tienda: 404 aunque exista.
    await pub(`/${a.subdomain}/products/de-la-otra-tienda`).expect(404);
    await pub(`/${a.subdomain}/products/borrador`).expect(404);
    await pub(`/${a.subdomain}/products/pausado`).expect(404);
    await pub(`/${a.subdomain}/products/oculto`).expect(404);
    await pub(`/${a.subdomain}/products/archivado`).expect(404);
    await pub(`/${a.subdomain}/products/..%2F..`).expect(404);
  });

  // ── Disponibilidad ──────────────────────────────────────────────────

  it('variantes agotadas, apagadas y adicionales obligatorios imposibles se reflejan igual en la tienda y en el panel', async () => {
    const ctx = await store('avail');
    await publish(ctx);
    // 1) Todas las variantes agotadas → agotado.
    const remera = await product(ctx, { name: 'Remera', price: '900' });
    await http()
      .post(`${C}/products/${remera.id}/variants/enable`)
      .set(ctx.h)
      .send({
        version: remera.version,
        axisName: 'Talle',
        variants: [
          { name: 'S', price: '900', trackStock: true, stockQuantity: 0 },
          { name: 'M', price: '950' },
          { name: 'XL', price: '1200', enabled: false },
        ],
      })
      .expect(200);
    await prisma.commerceProductVariant.updateMany({
      where: { productId: remera.id, name: 'M' },
      data: { soldOutUntil: new Date(Date.now() + 3_600_000) },
    });
    // 2) Grupo obligatorio sin opciones disponibles → agotado.
    const latte = await product(ctx, { name: 'Latte' });
    const milk = await group(ctx, {
      name: 'Leche',
      multiple: false,
      minSelect: 1,
      maxSelect: 1,
      options: [
        { name: 'Entera', priceDelta: '0' },
        { name: 'Avena', priceDelta: '35' },
      ],
    });
    await attachGroups(ctx, latte.id, [milk.id]);
    await prisma.commerceModifierOption.updateMany({
      where: { groupId: milk.id },
      data: { soldOutUntil: new Date(Date.now() + 3_600_000) },
    });
    // 3) Simple disponible.
    await product(ctx, { name: 'Medialuna', price: '60' });

    const home = (await pub(`/${ctx.subdomain}`).expect(200)).body;
    const byName = (n: string) => home.products.find((p: Body) => p.name === n);
    expect(byName('Remera')).toMatchObject({
      available: false,
      hasVariants: true,
      customizable: true,
      // XL está apagada: no cuenta para el rango de precios.
      price: '900.00',
      priceTo: '950.00',
    });
    expect(byName('Latte').available).toBe(false);
    expect(byName('Medialuna').available).toBe(true);

    const detail = (await pub(`/${ctx.subdomain}/products/remera`).expect(200))
      .body;
    expect(detail.product.variantAxis).toBe('Talle');
    expect(
      detail.product.variants.map((v: Body) => [v.name, v.available]),
    ).toEqual([
      ['S', false],
      ['M', false],
    ]);

    // El panel usa las mismas reglas (pendiente de C2.3).
    const list = async (status: string) =>
      (
        await http()
          .get(`${C}/products?status=${status}`)
          .set(ctx.h)
          .expect(200)
      ).body.items
        .map((p: Body) => p.name)
        .sort();
    expect(await list('AVAILABLE')).toEqual(['Medialuna']);
    expect(await list('SOLD_OUT')).toEqual(['Latte', 'Remera']);

    // Reponer una opción vuelve a dejar el Latte a la venta en los dos lados.
    await prisma.commerceModifierOption.updateMany({
      where: { groupId: milk.id, name: 'Avena' },
      data: { soldOutUntil: null },
    });
    expect(
      (await pub(`/${ctx.subdomain}`).expect(200)).body.products.find(
        (p: Body) => p.name === 'Latte',
      ).available,
    ).toBe(true);
    expect(await list('AVAILABLE')).toEqual(['Latte', 'Medialuna']);
  });

  // ── Precio ──────────────────────────────────────────────────────────

  it('la cotización pública usa quoteSelection: total exacto, mensajes para quien compra y sin datos internos', async () => {
    const ctx = await store('quote');
    await publish(ctx);
    const p = await product(ctx, { name: 'Flat White', price: '100' });
    await http()
      .post(`${C}/products/${p.id}/variants/enable`)
      .set(ctx.h)
      .send({
        version: p.version,
        axisName: 'Tamaño',
        variants: [
          { name: 'Chico', price: '100', sku: 'FW-CH' },
          { name: 'Grande', price: '130.50', sku: 'FW-GR' },
        ],
      })
      .expect(200);
    const milk = await group(ctx, {
      name: 'Leche',
      multiple: false,
      minSelect: 1,
      maxSelect: 1,
      options: [
        { name: 'Entera', priceDelta: '0' },
        { name: 'Almendra', priceDelta: '40' },
      ],
    });
    const extras = await group(ctx, {
      name: 'Extras',
      multiple: true,
      minSelect: 0,
      maxSelect: 2,
      options: [
        { name: 'Shot', priceDelta: '30' },
        { name: 'Crema', priceDelta: '20.20' },
        { name: 'Canela', priceDelta: '0' },
      ],
    });
    await attachGroups(ctx, p.id, [milk.id, extras.id]);
    const detail = (
      await pub(`/${ctx.subdomain}/products/flat-white`).expect(200)
    ).body.product;
    const grande = detail.variants.find((v: Body) => v.name === 'Grande');
    const opt = (g: number, name: string) =>
      detail.modifierGroups[g].options.find((o: Body) => o.name === name).id;
    expect(JSON.stringify(detail)).not.toContain('FW-');

    const q = (body: Body) =>
      http()
        .post(`/public/stores/${ctx.subdomain}/products/flat-white/quote`)
        .send(body)
        .expect(200);

    const missing = (await q({})).body;
    expect(missing.ok).toBe(false);
    expect(missing.errors.map((e: Body) => e.message)).toEqual(
      expect.arrayContaining(['Elegí tamaño.']),
    );

    const full = (
      await q({
        variantId: grande.id,
        optionIds: [opt(0, 'Almendra'), opt(1, 'Shot'), opt(1, 'Crema')],
      })
    ).body;
    expect(full).toMatchObject({
      ok: true,
      basePrice: '130.50',
      optionsTotal: '90.20',
      unitPrice: '220.70',
      total: '220.70',
      errors: [],
    });
    expect(full.snapshot).toBeUndefined();
    expect(JSON.stringify(full)).not.toContain('FW-');

    const tooMany = (
      await q({
        variantId: grande.id,
        optionIds: [
          opt(0, 'Entera'),
          opt(1, 'Shot'),
          opt(1, 'Crema'),
          opt(1, 'Canela'),
        ],
      })
    ).body;
    expect(tooMany.ok).toBe(false);
    expect(tooMany.errors.map((e: Body) => e.code)).toContain('GROUP_MAX');

    // IDs de otra tienda no se aceptan (no existen en este producto).
    const other = await store('quote-b');
    const foreign = await group(other, {
      name: 'Ajeno',
      multiple: false,
      minSelect: 0,
      maxSelect: 1,
      options: [{ name: 'X', priceDelta: '1' }],
    });
    const foreignQuote = (
      await q({
        variantId: grande.id,
        optionIds: [opt(0, 'Entera'), foreign.options[0].id],
      })
    ).body;
    expect(foreignQuote.ok).toBe(false);
    expect(foreignQuote.errors.map((e: Body) => e.code)).toContain(
      'OPTION_NOT_FOUND',
    );

    // Validación del cuerpo: nada de campos extra (no hay "compra" escondida).
    await http()
      .post(`/public/stores/${ctx.subdomain}/products/flat-white/quote`)
      .send({ variantId: grande.id, checkout: true })
      .expect(400);
  });

  // ── Carrito (C3.1) ──────────────────────────────────────────────────

  it('carrito: cotiza todo en el backend, por tienda, sin escribir nada ni aceptar precios del navegador', async () => {
    const ctx = await store('cart');
    const cat = await category(ctx, { name: 'Cafés' });
    const p = await product(ctx, {
      name: 'Latte',
      price: '150',
      categoryId: cat.id,
    });
    await http()
      .post(`${C}/products/${p.id}/variants/enable`)
      .set(ctx.h)
      .send({
        version: p.version,
        axisName: 'Tamaño',
        variants: [
          { name: 'Chico', price: '140', sku: 'LT-CH' },
          { name: 'Grande', price: '180.50', sku: 'LT-GR' },
        ],
      })
      .expect(200);
    const milk = await group(ctx, {
      name: 'Leche',
      multiple: false,
      minSelect: 1,
      maxSelect: 1,
      options: [
        { name: 'Entera', priceDelta: '0' },
        { name: 'Almendra', priceDelta: '40.20' },
      ],
    });
    await attachGroups(ctx, p.id, [milk.id]);
    const tostado = await product(ctx, { name: 'Tostado', price: '210.10' });
    const taza = await product(ctx, {
      name: 'Taza',
      price: '690',
      trackStock: true,
      stockQuantity: 2,
    });
    const detail = (
      await http().get(`${P}/products/latte`).set(ctx.h).expect(200)
    ).body.product;
    const grande = detail.variants.find((v: Body) => v.name === 'Grande').id;
    const almendra = detail.modifierGroups[0].options.find(
      (o: Body) => o.name === 'Almendra',
    ).id;
    const before = await prisma.commerceProduct.findUniqueOrThrow({
      where: { id: taza.id },
    });

    const cart = (lines: Body[]) =>
      http().post(`${P}/cart/quote`).set(ctx.h).send({ lines });

    // Vista previa (tienda sin publicar): carrito de demostración.
    const res = await cart([
      {
        key: 'a',
        productId: p.id,
        variantId: grande,
        optionIds: [almendra],
        quantity: 2,
      },
      { key: 'b', productId: tostado.id, quantity: 1 },
      { key: 'c', productId: taza.id, quantity: 2 },
    ]).expect(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body).toMatchObject({
      demo: true,
      currency: 'UYU',
      valid: true,
      itemCount: 5,
      // (180.50 + 40.20) × 2 + 210.10 + 690 × 2
      subtotal: '2031.50',
    });
    expect(res.body.lines[0]).toMatchObject({
      key: 'a',
      status: 'OK',
      name: 'Latte',
      variantName: 'Grande',
      options: [{ groupName: 'Leche', name: 'Almendra', priceDelta: '40.20' }],
      unitPrice: '220.70',
      total: '441.40',
    });
    expect(JSON.stringify(res.body)).not.toContain('LT-');

    // Más que el stock (sumando líneas) → no disponible, sin decir cuántas quedan.
    const over = (
      await cart([
        { key: 'x', productId: taza.id, quantity: 2 },
        { key: 'y', productId: taza.id, quantity: 1 },
      ]).expect(200)
    ).body;
    expect(over.lines.map((l: Body) => l.status)).toEqual([
      'UNAVAILABLE',
      'UNAVAILABLE',
    ]);
    expect(over.valid).toBe(false);

    // Precio cambiado en el panel: el carrito lo ve al instante.
    const t = await prisma.commerceProduct.findUniqueOrThrow({
      where: { id: tostado.id },
    });
    await http()
      .patch(`${C}/products/${tostado.id}`)
      .set(ctx.h)
      .send({ version: t.version, price: '250' })
      .expect(200);
    const changed = (
      await cart([{ productId: tostado.id, quantity: 1 }]).expect(200)
    ).body;
    expect(changed.lines[0].unitPrice).toBe('250.00');

    // Pausado o de categoría oculta → REMOVED (no se vende más).
    await pause(tostado);
    const c = await prisma.commerceCategory.findUniqueOrThrow({
      where: { id: cat.id },
    });
    await http()
      .patch(`${C}/categories/${cat.id}`)
      .set(ctx.h)
      .send({ version: c.version, visible: false })
      .expect(200);
    const gone = (
      await cart([
        { productId: tostado.id, quantity: 1 },
        {
          productId: p.id,
          variantId: grande,
          optionIds: [almendra],
          quantity: 1,
        },
      ]).expect(200)
    ).body;
    expect(gone.lines.map((l: Body) => l.status)).toEqual([
      'REMOVED',
      'REMOVED',
    ]);
    expect(gone.subtotal).toBe('0.00');

    // Otra tienda: sus productos no existen acá (REMOVED), nunca se mezclan.
    const other = await store('cart-b');
    const foreign = await product(other, { name: 'Ajeno', price: '1' });
    const mixed = (
      await cart([{ productId: foreign.id, quantity: 1 }]).expect(200)
    ).body;
    expect(mixed.lines[0]).toMatchObject({ status: 'REMOVED', name: null });

    // El navegador no puede mandar precios ni nada fuera de lo elegido.
    await cart([{ productId: taza.id, quantity: 1, unitPrice: '0.01' }]).expect(
      400,
    );
    await http()
      .post(`${P}/cart/quote`)
      .set(ctx.h)
      .send({ lines: [], total: '1' })
      .expect(400);
    // Límites: cantidad por línea, líneas y unidades totales.
    await cart([{ productId: taza.id, quantity: 100 }]).expect(400);
    await cart([{ productId: taza.id, quantity: 0 }]).expect(400);
    await cart(
      Array.from({ length: 31 }, () => ({ productId: taza.id, quantity: 1 })),
    ).expect(400);
    await cart(
      Array.from({ length: 3 }, () => ({ productId: taza.id, quantity: 99 })),
    ).expect(400);

    // Cotizar no escribió nada: stock y versión intactos; ni pedidos, ni reservas, ni pagos.
    const after = await prisma.commerceProduct.findUniqueOrThrow({
      where: { id: taza.id },
    });
    expect(after.stockQuantity).toBe(before.stockQuantity);
    expect(after.version).toBe(before.version);
    expect([
      await prisma.commerceOrder.count({ where: { businessId: ctx.biz } }),
      await prisma.commerceStockReservation.count({
        where: { businessId: ctx.biz },
      }),
      await prisma.commercePayment.count({ where: { businessId: ctx.biz } }),
    ]).toEqual([0, 0, 0]);

    // Tienda pública: sin publicar = 404 igual que inexistente; publicada,
    // cotiza igual (solo lectura) y sin la marca de demostración.
    await http()
      .post(`/public/stores/${ctx.subdomain}/cart/quote`)
      .send({ lines: [{ productId: taza.id, quantity: 1 }] })
      .expect(404);
    await publish(ctx);
    const pubQuote = (
      await http()
        .post(`/public/stores/${ctx.subdomain}/cart/quote`)
        .send({ lines: [{ productId: taza.id, quantity: 1 }] })
        .expect(200)
    ).body;
    expect(pubQuote).toMatchObject({
      demo: false,
      subtotal: '690.00',
      valid: true,
    });
    expect(JSON.stringify(pubQuote)).not.toContain('/signed/');
    // Sin sesión no hay vista previa.
    const anon = await http().post(`${P}/cart/quote`).send({ lines: [] });
    expect([401, 403]).toContain(anon.status);
  });

  // ── Vista previa ────────────────────────────────────────────────────

  it('la vista previa es privada: solo dueño o admin del negocio activo, sin publicar nada', async () => {
    const ctx = await store('preview');
    await product(ctx, { name: 'Tostado' });
    await product(ctx, { name: 'En borrador', status: 'DRAFT' });
    await pause(await product(ctx, { name: 'En pausa' }));

    // Sin sesión.
    await http().get(P).expect(403);
    // Dueño de otro negocio con el id de este: TenantGuard lo frena.
    const intruder = await store('preview-x');
    await http()
      .get(P)
      .set({ 'x-test-user-id': intruder.owner, 'x-business-id': ctx.biz })
      .expect(403);
    // Operador del mismo negocio: no.
    const op = await createTestUser(prisma, `${s}-preview-op`);
    users.push(op.id);
    await createTestMembership(prisma, op.id, ctx.biz, MembershipRole.OPERATOR);
    await http()
      .get(P)
      .set({ 'x-test-user-id': op.id, 'x-business-id': ctx.biz })
      .expect(403);

    const res = await http().get(P).set(ctx.h).expect(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['x-robots-tag']).toContain('noindex');
    expect(res.body.mode).toBe('preview');
    expect(res.body.products.map((p: Body) => p.name)).toEqual(['Tostado']);
    expect(res.body.preview).toMatchObject({
      published: false,
      hiddenProducts: { draft: 1, inactive: 1 },
      publicHost: `${ctx.subdomain}.flikker.uy`,
    });
    // C3.1: carrito de demostración, solo en la vista previa.
    expect(res.body.ordering).toEqual({
      enabled: false,
      cart: 'demo',
      cartScope: `preview:${ctx.storeId}`,
    });
    // La vista previa no cambia el estado de la tienda.
    const row = await prisma.commerceStore.findUniqueOrThrow({
      where: { id: ctx.storeId },
    });
    expect(row.status).not.toBe(CommerceStatus.ACTIVE);
    await pub(`/${ctx.subdomain}`).expect(404);

    await http().get(`${P}/products/tostado`).set(ctx.h).expect(200);
    await http().get(`${P}/products/en-borrador`).set(ctx.h).expect(404);
    // El dueño de otra tienda no ve este producto en SU vista previa.
    await http().get(`${P}/products/tostado`).set(intruder.h).expect(404);
  });

  it('con Commerce desactivado no hay vista previa', async () => {
    const ctx = await store('preview-off');
    await http().post('/commerce/disable').set(ctx.h).expect(200);
    await http().get(P).set(ctx.h).expect(409);
  });

  // ── Fotos ───────────────────────────────────────────────────────────

  it('fotos: la vista previa firma el bucket privado en lote; la tienda pública solo muestra las publicadas', async () => {
    const ctx = await store('photos');
    const p = await product(ctx, { name: 'Torta' });
    const first = await photo(ctx, p.id);
    await photo(ctx, p.id);

    const preview = (await http().get(P).set(ctx.h).expect(200)).body;
    const image = preview.products[0].image;
    expect(image.sizes.length).toBeGreaterThan(0);
    expect(image.sizes[0].url).toContain('/commerce/storage/local/signed/');
    expect(JSON.stringify(preview)).not.toMatch(/"path"/);
    const previewDetail = (
      await http().get(`${P}/products/torta`).set(ctx.h).expect(200)
    ).body;
    expect(previewDetail.product.images).toHaveLength(2);

    await publish(ctx);
    const pubHome = (await pub(`/${ctx.subdomain}`).expect(200)).body;
    // Ninguna foto publicada todavía → ninguna sale por la tienda pública.
    expect(pubHome.products[0].image).toBeNull();
    expect(JSON.stringify(pubHome)).not.toContain('/signed/');

    // Publicar la foto (copia al bucket público) → aparece, con URL pública.
    await http()
      .post(`/commerce/media/${first}/publish`)
      .set(ctx.h)
      .expect(200);
    const after = (await pub(`/${ctx.subdomain}`).expect(200)).body;
    expect(after.products[0].image.sizes[0].url).toContain(
      '/commerce/storage/local/public/',
    );
    const pubDetail = (
      await pub(`/${ctx.subdomain}/products/torta`).expect(200)
    ).body;
    expect(pubDetail.product.images).toHaveLength(1);
  });

  it('fotos: pausar un producto u ocultar su categoría las retira del bucket público en el acto', async () => {
    const ctx = await store('withdraw');
    const cat = await category(ctx, { name: 'Tortas' });
    const p = await product(ctx, { name: 'Budín', categoryId: cat.id });
    const q = await product(ctx, { name: 'Scon' });
    const a = await photo(ctx, p.id);
    const b = await photo(ctx, q.id);
    await publish(ctx);
    for (const id of [a, b])
      await http().post(`/commerce/media/${id}/publish`).set(ctx.h).expect(200);
    const publicFiles = (mediaId: string) => {
      const root = join(
        dir,
        'commerce-public/media',
        ctx.biz,
        ctx.storeId,
        mediaId,
      );
      return existsSync(root) ? readdirSync(root) : [];
    };
    expect(publicFiles(a)).toHaveLength(4);
    expect(publicFiles(b)).toHaveLength(4);
    const published = (id: string) =>
      prisma.commerceMedia
        .findUniqueOrThrow({ where: { id } })
        .then((m) => m.publishedAt !== null);

    // Ocultar la categoría: el Budín deja de verse y su foto sale del público.
    const c = await prisma.commerceCategory.findUniqueOrThrow({
      where: { id: cat.id },
    });
    await http()
      .patch(`${C}/categories/${cat.id}`)
      .set(ctx.h)
      .send({ version: c.version, visible: false })
      .expect(200);
    expect(publicFiles(a)).toEqual([]);
    expect(await published(a)).toBe(false);
    expect(publicFiles(b)).toHaveLength(4); // el otro no se toca

    // Pausar el Scon: lo mismo.
    await http()
      .post(`${C}/products/${q.id}/status`)
      .set(ctx.h)
      .send({ status: 'INACTIVE' })
      .expect(200);
    expect(publicFiles(b)).toEqual([]);
    expect(await published(b)).toBe(false);

    // Y no se puede volver a publicar mientras no se vea en la tienda.
    await http().post(`/commerce/media/${a}/publish`).set(ctx.h).expect(409);
    await http().post(`/commerce/media/${b}/publish`).set(ctx.h).expect(409);
    const home = (await pub(`/${ctx.subdomain}`).expect(200)).body;
    expect(home.products).toEqual([]);
  });

  it('logo guardado como data URI: se sirve aparte, con caché por versión, solo si la tienda está publicada', async () => {
    const ctx = await store('brand');
    const png = await sharp({
      create: { width: 64, height: 64, channels: 3, background: '#112233' },
    })
      .png()
      .toBuffer();
    await prisma.commerceStore.update({
      where: { id: ctx.storeId },
      data: { logoUrl: `data:image/png;base64,${png.toString('base64')}` },
    });
    const preview = (await http().get(P).set(ctx.h).expect(200)).body;
    expect(preview.store.logo.url).toMatch(/^data:image\/png;base64,/);
    await pub(`/${ctx.subdomain}/brand/logo`).expect(404);

    await publish(ctx);
    const home = (await pub(`/${ctx.subdomain}`).expect(200)).body;
    expect(home.store.logo).toEqual({
      version: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    expect(JSON.stringify(home)).not.toContain('base64');
    const img = await pub(
      `/${ctx.subdomain}/brand/logo?v=${home.store.logo.version}`,
    ).expect(200);
    expect(img.headers['content-type']).toContain('image/png');
    expect(img.headers['cache-control']).toContain('immutable');
    await pub(`/${ctx.subdomain}/brand/cover`).expect(404);
    await pub(`/${ctx.subdomain}/brand/otra-cosa`).expect(404);
  });

  it('no existe ninguna ruta de compra', async () => {
    const ctx = await store('nobuy');
    await publish(ctx);
    await product(ctx, { name: 'Alfajor' });
    for (const path of [
      'orders',
      'cart',
      'checkout',
      'cart/checkout',
      'checkout/place',
      'orders/place',
      'payments',
    ]) {
      await http()
        .post(`/public/stores/${ctx.subdomain}/${path}`)
        .send({})
        .expect(404);
    }
  });
});
