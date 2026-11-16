/**
 * IP del visitante para el rate limit de la tienda, según el borde que la
 * pone: Cloudflare (`cf-connecting-ip`), proxys con `x-real-ip` o, como
 * último recurso, la ÚLTIMA entrada de `x-forwarded-for` (la que agrega el
 * proxy de confianza; las anteriores las puede escribir cualquiera).
 * Solo sirve para repartir el cupo, nunca para autorizar nada.
 */
export function clientIp(get: (name: string) => string | null): string | null {
  const candidates = [
    get("cf-connecting-ip"),
    get("x-real-ip"),
    get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean).pop() ?? null,
  ];
  for (const c of candidates) {
    const v = c?.trim();
    if (v && /^[0-9a-fA-F:.]{2,45}$/.test(v)) return v;
  }
  return null;
}
