import { CredentialCipher, CredentialKeyError } from './credential-cipher';

/**
 * C4.1 — Configuración de la vinculación con Mercado Pago (docs/commerce-c4-mercadopago.md §6).
 *
 * Variables (ninguna con valor por defecto que parezca lista para producción):
 *  - COMMERCE_MP_MODE: off (por defecto) | simulated | live.
 *      simulated: OAuth simulado, para desarrollo y tests. Prohibido con NODE_ENV=production.
 *      live: OAuth real de Mercado Pago. Requiere la app de Mercado Pago de Flikker.
 *  - COMMERCE_MP_ENVIRONMENT: test (por defecto) | production. Una instalación
 *      opera UN entorno; las cuentas guardadas recuerdan el suyo y nunca se mezclan.
 *  - COMMERCE_MP_PRODUCTION_ENABLED=1: requerido además para production (en C4.1 no se usa).
 *  - COMMERCE_MP_CLIENT_ID / COMMERCE_MP_CLIENT_SECRET (live): de la app de Mercado
 *      Pago del entorno. Solo en el gestor de secretos del despliegue.
 *  - COMMERCE_MP_REDIRECT_URI (live; en simulated hay uno local por defecto): URL
 *      estática registrada en la app, en el panel central (nunca en un subdominio de tienda).
 *  - COMMERCE_MP_TOKEN_KEYS: "id:hex64[,id:hex64…]" claves AES-256 para cifrar tokens.
 *  - COMMERCE_MP_TOKEN_KEY_ID: id de la clave activa (las demás solo descifran: rotación).
 *  - COMMERCE_MP_OAUTH_TEST_TOKEN=1 (opcional): pide credenciales sandbox (`test_token=true`).
 *      Pendiente de validar: Orders API no acepta credenciales TEST-.
 *
 * Mal configurado no tira la API abajo: la vinculación queda "no disponible"
 * con un motivo (igual que el seguimiento sin secreto en C3.5).
 */

export const MP_CONFIG = Symbol('MP_CONFIG');

export type MpMode = 'SIMULATED' | 'LIVE';
export type MpEnv = 'TEST' | 'PRODUCTION';

export interface MpConfig {
  available: boolean;
  /** Motivo cuando no está disponible (para logs y el panel, sin secretos). */
  reason: string | null;
  mode: MpMode | null;
  environment: MpEnv;
  clientId: string | null;
  clientSecret: string | null;
  redirectUri: string | null;
  testToken: boolean;
  cipher: CredentialCipher | null;
}

export const SIMULATED_REDIRECT_URI =
  'http://localhost:3000/dashboard/commerce/pagos/mercadopago/callback';

export function mpConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MpConfig {
  const environment: MpEnv =
    (env.COMMERCE_MP_ENVIRONMENT ?? 'test').toLowerCase() === 'production'
      ? 'PRODUCTION'
      : 'TEST';
  const base: MpConfig = {
    available: false,
    reason: null,
    mode: null,
    environment,
    clientId: null,
    clientSecret: null,
    redirectUri: null,
    testToken: env.COMMERCE_MP_OAUTH_TEST_TOKEN === '1',
    cipher: null,
  };
  const off = (reason: string): MpConfig => ({ ...base, reason });

  const rawMode = (env.COMMERCE_MP_MODE ?? 'off').toLowerCase();
  if (rawMode === 'off' || rawMode === '') return off('DISABLED');
  if (rawMode !== 'simulated' && rawMode !== 'live') return off('INVALID_MODE');
  const mode: MpMode = rawMode === 'live' ? 'LIVE' : 'SIMULATED';

  if (mode === 'SIMULATED' && env.NODE_ENV === 'production') {
    return off('SIMULATED_IN_PRODUCTION');
  }
  if (environment === 'PRODUCTION') {
    if (env.COMMERCE_MP_PRODUCTION_ENABLED !== '1') {
      return off('PRODUCTION_NOT_ENABLED');
    }
    if (mode === 'SIMULATED') return off('SIMULATED_IN_PRODUCTION');
  }

  let cipher: CredentialCipher;
  try {
    cipher = CredentialCipher.fromEnv(env);
  } catch (error) {
    return off(
      error instanceof CredentialKeyError ? error.code : 'TOKEN_KEYS_INVALID',
    );
  }

  if (mode === 'LIVE') {
    const clientId = env.COMMERCE_MP_CLIENT_ID?.trim() || null;
    const clientSecret = env.COMMERCE_MP_CLIENT_SECRET?.trim() || null;
    const redirectUri = env.COMMERCE_MP_REDIRECT_URI?.trim() || null;
    if (!clientId || !clientSecret) return off('CLIENT_CREDENTIALS_MISSING');
    if (!redirectUri || !isSafeRedirect(redirectUri, env)) {
      return off('REDIRECT_URI_INVALID');
    }
    return {
      ...base,
      available: true,
      mode,
      clientId,
      clientSecret,
      redirectUri,
      cipher,
    };
  }

  const redirectUri =
    env.COMMERCE_MP_REDIRECT_URI?.trim() || SIMULATED_REDIRECT_URI;
  return { ...base, available: true, mode, redirectUri, cipher };
}

/**
 * La vuelta del OAuth termina en el panel central: https (salvo localhost en
 * desarrollo), sin query ni fragmento (Mercado Pago exige una URL estática),
 * en el MISMO host que el panel (WEB_BASE_URL) y nunca en un subdominio de
 * tienda (COMMERCE_STORE_DOMAIN): las sesiones no se comparten con tiendas.
 */
export function isSafeRedirect(uri: string, env: NodeJS.ProcessEnv): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.search || url.hash || url.username || url.password) return false;
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const dev = env.NODE_ENV !== 'production';
  if (url.protocol !== 'https:' && !(local && dev)) return false;
  if (!url.pathname.endsWith('/mercadopago/callback')) return false;
  if (local && dev) return true;
  const panelHost = hostOf(env.WEB_BASE_URL) ?? hostOf(env.APP_PUBLIC_URL);
  if (!panelHost || url.hostname !== panelHost) return false;
  const storeRoot = env.COMMERCE_STORE_DOMAIN?.trim().toLowerCase();
  if (
    storeRoot &&
    url.hostname !== storeRoot &&
    url.hostname.endsWith(`.${storeRoot}`)
  ) {
    // Un panel bajo el dominio de tiendas solo vale si es el host exacto del panel.
    return (
      url.hostname === panelHost && !isStoreLike(url.hostname, storeRoot, env)
    );
  }
  return true;
}

function hostOf(value: string | undefined): string | null {
  try {
    return value ? new URL(value).hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Subdominios reservados que nunca son tiendas (ver subdomain.ts). */
function isStoreLike(host: string, storeRoot: string, env: NodeJS.ProcessEnv) {
  const label = host.slice(0, -(storeRoot.length + 1));
  const reserved = (env.COMMERCE_PANEL_SUBDOMAINS ?? 'app,panel,www')
    .split(',')
    .map((s) => s.trim());
  return !reserved.includes(label);
}
