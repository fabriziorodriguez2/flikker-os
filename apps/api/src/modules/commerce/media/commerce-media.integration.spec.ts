import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CommerceMediaOwnerType,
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
import { CommerceModule } from '../commerce.module';
import { LocalObjectStorage } from '../storage/local-object-storage';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
  StorageError,
} from '../storage/object-storage';
import { MEDIA_LIMITS, mediaLimitsFromEnv } from './media-limits';
import {
  DEFAULT_MEDIA_OWNER_RESOLVERS,
  MEDIA_OWNER_RESOLVERS,
  MediaOwnerNotFoundError,
  type MediaOwnerResolver,
} from './media-owners';
import { CommerceMediaService } from './commerce-media.service';

class FakeJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const userId = req.headers['x-test-user-id'];
    if (!userId) return false;
    req.user = {
      id: userId,
      email: 'm@test.local',
      firstName: 'M',
      lastName: 'T',
      isActive: true,
      isPlatformAdmin: false,
    };
    return true;
  }
}

/** Disco local con fallas a pedido, para probar reintentos e idempotencia. */
class FlakyStorage extends LocalObjectStorage {
  failPuts = 0;
  /** Deja pasar esta cantidad de copias y después falla (publicación a medias). */
  copiesBeforeFailure = Infinity;
  failRemoves = 0;
  copy(...a: Parameters<ObjectStorage['copy']>) {
    if (this.copiesBeforeFailure <= 0) {
      return Promise.reject(
        new StorageError('Storage respondió 503', true, 503),
      );
    }
    this.copiesBeforeFailure--;
    return super.copy(...a);
  }
  remove(...a: Parameters<ObjectStorage['remove']>) {
    if (this.failRemoves > 0) {
      this.failRemoves--;
      return Promise.reject(
        new StorageError('Storage respondió 503', true, 503),
      );
    }
    return super.remove(...a);
  }
  /** Como Supabase: la URL firmada sigue sirviendo 2 h en el proveedor. */
  readonly signedUploadValiditySeconds: number | null = 2 * 60 * 60;
  put(...a: Parameters<ObjectStorage['put']>) {
    if (this.failPuts > 0) {
      this.failPuts--;
      return Promise.reject(
        new StorageError('Storage respondió 503', true, 503),
      );
    }
    return super.put(...a);
  }
}

/** "Productos" de prueba (los reales llegan en C2.2). */
const products = new Map<string, string>(); // productId → businessId
const publishable = new Set<string>();
const productResolver: MediaOwnerResolver = {
  type: CommerceMediaOwnerType.PRODUCT,
  maxItems: 3,
  assertOwner: (_p, businessId, ownerId) =>
    products.get(ownerId) === businessId
      ? Promise.resolve()
      : Promise.reject(new MediaOwnerNotFoundError()),
  canPublish: (_p, businessId, ownerId) =>
    Promise.resolve(
      products.get(ownerId) === businessId && publishable.has(ownerId),
    ),
};

describe('Flikker Commerce — fotos (C2.1, integration)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let media: CommerceMediaService;
  let dir: string;
  let flaky: FlakyStorage;
  const s = makeTestSuffix();
  const users: string[] = [];
  const businesses: string[] = [];
  const http = () => request(app.getHttpServer());
  const as = (userId: string, businessId: string) => ({
    'x-test-user-id': userId,
    'x-business-id': businessId,
  });
  const limits = {
    ...mediaLimitsFromEnv({}),
    maxUploadBytes: 2 * 1024 * 1024,
    maxPendingUploadsPerBusiness: 4,
    maxMediaPerBusiness: 8,
  };

  let jpeg: Buffer;
  let png: Buffer;

  async function store(label: string) {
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

  /** Flujo del navegador: pedir permiso, subir a la URL firmada, completar. */
  async function upload(
    ctx: { biz: string; owner: string },
    bytes: Buffer,
    contentType = 'image/jpeg',
    declared = bytes.length,
  ) {
    const res = await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
      .send({ contentType, sizeBytes: declared })
      .expect(201);
    const url = new URL(res.body.upload.url as string);
    await http()
      .put(url.pathname)
      .set('Content-Type', contentType)
      .send(bytes)
      .expect(200);
    const done = await http()
      .post(`/commerce/media/${res.body.mediaId}/complete`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    return done.body as {
      id: string;
      status: string;
      rejectionCode: string | null;
      urls: Record<string, string> | null;
    };
  }

  const files = (sub: string) => {
    const root = join(dir, sub);
    if (!existsSync(root)) return [] as string[];
    const out: string[] = [];
    const walk = (d: string) =>
      readdirSync(d, { withFileTypes: true }).forEach((e) =>
        e.isDirectory() ? walk(join(d, e.name)) : out.push(join(d, e.name)),
      );
    walk(root);
    return out;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flk-media-'));
    flaky = new FlakyStorage(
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
      .useValue(flaky)
      .overrideProvider(MEDIA_LIMITS)
      .useValue(limits)
      .overrideProvider(MEDIA_OWNER_RESOLVERS)
      .useValue([...DEFAULT_MEDIA_OWNER_RESOLVERS, productResolver])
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
    media = moduleRef.get(CommerceMediaService);
    jpeg = await sharp({
      create: { width: 900, height: 600, channels: 3, background: '#9188F5' },
    })
      .jpeg()
      .withExif({
        IFD0: { Make: 'TestCam' },
        IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '34/1 54/1 0/1' },
      })
      .toBuffer();
    png = await sharp({
      create: { width: 400, height: 400, channels: 3, background: '#000441' },
    })
      .png()
      .toBuffer();
  });

  afterAll(async () => {
    const where = { businessId: { in: businesses } };
    await prisma.commerceMedia.deleteMany({ where });
    await prisma.commerceStore.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.membership.deleteMany({ where });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('disco local: el panel (otro origen) puede subir directo, como con Supabase', async () => {
    const ctx = await store('cors');
    const res = await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
      .send({ contentType: 'image/jpeg', sizeBytes: jpeg.length })
      .expect(201);
    const path = new URL(res.body.upload.url as string).pathname;
    const pre = await http()
      .options(path)
      .set('Origin', 'http://localhost:3100')
      .set('Access-Control-Request-Method', 'PUT')
      .expect(204);
    expect(pre.headers['access-control-allow-origin']).toBe('*');
    expect(pre.headers['access-control-allow-methods']).toContain('PUT');
    const put = await http()
      .put(path)
      .set('Origin', 'http://localhost:3100')
      .set('Content-Type', 'image/jpeg')
      .send(jpeg)
      .expect(200);
    expect(put.headers['access-control-allow-origin']).toBe('*');
    // Un token inválido sigue sin servir.
    await http()
      .put(`${path}x`)
      .set('Content-Type', 'image/jpeg')
      .send(jpeg)
      .expect(404);
  });

  it('subida válida: entra a cuarentena privada, se procesa y queda lista, sin GPS', async () => {
    const ctx = await store('ok');
    const view = await upload(ctx, jpeg);
    expect(view).toMatchObject({ status: 'READY', ownerType: null });
    expect(Object.keys(view.urls!)).toEqual(['thumb', 'sm', 'md', 'lg']);
    // Rutas aisladas por negocio y tienda; el original en cuarentena se borró.
    const stored = files(
      `commerce-private/media/${ctx.biz}/${ctx.storeId}/${view.id}`,
    );
    expect(stored.map((f) => f.split(/[\\/]/).pop()).sort()).toEqual([
      'lg.webp',
      'md.webp',
      'sm.webp',
      'thumb.webp',
    ]);
    expect(files(`commerce-private/quarantine/${ctx.biz}/${view.id}`)).toEqual(
      [],
    );
    for (const f of stored)
      expect((await sharp(f).metadata()).exif).toBeUndefined();
    // Nada en el bucket público.
    expect(files('commerce-public')).toEqual([]);
    // URL firmada de lectura: funciona; sin firma, no hay forma de leer el privado.
    const signed = new URL(view.urls!.thumb);
    await http()
      .get(signed.pathname)
      .expect(200)
      .expect('Content-Type', 'image/webp');
    await http()
      .get(
        `/commerce/storage/local/public/media/${ctx.biz}/${ctx.storeId}/${view.id}/thumb.webp`,
      )
      .expect(404);
    // Completar de nuevo: idempotente.
    const again = await http()
      .post(`/commerce/media/${view.id}/complete`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect(again.body.status).toBe('READY');
  });

  describe('archivos inválidos', () => {
    let ctx: Awaited<ReturnType<typeof store>>;
    beforeAll(async () => {
      ctx = await store('invalid');
    });

    it('tipo no admitido o declarado demasiado grande: ni siquiera se da permiso', async () => {
      await http()
        .post('/commerce/media/uploads')
        .set(as(ctx.owner, ctx.biz))
        .send({ contentType: 'image/svg+xml', sizeBytes: 100 })
        .expect(400);
      await http()
        .post('/commerce/media/uploads')
        .set(as(ctx.owner, ctx.biz))
        .send({ contentType: 'image/gif', sizeBytes: 100 })
        .expect(400);
      await http()
        .post('/commerce/media/uploads')
        .set(as(ctx.owner, ctx.biz))
        .send({ contentType: 'image/jpeg', sizeBytes: 5 * 1024 * 1024 })
        .expect(413);
    });

    it('archivo real más grande que lo autorizado: la subida firmada lo corta y no guarda nada', async () => {
      const res = await http()
        .post('/commerce/media/uploads')
        .set(as(ctx.owner, ctx.biz))
        .send({ contentType: 'image/jpeg', sizeBytes: 1000 })
        .expect(201);
      // El servidor corta antes de leer todo: el cliente ve 413 o la conexión cerrada.
      const outcome = await http()
        .put(new URL(res.body.upload.url as string).pathname)
        .set('Content-Type', 'image/jpeg')
        .send(Buffer.alloc(3 * 1024 * 1024, 1))
        .then((r) => r.status)
        .catch((e: NodeJS.ErrnoException) => e.code);
      expect([413, 'ECONNRESET', 'EPIPE']).toContain(outcome);
      expect(
        files(`commerce-private/quarantine/${ctx.biz}/${res.body.mediaId}`),
      ).toEqual([]);
    });

    it('Content-Type distinto al autorizado: rechazado', async () => {
      const res = await http()
        .post('/commerce/media/uploads')
        .set(as(ctx.owner, ctx.biz))
        .send({ contentType: 'image/jpeg', sizeBytes: jpeg.length })
        .expect(201);
      await http()
        .put(new URL(res.body.upload.url as string).pathname)
        .set('Content-Type', 'image/png')
        .send(jpeg)
        .expect(415);
    });

    it('extensión falsificada (PNG declarado como JPG) → rechazada y borrada', async () => {
      const view = await upload(ctx, png, 'image/jpeg');
      expect(view).toMatchObject({
        status: 'REJECTED',
        rejectionCode: 'TYPE_MISMATCH',
        urls: null,
      });
      expect(
        files(`commerce-private/quarantine/${ctx.biz}/${view.id}`),
      ).toEqual([]);
    });

    it('imagen corrupta → rechazada', async () => {
      const broken = Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        Buffer.alloc(5000, 3),
      ]);
      expect(await upload(ctx, broken)).toMatchObject({
        status: 'REJECTED',
        rejectionCode: 'CORRUPT',
      });
    });

    it('no es imagen → rechazada', async () => {
      expect(
        await upload(ctx, Buffer.from('hola, no soy una imagen'), 'image/png'),
      ).toMatchObject({ status: 'REJECTED', rejectionCode: 'NOT_AN_IMAGE' });
    });

    it('subida vencida → rechazada al completar', async () => {
      const res = await http()
        .post('/commerce/media/uploads')
        .set(as(ctx.owner, ctx.biz))
        .send({ contentType: 'image/jpeg', sizeBytes: jpeg.length })
        .expect(201);
      await http()
        .put(new URL(res.body.upload.url as string).pathname)
        .set('Content-Type', 'image/jpeg')
        .send(jpeg)
        .expect(200);
      await prisma.commerceMedia.update({
        where: { id: res.body.mediaId },
        data: { uploadExpiresAt: new Date(Date.now() - 1000) },
      });
      const done = await http()
        .post(`/commerce/media/${res.body.mediaId}/complete`)
        .set(as(ctx.owner, ctx.biz))
        .expect(200);
      expect(done.body).toMatchObject({
        status: 'REJECTED',
        rejectionCode: 'EXPIRED',
      });
    });

    it('completar sin haber subido nada: avisa y se puede reintentar', async () => {
      const res = await http()
        .post('/commerce/media/uploads')
        .set(as(ctx.owner, ctx.biz))
        .send({ contentType: 'image/jpeg', sizeBytes: jpeg.length })
        .expect(201);
      await http()
        .post(`/commerce/media/${res.body.mediaId}/complete`)
        .set(as(ctx.owner, ctx.biz))
        .expect(409);
      await http()
        .put(new URL(res.body.upload.url as string).pathname)
        .set('Content-Type', 'image/jpeg')
        .send(jpeg)
        .expect(200);
      const done = await http()
        .post(`/commerce/media/${res.body.mediaId}/complete`)
        .set(as(ctx.owner, ctx.biz))
        .expect(200);
      expect(done.body.status).toBe('READY');
    });
  });

  it('errores del proveedor: reintentable sin duplicar; después de varios, rechazada', async () => {
    const ctx = await store('flaky');
    const res = await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
      .send({ contentType: 'image/jpeg', sizeBytes: jpeg.length })
      .expect(201);
    await http()
      .put(new URL(res.body.upload.url as string).pathname)
      .set('Content-Type', 'image/jpeg')
      .send(jpeg)
      .expect(200);
    flaky.failPuts = 1;
    await http()
      .post(`/commerce/media/${res.body.mediaId}/complete`)
      .set(as(ctx.owner, ctx.biz))
      .expect(503);
    const retry = await http()
      .post(`/commerce/media/${res.body.mediaId}/complete`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect(retry.body.status).toBe('READY');
    expect(
      files(
        `commerce-private/media/${ctx.biz}/${ctx.storeId}/${res.body.mediaId}`,
      ),
    ).toHaveLength(4);

    const res2 = await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
      .send({ contentType: 'image/jpeg', sizeBytes: jpeg.length })
      .expect(201);
    await http()
      .put(new URL(res2.body.upload.url as string).pathname)
      .set('Content-Type', 'image/jpeg')
      .send(jpeg)
      .expect(200);
    flaky.failPuts = 100;
    await http()
      .post(`/commerce/media/${res2.body.mediaId}/complete`)
      .set(as(ctx.owner, ctx.biz))
      .expect(503);
    await http()
      .post(`/commerce/media/${res2.body.mediaId}/complete`)
      .set(as(ctx.owner, ctx.biz))
      .expect(503);
    const last = await http()
      .post(`/commerce/media/${res2.body.mediaId}/complete`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    flaky.failPuts = 0;
    expect(last.body).toMatchObject({
      status: 'REJECTED',
      rejectionCode: 'STORAGE_ERROR',
    });
  });

  it('permisos y aislamiento entre negocios', async () => {
    const a = await store('tenant-a');
    const b = await store('tenant-b');
    const operator = await createTestUser(prisma, `${s}-op`);
    users.push(operator.id);
    await createTestMembership(
      prisma,
      operator.id,
      a.biz,
      MembershipRole.OPERATOR,
    );
    await http()
      .post('/commerce/media/uploads')
      .set(as(operator.id, a.biz))
      .send({ contentType: 'image/jpeg', sizeBytes: 10 })
      .expect(403);

    const view = await upload(a, jpeg);
    const productA = `prod-${a.biz}`;
    products.set(productA, a.biz);
    // B no ve, no completa, no asocia, no borra fotos de A.
    await http()
      .get(`/commerce/media/${view.id}`)
      .set(as(b.owner, b.biz))
      .expect(404);
    await http()
      .post(`/commerce/media/${view.id}/complete`)
      .set(as(b.owner, b.biz))
      .expect(404);
    await http()
      .post(`/commerce/media/${view.id}/attach`)
      .set(as(b.owner, b.biz))
      .send({ ownerType: 'PRODUCT', ownerId: productA })
      .expect(404);
    await http()
      .delete(`/commerce/media/${view.id}`)
      .set(as(b.owner, b.biz))
      .expect(404);
    // B tampoco puede asociar SU foto a un producto de A, ni al logo de la tienda de A.
    const viewB = await upload(b, jpeg);
    await http()
      .post(`/commerce/media/${viewB.id}/attach`)
      .set(as(b.owner, b.biz))
      .send({ ownerType: 'PRODUCT', ownerId: productA })
      .expect(404);
    await http()
      .post(`/commerce/media/${viewB.id}/attach`)
      .set(as(b.owner, b.biz))
      .send({ ownerType: 'STORE_LOGO', ownerId: a.storeId })
      .expect(404);
    // El dueño de A no entra al negocio B por header.
    await http()
      .get(`/commerce/media/${viewB.id}`)
      .set(as(a.owner, b.biz))
      .expect(403);
    // Una URL firmada de lectura no sirve para subir.
    const token = new URL(view.urls!.thumb).pathname.split('/').pop()!;
    await http()
      .put(`/commerce/storage/local/upload/${token}`)
      .set('Content-Type', 'image/jpeg')
      .send(jpeg)
      .expect(404);
  });

  it('cuotas por negocio: subidas simultáneas y cantidad total', async () => {
    const ctx = await store('quota');
    for (let i = 0; i < 4; i++) {
      await http()
        .post('/commerce/media/uploads')
        .set(as(ctx.owner, ctx.biz))
        .send({ contentType: 'image/jpeg', sizeBytes: 100 })
        .expect(201);
    }
    await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
      .send({ contentType: 'image/jpeg', sizeBytes: 100 })
      .expect(429);
    await prisma.commerceMedia.updateMany({
      where: { businessId: ctx.biz },
      data: { status: 'READY' },
    });
    for (let i = 0; i < 4; i++) {
      await http()
        .post('/commerce/media/uploads')
        .set(as(ctx.owner, ctx.biz))
        .send({ contentType: 'image/jpeg', sizeBytes: 100 })
        .expect(201);
    }
    await prisma.commerceMedia.updateMany({
      where: { businessId: ctx.biz },
      data: { status: 'READY' },
    });
    const over = await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
      .send({ contentType: 'image/jpeg', sizeBytes: 100 })
      .expect(409);
    expect(over.body.message).toContain('máximo de 8 fotos');
  });

  it('asociar solo fotos listas, ordenar, reemplazar con URL nueva y borrar sin romper el historial', async () => {
    const ctx = await store('lifecycle');
    const product = `prod-${ctx.biz}`;
    products.set(product, ctx.biz);
    const [p1, p2, p3] = [
      await upload(ctx, jpeg),
      await upload(ctx, jpeg),
      await upload(ctx, png, 'image/png'),
    ];

    // Una foto sin procesar no se asocia.
    const pending = await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
      .send({ contentType: 'image/jpeg', sizeBytes: 100 })
      .expect(201);
    await http()
      .post(`/commerce/media/${pending.body.mediaId}/attach`)
      .set(as(ctx.owner, ctx.biz))
      .send({ ownerType: 'PRODUCT', ownerId: product })
      .expect(409);

    for (const p of [p1, p2, p3]) {
      await http()
        .post(`/commerce/media/${p.id}/attach`)
        .set(as(ctx.owner, ctx.biz))
        .send({ ownerType: 'PRODUCT', ownerId: product })
        .expect(200);
    }
    // Máximo del dueño (3 en este resolver de prueba).
    const p4 = await upload(ctx, jpeg);
    await http()
      .post(`/commerce/media/${p4.id}/attach`)
      .set(as(ctx.owner, ctx.biz))
      .send({ ownerType: 'PRODUCT', ownerId: product })
      .expect(409);

    const reordered = await http()
      .post('/commerce/media/reorder')
      .set(as(ctx.owner, ctx.biz))
      .send({
        ownerType: 'PRODUCT',
        ownerId: product,
        mediaIds: [p3.id, p1.id, p2.id],
      })
      .expect(200);
    expect(reordered.body.map((m: { id: string }) => m.id)).toEqual([
      p3.id,
      p1.id,
      p2.id,
    ]);
    await http()
      .post('/commerce/media/reorder')
      .set(as(ctx.owner, ctx.biz))
      .send({ ownerType: 'PRODUCT', ownerId: product, mediaIds: [p3.id] })
      .expect(400);

    // Reemplazo: la nueva toma el lugar (otra id = otra URL); la vieja se archiva y sus archivos quedan.
    const replaced = await http()
      .post(`/commerce/media/${p1.id}/replace`)
      .set(as(ctx.owner, ctx.biz))
      .send({ newMediaId: p4.id })
      .expect(200);
    expect(replaced.body).toMatchObject({
      id: p4.id,
      ownerId: product,
      position: 1,
    });
    const list = await http()
      .get('/commerce/media')
      .query({ ownerType: 'PRODUCT', ownerId: product })
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect(list.body.map((m: { id: string }) => m.id)).toEqual([
      p3.id,
      p4.id,
      p2.id,
    ]);
    await http()
      .get(`/commerce/media/${p1.id}`)
      .set(as(ctx.owner, ctx.biz))
      .expect(404);
    expect(
      files(`commerce-private/media/${ctx.biz}/${ctx.storeId}/${p1.id}`),
    ).toHaveLength(4);

    // Borrar: deja de verse; los archivos se purgan recién después del período de gracia.
    await http()
      .delete(`/commerce/media/${p2.id}`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    await http()
      .delete(`/commerce/media/${p2.id}`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect(
      files(`commerce-private/media/${ctx.biz}/${ctx.storeId}/${p2.id}`),
    ).toHaveLength(4);
    const purge = await media.cleanup(
      new Date(Date.now() + (limits.purgeGraceDays + 1) * 86_400_000),
      100,
      businesses,
    );
    expect(purge.purged).toBeGreaterThanOrEqual(2);
    expect(
      files(`commerce-private/media/${ctx.biz}/${ctx.storeId}/${p1.id}`),
    ).toEqual([]);
    expect(
      files(`commerce-private/media/${ctx.biz}/${ctx.storeId}/${p2.id}`),
    ).toEqual([]);
    // La fila queda como registro histórico.
    expect(
      (await prisma.commerceMedia.findUniqueOrThrow({ where: { id: p2.id } }))
        .purgedAt,
    ).not.toBeNull();
  });

  it('publicación explícita y reversible; borradores nunca públicos', async () => {
    const ctx = await store('publish');
    const product = `prod-${ctx.biz}`;
    products.set(product, ctx.biz);
    const photo = await upload(ctx, jpeg);
    await http()
      .post(`/commerce/media/${photo.id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(409); // suelta
    await http()
      .post(`/commerce/media/${photo.id}/attach`)
      .set(as(ctx.owner, ctx.biz))
      .send({ ownerType: 'PRODUCT', ownerId: product })
      .expect(200);
    await http()
      .post(`/commerce/media/${photo.id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(409); // producto no publicado
    expect(files(`commerce-public/media/${ctx.biz}`)).toEqual([]);

    publishable.add(product);
    const pub = await http()
      .post(`/commerce/media/${photo.id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect(pub.body.published).toBe(true);
    expect(
      files(`commerce-public/media/${ctx.biz}/${ctx.storeId}/${photo.id}`),
    ).toHaveLength(4);
    const publicPath = new URL(pub.body.publicUrls.md as string).pathname;
    const served = await http().get(publicPath).expect(200);
    expect(served.headers['cache-control']).toContain('max-age=31536000');

    await http()
      .post(`/commerce/media/${photo.id}/unpublish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect(
      files(`commerce-public/media/${ctx.biz}/${ctx.storeId}/${photo.id}`),
    ).toEqual([]);
    await http().get(publicPath).expect(404);

    // Borrar una publicada la saca del público en el acto.
    await http()
      .post(`/commerce/media/${photo.id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    await http()
      .delete(`/commerce/media/${photo.id}`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect(
      files(`commerce-public/media/${ctx.biz}/${ctx.storeId}/${photo.id}`),
    ).toEqual([]);

    // Logo de la tienda: la tienda no está publicada (C2), así que nunca es público.
    const logo = await upload(ctx, png, 'image/png');
    await http()
      .post(`/commerce/media/${logo.id}/attach`)
      .set(as(ctx.owner, ctx.biz))
      .send({ ownerType: 'STORE_LOGO', ownerId: ctx.storeId })
      .expect(200);
    await http()
      .post(`/commerce/media/${logo.id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(409);
  });

  it('publicación a medias: nunca deja archivos públicos sueltos ni fotos rotas', async () => {
    const ctx = await store('partial');
    const product = `prod-${ctx.biz}`;
    products.set(product, ctx.biz);
    publishable.add(product);
    const photo = await upload(ctx, jpeg);
    await http()
      .post(`/commerce/media/${photo.id}/attach`)
      .set(as(ctx.owner, ctx.biz))
      .send({ ownerType: 'PRODUCT', ownerId: product })
      .expect(200);
    const publicDir = `commerce-public/media/${ctx.biz}/${ctx.storeId}/${photo.id}`;
    const row = () =>
      prisma.commerceMedia.findUniqueOrThrow({ where: { id: photo.id } });

    // 1) Falla la tercera copia: se deshace lo copiado, nada queda público.
    flaky.copiesBeforeFailure = 2;
    await http()
      .post(`/commerce/media/${photo.id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(503);
    expect(files(publicDir)).toEqual([]);
    expect((await row()).publishedAt).toBeNull();
    expect((await row()).publicSyncPendingAt).toBeNull();

    // 2) Falla la copia Y el deshacer: la marca queda; la reconciliación
    //    borra lo suelto y la foto nunca figuró como pública.
    flaky.copiesBeforeFailure = 2;
    flaky.failRemoves = 1;
    await http()
      .post(`/commerce/media/${photo.id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(503);
    expect(files(publicDir)).toHaveLength(2);
    expect((await row()).publishedAt).toBeNull();
    expect((await row()).publicSyncPendingAt).not.toBeNull();
    flaky.copiesBeforeFailure = Infinity;
    // Recién marcada: no se toca (podría ser una publicación en curso).
    expect(
      (await media.reconcilePublicFiles(new Date(), 100, ctx.biz)).fixed,
    ).toBe(0);
    const later = new Date(Date.now() + 2 * 60_000);
    expect((await media.reconcilePublicFiles(later, 100, ctx.biz)).fixed).toBe(
      1,
    );
    expect(files(publicDir)).toEqual([]);
    expect((await row()).publicSyncPendingAt).toBeNull();

    // 3) Ahora sí, completa.
    await http()
      .post(`/commerce/media/${photo.id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect(files(publicDir)).toHaveLength(4);

    // 4) Despublicar con el proveedor caído: deja de figurar pública en el
    //    acto; los archivos se borran en la reconciliación.
    flaky.failRemoves = 1;
    await http()
      .post(`/commerce/media/${photo.id}/unpublish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect((await row()).publishedAt).toBeNull();
    expect(files(publicDir)).toHaveLength(4);
    await media.reconcilePublicFiles(later, 100, ctx.biz);
    expect(files(publicDir)).toEqual([]);

    // 5) El producto deja de poder ser público (pausado, categoría oculta…):
    //    sus fotos salen del bucket público.
    await http()
      .post(`/commerce/media/${photo.id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    publishable.delete(product);
    expect(await media.withdrawUnpublishable(ctx.biz)).toBe(1);
    expect(files(publicDir)).toEqual([]);
    expect((await row()).publishedAt).toBeNull();
    // Idempotente, y nunca publica por su cuenta.
    publishable.add(product);
    expect(await media.withdrawUnpublishable(ctx.biz)).toBe(0);
    expect((await row()).publishedAt).toBeNull();
  });

  it('limpieza de huérfanos: subidas vencidas y fotos sin asociar (idempotente)', async () => {
    const ctx = await store('orphans');
    const res = await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
      .send({ contentType: 'image/jpeg', sizeBytes: jpeg.length })
      .expect(201);
    await http()
      .put(new URL(res.body.upload.url as string).pathname)
      .set('Content-Type', 'image/jpeg')
      .send(jpeg)
      .expect(200);
    const loose = await upload(ctx, jpeg);
    const future = new Date(Date.now() + 48 * 3_600_000);
    const first = await media.cleanup(future, 100, businesses);
    expect(first.expired).toBeGreaterThanOrEqual(1);
    expect(first.orphaned).toBeGreaterThanOrEqual(1);
    expect(
      files(`commerce-private/quarantine/${ctx.biz}/${res.body.mediaId}`),
    ).toEqual([]);
    expect(
      files(`commerce-private/media/${ctx.biz}/${ctx.storeId}/${loose.id}`),
    ).toEqual([]);
    expect(
      (
        await prisma.commerceMedia.findUniqueOrThrow({
          where: { id: res.body.mediaId },
        })
      ).status,
    ).toBe('REJECTED');
    const second = await media.cleanup(future, 100, businesses);
    expect(second).toMatchObject({ failed: 0 });
  });

  it('subida tardía (URL del proveedor todavía válida): nunca se procesa, asocia ni publica, y se limpia', async () => {
    const ctx = await store('late');
    const product = `prod-${ctx.biz}`;
    products.set(product, ctx.biz);
    publishable.add(product);
    const res = await http()
      .post('/commerce/media/uploads')
      .set(as(ctx.owner, ctx.biz))
      .send({ contentType: 'image/jpeg', sizeBytes: jpeg.length })
      .expect(201);
    const id = res.body.mediaId as string;
    // Flikker la da por vencida y la limpieza la rechaza.
    await prisma.commerceMedia.update({
      where: { id },
      data: { uploadExpiresAt: new Date(Date.now() - 120_000) },
    });
    const first = await media.cleanup(new Date(), 100, businesses);
    expect(first.expired).toBeGreaterThanOrEqual(1);
    // El archivo llega igual, con la URL del proveedor (2 h de validez real).
    const row = await prisma.commerceMedia.findUniqueOrThrow({ where: { id } });
    await flaky.put('commerce-private', row.quarantinePath, jpeg, {
      contentType: 'image/jpeg',
    });
    expect(files(`commerce-private/quarantine/${ctx.biz}/${id}`)).toHaveLength(
      1,
    );
    // Nunca se procesa ni se asocia ni se publica.
    const done = await http()
      .post(`/commerce/media/${id}/complete`)
      .set(as(ctx.owner, ctx.biz))
      .expect(200);
    expect(done.body).toMatchObject({
      status: 'REJECTED',
      rejectionCode: 'EXPIRED',
      urls: null,
    });
    await http()
      .post(`/commerce/media/${id}/attach`)
      .set(as(ctx.owner, ctx.biz))
      .send({ ownerType: 'PRODUCT', ownerId: product })
      .expect(409);
    await http()
      .post(`/commerce/media/${id}/publish`)
      .set(as(ctx.owner, ctx.biz))
      .expect(409);
    expect(files(`commerce-private/media/${ctx.biz}`)).toEqual([]);
    expect(files(`commerce-public/media/${ctx.biz}`)).toEqual([]);
    // La limpieza siguiente lo borra (barrido tardío dentro de la ventana).
    const second = await media.cleanup(new Date(), 100, businesses);
    expect(second.lateSwept).toBeGreaterThanOrEqual(1);
    expect(files(`commerce-private/quarantine/${ctx.biz}/${id}`)).toEqual([]);
  });

  it('sin Commerce activo no se sube nada', async () => {
    const b = await createTestBusiness(prisma, `${s}-off`);
    await prisma.business.update({
      where: { id: b.id },
      data: { experienceVersion: ExperienceVersion.CHECKIN_V2 },
    });
    businesses.push(b.id);
    const u = await createTestUser(prisma, `${s}-off-o`);
    users.push(u.id);
    await createTestMembership(prisma, u.id, b.id, MembershipRole.OWNER);
    await http()
      .post('/commerce/media/uploads')
      .set(as(u.id, b.id))
      .send({ contentType: 'image/jpeg', sizeBytes: 10 })
      .expect(409);
  });
});
