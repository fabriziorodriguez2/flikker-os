import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

/**
 * C4.1 — Cifrado autenticado de credenciales de Mercado Pago en reposo.
 *
 *  - AES-256-GCM, IV aleatorio de 12 bytes, tag de 16.
 *  - AAD obligatoria: ata el texto cifrado a SU fila, campo y entorno
 *    (`conn:<id>:access:TEST`). Copiar el token cifrado de un comercio a otra
 *    fila, a otro campo o a otro entorno no descifra.
 *  - Anillo de claves: COMMERCE_MP_TOKEN_KEYS="k1:<hex64>,k2:<hex64>" y
 *    COMMERCE_MP_TOKEN_KEY_ID=k2. Se cifra con la activa; se descifra con la
 *    que indique el sobre. Rotar = agregar una clave, activarla y re-cifrar
 *    (MercadoPagoAccountsService.rotateEncryption); después retirar la vieja.
 *  - Las claves viven fuera del repositorio (gestor de secretos del despliegue).
 *
 * Formato: `v1.<keyId>.<iv>.<tag>.<ciphertext>` (base64url).
 */

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID = /^[a-z0-9_-]{1,32}$/i;

export class CredentialKeyError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'CredentialKeyError';
  }
}

/** No se pudo descifrar (clave retirada, AAD distinta, dato alterado). Sin detalles. */
export class CredentialDecryptError extends Error {
  constructor() {
    super('CREDENTIAL_DECRYPT_FAILED');
    this.name = 'CredentialDecryptError';
  }
}

export class CredentialCipher {
  private constructor(
    private readonly keys: ReadonlyMap<string, Buffer>,
    readonly activeKeyId: string,
  ) {}

  static fromEnv(env: NodeJS.ProcessEnv): CredentialCipher {
    const raw = env.COMMERCE_MP_TOKEN_KEYS?.trim();
    const active = env.COMMERCE_MP_TOKEN_KEY_ID?.trim();
    if (!raw) throw new CredentialKeyError('TOKEN_KEYS_MISSING');
    if (!active) throw new CredentialKeyError('TOKEN_KEY_ID_MISSING');
    const keys = new Map<string, Buffer>();
    for (const part of raw.split(',')) {
      const [id, hex, ...rest] = part.trim().split(':');
      if (
        rest.length ||
        !id ||
        !KEY_ID.test(id) ||
        !/^[0-9a-f]{64}$/i.test(hex ?? '')
      ) {
        throw new CredentialKeyError('TOKEN_KEYS_INVALID');
      }
      if (keys.has(id)) throw new CredentialKeyError('TOKEN_KEYS_DUPLICATED');
      const key = Buffer.from(hex, 'hex');
      // Rechaza claves triviales (todo ceros, un byte repetido): parecen claves
      // pero no lo son. Las reales salen de `openssl rand -hex 32`.
      if (new Set(key).size < 8) throw new CredentialKeyError('TOKEN_KEY_WEAK');
      keys.set(id, key);
    }
    if (!keys.has(active)) throw new CredentialKeyError('TOKEN_KEY_ID_UNKNOWN');
    return new CredentialCipher(keys, active);
  }

  encrypt(plaintext: string, aad: string): string {
    if (!aad) throw new Error('AAD_REQUIRED');
    const key = this.keys.get(this.activeKeyId)!;
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    return [
      VERSION,
      this.activeKeyId,
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      ct.toString('base64url'),
    ].join('.');
  }

  decrypt(envelope: string, aad: string): string {
    try {
      const [version, keyId, iv, tag, ct, ...rest] = envelope.split('.');
      if (version !== VERSION || rest.length || !keyId) throw new Error();
      const key = this.keys.get(keyId);
      if (!key) throw new Error();
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(iv, 'base64url'),
        { authTagLength: TAG_BYTES },
      );
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(ct, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new CredentialDecryptError();
    }
  }

  keyIdOf(envelope: string): string | null {
    const [version, keyId] = envelope.split('.');
    return version === VERSION && keyId ? keyId : null;
  }

  needsRotation(envelope: string): boolean {
    return this.keyIdOf(envelope) !== this.activeKeyId;
  }
}

/** AAD de cada credencial guardada: fila + campo + entorno. */
export const tokenAad = (
  connectionId: string,
  field: 'access' | 'refresh',
  environment: string,
) => `conn:${connectionId}:${field}:${environment}`;

export const verifierAad = (stateHash: string) => `oauth-state:${stateHash}`;
