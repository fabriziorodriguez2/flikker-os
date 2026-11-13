import { createHmac, timingSafeEqual } from 'crypto';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { dirname, join, resolve } from 'path';
import {
  assertSafePath,
  type ObjectStorage,
  type PutOptions,
  type SignedUpload,
  StorageError,
} from './object-storage';

/**
 * Disco local para desarrollo y tests. Imita lo que hace Supabase: subida
 * con URL firmada (token HMAC con vencimiento, tamaño y tipo), lectura
 * privada solo con URL firmada y lectura pública solo del bucket público.
 * Nunca se usa en producción (lo impide la configuración).
 */
export class LocalObjectStorage implements ObjectStorage {
  readonly name = 'local' as const;
  /** El token local vence cuando Flikker dice (sin ventana extra). */
  readonly signedUploadValiditySeconds: number | null = null;

  constructor(
    private readonly rootDir: string,
    private readonly secret: string,
    /** Base pública de la API, p. ej. http://localhost:3101 */
    private readonly apiBaseUrl: string,
    readonly privateBucket: string,
    readonly publicBucket: string,
  ) {}

  private file(bucket: string, path: string): string {
    assertSafePath(bucket);
    assertSafePath(path);
    const root = resolve(this.rootDir);
    const full = resolve(root, bucket, path);
    if (!full.startsWith(root))
      throw new StorageError('Ruta fuera del almacenamiento', false, 400);
    return full;
  }

  // ── Tokens firmados (subida y lectura privada) ──────────────────────
  sign(payload: LocalTokenPayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const mac = createHmac('sha256', this.secret)
      .update(body)
      .digest('base64url');
    return `${body}.${mac}`;
  }

  verify(
    token: string,
    expected: LocalTokenPayload['op'],
  ): LocalTokenPayload | null {
    const [body, mac] = token.split('.');
    if (!body || !mac) return null;
    const good = createHmac('sha256', this.secret).update(body).digest();
    const given = Buffer.from(mac, 'base64url');
    if (given.length !== good.length || !timingSafeEqual(given, good))
      return null;
    try {
      const payload = JSON.parse(
        Buffer.from(body, 'base64url').toString(),
      ) as LocalTokenPayload;
      if (payload.op !== expected || payload.exp < Date.now()) return null;
      assertSafePath(payload.bucket);
      assertSafePath(payload.path);
      return payload;
    } catch {
      return null;
    }
  }

  createSignedUpload(
    bucket: string,
    path: string,
    opts: { contentType: string; maxBytes: number; expiresInSeconds: number },
  ): Promise<SignedUpload> {
    this.file(bucket, path);
    const expiresAt = new Date(Date.now() + opts.expiresInSeconds * 1000);
    const token = this.sign({
      op: 'upload',
      bucket,
      path,
      exp: expiresAt.getTime(),
      maxBytes: opts.maxBytes,
      contentType: opts.contentType,
    });
    return Promise.resolve({
      url: `${this.apiBaseUrl}/commerce/storage/local/upload/${token}`,
      method: 'PUT',
      headers: { 'Content-Type': opts.contentType },
      expiresAt,
    });
  }

  async download(bucket: string, path: string): Promise<Buffer | null> {
    try {
      return await readFile(this.file(bucket, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new StorageError('No se pudo leer el archivo local', true);
    }
  }

  async put(
    bucket: string,
    path: string,
    bytes: Buffer,
    opts: PutOptions,
  ): Promise<void> {
    const full = this.file(bucket, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, bytes, {
      flag: opts.upsert === false ? 'wx' : 'w',
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST')
        throw new StorageError('El archivo ya existe', false, 409);
      throw new StorageError('No se pudo escribir el archivo local', true);
    });
  }

  async copy(
    fromBucket: string,
    fromPath: string,
    toBucket: string,
    toPath: string,
    opts: PutOptions,
  ) {
    const bytes = await this.download(fromBucket, fromPath);
    if (!bytes)
      throw new StorageError('El archivo a copiar no existe', false, 404);
    await this.put(toBucket, toPath, bytes, { ...opts, upsert: true });
  }

  async remove(bucket: string, paths: string[]): Promise<void> {
    await Promise.all(
      paths.map((p) => rm(this.file(bucket, p), { force: true })),
    );
  }

  signedReadUrl(
    bucket: string,
    path: string,
    expiresInSeconds: number,
  ): Promise<string> {
    this.file(bucket, path);
    const token = this.sign({
      op: 'read',
      bucket,
      path,
      exp: Date.now() + expiresInSeconds * 1000,
    });
    return Promise.resolve(
      `${this.apiBaseUrl}/commerce/storage/local/signed/${token}`,
    );
  }

  signedReadUrls(
    bucket: string,
    paths: string[],
    expiresInSeconds: number,
  ): Promise<string[]> {
    return Promise.all(
      paths.map((p) => this.signedReadUrl(bucket, p, expiresInSeconds)),
    );
  }

  publicUrl(bucket: string, path: string): string {
    assertSafePath(path);
    return `${this.apiBaseUrl}/commerce/storage/local/public/${path}`;
  }

  /** Para la ruta pública local: solo existe el bucket público. */
  publicFile(path: string): string {
    return join(this.file(this.publicBucket, path));
  }
}

export interface LocalTokenPayload {
  op: 'upload' | 'read';
  bucket: string;
  path: string;
  exp: number;
  maxBytes?: number;
  contentType?: string;
}
