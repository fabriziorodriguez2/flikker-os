import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Options,
  Param,
  PayloadTooLargeException,
  Put,
  Req,
  Res,
  UnsupportedMediaTypeException,
  ConflictException,
  HttpCode,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { readFile } from 'fs/promises';
import { LocalObjectStorage } from './local-object-storage';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
  StorageError,
} from './object-storage';

/**
 * Solo desarrollo y tests: hace con el disco local lo que Supabase hace con
 * sus URLs firmadas. Si el proveedor no es "local", todas las rutas dan 404
 * (en producción el disco local ni se configura).
 *
 * La autorización es el token firmado (como una URL firmada de Supabase):
 * vence, fija bucket, ruta, tamaño máximo y tipo.
 */
@Controller('commerce/storage/local')
export class LocalStorageController {
  constructor(
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  private local(): LocalObjectStorage {
    if (!(this.storage instanceof LocalObjectStorage))
      throw new NotFoundException();
    return this.storage;
  }

  /**
   * El panel (otro origen en desarrollo) sube directo, como con Supabase.
   * La autorización es el token de la URL, no cookies: CORS abierto alcanza.
   */
  @Options('upload/:token')
  @HttpCode(204)
  preflight(@Res({ passthrough: true }) res: Response) {
    this.local();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'PUT');
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-upsert');
    res.setHeader('Access-Control-Max-Age', '600');
  }

  @Put('upload/:token')
  @HttpCode(200)
  async upload(
    @Param('token') token: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const storage = this.local();
    res.setHeader('Access-Control-Allow-Origin', '*');
    const payload = storage.verify(token, 'upload');
    if (!payload)
      throw new NotFoundException('La URL de subida venció o no es válida.');
    const type = String(req.headers['content-type'] ?? '')
      .split(';')[0]
      .trim();
    if (type !== payload.contentType) {
      throw new UnsupportedMediaTypeException(
        'El tipo no coincide con el autorizado.',
      );
    }
    const max = payload.maxBytes ?? 0;
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > max)
      throw new PayloadTooLargeException(
        'El archivo supera el tamaño autorizado.',
      );
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > max) {
        req.destroy();
        throw new PayloadTooLargeException(
          'El archivo supera el tamaño autorizado.',
        );
      }
      chunks.push(chunk);
    }
    try {
      // Como en Supabase sin upsert: la misma URL no pisa un archivo ya subido.
      await storage.put(payload.bucket, payload.path, Buffer.concat(chunks), {
        contentType: payload.contentType ?? 'application/octet-stream',
        upsert: false,
      });
    } catch (error) {
      if (error instanceof StorageError && error.status === 409) {
        throw new ConflictException('Ese archivo ya se subió.');
      }
      throw error;
    }
    return { uploaded: true, bytes: total };
  }

  @Get('signed/:token')
  async signed(@Param('token') token: string, @Res() res: Response) {
    const storage = this.local();
    const payload = storage.verify(token, 'read');
    if (!payload) throw new NotFoundException();
    const bytes = await storage.download(payload.bucket, payload.path);
    if (!bytes) throw new NotFoundException();
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.send(bytes);
  }

  @Get('public/*path')
  async public(@Param('path') path: string | string[], @Res() res: Response) {
    const storage = this.local();
    const relative = Array.isArray(path) ? path.join('/') : path;
    let bytes: Buffer;
    try {
      bytes = await readFile(storage.publicFile(relative));
    } catch {
      throw new NotFoundException();
    }
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader(
      'Cache-Control',
      `public, max-age=${process.env.COMMERCE_MEDIA_PUBLIC_CACHE_SECONDS ?? 31536000}, immutable`,
    );
    res.send(bytes);
  }
}
