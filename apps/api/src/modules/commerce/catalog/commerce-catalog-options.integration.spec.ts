/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument --
   Test de integración: lee cuerpos HTTP sin tipar (supertest). */
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ExperienceVersion, MembershipRole } from '@prisma/client';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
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
import { CommerceModule } from '../commerce.module';
import { LocalObjectStorage } from '../storage/local-object-storage';
import { OBJECT_STORAGE } from '../storage/object-storage';
import { CATALOG_LIMITS, catalogLimitsFromEnv } from './catalog-rules';

class FakeJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const userId = req.headers['x-test-user-id'];
    if (!userId) return false;
    req.user = {
      id: userId,
      email: 'v@test.local',
      firstName: 'V',
      lastName: 'T',
      isActive: true,
      isPlatformAdmin: false,
    };
    return true;
  }
}

type Body = Record<string, any>;

describe('Flikker Commerce — variantes y adicionales (C2.3, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let dir: string;
  const s = makeTestSuffix();
  const users: string[] = [];
  const businesses: string[] = [];
  const limits = {
    ...catalogLimitsFromEnv({}),
    maxVariantsPerProduct: 4,
    maxOptionsPerGroup: 6,
  };
  const http = () => request(app.getHttpServer());
  type Ctx = {
    biz: string;
    owner: string;
    storeId: string;
    h: Record<string, string>;
  };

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
    const row = await prisma.commerceStore.findUniqueOrThrow({
      where: { businessId: b.id },
    });
    return { biz: b.id, owner: u.id, storeId: row.id, h };
  }

  const C = '/commerce/catalog';
  const product = async (ctx: Ctx, body: Body = {}) =>
    (
      await http()
        .post(`${C}/products`)
        .set(ctx.h)
        .send({ name: 'Café', price: '120', status: 'ACTIVE', ...body })
        .expect(201)
    ).body as Body;
  const detail = async (ctx: Ctx, id: string) =>
    (await http().get(`${C}/products/${id}`).set(ctx.h).expect(200))
      .body as Body;
  const enable = (ctx: Ctx, id: string, body: Body, code = 200) =>
    http()
      .post(`${C}/products/${id}/variants/enable`)
      .set(ctx.h)
      .send(body)
      .expect(code);
  const group = async (ctx: Ctx, body: Body, code = 201) =>
    (
      await http()
        .post(`${C}/modifier-groups`)
        .set(ctx.h)
        .send(body)
        .expect(code)
    ).body as Body;
  const quote = async (ctx: Ctx, id: string, body: Body) =>
    (
      await http()
        .post(`${C}/products/${id}/quote`)
        .set(ctx.h)
        .send(body)
        .expect(200)
    ).body as Body;

  const milkBody = {
    name: 'Tipo de leche',
    multiple: false,
    minSelect: 1,
    maxSelect: 1,
    options: [
      { name: 'Entera', priceDelta: '0' },
      { name: 'Almendra', priceDelta: '40' },
      { name: 'Avena', priceDelta: '35.5' },
    ],
  };
  const extrasBody = {
    name: 'Adicionales',
    multiple: true,
    minSelect: 0,
    maxSelect: 3,
    options: [
      { name: 'Shot extra', priceDelta: '30.10' },
      { name: 'Crema', priceDelta: '20.20' },
      { name: 'Canela', priceDelta: '0' },
      { name: 'Caramelo', priceDelta: '25' },
    ],
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flk-variants-'));
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommerceModule],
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
      .overrideProvider(CATALOG_LIMITS)
      .useValue(limits)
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
    await prisma.commerceMedia.deleteMany({ where });
    await prisma.commerceProduct.deleteMany({ where }); // borra variantes, ejes y asociaciones
    await prisma.commerceModifierGroup.deleteMany({ where });
    await prisma.commerceCategory.deleteMany({ where });
    await prisma.commerceStore.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // ── Variantes ──────────────────────────────────────────────────────

  it('activar variantes conserva precio y stock del producto; desactivar los devuelve', async () => {
    const ctx = await store('enable');
    const p = await product(ctx, {
      name: 'Remera',
      price: '900',
      trackStock: true,
      stockQuantity: 2,
    });
    await enable(ctx, p.id, { version: p.version, axisName: 'Talle' }, 400); // sin variantes
    await enable(
      ctx,
      p.id,
      { version: p.version, variants: [{ name: 'S', price: '900' }] },
      400,
    ); // sin eje
    const on = (
      await enable(ctx, p.id, {
        version: p.version,
        axisName: 'Talle',
        variants: [
          {
            name: 'S',
            price: '900',
            sku: 'REM-S',
            trackStock: true,
            stockQuantity: 3,
          },
          { name: 'M', price: '950.50' },
          { name: 'XL', price: '1100' },
        ],
      })
    ).body as Body;
    expect(on).toMatchObject({
      hasVariants: true,
      price: '900.00', // preservado
      trackStock: true,
      stockQuantity: 2,
      variantAxis: { name: 'Talle' },
      priceFrom: '900.00',
      priceTo: '1100.00',
      availability: 'AVAILABLE',
    });
    expect(
      (on.variants as Body[]).map((v) => [
        v.name,
        v.price,
        v.sku,
        v.stockQuantity,
      ]),
    ).toEqual([
      ['S', '900.00', 'REM-S', 3],
      ['M', '950.50', null, null],
      ['XL', '1100.00', null, null],
    ]);
    // El stock del producto ya no se edita (se controla en cada variante).
    await http()
      .patch(`${C}/products/${p.id}`)
      .set(ctx.h)
      .send({ version: on.version, stockQuantity: 9 })
      .expect(400);
    // Listado: precio "desde/hasta".
    const list = (await http().get(`${C}/products`).set(ctx.h).expect(200))
      .body as Body;
    expect(list.items[0]).toMatchObject({
      hasVariants: true,
      variantCount: 3,
      priceFrom: '900.00',
      priceTo: '1100.00',
    });
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: ctx.biz,
          action: 'COMMERCE_PRODUCT_VARIANTS_ENABLED',
        },
      }),
    ).toBe(1);

    const off = (
      await http()
        .post(`${C}/products/${p.id}/variants/disable`)
        .set(ctx.h)
        .send({ version: on.version })
        .expect(200)
    ).body as Body;
    expect(off).toMatchObject({
      hasVariants: false,
      price: '900.00',
      trackStock: true,
      stockQuantity: 2,
    });
    // Las variantes quedaron guardadas: reactivar sin mandar nada las recupera.
    expect((off.variants as Body[]).filter((v) => !v.archived)).toHaveLength(3);
    const again = (await enable(ctx, p.id, { version: off.version }))
      .body as Body;
    expect(again).toMatchObject({
      hasVariants: true,
      variantAxis: { name: 'Talle' },
    });
    expect(again.variants).toHaveLength(3);
    // Version vieja → conflicto.
    await http()
      .post(`${C}/products/${p.id}/variants/disable`)
      .set(ctx.h)
      .send({ version: on.version })
      .expect(409);
  });

  it('variantes: precios inválidos, nombres repetidos, SKU único en la tienda, stock y límite', async () => {
    const ctx = await store('variant-rules');
    const p = await product(ctx);
    await enable(
      ctx,
      p.id,
      {
        version: p.version,
        axisName: 'Tamaño',
        variants: [{ name: 'Chico', price: '-1' }],
      },
      400,
    );
    await enable(
      ctx,
      p.id,
      {
        version: p.version,
        axisName: 'Tamaño',
        variants: [{ name: 'Chico', price: 100 }],
      },
      400,
    );
    await enable(
      ctx,
      p.id,
      {
        version: p.version,
        axisName: 'Tamaño',
        variants: [
          { name: 'Grande', price: '1' },
          { name: ' grandé ', price: '2' },
        ],
      },
      400,
    );
    const on = (
      await enable(ctx, p.id, {
        version: p.version,
        axisName: 'Tamaño',
        variants: [{ name: 'Chico', price: '100', sku: 'CAF-CH' }],
      })
    ).body as Body;
    const add = (body: Body, code = 201) =>
      http()
        .post(`${C}/products/${p.id}/variants`)
        .set(ctx.h)
        .send(body)
        .expect(code);
    await add({ name: 'CHICO', price: '110' }, 409); // mismo nombre
    await add({ name: 'Mediano', price: '1.234' }, 400);
    await add({ name: 'Mediano', price: '130', trackStock: true }, 400); // falta cantidad
    await add({ name: 'Mediano', price: '130', sku: 'mal sku!' }, 400);
    // SKU único entre productos de la tienda.
    const other = await product(ctx, { name: 'Té' });
    await enable(
      ctx,
      other.id,
      {
        version: other.version,
        axisName: 'Tamaño',
        variants: [{ name: 'Único', price: '1', sku: 'CAF-CH' }],
      },
      409,
    );
    const m = (
      await add({
        name: 'Mediano',
        price: '130',
        trackStock: true,
        stockQuantity: 5,
      })
    ).body as Body;
    await add({ name: 'Grande', price: '160' });
    await add({ name: 'Enorme', price: '190' });
    await add({ name: 'Gigante', price: '220' }, 409); // límite de prueba: 4
    // Editar con versión vieja → conflicto; nombre de otra → conflicto.
    await http()
      .patch(`${C}/products/${p.id}/variants/${m.id}`)
      .set(ctx.h)
      .send({ version: m.version, price: '135' })
      .expect(200);
    await http()
      .patch(`${C}/products/${p.id}/variants/${m.id}`)
      .set(ctx.h)
      .send({ version: m.version, price: '140' })
      .expect(409);
    await http()
      .patch(`${C}/products/${p.id}/variants/${m.id}`)
      .set(ctx.h)
      .send({ version: m.version + 1, name: 'chico' })
      .expect(409);
    const d = await detail(ctx, p.id);
    expect(d.variants.find((v: Body) => v.id === m.id)).toMatchObject({
      price: '135.00',
      stockQuantity: 5,
    });
    expect(on.variants[0].id).toBe(d.variants[0].id); // ID estable
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: ctx.biz,
          action: 'COMMERCE_VARIANT_PRICE_CHANGED',
          entityId: m.id,
        },
      }),
    ).toBe(1);
  });

  it('disponibilidad: con todas las variantes agotadas, el producto está agotado', async () => {
    const ctx = await store('variant-stock');
    const p = await product(ctx, { name: 'Pizza' });
    const on = (
      await enable(ctx, p.id, {
        version: p.version,
        axisName: 'Tamaño',
        variants: [
          { name: 'Chica', price: '300', trackStock: true, stockQuantity: 0 },
          { name: 'Grande', price: '500' },
        ],
      })
    ).body as Body;
    const grande = on.variants.find((v: Body) => v.name === 'Grande');
    expect(on.variants.find((v: Body) => v.name === 'Chica')).toMatchObject({
      available: false,
    });
    expect(on.availability).toBe('AVAILABLE');
    const so = (
      await http()
        .post(`${C}/products/${p.id}/variants/${grande.id}/sold-out`)
        .set(ctx.h)
        .send({ soldOut: true })
        .expect(200)
    ).body as Body;
    expect(so).toMatchObject({ soldOutToday: true, available: false });
    expect((await detail(ctx, p.id)).availability).toBe('SOLD_OUT');
    const ids = async (status: string) =>
      (
        (
          await http()
            .get(`${C}/products?status=${status}`)
            .set(ctx.h)
            .expect(200)
        ).body.items as Body[]
      ).map((i) => i.id);
    expect(await ids('SOLD_OUT')).toEqual([p.id]);
    expect(await ids('AVAILABLE')).toEqual([]);
    await http()
      .post(`${C}/products/${p.id}/variants/${grande.id}/sold-out`)
      .set(ctx.h)
      .send({ soldOut: false })
      .expect(200);
    expect(await ids('AVAILABLE')).toEqual([p.id]);
    // Producto simple nunca marcado como agotado (sold_out_until NULL): disponible.
    const simple = await product(ctx, { name: 'Agua' });
    expect((await ids('AVAILABLE')).sort()).toEqual([p.id, simple.id].sort());
    expect(await ids('SOLD_OUT')).toEqual([]);
  });

  it('archivar variantes: nunca la última; restaurar y ordenar', async () => {
    const ctx = await store('variant-archive');
    const p = await product(ctx);
    const on = (
      await enable(ctx, p.id, {
        version: p.version,
        axisName: 'Tamaño',
        variants: [
          { name: 'A', price: '1' },
          { name: 'B', price: '2' },
        ],
      })
    ).body as Body;
    const [a, b] = on.variants as Body[];
    await http()
      .post(`${C}/products/${p.id}/variants/${a.id}/archive`)
      .set(ctx.h)
      .expect(200);
    await http()
      .post(`${C}/products/${p.id}/variants/${b.id}/archive`)
      .set(ctx.h)
      .expect(409);
    // Archivada: no se vende ni se edita; su nombre sigue reservado.
    await http()
      .patch(`${C}/products/${p.id}/variants/${a.id}`)
      .set(ctx.h)
      .send({ version: 1, price: '5' })
      .expect(409);
    await http()
      .post(`${C}/products/${p.id}/variants`)
      .set(ctx.h)
      .send({ name: 'a', price: '3' })
      .expect(409);
    expect((await quote(ctx, p.id, { variantId: a.id })).errors[0].code).toBe(
      'VARIANT_NOT_FOUND',
    );
    await http()
      .post(`${C}/products/${p.id}/variants/${a.id}/restore`)
      .set(ctx.h)
      .expect(200);
    const reordered = (
      await http()
        .post(`${C}/products/${p.id}/variants/reorder`)
        .set(ctx.h)
        .send({ ids: [a.id, b.id] })
        .expect(200)
    ).body as Body;
    expect((reordered.variants as Body[]).map((v) => v.id)).toEqual([
      a.id,
      b.id,
    ]);
    await http()
      .post(`${C}/products/${p.id}/variants/reorder`)
      .set(ctx.h)
      .send({ ids: [a.id] })
      .expect(400);
  });

  // ── Grupos de adicionales ──────────────────────────────────────────

  it('grupos: configuraciones imposibles se rechazan; nombres únicos por tienda', async () => {
    const ctx = await store('group-rules');
    await group(ctx, { ...extrasBody, minSelect: 4, maxSelect: 3 }, 400);
    await group(ctx, { ...extrasBody, maxSelect: 5 }, 400); // más que opciones
    await group(ctx, { ...milkBody, maxSelect: 2 }, 400); // única con máximo 2
    await group(ctx, { ...milkBody, options: [] }, 400);
    await group(
      ctx,
      {
        ...milkBody,
        options: [
          { name: 'Entera', priceDelta: '0' },
          { name: 'entera', priceDelta: '1' },
        ],
      },
      400,
    );
    await group(
      ctx,
      { ...milkBody, options: [{ name: 'Entera', priceDelta: '-5' }] },
      400,
    );
    await group(
      ctx,
      { ...milkBody, options: [{ name: 'Entera', priceDelta: 5 }] },
      400,
    ); // número, no texto
    await group(
      ctx,
      {
        ...extrasBody,
        options: Array.from({ length: 7 }, (_, i) => ({
          name: `O${i}`,
          priceDelta: '1',
        })),
      },
      400,
    );
    const g = await group(ctx, milkBody);
    expect(g).toMatchObject({
      required: true,
      rule: 'Elegí 1',
      usedByCount: 0,
    });
    expect(g.options.map((o: Body) => o.priceDelta)).toEqual([
      '0.00',
      '40.00',
      '35.50',
    ]);
    await group(ctx, { ...milkBody, name: ' tipo de LECHE ' }, 409); // ya existe: reutilizarlo
  });

  it('grupo compartido: muestra a quién afecta, pide confirmación y conserva los IDs', async () => {
    const ctx = await store('shared');
    const g = await group(ctx, extrasBody);
    const latte = await product(ctx, { name: 'Latte' });
    const capu = await product(ctx, { name: 'Capuchino' });
    for (const p of [latte, capu]) {
      await http()
        .put(`${C}/products/${p.id}/modifier-groups`)
        .set(ctx.h)
        .send({ version: p.version, groupIds: [g.id] })
        .expect(200);
    }
    const listed = (
      await http().get(`${C}/modifier-groups`).set(ctx.h).expect(200)
    ).body as Body[];
    expect(listed[0]).toMatchObject({ usedByCount: 2 });
    expect((listed[0].usedBy as Body[]).map((p) => p.name).sort()).toEqual([
      'Capuchino',
      'Latte',
    ]);

    const [shot, crema, canela, caramelo] = g.options as Body[];
    const change = {
      ...extrasBody,
      version: g.version,
      options: [
        { id: shot.id, name: 'Shot extra', priceDelta: '35' }, // cambia precio
        { id: crema.id, name: 'Crema batida', priceDelta: '20.20' }, // solo nombre
        { id: canela.id, name: 'Canela', priceDelta: '0', enabled: false }, // deja de ofrecerse
        { name: 'Miel', priceDelta: '15' }, // nueva
        // caramelo se quita → se archiva
      ],
    };
    const impact = (
      await http()
        .post(`${C}/modifier-groups/${g.id}/preview`)
        .set(ctx.h)
        .send(change)
        .expect(200)
    ).body as Body;
    expect(impact).toMatchObject({
      sensitive: true,
      requiresConfirmation: true,
    });
    expect(
      (impact.affectedProducts as Body[]).map((p) => p.name).sort(),
    ).toEqual(['Capuchino', 'Latte']);
    expect(impact.changes).toEqual(
      expect.arrayContaining([
        '"Shot extra" pasa de 30,10 a 35,00.',
        '"Canela" deja de ofrecerse.',
        'Nueva opción "Miel".',
        'Se quita "Caramelo".',
      ]),
    );
    await http()
      .put(`${C}/modifier-groups/${g.id}`)
      .set(ctx.h)
      .send(change)
      .expect(409); // sin confirmar
    const saved = (
      await http()
        .put(`${C}/modifier-groups/${g.id}`)
        .set(ctx.h)
        .send({ ...change, confirmImpact: true })
        .expect(200)
    ).body as Body;
    expect(
      (saved.options as Body[]).map((o) => [o.name, o.priceDelta, o.enabled]),
    ).toEqual([
      ['Shot extra', '35.00', true],
      ['Crema batida', '20.20', true],
      ['Canela', '0.00', false],
      ['Miel', '15.00', true],
    ]);
    // IDs estables; el quitado sigue existiendo (archivado) para pedidos futuros.
    expect((saved.options as Body[]).slice(0, 3).map((o) => o.id)).toEqual([
      shot.id,
      crema.id,
      canela.id,
    ]);
    const old = await prisma.commerceModifierOption.findUniqueOrThrow({
      where: { id: caramelo.id },
    });
    expect(old.archivedAt).not.toBeNull();
    // Cambiar solo nombre o descripción no pide confirmación.
    await http()
      .put(`${C}/modifier-groups/${g.id}`)
      .set(ctx.h)
      .send({
        ...change,
        version: saved.version,
        description: 'Para el café',
        options: (saved.options as Body[]).map((o) => ({
          id: o.id,
          name: o.name,
          priceDelta: o.priceDelta,
          enabled: o.enabled,
        })),
      })
      .expect(200);
    // Versión vieja → conflicto.
    await http()
      .put(`${C}/modifier-groups/${g.id}`)
      .set(ctx.h)
      .send({ ...change, confirmImpact: true })
      .expect(409);
    // Una opción de otro grupo no se puede "adoptar".
    const other = await group(ctx, milkBody);
    await http()
      .put(`${C}/modifier-groups/${g.id}`)
      .set(ctx.h)
      .send({
        ...extrasBody,
        version: saved.version + 1,
        options: [{ id: other.options[0].id, name: 'X', priceDelta: '1' }],
      })
      .expect(404);
    // Archivar un grupo usado pide confirmación.
    await http()
      .post(`${C}/modifier-groups/${g.id}/archive`)
      .set(ctx.h)
      .send({})
      .expect(409);
    await http()
      .post(`${C}/modifier-groups/${g.id}/archive`)
      .set(ctx.h)
      .send({ confirmImpact: true })
      .expect(200);
    const d = await detail(ctx, latte.id);
    expect(d.modifierGroups[0]).toMatchObject({ archived: true }); // sigue asociado, no se ofrece
    expect(
      (await quote(ctx, latte.id, { optionIds: [shot.id] })).errors[0].code,
    ).toBe('OPTION_NOT_FOUND');
  });

  it('precio: base o variante + adicionales, validado y calculado en el backend', async () => {
    const ctx = await store('quote');
    const milk = await group(ctx, milkBody);
    const extras = await group(ctx, extrasBody);
    const p = await product(ctx, { name: 'Latte', price: '120' });
    await http()
      .put(`${C}/products/${p.id}/modifier-groups`)
      .set(ctx.h)
      .send({ version: p.version, groupIds: [milk.id, extras.id] })
      .expect(200);
    const [entera, almendra] = milk.options as Body[];
    const [shot, crema, canela, caramelo] = extras.options as Body[];

    const simple = await quote(ctx, p.id, {
      optionIds: [almendra.id, shot.id, crema.id],
    });
    expect(simple).toMatchObject({
      ok: true,
      basePrice: '120.00',
      optionsTotal: '90.30',
      unitPrice: '210.30',
      total: '210.30',
    });
    const missing = await quote(ctx, p.id, { optionIds: [shot.id] });
    expect(missing).toMatchObject({ ok: false, complete: false });
    expect(missing.errors[0]).toMatchObject({
      code: 'GROUP_MIN',
      groupId: milk.id,
    });
    const tooMany = await quote(ctx, p.id, {
      optionIds: [entera.id, shot.id, crema.id, canela.id, caramelo.id],
    });
    expect(tooMany.errors.map((e: Body) => e.code)).toEqual(['GROUP_MAX']);
    const dup = await quote(ctx, p.id, {
      optionIds: [entera.id, shot.id, shot.id],
    });
    expect(dup.optionsTotal).toBe('30.10');
    expect(dup.errors[0].code).toBe('OPTION_DUPLICATED');
    // Opción de un grupo no asociado al producto.
    const lonely = await group(ctx, { ...milkBody, name: 'Otro' });
    expect(
      (await quote(ctx, p.id, { optionIds: [entera.id, lonely.options[0].id] }))
        .errors[0].code,
    ).toBe('OPTION_NOT_FOUND');

    // Con variantes: precio de la variante, no el del producto.
    const d = await detail(ctx, p.id);
    const on = (
      await enable(ctx, p.id, {
        version: d.version,
        axisName: 'Tamaño',
        variants: [
          { name: 'Chico', price: '100' },
          { name: 'Grande', price: '150.25' },
        ],
      })
    ).body as Body;
    const grande = on.variants[1];
    expect(
      (await quote(ctx, p.id, { optionIds: [entera.id] })).errors[0].code,
    ).toBe('VARIANT_REQUIRED');
    const v = await quote(ctx, p.id, {
      variantId: grande.id,
      optionIds: [almendra.id],
      quantity: 2,
    });
    expect(v).toMatchObject({
      ok: true,
      basePrice: '150.25',
      unitPrice: '190.25',
      total: '380.50',
    });
    expect(v.snapshot).toMatchObject({
      productName: 'Latte',
      currency: 'UYU',
      variant: { id: grande.id, name: 'Grande', price: '150.25' },
      options: [
        { groupName: 'Tipo de leche', name: 'Almendra', priceDelta: '40.00' },
      ],
      total: '380.50',
    });
    // Precios con float en el cuerpo no se aceptan; ids no-UUID tampoco.
    await http()
      .post(`${C}/products/${p.id}/quote`)
      .set(ctx.h)
      .send({ optionIds: ['x'] })
      .expect(400);
  });

  it('opciones agotadas: un obligatorio sin opciones disponibles deja el producto agotado y avisa', async () => {
    const ctx = await store('impossible');
    const milk = await group(ctx, milkBody);
    const p = await product(ctx, { name: 'Cortado' });
    await http()
      .put(`${C}/products/${p.id}/modifier-groups`)
      .set(ctx.h)
      .send({ version: p.version, groupIds: [milk.id] })
      .expect(200);
    // Una sola opción agotada: se informa en la selección, el producto sigue a la venta.
    const g1 = (
      await http()
        .put(`${C}/modifier-groups/${milk.id}`)
        .set(ctx.h)
        .send({
          ...milkBody,
          version: milk.version,
          options: milk.options.map((o: Body, i: number) => ({
            id: o.id,
            name: o.name,
            priceDelta: o.priceDelta,
            enabled: i !== 1,
          })),
        })
        .expect(200)
    ).body as Body;
    expect((await detail(ctx, p.id)).availability).toBe('AVAILABLE');
    const q = await quote(ctx, p.id, { optionIds: [milk.options[1].id] });
    expect(q).toMatchObject({ complete: true, available: false });
    expect(q.errors[0].code).toBe('OPTION_UNAVAILABLE');
    // Todas apagadas: imposible de completar.
    await http()
      .put(`${C}/modifier-groups/${milk.id}`)
      .set(ctx.h)
      .send({
        ...milkBody,
        version: g1.version,
        options: milk.options.map((o: Body) => ({
          id: o.id,
          name: o.name,
          priceDelta: o.priceDelta,
          enabled: false,
        })),
      })
      .expect(200);
    const d = await detail(ctx, p.id);
    expect(d.availability).toBe('SOLD_OUT');
    expect(d.issues[0]).toMatch(/no tiene opciones disponibles/);
    expect(d.modifierGroups[0].issue).toMatch(/no tiene opciones disponibles/);
  });

  it('asociar grupos: límite, repetidos, archivados y versión del producto', async () => {
    const ctx = await store('attach');
    const g = await group(ctx, milkBody);
    const p = await product(ctx);
    await http()
      .put(`${C}/products/${p.id}/modifier-groups`)
      .set(ctx.h)
      .send({ version: p.version, groupIds: [g.id, g.id] })
      .expect(400);
    const set = (
      await http()
        .put(`${C}/products/${p.id}/modifier-groups`)
        .set(ctx.h)
        .send({ version: p.version, groupIds: [g.id] })
        .expect(200)
    ).body as Body;
    await http()
      .put(`${C}/products/${p.id}/modifier-groups`)
      .set(ctx.h)
      .send({ version: p.version, groupIds: [] })
      .expect(409);
    const arch = await group(ctx, extrasBody);
    await http()
      .post(`${C}/modifier-groups/${arch.id}/archive`)
      .set(ctx.h)
      .send({})
      .expect(200); // sin uso: no pide confirmación
    await http()
      .put(`${C}/products/${p.id}/modifier-groups`)
      .set(ctx.h)
      .send({ version: set.version, groupIds: [g.id, arch.id] })
      .expect(409);
    await http()
      .post(`${C}/modifier-groups/${arch.id}/restore`)
      .set(ctx.h)
      .expect(200);
    const both = (
      await http()
        .put(`${C}/products/${p.id}/modifier-groups`)
        .set(ctx.h)
        .send({ version: set.version, groupIds: [arch.id, g.id] })
        .expect(200)
    ).body as Body;
    expect((both.modifierGroups as Body[]).map((x) => x.id)).toEqual([
      arch.id,
      g.id,
    ]);
  });

  it('aislamiento: nada cruza entre comercios', async () => {
    const mine = await store('iso-a');
    const theirs = await store('iso-b');
    const theirGroup = await group(theirs, milkBody);
    const theirProduct = await product(theirs);
    const on = (
      await enable(theirs, theirProduct.id, {
        version: theirProduct.version,
        axisName: 'T',
        variants: [{ name: 'U', price: '1' }],
      })
    ).body as Body;
    const myProduct = await product(mine);
    // Usar su grupo en mi producto.
    await http()
      .put(`${C}/products/${myProduct.id}/modifier-groups`)
      .set(mine.h)
      .send({ version: myProduct.version, groupIds: [theirGroup.id] })
      .expect(404);
    // Tocar su producto, variantes o grupo.
    await http()
      .post(`${C}/products/${theirProduct.id}/variants`)
      .set(mine.h)
      .send({ name: 'X', price: '1' })
      .expect(404);
    await http()
      .patch(`${C}/products/${theirProduct.id}/variants/${on.variants[0].id}`)
      .set(mine.h)
      .send({ version: 0, price: '0.01' })
      .expect(404);
    await http()
      .patch(`${C}/products/${myProduct.id}/variants/${on.variants[0].id}`)
      .set(mine.h)
      .send({ version: 0, price: '0.01' })
      .expect(404); // esa variante no es de mi producto
    await http()
      .get(`${C}/modifier-groups/${theirGroup.id}`)
      .set(mine.h)
      .expect(404);
    await http()
      .put(`${C}/modifier-groups/${theirGroup.id}`)
      .set(mine.h)
      .send({ ...milkBody, version: 0 })
      .expect(404);
    await http()
      .post(`${C}/modifier-groups/${theirGroup.id}/archive`)
      .set(mine.h)
      .send({ confirmImpact: true })
      .expect(404);
    await http()
      .post(`${C}/products/${theirProduct.id}/quote`)
      .set(mine.h)
      .send({})
      .expect(404);
    expect(
      (
        await prisma.commerceProductVariant.findUniqueOrThrow({
          where: { id: on.variants[0].id },
        })
      ).price.toFixed(2),
    ).toBe('1.00');
    expect(
      (await http().get(`${C}/modifier-groups`).set(mine.h).expect(200)).body,
    ).toEqual([]);
  });

  it('duplicar copia variantes (IDs nuevos, sin SKU) y grupos', async () => {
    const ctx = await store('dup');
    const g = await group(ctx, milkBody);
    const p = await product(ctx, { name: 'Medialuna' });
    const on = (
      await enable(ctx, p.id, {
        version: p.version,
        axisName: 'Presentación',
        variants: [
          { name: 'Individual', price: '40', sku: 'MED-1' },
          { name: 'Pack de 6', price: '210' },
        ],
      })
    ).body as Body;
    await http()
      .put(`${C}/products/${p.id}/modifier-groups`)
      .set(ctx.h)
      .send({ version: on.version, groupIds: [g.id] })
      .expect(200);
    const dup = (
      await http()
        .post(`${C}/products/${p.id}/duplicate`)
        .set(ctx.h)
        .expect(201)
    ).body as Body;
    const copy = await detail(ctx, dup.product.id);
    expect(copy).toMatchObject({
      hasVariants: true,
      variantAxis: { name: 'Presentación' },
      status: 'DRAFT',
    });
    expect(
      (copy.variants as Body[]).map((v) => [v.name, v.price, v.sku]),
    ).toEqual([
      ['Individual', '40.00', null],
      ['Pack de 6', '210.00', null],
    ]);
    expect((copy.variants as Body[]).map((v) => v.id)).not.toContain(
      on.variants[0].id,
    );
    expect((copy.modifierGroups as Body[]).map((x) => x.id)).toEqual([g.id]);
    expect(
      (await http().get(`${C}/modifier-groups/${g.id}`).set(ctx.h).expect(200))
        .body.usedByCount,
    ).toBe(2);
  });

  it('roles y Commerce desactivado', async () => {
    const ctx = await store('roles');
    const op = await createTestUser(prisma, `${s}-roles-op`);
    users.push(op.id);
    await createTestMembership(prisma, op.id, ctx.biz, MembershipRole.OPERATOR);
    await http()
      .get(`${C}/modifier-groups`)
      .set({ 'x-test-user-id': op.id, 'x-business-id': ctx.biz })
      .expect(403);
    const g = await group(ctx, milkBody);
    await http().post('/commerce/disable').set(ctx.h).expect(200);
    await http().get(`${C}/modifier-groups`).set(ctx.h).expect(409);
    await http().post('/commerce/enable').set(ctx.h).expect(200);
    expect(
      (
        (await http().get(`${C}/modifier-groups`).set(ctx.h).expect(200))
          .body as Body[]
      ).map((x) => x.id),
    ).toEqual([g.id]);
  });
});
