/**
 * Crea o actualiza los buckets de fotos de Commerce en Supabase Storage.
 * Idempotente. No se corre en el build ni en CI.
 *
 *   SUPABASE_URL=https://<proyecto-dev>.supabase.co \
 *   SUPABASE_SERVICE_ROLE_KEY=... \
 *   SUPABASE_STORAGE_ENVIRONMENT=development \
 *   node scripts/storage-setup.cjs
 *
 * Producción: solo con --production Y CONFIRM_PRODUCTION_BUCKETS=yes, y con
 * autorización explícita. La clave nunca se imprime.
 *
 * Buckets:
 *   commerce-private  privado; originales en cuarentena y versiones procesadas.
 *                     Límite de archivo = COMMERCE_MEDIA_MAX_UPLOAD_BYTES y
 *                     solo JPG/PNG/WebP (la validación real la hace la API).
 *   commerce-public   público; solo WebP procesados de productos publicados.
 */
const url = process.env.SUPABASE_URL?.replace(/\/+$/, '');
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const environment = (process.env.SUPABASE_STORAGE_ENVIRONMENT || '').toLowerCase();
const production = process.argv.includes('--production');

if (!url || !key) {
  console.error('Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}
if (production) {
  if (environment !== 'production' || process.env.CONFIRM_PRODUCTION_BUCKETS !== 'yes') {
    console.error('Producción requiere SUPABASE_STORAGE_ENVIRONMENT=production y CONFIRM_PRODUCTION_BUCKETS=yes.');
    process.exit(1);
  }
} else if (environment !== 'development') {
  console.error('Este script solo corre contra un proyecto declarado de desarrollo (SUPABASE_STORAGE_ENVIRONMENT=development).');
  process.exit(1);
}

const maxUpload = Number(process.env.COMMERCE_MEDIA_MAX_UPLOAD_BYTES) || 10 * 1024 * 1024;
const BUCKETS = [
  {
    id: process.env.COMMERCE_STORAGE_PRIVATE_BUCKET || 'commerce-private',
    public: false,
    file_size_limit: maxUpload,
    allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
  },
  {
    id: process.env.COMMERCE_STORAGE_PUBLIC_BUCKET || 'commerce-public',
    public: true,
    file_size_limit: 5 * 1024 * 1024,
    allowed_mime_types: ['image/webp'],
  },
];

const headers = {
  Authorization: `Bearer ${key}`,
  apikey: key,
  'Content-Type': 'application/json',
};

(async () => {
  for (const bucket of BUCKETS) {
    const body = JSON.stringify({ id: bucket.id, name: bucket.id, ...bucket });
    const existing = await fetch(`${url}/storage/v1/bucket/${bucket.id}`, { headers });
    const response = existing.ok
      ? await fetch(`${url}/storage/v1/bucket/${bucket.id}`, { method: 'PUT', headers, body })
      : await fetch(`${url}/storage/v1/bucket`, { method: 'POST', headers, body });
    if (!response.ok) {
      console.error(`${bucket.id}: HTTP ${response.status}`);
      process.exitCode = 1;
      continue;
    }
    console.log(
      `${bucket.id}: ${existing.ok ? 'actualizado' : 'creado'} · ${bucket.public ? 'público' : 'privado'} · ` +
        `${Math.round(bucket.file_size_limit / 1048576)} MB · ${bucket.allowed_mime_types.join(', ')}`,
    );
  }
})();
