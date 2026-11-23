// Guardas para los recorridos E2E de Commerce que tocan una base local.
//
// Reglas (C5.3, después del pedido demo borrado en la corrida de C5.2):
//  - solo bases dedicadas y autorizadas explícitamente (E2E_ALLOWED_DBS);
//  - nunca en producción, nunca contra un host que no sea el contenedor local;
//  - una sola corrida a la vez por base (lock con O_EXCL);
//  - solo se borran registros creados por ESTA corrida (registro propio,
//    ids validados): nunca "el último pedido";
//  - si un paso crítico falla, la corrida se detiene;
//  - los diagnósticos nunca guardan OTP, cookies, tokens ni datos personales.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DB_NAME = /^flikker_(e2e|ci)_[a-z0-9_]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTAINER = /^flikker-postgres$/;

class UnsafeTarget extends Error {}
class CriticalStepFailed extends Error {}

/** Lanza si la base o el entorno no son de prueba y autorizados. */
function assertSafeTarget({ db, container, env = process.env }) {
  if (env.NODE_ENV === 'production') throw new UnsafeTarget('NODE_ENV=production');
  if (!CONTAINER.test(container || '')) throw new UnsafeTarget(`contenedor no permitido: ${container}`);
  if (!DB_NAME.test(db || '')) throw new UnsafeTarget(`base no es de prueba: ${db}`);
  const allowed = String(env.E2E_ALLOWED_DBS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!allowed.includes(db)) throw new UnsafeTarget(`base no autorizada en E2E_ALLOWED_DBS: ${db}`);
  // Una DATABASE_URL en el entorno que apunte a otro host es señal de que la
  // terminal está configurada contra algo real: no se corre.
  if (env.DATABASE_URL) {
    let host = '';
    try {
      host = new URL(env.DATABASE_URL).hostname;
    } catch {
      throw new UnsafeTarget('DATABASE_URL ilegible');
    }
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new UnsafeTarget(`DATABASE_URL apunta a ${host}`);
  }
  return true;
}

/** Lock exclusivo por base: dos corridas simultáneas se pisarían la limpieza. */
function acquireLock(db, dir = os.tmpdir()) {
  const file = path.join(dir, `flikker-e2e-${db}.lock`);
  const tryCreate = () => {
    const fd = fs.openSync(file, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
  };
  try {
    tryCreate();
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const pid = Number(fs.readFileSync(file, 'utf8'));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {}
    if (alive && pid !== process.pid) throw new UnsafeTarget(`otra corrida (pid ${pid}) usa ${db}`);
    fs.unlinkSync(file);
    tryCreate();
  }
  return () => {
    try {
      fs.unlinkSync(file);
    } catch {}
  };
}

const SECRET_KEYS = /token|code|otp|cookie|session|secret|password|verifier|challenge|state|phone|email|name|address/i;

/** Saca de un cuerpo de error todo lo que no sea diagnóstico seguro. */
function sanitizeErrorBody(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { raw: '(no JSON)', length: String(text || '').length };
  }
  if (!body || typeof body !== 'object') return { raw: typeof body };
  const out = {};
  for (const k of ['statusCode', 'code', 'message', 'requestId']) {
    if (body[k] === undefined) continue;
    if (k === 'code' && typeof body[k] === 'string' && !/^[A-Z_]{2,64}$/.test(body[k])) continue;
    out[k] = typeof body[k] === 'string' ? maskDigits(body[k]).slice(0, 160) : body[k];
  }
  out.keys = Object.keys(body).filter((k) => !SECRET_KEYS.test(k)).sort();
  // La API (filtro de Nest) siempre manda statusCode + path; la ruta de la web, solo message.
  out.origin = 'statusCode' in body && 'path' in body ? 'api' : 'web-route';
  return out;
}

function maskDigits(s) {
  return String(s).replace(/\d{6,}/g, (m) => `${'•'.repeat(m.length - 3)}${m.slice(-3)}`);
}

/**
 * URL sin query (ahí podrían viajar code/state) y sin segmentos con forma de
 * token (el enlace de seguimiento `/pedido/{token}` ES la llave del pedido).
 */
function safeUrl(u) {
  try {
    const x = new URL(u);
    return `${x.host}${x.pathname.replace(/\/[A-Za-z0-9_-]{32,}(?=\/|$)/g, '/[token]')}`;
  } catch {
    return '(url inválida)';
  }
}

/**
 * Una corrida: id de correlación, registro de lo creado y borrado limitado a
 * eso. `sql` ejecuta contra el contenedor local ya validado.
 */
class Run {
  constructor({ db, container = 'flikker-postgres', env = process.env, lockDir }) {
    assertSafeTarget({ db, container, env });
    this.db = db;
    this.container = container;
    this.id = `e2e-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    this.created = { orders: new Set(), phones: new Set() };
    this.diagnostics = [];
    this.release = acquireLock(db, lockDir);
  }

  sql(q) {
    return execFileSync('docker', ['exec', this.container, 'psql', '-U', 'postgres', '-d', this.db, '-v', 'ON_ERROR_STOP=1', '-tAc', q], {
      encoding: 'utf8',
    }).trim();
  }

  ownOrder(id) {
    if (!UUID.test(String(id))) throw new Error(`id de pedido inválido: ${id}`);
    this.created.orders.add(id);
  }

  ownPhone(e164) {
    if (!/^\+598\d{8}$/.test(String(e164))) throw new Error('teléfono de prueba inválido');
    this.created.phones.add(e164);
  }

  /** Borra SOLO pedidos registrados por esta corrida. */
  deleteOwnOrders() {
    const ids = [...this.created.orders];
    if (!ids.length) return 0;
    const list = ids.map((id) => `'${id}'`).join(',');
    this.sql(`delete from commerce_orders where id in (${list})`);
    return ids.length;
  }

  /** Paso crítico: si falla, la corrida se detiene (después corre la limpieza propia). */
  async critical(name, fn) {
    try {
      return await fn();
    } catch (e) {
      throw new CriticalStepFailed(`${name}: ${e && e.message ? maskDigits(e.message).slice(0, 300) : e}`);
    }
  }

  /**
   * Limpieza garantizada: corre una sola vez, en el `finally` normal o si el
   * proceso se cae (rechazo no manejado, excepción, Ctrl+C). `fn` tiene que
   * ser síncrona (usa `sql`, que es síncrono).
   */
  onAbort(fn) {
    let done = false;
    this.cleanup = () => {
      if (done) return;
      done = true;
      try {
        fn();
      } finally {
        this.release();
      }
    };
    const abort = (why) => (e) => {
      console.error(`ABORTADO (${why}): ${e && e.message ? maskDigits(e.message).slice(0, 300) : e}`);
      this.cleanup();
      process.exit(1);
    };
    process.once('unhandledRejection', abort('rechazo no manejado'));
    process.once('uncaughtException', abort('excepción'));
    process.once('SIGINT', abort('interrumpido'));
    return this.cleanup;
  }

  record(entry) {
    this.diagnostics.push({ at: new Date().toISOString(), run: this.id, ...entry });
  }
}

module.exports = {
  Run,
  UnsafeTarget,
  CriticalStepFailed,
  assertSafeTarget,
  acquireLock,
  sanitizeErrorBody,
  safeUrl,
  maskDigits,
};
