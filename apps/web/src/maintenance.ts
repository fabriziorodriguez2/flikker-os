/**
 * Modo mantenimiento de la web (panel, Mi Flikker, check-in y páginas públicas).
 *
 * - Activo por defecto; se apaga con `MAINTENANCE_MODE=0` en el despliegue o
 *   desplegando sin este cambio.
 * - Lo aplica el proxy ANTES de cualquier página o ruta: entrar por una ruta
 *   interna o con una sesión abierta no muestra nada de la aplicación, y no
 *   llega a ejecutarse ningún componente que lea datos privados.
 * - Páginas: HTTP 503 + `Retry-After`, sin caché y sin indexar. Rutas `/api`
 *   de la web: 503 JSON (no hay login, sesión ni datos). Archivos estáticos
 *   (logo, íconos, `_next/static`) siguen sirviéndose.
 * - La API, PostgreSQL, los webhooks y los procesos programados NO dependen de
 *   esto: viven en otro servicio y siguen funcionando.
 */

/** Fecha pública de regreso (no reactiva nada sola: hay que apagar el modo). */
export const MAINTENANCE_RETRY_AFTER = "Fri, 01 Jan 2027 03:00:00 GMT";

/**
 * ENCENDIDO por defecto (no hay acceso a la configuración del despliegue):
 * basta con desplegar este código. Se apaga con `MAINTENANCE_MODE=0` (o
 * `false`/`off`) o desplegando sin este cambio. No se apaga solo por fecha:
 * el regreso se decide verificando que el servicio esté listo.
 */
export function maintenanceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = env.MAINTENANCE_MODE?.trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "off");
}

/**
 * Lo que sigue funcionando durante el mantenimiento:
 *  - archivos públicos con extensión (logo, favicon, íconos, `widget.js`);
 *  - el widget de reseñas embebido en sitios de comercios (`/api/widget`),
 *    para no romper sitios de terceros; muestra solo reseñas públicas.
 */
/**
 * El healthcheck de Railway llega con este host (no se puede usar desde
 * internet: el edge enruta por dominio). Si viera el 503, Railway daría el
 * despliegue por fallido y mantendría la versión anterior.
 */
export function isPlatformHealthcheck(host: string | null): boolean {
  return (host ?? "").split(":")[0].toLowerCase() === "healthcheck.railway.app";
}

export function passesMaintenance(pathname: string): boolean {
  if (pathname.startsWith("/_next/")) return true;
  if (pathname === "/api/widget" || pathname.startsWith("/api/widget/")) return true;
  return /^\/[A-Za-z0-9._/-]+\.(?:svg|png|jpe?g|webp|ico|gif|woff2?|js|txt|webmanifest)$/.test(pathname) && !pathname.startsWith("/api/");
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function maintenanceHtml(supportWhatsApp: string | null): string {
  const wa = supportWhatsApp?.replace(/\D/g, "");
  const contact = wa
    ? `<p class="contact">¿Necesitás ayuda? <a href="https://wa.me/${escape(wa)}?text=${encodeURIComponent("Hola, necesito ayuda con Flikker")}" rel="noopener">Escribinos por WhatsApp</a></p>`
    : "";
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#000441">
<title>Flikker · Volvemos el 1.º de enero de 2027</title>
<link rel="icon" href="/icon.svg">
<style>
:root{--navy:#000441;--violet:#9188F5;--amber:#FAAB4B;--ink:#F4F3FF;--muted:#C9C6F2}
*{box-sizing:border-box;margin:0}
html,body{min-height:100%;background:var(--navy);color:var(--ink)}
body{font-family:Montserrat,"Segoe UI",system-ui,-apple-system,Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased;display:flex;min-height:100dvh;
 background:radial-gradient(60rem 40rem at 85% -10%,rgba(145,136,245,.35),transparent 60%),radial-gradient(40rem 30rem at -10% 110%,rgba(250,171,75,.18),transparent 60%),var(--navy)}
main{margin:auto;width:100%;max-width:640px;padding:max(48px,env(safe-area-inset-top)) max(24px,env(safe-area-inset-right)) max(48px,env(safe-area-inset-bottom)) max(24px,env(safe-area-inset-left))}
.logo{height:34px;width:auto;display:block}
.eyebrow{margin-top:56px;display:inline-flex;align-items:center;gap:10px;font-size:13px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--amber);box-shadow:0 0 0 6px rgba(250,171,75,.18)}
h1{margin-top:18px;font-size:clamp(34px,7vw,54px);line-height:1.05;font-weight:800;letter-spacing:-.03em;text-wrap:balance}
.lead{margin-top:20px;font-size:clamp(16px,2.4vw,19px);line-height:1.6;color:var(--muted);max-width:34em}
.date{margin-top:36px;display:inline-block;padding:16px 22px;border-radius:18px;background:rgba(145,136,245,.14);border:1px solid rgba(145,136,245,.45);font-size:clamp(18px,3vw,22px);font-weight:700}
.date strong{color:var(--amber);font-weight:800}
.thanks{margin-top:40px;font-size:16px;font-weight:600}
.contact{margin-top:14px;font-size:14px;color:var(--muted)}
.contact a{color:var(--ink);font-weight:700;text-underline-offset:3px}
.contact a:focus-visible{outline:3px solid var(--amber);outline-offset:3px;border-radius:4px}
</style>
</head>
<body>
<main>
<img class="logo" src="/flikker-wordmark-white.svg" alt="Flikker" width="140" height="34">
<p class="eyebrow"><span class="dot" aria-hidden="true"></span>En mantenimiento</p>
<h1>Estamos preparando algo nuevo.</h1>
<p class="lead">Flikker no estará disponible temporalmente mientras trabajamos en mejoras para nuestros comercios y clientes.</p>
<p class="date">Volvemos el <strong>1.º de enero de 2027</strong>.</p>
<p class="thanks">Gracias por acompañarnos. Nos vemos pronto.</p>
${contact}
</main>
</body>
</html>`;
}

export const MAINTENANCE_HEADERS = {
  "Retry-After": MAINTENANCE_RETRY_AFTER,
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
} as const;
