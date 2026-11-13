import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CommerceMediaOwnerType,
  CommerceMediaStatus,
  CommerceProductStatus,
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
import { CommerceModule } from '../commerce.module';
import { LocalObjectStorage } from '../storage/local-object-storage';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
  StorageError,
} from '../storage/object-storage';
import {
  CATALOG_LIMITS,
  catalogLimitsFromEnv,
  publicProductWhere,
} from './catalog-rules';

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

/** Disco local que puede fallar al copiar (duplicar con el proveedor caído). */
class FlakyStorage extends LocalObjectStorage {
  failCopiesAfter: number | null = null;
  copy(...a: Parameters<ObjectStorage['copy']>) {
    if (this.failCopiesAfter !== null) {
      if (this.failCopiesAfter <= 0) {
        return Promise.reject(
          new StorageError('Storage respondió 503', true, 503),
        );
      }
      this.failCopiesAfter--;
    }
    return super.copy(...a);
  }
}

describe('Flikker Commerce — catálogo (C2.2, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let dir: string;
  let storage: FlakyStorage;
  const s = makeTestSuffix();
  const users: string[] = [];
  const businesses: string[] = [];
  const http = () => request(app.getHttpServer());
  const as = (userId: string, businessId: string) => ({
    'x-test-user-id': userId,
    'x-business-id': businessId,
  });
  // Límites chicos para poder probarlos.
  const limits = {
    ...catalogLimitsFromEnv({}),
    maxProductsPerStore: 5,
    maxCategoriesPerStore: 3,
    maxPhotosPerProduct: 8,
  };
  let jpeg: Buffer;

  type Ctx = { biz: string; owner: string; storeId: string };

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
    await http().post('/commerce/enable').set(as(u.id, b.id)).expect(200);
    const row = await prisma.commerceStore.findUniqueOrThrow({
      where: { businessId: b.id },
    });
    return { biz: b.id, owner: u.id, storeId: row.id };
  }

  async function member(ctx: Ctx, role: MembershipRole, label: string) {
    const u = await createTestUser(prisma, `${s}-${label}`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, ctx.biz, role);
    return u.id;
  }

  const product = (ctx: Ctx, body: Record<string, unknown>, expected = 201) =>
    http()
      .post('/commerce/catalog/products')
      .set(as(ctx.owner, ctx.biz))
      .send(body)
      .expect(expected);

  async function photo(ctx: Ctx) {
    const res = await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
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
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    return res.body.mediaId as string;
  }

  const attach = (
    ctx: Ctx,
    mediaId: string,
    productId: unknown, // viene de `res.body`
    expected = 200,
  ) =>
    http()
      .post(`/commerce/media/${mediaId}/attach`)
      .set(as(ctx.owner, ctx.biz))
      .send({ ownerType: 'PRODUCT', ownerId: String(productId) })
      .expect(expected);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flk-catalog-'));
    storage = new FlakyStorage(
      dir,
      'secreto-test',
      'http://api.test',
      'commerce-private',
      'commerce-public',
    );
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommerceModule],
    })
      .overrideGuard(JwtGuard)
      .useClass(FakeJwtGuard)
      .overrideProvider(OBJECT_STORAGE)
      .useValue(storage)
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
    jpeg = await sharp({
      create: { width: 500, height: 400, channels: 3, background: '#9188F5' },
    })
      .jpeg()
      .toBuffer();
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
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

  // ── Categorías ──────────────────────────────────────────────────────

  it('categorías: crear, editar con versión, ordenar, ocultar, archivar y restaurar', async () => {
    const ctx = await store('cat');
    const h = as(ctx.owner, ctx.biz);
    const a = (
      await http()
        .post('/commerce/catalog/categories')
        .set(h)
        .send({ name: 'Hamburguesas' })
        .expect(201)
    ).body;
    const b = (
      await http()
        .post('/commerce/catalog/categories')
        .set(h)
        .send({ name: 'Bebidas', description: 'Frías' })
        .expect(201)
    ).body;
    expect(a).toMatchObject({
      slug: 'hamburguesas',
      visible: true,
      position: 0,
      version: 0,
    });
    expect(b).toMatchObject({ position: 1, description: 'Frías' });

    // Mismo nombre → slug distinto, nunca choca.
    const dup = (
      await http()
        .post('/commerce/catalog/categories')
        .set(h)
        .send({ name: 'Hamburguesas' })
        .expect(201)
    ).body;
    expect(dup.slug).toBe('hamburguesas-2');
    // Límite (3).
    await http()
      .post('/commerce/catalog/categories')
      .set(h)
      .send({ name: 'Postres' })
      .expect(409);

    const edited = (
      await http()
        .patch(`/commerce/catalog/categories/${a.id}`)
        .set(h)
        .send({ version: 0, name: 'Burgers', visible: false })
        .expect(200)
    ).body;
    expect(edited).toMatchObject({
      name: 'Burgers',
      visible: false,
      version: 1,
    });
    // Versión vieja → conflicto (otra pestaña la editó).
    await http()
      .patch(`/commerce/catalog/categories/${a.id}`)
      .set(h)
      .send({ version: 0, name: 'X' })
      .expect(409);

    await http()
      .post('/commerce/catalog/categories/reorder')
      .set(h)
      .send({ ids: [b.id, a.id] })
      .expect(400); // falta una
    const ordered = (
      await http()
        .post('/commerce/catalog/categories/reorder')
        .set(h)
        .send({ ids: [dup.id, b.id, a.id] })
        .expect(200)
    ).body as { id: string }[];
    expect(ordered.map((c) => c.id)).toEqual([dup.id, b.id, a.id]);

    await http()
      .post(`/commerce/catalog/categories/${dup.id}/archive`)
      .set(h)
      .expect(200);
    const live = (
      await http().get('/commerce/catalog/categories').set(h).expect(200)
    ).body as { id: string }[];
    expect(live.map((c) => c.id)).toEqual([b.id, a.id]);
    const all = (
      await http()
        .get('/commerce/catalog/categories?includeArchived=true')
        .set(h)
        .expect(200)
    ).body as { id: string; archived: boolean }[];
    expect(all.find((c) => c.id === dup.id)?.archived).toBe(true);
    // Archivada: no se edita ni se asigna a productos.
    await http()
      .patch(`/commerce/catalog/categories/${dup.id}`)
      .set(h)
      .send({ version: 1, name: 'Y' })
      .expect(409);
    await product(
      ctx,
      { name: 'Con archivada', price: '10', categoryId: dup.id },
      404,
    );

    const restored = (
      await http()
        .post(`/commerce/catalog/categories/${dup.id}/restore`)
        .set(h)
        .expect(200)
    ).body;
    expect(restored).toMatchObject({ archived: false, position: 3 }); // vuelve al final
  });

  // ── Productos ───────────────────────────────────────────────────────

  it('producto: alta rápida como borrador, precio exacto en texto y moneda de la tienda', async () => {
    const ctx = await store('p-create');
    const p = (
      await product(ctx, { name: '  Hamburguesa   clásica ', price: '350,50' })
    ).body;
    expect(p).toMatchObject({
      name: 'Hamburguesa clásica',
      slug: 'hamburguesa-clasica',
      price: '350.50',
      compareAtPrice: null,
      currency: 'UYU',
      status: 'DRAFT',
      availability: 'DRAFT',
      canDelete: true,
      version: 0,
    });
    const row = await prisma.commerceProduct.findUniqueOrThrow({
      where: { id: p.id },
    });
    expect(row.price.toFixed(2)).toBe('350.50');
    expect(row.createdById).toBe(ctx.owner);
    // Auditoría.
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: ctx.biz,
          action: 'COMMERCE_PRODUCT_CREATED',
          entityId: p.id,
        },
      }),
    ).toBe(1);
  });

  it.each([['-1'], ['1.999'], ['1e3'], ['abc'], ['10000000.01']])(
    'precio inválido %j → 400',
    async (price) => {
      const ctx = await store(`bad-${price.replace(/\W/g, '')}`);
      await product(ctx, { name: 'X', price }, 400);
    },
  );

  it('precios: número (no texto) rechazado, "antes" tiene que ser mayor, nunca se confía en el navegador', async () => {
    const ctx = await store('p-price');
    await product(ctx, { name: 'Float', price: 10.1 }, 400);
    await product(
      ctx,
      { name: 'Antes menor', price: '100', compareAtPrice: '90' },
      400,
    );
    const p = (
      await product(ctx, {
        name: 'Oferta',
        price: '100',
        compareAtPrice: '120.00',
      })
    ).body;
    expect(p.compareAtPrice).toBe('120.00');
    // Subir el precio por encima del "antes" queda bloqueado.
    await http()
      .patch(`/commerce/catalog/products/${p.id}`)
      .set(as(ctx.owner, ctx.biz))
      .send({ version: 0, price: '130' })
      .expect(400);
    // Campos que no existen (p. ej. businessId) se rechazan.
    await product(
      ctx,
      { name: 'Intruso', price: '1', businessId: 'otro' },
      400,
    );
    await product(ctx, { name: 'Intruso', price: '1', currency: 'USD' }, 400);
  });

  it('slugs únicos por tienda; editar el slug a uno tomado → 409; inválido → 400', async () => {
    const ctx = await store('slug');
    const other = await store('slug-other');
    const h = as(ctx.owner, ctx.biz);
    const a = (await product(ctx, { name: 'Café', price: '90' })).body;
    const b = (await product(ctx, { name: 'Café', price: '95' })).body;
    expect([a.slug, b.slug]).toEqual(['cafe', 'cafe-2']);
    // Otra tienda puede usar el mismo slug.
    expect(
      (await product(other, { name: 'Café', price: '90' })).body.slug,
    ).toBe('cafe');
    await http()
      .patch(`/commerce/catalog/products/${b.id}`)
      .set(h)
      .send({ version: 0, slug: 'cafe' })
      .expect(409);
    await http()
      .patch(`/commerce/catalog/products/${b.id}`)
      .set(h)
      .send({ version: 0, slug: 'Café Doble!' })
      .expect(400);
    const ok = (
      await http()
        .patch(`/commerce/catalog/products/${b.id}`)
        .set(h)
        .send({ version: 0, slug: 'cafe-doble' })
        .expect(200)
    ).body;
    expect(ok.slug).toBe('cafe-doble');
  });

  it('estados y disponibilidad: activar, pausar, agotado hoy y stock opcional', async () => {
    const ctx = await store('status');
    const h = as(ctx.owner, ctx.biz);
    const p = (await product(ctx, { name: 'Muzza', price: '400' })).body;
    const act = (
      await http()
        .post(`/commerce/catalog/products/${p.id}/status`)
        .set(h)
        .send({ status: 'ACTIVE' })
        .expect(200)
    ).body;
    expect(act).toMatchObject({
      status: 'ACTIVE',
      availability: 'AVAILABLE',
      canDelete: false,
    });
    await http()
      .post(`/commerce/catalog/products/${p.id}/status`)
      .set(h)
      .send({ status: 'ARCHIVED' })
      .expect(400);

    const so = (
      await http()
        .post(`/commerce/catalog/products/${p.id}/sold-out`)
        .set(h)
        .send({ soldOut: true })
        .expect(200)
    ).body;
    expect(so).toMatchObject({ availability: 'SOLD_OUT', soldOutToday: true });
    expect(new Date(so.soldOutUntil as string).getTime()).toBeGreaterThan(
      Date.now(),
    );
    const back = (
      await http()
        .post(`/commerce/catalog/products/${p.id}/sold-out`)
        .set(h)
        .send({ soldOut: false })
        .expect(200)
    ).body;
    expect(back.availability).toBe('AVAILABLE');

    // Stock: controlar con 0 = agotado; sin control, se ignora.
    let v = back.version as number;
    await http()
      .patch(`/commerce/catalog/products/${p.id}`)
      .set(h)
      .send({ version: v, trackStock: true })
      .expect(400); // falta cantidad
    await http()
      .patch(`/commerce/catalog/products/${p.id}`)
      .set(h)
      .send({ version: v, trackStock: true, stockQuantity: -1 })
      .expect(400);
    const zero = (
      await http()
        .patch(`/commerce/catalog/products/${p.id}`)
        .set(h)
        .send({ version: v, trackStock: true, stockQuantity: 0 })
        .expect(200)
    ).body;
    expect(zero).toMatchObject({
      trackStock: true,
      stockQuantity: 0,
      availability: 'SOLD_OUT',
    });
    v = zero.version;
    const off = (
      await http()
        .patch(`/commerce/catalog/products/${p.id}`)
        .set(h)
        .send({ version: v, trackStock: false })
        .expect(200)
    ).body;
    expect(off).toMatchObject({
      trackStock: false,
      stockQuantity: null,
      availability: 'AVAILABLE',
    });

    const paused = (
      await http()
        .post(`/commerce/catalog/products/${p.id}/status`)
        .set(h)
        .send({ status: 'INACTIVE' })
        .expect(200)
    ).body;
    expect(paused.availability).toBe('INACTIVE');

    // Filtros del listado.
    const q = async (status: string) =>
      (
        (
          await http()
            .get(`/commerce/catalog/products?status=${status}`)
            .set(h)
            .expect(200)
        ).body.items as { id: string }[]
      ).map((i) => i.id);
    expect(await q('INACTIVE')).toEqual([p.id]);
    expect(await q('ACTIVE')).toEqual([]);
  });

  it('listado: buscar, filtrar por categoría, ordenar y paginar', async () => {
    const ctx = await store('list');
    const h = as(ctx.owner, ctx.biz);
    const cat = (
      await http()
        .post('/commerce/catalog/categories')
        .set(h)
        .send({ name: 'Pizzas' })
        .expect(201)
    ).body;
    await product(ctx, {
      name: 'Pizza muzzarella',
      price: '400',
      categoryId: cat.id,
    });
    await product(ctx, {
      name: 'Pizza napolitana',
      price: '450.5',
      categoryId: cat.id,
    });
    await product(ctx, { name: 'Agua', price: '80' });
    const list = (qs: string) =>
      http().get(`/commerce/catalog/products?${qs}`).set(h).expect(200);

    expect((await list('q=PIZZA')).body.total).toBe(2);
    expect((await list(`categoryId=${cat.id}`)).body.total).toBe(2);
    expect(
      ((await list('categoryId=none')).body.items as { name: string }[]).map(
        (i) => i.name,
      ),
    ).toEqual(['Agua']);
    expect(
      (
        (await list('sort=price&dir=desc')).body.items as { price: string }[]
      ).map((i) => i.price),
    ).toEqual(['450.50', '400.00', '80.00']);
    expect(
      ((await list('sort=name')).body.items as { name: string }[])[0].name,
    ).toBe('Agua');
    const page = (await list('pageSize=2&page=2')).body;
    expect(page).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      category: null,
      thumbnailUrl: null,
      photoCount: 0,
    });
    await http()
      .get('/commerce/catalog/products?status=WHATEVER')
      .set(h)
      .expect(400);
    await http()
      .get('/commerce/catalog/products?categoryId=no-uuid')
      .set(h)
      .expect(400);
  });

  it('archivar conserva historia; restaurar NO publica por sorpresa', async () => {
    const ctx = await store('archive');
    const h = as(ctx.owner, ctx.biz);
    const p = (
      await product(ctx, { name: 'Milanesa', price: '500', status: 'ACTIVE' })
    ).body;
    const arch = (
      await http()
        .post(`/commerce/catalog/products/${p.id}/archive`)
        .set(h)
        .expect(200)
    ).body;
    expect(arch).toMatchObject({
      status: 'ARCHIVED',
      archived: true,
      price: '500.00',
    });
    // No aparece en el listado normal; sí en "Archivados". No se edita.
    expect(
      (await http().get('/commerce/catalog/products').set(h).expect(200)).body
        .total,
    ).toBe(0);
    expect(
      (
        await http()
          .get('/commerce/catalog/products?status=ARCHIVED')
          .set(h)
          .expect(200)
      ).body.total,
    ).toBe(1);
    await http()
      .patch(`/commerce/catalog/products/${p.id}`)
      .set(h)
      .send({ version: arch.version, name: 'X' })
      .expect(409);
    // Nunca se borra algo que estuvo a la venta.
    await http()
      .delete(`/commerce/catalog/products/${p.id}`)
      .set(h)
      .expect(409);

    const rest = (
      await http()
        .post(`/commerce/catalog/products/${p.id}/restore`)
        .set(h)
        .expect(200)
    ).body;
    expect(rest).toMatchObject({ status: 'INACTIVE', archived: false });
    // Un borrador archivado vuelve como borrador.
    const d = (await product(ctx, { name: 'Borrador', price: '1' })).body;
    await http()
      .post(`/commerce/catalog/products/${d.id}/archive`)
      .set(h)
      .expect(200);
    expect(
      (
        await http()
          .post(`/commerce/catalog/products/${d.id}/restore`)
          .set(h)
          .expect(200)
      ).body.status,
    ).toBe('DRAFT');
  });

  it('borrado seguro: solo borradores que nunca se vendieron; sus fotos se archivan', async () => {
    const ctx = await store('delete');
    const h = as(ctx.owner, ctx.biz);
    const d = (await product(ctx, { name: 'Prueba', price: '1' })).body;
    const m = await photo(ctx);
    await attach(ctx, m, d.id);
    await http()
      .delete(`/commerce/catalog/products/${d.id}`)
      .set(h)
      .expect(200);
    expect(
      await prisma.commerceProduct.findUnique({ where: { id: d.id } }),
    ).toBeNull();
    const media = await prisma.commerceMedia.findUniqueOrThrow({
      where: { id: m },
    });
    expect(media.archivedAt).not.toBeNull();

    // Activado una vez y vuelto a borrador: ya no se puede borrar.
    const once = (await product(ctx, { name: 'Vendido', price: '1' })).body;
    await http()
      .post(`/commerce/catalog/products/${once.id}/status`)
      .set(h)
      .send({ status: 'ACTIVE' })
      .expect(200);
    const back = (
      await http()
        .post(`/commerce/catalog/products/${once.id}/status`)
        .set(h)
        .send({ status: 'DRAFT' })
        .expect(200)
    ).body;
    expect(back.canDelete).toBe(false);
    await http()
      .delete(`/commerce/catalog/products/${once.id}`)
      .set(h)
      .expect(409);
  });

  it('fotos: hasta 8 por producto, principal y orden; solo fotos del mismo negocio', async () => {
    const ctx = await store('photos');
    const other = await store('photos-other');
    const h = as(ctx.owner, ctx.biz);
    const p = (await product(ctx, { name: 'Torta', price: '900' })).body;
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const m = await photo(ctx);
      await attach(ctx, m, p.id);
      ids.push(m);
    }
    const ninth = await photo(ctx);
    await attach(ctx, ninth, p.id, 409);

    // Foto principal = la elegida pasa al frente.
    await http()
      .post(`/commerce/catalog/products/${p.id}/primary-photo`)
      .set(h)
      .send({ mediaId: ids[5] })
      .expect(200);
    const detail = (
      await http().get(`/commerce/catalog/products/${p.id}`).set(h).expect(200)
    ).body;
    expect((detail.photos as { id: string }[]).map((x) => x.id)).toEqual([
      ids[5],
      ...ids.filter((x) => x !== ids[5]),
    ]);
    expect(detail.maxPhotos).toBe(8);
    const list = (
      await http().get('/commerce/catalog/products').set(h).expect(200)
    ).body;
    expect(list.items[0]).toMatchObject({ photoCount: 8 });
    // La miniatura es la de la foto principal (la ruta va dentro del token firmado).
    const token = (list.items[0].thumbnailUrl as string)
      .split('/signed/')[1]
      .split('.')[0];
    expect(Buffer.from(token, 'base64url').toString()).toContain(
      `/${ids[5]}/thumb.webp`,
    );

    // Una foto de otro negocio no se puede asociar ni marcar como principal.
    const foreign = await photo(other);
    await attach(ctx, foreign, p.id, 404);
    await http()
      .post(`/commerce/catalog/products/${p.id}/primary-photo`)
      .set(h)
      .send({ mediaId: foreign })
      .expect(404);
    // Ni una foto mía a un producto de otro negocio.
    const otherProduct = (await product(other, { name: 'Ajeno', price: '1' }))
      .body;
    await attach(ctx, ninth, otherProduct.id, 404);
    // Producto archivado: no acepta fotos nuevas.
    await http()
      .post(`/commerce/catalog/products/${p.id}/archive`)
      .set(h)
      .expect(200);
    await attach(ctx, ninth, p.id, 404);
  });

  it('duplicar: borrador con slug nuevo y fotos copiadas (archivos nuevos)', async () => {
    const ctx = await store('dup');
    const h = as(ctx.owner, ctx.biz);
    const cat = (
      await http()
        .post('/commerce/catalog/categories')
        .set(h)
        .send({ name: 'Tortas' })
        .expect(201)
    ).body;
    const p = (
      await product(ctx, {
        name: 'Lemon pie',
        price: '700',
        compareAtPrice: '800',
        categoryId: cat.id,
        status: 'ACTIVE',
        trackStock: true,
        stockQuantity: 4,
      })
    ).body;
    const m1 = await photo(ctx);
    const m2 = await photo(ctx);
    await attach(ctx, m1, p.id);
    await attach(ctx, m2, p.id);

    const res = (
      await http()
        .post(`/commerce/catalog/products/${p.id}/duplicate`)
        .set(h)
        .expect(201)
    ).body;
    expect(res).toMatchObject({ photosCopied: 2, photosFailed: false });
    expect(res.product).toMatchObject({
      name: 'Lemon pie (copia)',
      slug: 'lemon-pie-copia',
      status: 'DRAFT',
      price: '700.00',
      compareAtPrice: '800.00',
      trackStock: true,
      stockQuantity: 4,
      canDelete: true,
      category: { id: cat.id },
    });
    const copies = await prisma.commerceMedia.findMany({
      where: {
        ownerType: CommerceMediaOwnerType.PRODUCT,
        ownerId: res.product.id,
      },
      orderBy: { position: 'asc' },
    });
    expect(copies).toHaveLength(2);
    expect(
      copies.every(
        (c) =>
          c.status === CommerceMediaStatus.READY && c.businessId === ctx.biz,
      ),
    ).toBe(true);
    expect(copies.map((c) => c.id)).not.toContain(m1);
    // Borrar la copia no toca las fotos del original.
    await http()
      .delete(`/commerce/catalog/products/${res.product.id}`)
      .set(h)
      .expect(200);
    const original = (
      await http().get(`/commerce/catalog/products/${p.id}`).set(h).expect(200)
    ).body;
    expect(original.photos).toHaveLength(2);
    const urlRes = await http().get(
      new URL(original.photos[0].urls.thumb as string).pathname +
        new URL(original.photos[0].urls.thumb as string).search,
    );
    expect(urlRes.status).toBe(200);
  });

  it('duplicar con el almacenamiento caído: el producto se crea y se informa cuántas fotos faltan', async () => {
    const ctx = await store('dup-fail');
    const h = as(ctx.owner, ctx.biz);
    const p = (await product(ctx, { name: 'Flan', price: '200' })).body;
    await attach(ctx, await photo(ctx), p.id);
    await attach(ctx, await photo(ctx), p.id);
    storage.failCopiesAfter = 4; // la primera foto (4 tamaños) se copia; la segunda falla
    try {
      const res = (
        await http()
          .post(`/commerce/catalog/products/${p.id}/duplicate`)
          .set(h)
          .expect(201)
      ).body;
      expect(res).toMatchObject({ photosCopied: 1, photosFailed: true });
      expect(
        await prisma.commerceMedia.count({
          where: { ownerId: res.product.id },
        }),
      ).toBe(1);
    } finally {
      storage.failCopiesAfter = null;
    }
  });

  it('límite de productos por tienda (configurable)', async () => {
    const ctx = await store('limit');
    for (let i = 0; i < 5; i++)
      await product(ctx, { name: `P${i}`, price: '1' });
    await product(ctx, { name: 'Sexto', price: '1' }, 409);
    // Los archivados no cuentan; restaurar con el cupo lleno, sí se frena.
    const first = (
      await http()
        .get('/commerce/catalog/products?sort=name')
        .set(as(ctx.owner, ctx.biz))
        .expect(200)
    ).body.items[0];
    await http()
      .post(`/commerce/catalog/products/${first.id}/archive`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    await product(ctx, { name: 'Sexto', price: '1' });
    await http()
      .post(`/commerce/catalog/products/${first.id}/restore`)
      .set(as(ctx.owner, ctx.biz))
      .expect(409);
  });

  it('aislamiento: un id de otro negocio da 404 en todo', async () => {
    const mine = await store('iso-a');
    const theirs = await store('iso-b');
    const p = (await product(theirs, { name: 'Ajeno', price: '10' })).body;
    const c = (
      await http()
        .post('/commerce/catalog/categories')
        .set(as(theirs.owner, theirs.biz))
        .send({ name: 'Ajena' })
        .expect(201)
    ).body;
    const h = as(mine.owner, mine.biz);
    await http().get(`/commerce/catalog/products/${p.id}`).set(h).expect(404);
    await http()
      .patch(`/commerce/catalog/products/${p.id}`)
      .set(h)
      .send({ version: 0, price: '1' })
      .expect(404);
    await http()
      .post(`/commerce/catalog/products/${p.id}/archive`)
      .set(h)
      .expect(404);
    await http()
      .post(`/commerce/catalog/products/${p.id}/duplicate`)
      .set(h)
      .expect(404);
    await http()
      .delete(`/commerce/catalog/products/${p.id}`)
      .set(h)
      .expect(404);
    await http()
      .patch(`/commerce/catalog/categories/${c.id}`)
      .set(h)
      .send({ version: 0, name: 'x' })
      .expect(404);
    // Ni asignar la categoría ajena a un producto propio.
    await product(mine, { name: 'Mío', price: '1', categoryId: c.id }, 404);
    // Ni meter ids ajenos en un reorden.
    await http()
      .post('/commerce/catalog/products/reorder')
      .set(h)
      .send({ ids: [p.id] })
      .expect(400);
    // El dueño de A con el header de B: no es miembro.
    await http()
      .get('/commerce/catalog/products')
      .set(as(mine.owner, theirs.biz))
      .expect(403);
    expect(
      (
        await prisma.commerceProduct.findUniqueOrThrow({ where: { id: p.id } })
      ).price.toFixed(2),
    ).toBe('10.00');
  });

  it('roles: ADMIN gestiona; OPERATOR y VIEWER no', async () => {
    const ctx = await store('roles');
    const admin = await member(ctx, MembershipRole.ADMIN, 'roles-admin');
    const operator = await member(ctx, MembershipRole.OPERATOR, 'roles-op');
    const viewer = await member(ctx, MembershipRole.VIEWER, 'roles-viewer');
    await http()
      .post('/commerce/catalog/products')
      .set(as(admin, ctx.biz))
      .send({ name: 'Del admin', price: '5' })
      .expect(201);
    for (const u of [operator, viewer]) {
      await http()
        .get('/commerce/catalog/products')
        .set(as(u, ctx.biz))
        .expect(403);
      await http()
        .post('/commerce/catalog/products')
        .set(as(u, ctx.biz))
        .send({ name: 'No', price: '5' })
        .expect(403);
    }
  });

  it('Commerce desactivado: el catálogo se bloquea pero no se pierde; al reactivar sigue igual', async () => {
    const ctx = await store('toggle');
    const h = as(ctx.owner, ctx.biz);
    const p = (
      await product(ctx, { name: 'Empanada', price: '90', status: 'ACTIVE' })
    ).body;
    await http().post('/commerce/disable').set(h).expect(200);
    await http().get('/commerce/catalog/products').set(h).expect(409);
    await product(ctx, { name: 'Nueva', price: '1' }, 409);
    expect(
      await prisma.commerceProduct.count({ where: { businessId: ctx.biz } }),
    ).toBe(1);
    await http().post('/commerce/enable').set(h).expect(200);
    const list = (
      await http().get('/commerce/catalog/products').set(h).expect(200)
    ).body;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: p.id,
      price: '90.00',
      status: 'ACTIVE',
    });
  });

  it('moneda: no se puede cambiar la de la tienda si ya hay precios cargados', async () => {
    const ctx = await store('currency');
    const h = as(ctx.owner, ctx.biz);
    await http()
      .patch('/commerce/identity')
      .set(h)
      .send({ currency: 'USD' })
      .expect(200);
    await product(ctx, { name: 'En dólares', price: '10' });
    expect(
      (
        await prisma.commerceProduct.findFirstOrThrow({
          where: { businessId: ctx.biz },
        })
      ).currency,
    ).toBe('USD');
    await http()
      .patch('/commerce/identity')
      .set(h)
      .send({ currency: 'UYU' })
      .expect(409);
    await http()
      .patch('/commerce/identity')
      .set(h)
      .send({ currency: 'USD' })
      .expect(200);
  });

  it('filtro público (C2.4): solo activos, no archivados, sin categoría oculta o archivada', async () => {
    const ctx = await store('public');
    const h = as(ctx.owner, ctx.biz);
    const visible = (
      await http()
        .post('/commerce/catalog/categories')
        .set(h)
        .send({ name: 'Visible' })
        .expect(201)
    ).body;
    const hidden = (
      await http()
        .post('/commerce/catalog/categories')
        .set(h)
        .send({ name: 'Oculta', visible: false })
        .expect(201)
    ).body;
    const archived = (
      await http()
        .post('/commerce/catalog/categories')
        .set(h)
        .send({ name: 'Vieja' })
        .expect(201)
    ).body;
    const mk = async (name: string, extra: Record<string, unknown>) =>
      (await product(ctx, { name, price: '1', ...extra })).body.id as string;
    // Primero el archivado (no ocupa cupo; el límite de prueba es 5).
    const gone = await mk('Archivado', { status: 'ACTIVE' });
    await http()
      .post(`/commerce/catalog/products/${gone}/archive`)
      .set(h)
      .expect(200);
    const ok1 = await mk('Activo sin cat', { status: 'ACTIVE' });
    const ok2 = await mk('Activo visible', {
      status: 'ACTIVE',
      categoryId: visible.id,
    });
    await mk('Activo oculta', { status: 'ACTIVE', categoryId: hidden.id });
    await mk('Activo vieja', { status: 'ACTIVE', categoryId: archived.id });
    await mk('Borrador', {});
    await http()
      .post(`/commerce/catalog/categories/${archived.id}/archive`)
      .set(h)
      .expect(200);

    const pub = await prisma.commerceProduct.findMany({
      where: publicProductWhere(ctx.storeId),
      select: { id: true },
    });
    expect(pub.map((p) => p.id).sort()).toEqual([ok1, ok2].sort());
    expect(pub.every((p) => p.id !== gone)).toBe(true);
    // Statuses persistidos son los del enum (sin "SOLD_OUT": eso es disponibilidad).
    expect(Object.keys(CommerceProductStatus)).toEqual([
      'DRAFT',
      'ACTIVE',
      'INACTIVE',
      'ARCHIVED',
    ]);
  });
});
