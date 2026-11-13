/**
 * Verifica que el procesamiento de fotos funcione DENTRO de la imagen de
 * producción (binario de sharp de Linux, no el de la máquina de desarrollo),
 * usando el código compilado real.
 *
 *   git archive --format=tar HEAD | docker build -t flikker-api-check -
 *   docker run --rm -i --entrypoint node flikker-api-check - < apps/api/scripts/sharp-docker-check.cjs
 *
 * Construir desde `git archive` evita meter archivos locales (p. ej. .env)
 * en el contexto de Docker.
 */
const path = '/app/apps/api/dist/src/modules/commerce/media/image-processing.js';
const sharp = require('/app/node_modules/sharp');
const { processImage, ImageRejectedError } = require(path);

const fail = (msg) => {
  console.error(`FALLA: ${msg}`);
  process.exit(1);
};

(async () => {
  console.log(`sharp ${sharp.versions.sharp} · libvips ${sharp.versions.vips} · ${process.platform}-${process.arch}`);

  // Foto "de celular": 1200x800, orientación 6 (vertical) y GPS en EXIF.
  const input = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#9188F5' } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .withExif({ IFD0: { Make: 'TestCam' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '34/1 54/1 0/1' } })
    .toBuffer();
  if (!(await sharp(input).metadata()).exif) fail('la imagen de prueba no tiene EXIF');

  const result = await processImage(input, 'image/jpeg');
  if (result.width !== 800 || result.height !== 1200) fail(`orientación: ${result.width}x${result.height}`);
  const keys = result.renditions.map((r) => `${r.key}:${r.width}x${r.height}`).join(' ');
  for (const r of result.renditions) {
    const meta = await sharp(r.bytes).metadata();
    if (meta.format !== 'webp') fail(`${r.key} no es webp`);
    if (meta.exif) fail(`${r.key} conserva EXIF/GPS`);
  }
  const thumb = result.renditions.find((r) => r.key === 'thumb');
  if (thumb.width !== 200 || thumb.height !== 200) fail('miniatura no es 200x200');

  // Archivo corrupto: rechazo controlado, sin caerse.
  try {
    await processImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(4000, 9)]), 'image/jpeg');
    fail('aceptó un JPEG corrupto');
  } catch (error) {
    if (!(error instanceof ImageRejectedError) || error.code !== 'CORRUPT') fail(`rechazo inesperado: ${error}`);
  }

  console.log(`OK · orientación corregida · sin EXIF/GPS · ${keys} · corrupto rechazado`);
})().catch((error) => fail(error && error.stack ? error.stack : String(error)));
