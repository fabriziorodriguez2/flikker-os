import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { LocalObjectStorage } from './local-object-storage';
import { assertSafePath, mediaPaths, StorageError } from './object-storage';
import { createObjectStorage } from './storage.config';
import { SupabaseObjectStorage } from './supabase-object-storage';

describe('C2.1 — elección del almacenamiento (sin respaldo automático)', () => {
  const env = (vars: Record<string, string>) =>
    vars as unknown as NodeJS.ProcessEnv;

  it('desarrollo sin configurar → disco local; producción sin configurar → desactivado', () => {
    expect(createObjectStorage(env({ JWT_SECRET: 's' })).name).toBe('local');
    expect(
      createObjectStorage(env({ NODE_ENV: 'production', JWT_SECRET: 's' }))
        .name,
    ).toBe('disabled');
  });

  it('Supabase sin credenciales completas → desactivado (no cae en otro proveedor)', () => {
    expect(
      createObjectStorage(
        env({ COMMERCE_STORAGE_PROVIDER: 'supabase', JWT_SECRET: 's' }),
      ).name,
    ).toBe('disabled');
  });

  it('un desarrollo nunca usa un proyecto declarado de producción (ni al revés)', () => {
    const base = {
      COMMERCE_STORAGE_PROVIDER: 'supabase',
      SUPABASE_URL: 'https://dev.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'k',
    };
    expect(
      createObjectStorage(
        env({ ...base, SUPABASE_STORAGE_ENVIRONMENT: 'production' }),
      ).name,
    ).toBe('disabled');
    expect(createObjectStorage(env({ ...base })).name).toBe('disabled');
    expect(
      createObjectStorage(
        env({ ...base, SUPABASE_STORAGE_ENVIRONMENT: 'development' }),
      ).name,
    ).toBe('supabase');
    expect(
      createObjectStorage(
        env({
          ...base,
          NODE_ENV: 'production',
          SUPABASE_STORAGE_ENVIRONMENT: 'development',
        }),
      ).name,
    ).toBe('disabled');
  });

  it('el disco local no se usa en producción aunque se pida', () => {
    expect(
      createObjectStorage(
        env({
          COMMERCE_STORAGE_PROVIDER: 'local',
          NODE_ENV: 'production',
          JWT_SECRET: 's',
        }),
      ).name,
    ).toBe('disabled');
  });

  it('un almacenamiento desactivado responde error claro, no reintentable', async () => {
    const disabled = createObjectStorage(env({ NODE_ENV: 'production' }));
    await expect(disabled.download('b', 'p')).rejects.toMatchObject({
      retryable: false,
      status: 503,
    });
  });
});

describe('rutas', () => {
  it('se arman por negocio, tienda y foto', () => {
    expect(mediaPaths.quarantine('biz', 'm1')).toBe('quarantine/biz/m1/upload');
    expect(mediaPaths.rendition('biz', 'st', 'm1', 'thumb')).toBe(
      'media/biz/st/m1/thumb.webp',
    );
  });

  it.each(['../secret', '/abs', 'a/../../b', 'a\\b', 'a b', ''])(
    'rechaza ruta peligrosa %j',
    (p) => {
      expect(() => assertSafePath(p)).toThrow(StorageError);
    },
  );
});

describe('almacenamiento local (desarrollo y tests)', () => {
  let dir: string;
  let storage: LocalObjectStorage;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'flk-storage-'));
    storage = new LocalObjectStorage(
      dir,
      'secreto',
      'http://api.test',
      'priv',
      'pub',
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('token de subida: firmado, con vencimiento, tamaño y tipo; no sirve para leer', async () => {
    const upload = await storage.createSignedUpload(
      'priv',
      'quarantine/b/m/upload',
      {
        contentType: 'image/jpeg',
        maxBytes: 100,
        expiresInSeconds: 60,
      },
    );
    const token = upload.url.split('/').pop()!;
    expect(storage.verify(token, 'upload')).toMatchObject({
      bucket: 'priv',
      maxBytes: 100,
      contentType: 'image/jpeg',
    });
    expect(storage.verify(token, 'read')).toBeNull();
    // Alterado: inválido.
    expect(storage.verify(`${token.slice(0, -2)}xx`, 'upload')).toBeNull();
    // Vencido: inválido.
    const expired = storage.sign({
      op: 'upload',
      bucket: 'priv',
      path: 'x/y',
      exp: Date.now() - 1,
    });
    expect(storage.verify(expired, 'upload')).toBeNull();
    // Firmado con otro secreto: inválido.
    const other = new LocalObjectStorage(
      dir,
      'otro',
      'http://api.test',
      'priv',
      'pub',
    );
    expect(other.verify(token, 'upload')).toBeNull();
  });

  it('escribir, leer, copiar al público y borrar (idempotente)', async () => {
    await storage.put('priv', 'media/a.webp', Buffer.from('x'), {
      contentType: 'image/webp',
    });
    await expect(
      storage.put('priv', 'media/a.webp', Buffer.from('y'), {
        contentType: 'image/webp',
        upsert: false,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await storage.copy('priv', 'media/a.webp', 'pub', 'media/a.webp', {
      contentType: 'image/webp',
    });
    expect((await storage.download('pub', 'media/a.webp'))?.toString()).toBe(
      'x',
    );
    await storage.remove('pub', ['media/a.webp', 'no/existe.webp']);
    expect(await storage.download('pub', 'media/a.webp')).toBeNull();
  });

  it('no permite salir de la carpeta', async () => {
    await expect(
      storage.put('priv', '../fuera.txt', Buffer.from('x'), {
        contentType: 'text/plain',
      }),
    ).rejects.toThrow(StorageError);
  });
});

describe('Supabase Storage (API REST, sin red real)', () => {
  type Call = { url: string; init: RequestInit };
  function fakeFetch(responder: (call: Call) => Response) {
    const calls: Call[] = [];
    const impl = ((url: string, init: RequestInit) => {
      const call = { url, init };
      calls.push(call);
      return Promise.resolve(responder(call));
    }) as unknown as typeof fetch;
    return { calls, impl };
  }
  const make = (impl: typeof fetch) =>
    new SupabaseObjectStorage(
      'https://dev.supabase.co/',
      'service-key',
      'commerce-private',
      'commerce-public',
      impl,
    );

  it('declara la validez real de sus URLs de subida (2 h, documentado por Supabase)', () => {
    const { impl } = fakeFetch(() => new Response('{}'));
    expect(make(impl).signedUploadValiditySeconds).toBe(7200);
  });

  it('firma en lote (un pedido por listado) y respeta el orden pedido', async () => {
    const { calls, impl } = fakeFetch(
      () =>
        new Response(
          JSON.stringify([
            {
              path: 'media/b/s/2/thumb.webp',
              signedURL: '/object/sign/x/2?token=b',
            },
            {
              path: 'media/b/s/1/thumb.webp',
              signedURL: '/object/sign/x/1?token=a',
            },
          ]),
          { status: 200 },
        ),
    );
    const storage = make(impl);
    const urls = await storage.signedReadUrls(
      'commerce-private',
      ['media/b/s/1/thumb.webp', 'media/b/s/2/thumb.webp'],
      300,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      'https://dev.supabase.co/storage/v1/object/sign/commerce-private',
    );
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      expiresIn: 300,
      paths: ['media/b/s/1/thumb.webp', 'media/b/s/2/thumb.webp'],
    });
    expect(urls).toEqual([
      'https://dev.supabase.co/storage/v1/object/sign/x/1?token=a',
      'https://dev.supabase.co/storage/v1/object/sign/x/2?token=b',
    ]);
    expect(await storage.signedReadUrls('commerce-private', [], 300)).toEqual(
      [],
    );
    expect(calls).toHaveLength(1);
    await expect(
      storage.signedReadUrls('commerce-private', ['../x'], 300),
    ).rejects.toThrow();
  });

  it('pide la URL firmada de subida con la clave solo en el backend', async () => {
    const { calls, impl } = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            url: '/object/upload/sign/commerce-private/quarantine/b/m/upload?token=t',
          }),
          { status: 200 },
        ),
    );
    const upload = await make(impl).createSignedUpload(
      'commerce-private',
      'quarantine/b/m/upload',
      {
        contentType: 'image/png',
        maxBytes: 10,
        expiresInSeconds: 600,
      },
    );
    expect(calls[0].url).toBe(
      'https://dev.supabase.co/storage/v1/object/upload/sign/commerce-private/quarantine/b/m/upload',
    );
    expect(
      (calls[0].init.headers as Record<string, string>).Authorization,
    ).toBe('Bearer service-key');
    expect(upload.url).toBe(
      'https://dev.supabase.co/storage/v1/object/upload/sign/commerce-private/quarantine/b/m/upload?token=t',
    );
    // Lo que recibe el navegador no lleva la clave.
    expect(JSON.stringify(upload)).not.toContain('service-key');
    expect(upload.headers).toEqual({
      'Content-Type': 'image/png',
      'x-upsert': 'false',
    });
  });

  it('descarga privada autenticada; inexistente → null', async () => {
    const { calls, impl } = fakeFetch((call) =>
      call.url.endsWith('/missing')
        ? new Response('{"error":"not_found","message":"Object not found"}', {
            status: 400,
          })
        : new Response('bytes', { status: 200 }),
    );
    const storage = make(impl);
    expect(
      (await storage.download('commerce-private', 'a/file'))?.toString(),
    ).toBe('bytes');
    expect(calls[0].url).toContain(
      '/object/authenticated/commerce-private/a/file',
    );
    expect(await storage.download('commerce-private', 'a/missing')).toBeNull();
  });

  it('subida con caché y borrado por lista', async () => {
    const { calls, impl } = fakeFetch(
      () => new Response('{}', { status: 200 }),
    );
    const storage = make(impl);
    await storage.put('commerce-public', 'media/x.webp', Buffer.from('w'), {
      contentType: 'image/webp',
      cacheSeconds: 31536000,
      upsert: true,
    });
    expect(calls[0].init.headers).toMatchObject({
      'cache-control': 'max-age=31536000',
      'x-upsert': 'true',
      'Content-Type': 'image/webp',
    });
    await storage.remove('commerce-public', ['media/x.webp']);
    expect(calls[1].init.method).toBe('DELETE');
    expect(JSON.parse(calls[1].init.body as string)).toEqual({
      prefixes: ['media/x.webp'],
    });
  });

  it('URL pública y firmada', async () => {
    const { impl } = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            signedURL: '/object/sign/commerce-private/m/a.webp?token=z',
          }),
          { status: 200 },
        ),
    );
    const storage = make(impl);
    expect(storage.publicUrl('commerce-public', 'media/a.webp')).toBe(
      'https://dev.supabase.co/storage/v1/object/public/commerce-public/media/a.webp',
    );
    expect(
      await storage.signedReadUrl('commerce-private', 'm/a.webp', 600),
    ).toBe(
      'https://dev.supabase.co/storage/v1/object/sign/commerce-private/m/a.webp?token=z',
    );
  });

  it('errores: 5xx y 429 reintentables; 4xx no; caída de red reintentable y sin filtrar la clave', async () => {
    for (const [status, retryable] of [
      [500, true],
      [503, true],
      [429, true],
      [403, false],
      [413, false],
    ] as const) {
      const { impl } = fakeFetch(() => new Response('x', { status }));
      await expect(
        make(impl).put('commerce-private', 'a/b', Buffer.from('x'), {
          contentType: 'image/webp',
        }),
      ).rejects.toMatchObject({ retryable, status });
    }
    const down = (() =>
      Promise.reject(
        new TypeError('fetch failed service-key'),
      )) as unknown as typeof fetch;
    const error = await make(down)
      .download('commerce-private', 'a/b')
      .catch((e: StorageError) => e);
    expect(error).toMatchObject({ retryable: true });
    expect((error as Error).message).not.toContain('service-key');
  });

  it('rutas peligrosas no llegan al proveedor', async () => {
    const { calls, impl } = fakeFetch(
      () => new Response('{}', { status: 200 }),
    );
    await expect(
      make(impl).download('commerce-private', '../otro-negocio/x'),
    ).rejects.toThrow(StorageError);
    expect(calls).toHaveLength(0);
  });
});
