import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { timingSafeEqual } from 'crypto';

/** Encabezados que pone SOLO la web de Flikker (con la clave compartida). */
export const STOREFRONT_PROXY_KEY_HEADER = 'x-flikker-storefront-key';
export const STOREFRONT_CLIENT_IP_HEADER = 'x-flikker-client-ip';

type Req = {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
};

function header(req: Req, name: string): string | null {
  const v = req.headers[name];
  const value = Array.isArray(v) ? v[0] : v;
  return value?.trim() ? value.trim() : null;
}

/** La request viene de la web de Flikker (clave compartida, comparación en tiempo constante). */
export function isTrustedStorefrontProxy(
  req: Req,
  key = process.env.STOREFRONT_PROXY_KEY,
): boolean {
  const expected = key?.trim();
  const got = header(req, STOREFRONT_PROXY_KEY_HEADER);
  if (!expected || expected.length < 24 || !got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const IP = /^[0-9a-fA-F:.]{2,45}$/;

/**
 * Rate limit de la tienda pública. La API no confía en `X-Forwarded-For`
 * (cualquiera lo puede escribir) y, vista desde acá, toda la tienda llega
 * desde el servidor de la web. Por eso:
 *  - Sin clave (o sin configurar): por IP de la conexión, como siempre.
 *  - Con la clave de la web y la IP del visitante: por la IP del visitante.
 *  - Con la clave y sin IP: es el render del servidor (ya con caché): no
 *    consume cupo, para que una tienda con mucho tráfico no tire a las demás.
 */
@Injectable()
export class StorefrontThrottlerGuard extends ThrottlerGuard {
  protected async shouldSkip(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Req>();
    if (
      isTrustedStorefrontProxy(req) &&
      !header(req, STOREFRONT_CLIENT_IP_HEADER)
    ) {
      return true;
    }
    return super.shouldSkip(context);
  }

  protected getTracker(req: Record<string, any>): Promise<string> {
    const r = req as Req;
    if (isTrustedStorefrontProxy(r)) {
      const ip = header(r, STOREFRONT_CLIENT_IP_HEADER);
      if (ip && IP.test(ip)) return Promise.resolve(`client:${ip}`);
    }
    return Promise.resolve(r.ip ?? 'unknown');
  }
}
