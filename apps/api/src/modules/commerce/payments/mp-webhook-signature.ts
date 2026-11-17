import { createHmac, timingSafeEqual } from 'crypto';

/**
 * C4.0 — Contrato de verificación de avisos (Webhooks) de Mercado Pago, para el
 * receptor de C4.3 (todavía NO hay endpoint). docs/commerce-c4-mercadopago.md §8.
 *
 * Según la documentación oficial:
 *  - header `x-signature: ts=<epoch>,v1=<hex>` y header `x-request-id`;
 *  - `data.id` llega por query string (si es alfanumérico, en minúsculas);
 *  - manifest `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (los pares
 *    sin valor se omiten);
 *  - HMAC-SHA256 con la clave secreta de Webhooks de la aplicación, en hex.
 *
 * Además (decisión de Flikker): se rechaza un `ts` fuera de una ventana
 * (5 minutos por defecto) para limitar repeticiones. La unidad de `ts` no está
 * clara en la documentación (segundos en unos ejemplos, milisegundos en el de
 * Orders): se aceptan ambas y se valida con cuentas de prueba en C4.3.
 *
 * Una firma válida solo dice que el aviso viene de Mercado Pago: el estado se
 * consulta SIEMPRE al proveedor con la cuenta del comercio antes de tocar un pedido.
 */

export type SignatureCheck =
  | { ok: true; ts: number }
  | {
      ok: false;
      reason:
        | 'MISSING_HEADER'
        | 'MALFORMED'
        | 'STALE'
        | 'BAD_SIGNATURE'
        | 'NO_SECRET';
    };

export function parseSignatureHeader(header: string | undefined | null) {
  if (!header) return null;
  let ts: string | null = null;
  let v1: string | null = null;
  for (const part of header.split(',')) {
    const [k, v] = part.split('=').map((x) => x?.trim());
    if (k === 'ts' && v) ts = v;
    if (k === 'v1' && v) v1 = v;
  }
  if (!ts || !v1 || !/^\d+$/.test(ts) || !/^[0-9a-f]{64}$/i.test(v1))
    return null;
  return { ts, v1: v1.toLowerCase() };
}

export function signatureManifest(input: {
  dataId: string | null;
  requestId: string | null;
  ts: string;
}) {
  const id = input.dataId
    ? /^[a-z0-9]+$/i.test(input.dataId)
      ? input.dataId.toLowerCase()
      : input.dataId
    : null;
  return `${id ? `id:${id};` : ''}${input.requestId ? `request-id:${input.requestId};` : ''}ts:${input.ts};`;
}

export function verifyMpSignature(input: {
  xSignature: string | undefined | null;
  xRequestId: string | undefined | null;
  dataId: string | undefined | null;
  secret: string | undefined | null;
  now?: number;
  toleranceSec?: number;
}): SignatureCheck {
  if (!input.secret) return { ok: false, reason: 'NO_SECRET' };
  if (!input.xSignature) return { ok: false, reason: 'MISSING_HEADER' };
  const parsed = parseSignatureHeader(input.xSignature);
  if (!parsed) return { ok: false, reason: 'MALFORMED' };
  const raw = Number(parsed.ts);
  const tsMs = raw > 1e12 ? raw : raw * 1000;
  const now = input.now ?? Date.now();
  if (Math.abs(now - tsMs) > (input.toleranceSec ?? 300) * 1000)
    return { ok: false, reason: 'STALE' };
  const expected = createHmac('sha256', input.secret)
    .update(
      signatureManifest({
        dataId: input.dataId ?? null,
        requestId: input.xRequestId ?? null,
        ts: parsed.ts,
      }),
    )
    .digest();
  const given = Buffer.from(parsed.v1, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'BAD_SIGNATURE' };
  }
  return { ok: true, ts: tsMs };
}
