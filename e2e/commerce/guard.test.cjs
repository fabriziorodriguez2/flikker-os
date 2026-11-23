// node --test e2e/commerce/guard.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { assertSafeTarget, acquireLock, sanitizeErrorBody, safeUrl, UnsafeTarget, Run } = require('./guard.cjs');

const ok = { db: 'flikker_e2e_demo', container: 'flikker-postgres', env: { E2E_ALLOWED_DBS: 'flikker_e2e_demo' } };

test('acepta solo una base de prueba autorizada', () => {
  assert.equal(assertSafeTarget(ok), true);
});

test('rechaza producción, bases no autorizadas y hosts remotos', () => {
  const bad = [
    { ...ok, env: { ...ok.env, NODE_ENV: 'production' } },
    { ...ok, db: 'postgres' },
    { ...ok, db: 'flikker_os' },
    { ...ok, db: 'flikker_e2e_other' },
    { ...ok, container: 'supabase' },
    { ...ok, env: { ...ok.env, DATABASE_URL: 'postgresql://u:p@db.example.supabase.co:5432/postgres' } },
    { ...ok, env: { ...ok.env, DATABASE_URL: 'no-es-url' } },
    { ...ok, env: {} },
  ];
  for (const t of bad) assert.throws(() => assertSafeTarget(t), UnsafeTarget, JSON.stringify(t));
});

test('acepta DATABASE_URL local', () => {
  assert.equal(assertSafeTarget({ ...ok, env: { ...ok.env, DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/flikker_e2e_demo' } }), true);
});

test('lock: una segunda corrida viva se rechaza; uno huérfano se recupera', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-'));
  const release = acquireLock('flikker_e2e_demo', dir);
  // Mismo proceso: se considera huérfano (pid propio) y se reemplaza.
  const file = path.join(dir, 'flikker-e2e-flikker_e2e_demo.lock');
  fs.writeFileSync(file, String(process.ppid || 1));
  if (process.ppid) assert.throws(() => acquireLock('flikker_e2e_demo', dir), UnsafeTarget);
  fs.writeFileSync(file, '99999999');
  const again = acquireLock('flikker_e2e_demo', dir);
  again();
  release();
  assert.equal(fs.existsSync(file), false);
});

test('diagnóstico: sin tokens, códigos ni teléfonos; distingue web y API', () => {
  const api = sanitizeErrorBody(
    JSON.stringify({ statusCode: 404, message: 'Tienda no disponible 099123456', path: '/x', requestId: 'r-1', code: 'STORE_NOT_AVAILABLE', token: 'abc', phone: '+59899' }),
  );
  assert.equal(api.origin, 'api');
  assert.equal(api.code, 'STORE_NOT_AVAILABLE');
  assert.equal(api.requestId, 'r-1');
  assert.ok(!JSON.stringify(api).includes('abc'));
  assert.ok(!JSON.stringify(api).includes('099123456'));
  assert.ok(!api.keys.includes('token') && !api.keys.includes('phone'));
  assert.equal(sanitizeErrorBody('{"message":"No encontrado"}').origin, 'web-route');
  assert.equal(sanitizeErrorBody('<html>').raw, '(no JSON)');
});

test('safeUrl quita la query (code/state)', () => {
  assert.equal(safeUrl('http://a.localhost:3100/cuenta/vuelta?code=SECRETO&state=X'), 'a.localhost:3100/cuenta/vuelta');
  // El token de seguimiento es la llave del pedido: nunca al reporte.
  const token = 'e6v55JFbCjEf8ln-YndQ02w1Z0f-nxejHHCLlMk7hcA';
  assert.equal(safeUrl(`http://a.localhost:3100/pedido/${token}`), 'a.localhost:3100/pedido/[token]');
  assert.equal(safeUrl(`http://a.localhost:3100/api/storefront/a/orders/${token}/claim/start`), 'a.localhost:3100/api/storefront/a/orders/[token]/claim/start');
});

test('Run: solo registra ids válidos y se niega a una base no autorizada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-'));
  assert.throws(() => new Run({ db: 'flikker_os', env: { E2E_ALLOWED_DBS: 'flikker_os' }, lockDir: dir }), UnsafeTarget);
  const run = new Run({ db: 'flikker_e2e_demo', env: ok.env, lockDir: dir });
  assert.throws(() => run.ownOrder("x' or 1=1 --"));
  assert.throws(() => run.ownPhone('+1 555'));
  run.ownOrder('2cc7ffa5-51d7-413c-bc94-e066f7870d1a');
  assert.equal(run.created.orders.size, 1);
  run.release();
});

test('onAbort: la limpieza corre una sola vez y libera el lock', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abort-'));
  const run = new Run({ db: 'flikker_e2e_demo', env: ok.env, lockDir: dir });
  let calls = 0;
  const cleanup = run.onAbort(() => calls++);
  cleanup();
  cleanup();
  assert.equal(calls, 1);
  assert.equal(fs.existsSync(path.join(dir, 'flikker-e2e-flikker_e2e_demo.lock')), false);
  process.removeAllListeners('unhandledRejection');
  process.removeAllListeners('uncaughtException');
  process.removeAllListeners('SIGINT');
});
