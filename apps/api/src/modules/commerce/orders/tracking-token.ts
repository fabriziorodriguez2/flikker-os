import { createHash, createHmac, timingSafeEqual } from 'crypto';

/**
 * C3.4 — Enlace privado de seguimiento del pedido.
 *
 * El token NO se guarda en ningún lado: se deriva con
 * HMAC-SHA256(secreto del servidor, `orderId:versión`) y en la base queda solo
 * su SHA-256 (para buscar el pedido). Así:
 *  - una copia de la base sin el secreto no permite armar enlaces;
 *  - los emails pueden incluir el enlace sin guardarlo;
 *  - rotar = subir la versión: el enlace anterior deja de valer.
 *
 * 32 bytes (256 bits) en base64url: imposible de adivinar o enumerar.
 */

export const TRACKING_TOKEN_DAYS = 120;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function trackingSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.COMMERCE_TRACKING_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (env.NODE_ENV === 'production') {
    throw new Error(
      'Falta COMMERCE_TRACKING_SECRET (mínimo 32 caracteres) para los enlaces de seguimiento.',
    );
  }
  // Desarrollo y tests: derivado del secreto de sesión, nunca un literal fijo.
  return createHash('sha256')
    .update(`commerce-tracking:${env.JWT_SECRET ?? 'flikker-local-dev'}`)
    .digest('hex');
}

export function trackingToken(
  orderId: string,
  version: number,
  secret = trackingSecret(),
): string {
  return createHmac('sha256', secret)
    .update(`${orderId}:${version}`)
    .digest('base64url');
}

export function trackingTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function isTrackingTokenShape(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

/** Compara en tiempo constante (el lookup es por hash; esto es una segunda barrera). */
export function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function trackingExpiry(from: Date): Date {
  return new Date(from.getTime() + TRACKING_TOKEN_DAYS * 86_400_000);
}
