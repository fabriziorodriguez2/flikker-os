import { createHash } from 'crypto';
import sharp from 'sharp';

/**
 * Procesamiento de imágenes NO confiables (subidas por cualquiera con
 * acceso al panel):
 *  - el tipo se decide por los bytes, nunca por la extensión ni el
 *    Content-Type declarado;
 *  - decodificación con tope de píxeles, `failOn: 'error'` y timeout;
 *  - orientación corregida y TODOS los metadatos eliminados (EXIF, GPS,
 *    XMP, ICC no-sRGB);
 *  - cuatro tamaños WebP sin deformar: la miniatura se recorta a cuadrado,
 *    las demás conservan proporción y nunca se agrandan.
 */

export type DetectedImageType = 'image/jpeg' | 'image/png' | 'image/webp';

export const ALLOWED_IMAGE_TYPES: readonly DetectedImageType[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];

/** Tipo real por "magic bytes". null = no es una imagen admitida. */
export function detectImageType(bytes: Buffer): DetectedImageType | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export interface RenditionSpec {
  key: 'thumb' | 'sm' | 'md' | 'lg';
  width: number;
  height?: number;
  fit: 'cover' | 'inside';
  quality: number;
}

/** Tamaños generados. `thumb` = miniatura cuadrada del catálogo. */
export const RENDITIONS: readonly RenditionSpec[] = [
  { key: 'thumb', width: 200, height: 200, fit: 'cover', quality: 72 },
  { key: 'sm', width: 400, fit: 'inside', quality: 76 },
  { key: 'md', width: 800, fit: 'inside', quality: 78 },
  { key: 'lg', width: 1600, fit: 'inside', quality: 80 },
];

export const IMAGE_LIMITS = {
  /** Lado mínimo de la imagen original (después de orientar). */
  minSide: 200,
  /** Tope de píxeles a decodificar (≈ 40 MP): frena "bombas" de descompresión. */
  maxPixels: 40_000_000,
  timeoutSeconds: 20,
};

export class ImageRejectedError extends Error {
  constructor(
    readonly code:
      | 'NOT_AN_IMAGE'
      | 'TYPE_MISMATCH'
      | 'CORRUPT'
      | 'TOO_SMALL'
      | 'TOO_LARGE',
    message: string,
  ) {
    super(message);
    this.name = 'ImageRejectedError';
  }
}

export interface ProcessedRendition {
  key: RenditionSpec['key'];
  bytes: Buffer;
  width: number;
  height: number;
}

export interface ProcessedImage {
  mimeType: DetectedImageType;
  width: number;
  height: number;
  checksum: string;
  renditions: ProcessedRendition[];
}

// Una sola imagen a la vez por hilo de libvips; el semáforo de abajo limita
// cuántas se procesan en paralelo en el proceso.
sharp.concurrency(1);
sharp.cache(false);

let active = 0;
const waiting: (() => void)[] = [];
const MAX_PARALLEL = 2;

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
  if (active >= MAX_PARALLEL) await new Promise<void>((r) => waiting.push(r));
  active++;
  try {
    return await task();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

const input = (bytes: Buffer) =>
  sharp(bytes, {
    failOn: 'error',
    limitInputPixels: IMAGE_LIMITS.maxPixels,
    sequentialRead: true,
  }).timeout({ seconds: IMAGE_LIMITS.timeoutSeconds });

export function processImage(
  bytes: Buffer,
  declaredType: string,
): Promise<ProcessedImage> {
  const detected = detectImageType(bytes);
  if (!detected) {
    return Promise.reject(
      new ImageRejectedError(
        'NOT_AN_IMAGE',
        'El archivo no es una imagen JPG, PNG o WebP.',
      ),
    );
  }
  if (detected !== declaredType) {
    return Promise.reject(
      new ImageRejectedError(
        'TYPE_MISMATCH',
        'El tipo del archivo no coincide con su contenido.',
      ),
    );
  }
  return withSlot(async () => {
    let width: number;
    let height: number;
    try {
      // Dimensiones ya orientadas (una foto vertical del celular queda vertical).
      const meta = await input(bytes).metadata();
      if (!meta.width || !meta.height) throw new Error('sin dimensiones');
      const rotated = (meta.orientation ?? 1) >= 5;
      width = rotated ? meta.height : meta.width;
      height = rotated ? meta.width : meta.height;
    } catch (error) {
      if (error instanceof ImageRejectedError) throw error;
      const message = error instanceof Error ? error.message : '';
      if (/pixel limit/i.test(message)) {
        throw new ImageRejectedError(
          'TOO_LARGE',
          'La imagen tiene demasiados píxeles.',
        );
      }
      throw new ImageRejectedError(
        'CORRUPT',
        'La imagen está dañada o no se puede leer.',
      );
    }
    if (Math.min(width, height) < IMAGE_LIMITS.minSide) {
      throw new ImageRejectedError(
        'TOO_SMALL',
        `La imagen es muy chica (mínimo ${IMAGE_LIMITS.minSide} px de lado).`,
      );
    }
    const renditions: ProcessedRendition[] = [];
    try {
      for (const spec of RENDITIONS) {
        const { data, info } = await input(bytes)
          .rotate() // aplica la orientación EXIF antes de descartar metadatos
          .resize({
            width: spec.width,
            height: spec.height,
            fit: spec.fit,
            position: 'centre',
            withoutEnlargement: spec.fit === 'inside',
          })
          .toColourspace('srgb')
          .webp({ quality: spec.quality, effort: 4 })
          // sin .withMetadata(): sharp no copia EXIF/GPS/XMP a la salida
          .toBuffer({ resolveWithObject: true });
        renditions.push({
          key: spec.key,
          bytes: data,
          width: info.width,
          height: info.height,
        });
      }
    } catch (error) {
      if (error instanceof ImageRejectedError) throw error;
      throw new ImageRejectedError(
        'CORRUPT',
        'La imagen está dañada o no se puede leer.',
      );
    }
    return {
      mimeType: detected,
      width,
      height,
      checksum: createHash('sha256').update(bytes).digest('hex'),
      renditions,
    };
  });
}
