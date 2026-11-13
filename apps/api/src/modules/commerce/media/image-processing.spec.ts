import sharp from 'sharp';
import {
  detectImageType,
  ImageRejectedError,
  processImage,
} from './image-processing';

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#9188F5' } });

/** JPEG con EXIF de cámara y coordenadas GPS (lo que trae una foto de celular). */
async function jpegWithGps(width = 1200, height = 900) {
  return solid(width, height)
    .jpeg()
    .withExif({
      IFD0: { Make: 'TestCam', Model: 'Phone 1', Copyright: 'Datos privados' },
      IFD3: {
        GPSLatitudeRef: 'S',
        GPSLatitude: '34/1 54/1 3780/100',
        GPSLongitudeRef: 'W',
        GPSLongitude: '56/1 9/1 180/100',
      },
    })
    .toBuffer();
}

async function rejection(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as ImageRejectedError;
  }
  throw new Error('se esperaba un rechazo');
}

describe('C2.1 — procesamiento de imágenes no confiables', () => {
  it('detecta el tipo por los bytes, no por la extensión', async () => {
    expect(detectImageType(await solid(10, 10).jpeg().toBuffer())).toBe(
      'image/jpeg',
    );
    expect(detectImageType(await solid(10, 10).png().toBuffer())).toBe(
      'image/png',
    );
    expect(detectImageType(await solid(10, 10).webp().toBuffer())).toBe(
      'image/webp',
    );
    expect(
      detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    ).toBeNull();
    expect(detectImageType(Buffer.from('GIF89a......'))).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
  });

  it('el original trae EXIF y GPS; ninguna versión procesada los conserva', async () => {
    const input = await jpegWithGps();
    const before = await sharp(input).metadata();
    expect(before.exif).toBeDefined();

    const result = await processImage(input, 'image/jpeg');
    expect(result.mimeType).toBe('image/jpeg');
    for (const r of result.renditions) {
      const meta = await sharp(r.bytes).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
      expect(r.bytes.includes(Buffer.from('Datos privados'))).toBe(false);
      expect(r.bytes.includes(Buffer.from('TestCam'))).toBe(false);
    }
  });

  it('genera 4 tamaños: miniatura cuadrada y el resto sin deformar ni agrandar', async () => {
    const result = await processImage(
      await jpegWithGps(1200, 900),
      'image/jpeg',
    );
    const byKey = Object.fromEntries(result.renditions.map((r) => [r.key, r]));
    expect(Object.keys(byKey)).toEqual(['thumb', 'sm', 'md', 'lg']);
    expect([byKey.thumb.width, byKey.thumb.height]).toEqual([200, 200]);
    expect([byKey.sm.width, byKey.sm.height]).toEqual([400, 300]);
    expect([byKey.md.width, byKey.md.height]).toEqual([800, 600]);
    // 1200 < 1600: no se agranda.
    expect([byKey.lg.width, byKey.lg.height]).toEqual([1200, 900]);
    // Optimizado: la versión grande pesa menos que el original.
    expect(byKey.lg.bytes.length).toBeLessThan(
      (await jpegWithGps(1200, 900)).length,
    );
    expect(result.checksum).toMatch(/^[a-f0-9]{64}$/);
  });

  it('corrige la orientación: una foto vertical del celular queda vertical', async () => {
    // 600x400 con orientación EXIF 6 (rotada 90°): se ve como 400x600.
    const rotated = await solid(600, 400)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const result = await processImage(rotated, 'image/jpeg');
    expect([result.width, result.height]).toEqual([400, 600]);
    const md = result.renditions.find((r) => r.key === 'md')!;
    expect(md.height).toBeGreaterThan(md.width);
  });

  it.each([
    [
      'extensión falsificada: PNG declarado como JPG',
      async () => solid(300, 300).png().toBuffer(),
      'image/jpeg',
      'TYPE_MISMATCH',
    ],
    [
      'texto con extensión de imagen',
      () => Promise.resolve(Buffer.from('no soy una imagen')),
      'image/png',
      'NOT_AN_IMAGE',
    ],
    [
      'SVG (puede llevar scripts)',
      () =>
        Promise.resolve(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
          ),
        ),
      'image/png',
      'NOT_AN_IMAGE',
    ],
    [
      'JPEG corrupto (cabecera válida, contenido roto)',
      () =>
        Promise.resolve(
          Buffer.concat([
            Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
            Buffer.alloc(2000, 7),
          ]),
        ),
      'image/jpeg',
      'CORRUPT',
    ],
    [
      'JPEG truncado',
      async () => (await solid(800, 600).jpeg().toBuffer()).subarray(0, 600),
      'image/jpeg',
      'CORRUPT',
    ],
    [
      'demasiado chica',
      async () => solid(150, 150).png().toBuffer(),
      'image/png',
      'TOO_SMALL',
    ],
    [
      'demasiados píxeles (bomba de descompresión)',
      async () => solid(7000, 7000).png({ compressionLevel: 9 }).toBuffer(),
      'image/png',
      'TOO_LARGE',
    ],
  ])(
    'rechaza: %s',
    async (_label, build, declared, code) => {
      const error = await rejection(processImage(await build(), declared));
      expect(error).toBeInstanceOf(ImageRejectedError);
      expect(error.code).toBe(code);
    },
    30_000,
  );

  it('PNG y WebP válidos también se procesan', async () => {
    for (const [buffer, type] of [
      [await solid(500, 500).png().toBuffer(), 'image/png'],
      [await solid(500, 500).webp().toBuffer(), 'image/webp'],
    ] as const) {
      const result = await processImage(buffer, type);
      expect(result.renditions).toHaveLength(4);
    }
  });
});
