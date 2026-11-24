// C5.3 — Recorrido "Continuar con Mi Flikker" con dos dominios locales:
//   host central  http://localhost:3100            (Mi Flikker, flk_account)
//   tienda        http://cafelaesquina.localhost:3100 (flk_store_session / flk_store_auth)
// Sin DNS: Chromium resuelve *.localhost a 127.0.0.1.
//
// Seguridad del recorrido (guard.cjs):
//   - solo bases autorizadas en E2E_ALLOWED_DBS (contenedor local);
//   - lock por base, id de corrida para correlación;
//   - solo se borran registros creados por esta corrida (ids devueltos por la API
//     y el teléfono de prueba generado acá); nunca "el último pedido";
//   - un paso crítico que falla detiene la corrida (y corre la limpieza propia);
//   - diagnósticos de errores HTTP sin OTP, cookies, tokens ni datos personales.
//
// La sesión central de prueba se crea directo en la base local (no se manda
// ningún OTP ni WhatsApp). Uso:
//   E2E_ALLOWED_DBS=flikker_e2e_demo node e2e/commerce/walkthrough-c53.cjs <playwright> <axe.min.js> <capturas>
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const { Run, CriticalStepFailed, sanitizeErrorBody, safeUrl } = require('./guard.cjs');

const pw = require(process.argv[2]);
const axePath = process.argv[3];
const out = process.argv[4];
const CENTRAL = 'http://localhost:3100';
const STORE = 'http://cafelaesquina.localhost:3100';
const SUB = 'cafelaesquina';
const CAFE = '2cfb980d-af4d-41f0-b684-57b2a87d57d6';
const STORE_NAME_RE = /Caf/;
fs.mkdirSync(out, { recursive: true });

const run = new Run({ db: 'flikker_e2e_demo' });
const sql = (q) => run.sql(q);
const report = { run: run.id, axe: {}, overflow: {}, notes: [], failures: [], errors: [], secrets: [] };
const note = (s) => (report.notes.push(s), console.log('-', s));
const check = (ok, s) => {
  note(`${ok ? 'OK ' : 'FALLA '} ${s}`);
  if (!ok) report.failures.push(s);
  return ok;
};
const mustCheck = (ok, s) => {
  if (!check(ok, s)) throw new CriticalStepFailed(s);
};

(async () => {
  const storeId = sql(`select id from commerce_stores where subdomain='${SUB}'`);
  const original = {
    status: sql(`select status from commerce_stores where id='${storeId}'`),
    hours: sql(`select coalesce(order_hours::text,'null') from commerce_stores where id='${storeId}'`),
    stamps: sql(`select loyalty_stamps_enabled from commerce_stores where id='${storeId}'`),
    orders: Number(sql(`select count(*) from commerce_orders where business_id='${CAFE}'`)),
  };
  note(`corrida ${run.id} · tienda ${original.status} · pedidos previos ${original.orders}`);

  // Persona de prueba con sesión central abierta (creada en la base local).
  const phoneLocal = `0996${String(Date.now()).slice(-5)}`;
  const phoneE164 = `+598${phoneLocal.slice(1)}`;
  run.ownPhone(phoneE164);
  const centralToken = crypto.randomBytes(32).toString('base64url');
  const accountId = crypto.randomUUID();

  // Restaurar la tienda demo y borrar SOLO lo creado por esta corrida. Corre
  // en el finally y también si el proceso se cae (guard.onAbort).
  const cleanup = run.onAbort(() => {
    try {
      sql(`update commerce_stores set status='${original.status}', loyalty_stamps_enabled=${original.stamps === 't'}, order_hours=${original.hours === 'null' ? 'null' : `'${original.hours.replace(/'/g, "''")}'::jsonb`} where id='${storeId}'`);
      const removed = run.deleteOwnOrders();
      sql(`delete from commerce_buyer_sessions where flikker_account_id='${accountId}'`);
      sql(`delete from commerce_buyer_auth_codes where flikker_account_id='${accountId}'`);
      const cust = `select id from "Customer" where "businessId"='${CAFE}' and phone_e164='${phoneE164}'`;
      sql(`delete from benefit_participations where customer_id in (${cust})`);
      sql(`delete from customer_reward_goals where customer_id in (${cust})`);
      sql(`delete from "Customer" where id in (${cust})`);
      sql(`delete from flikker_accounts where id='${accountId}' and phone_e164='${phoneE164}'`);
      const after = Number(sql(`select count(*) from commerce_orders where business_id='${CAFE}'`));
      check(after === original.orders, `limpieza: ${removed} pedidos propios borrados; pedidos previos intactos (${after}/${original.orders})`);
      note(`restaurado: ${sql(`select status||'|'||loyalty_stamps_enabled from commerce_stores where id='${storeId}'`)}`);
    } catch (e) {
      report.failures.push(`limpieza: ${String(e.message).slice(0, 200)}`);
    }
  });

  const browser = await pw.chromium.launch();
  const hunted = [centralToken];
  const secretsToHunt = () => hunted;
  const seenCodes = new Set();

  /** Instrumenta una página: errores HTTP con diagnóstico seguro; secretos en respuestas. */
  function instrument(page, tag) {
    page.on('pageerror', (e) => report.errors.push(`${tag} pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/favicon|Failed to load resource.*(404|401|400)/.test(m.text())) {
        // Página sin query (ahí puede viajar code/state) + el detalle del aviso.
        // Valores de 43+ caracteres base64url (state, códigos, tokens) nunca van al reporte.
        const detail = m.text().replace(/\s+/g, ' ').replace(/[A-Za-z0-9_-]{24,}/g, '[oculto]');
        const hint = (detail.match(/[+-]\s*\w+[=:][^+-]{0,120}/g) || []).slice(0, 4).join(' | ');
        report.errors.push(`${tag} console @ ${safeUrl(page.url())}: ${detail.slice(0, 160)}${hint ? ` … ${hint}` : ''}`);
      }
    });
    page.on('request', (r) => {
      try {
        const u = new URL(r.url());
        if (u.pathname.endsWith('/cuenta/vuelta') && u.searchParams.get('code')) seenCodes.add(u.searchParams.get('code'));
      } catch {}
    });
    page.on('response', async (r) => {
      const url = r.url();
      if (!/localhost:3100/.test(url)) return;
      const status = r.status();
      const type = r.headers()['content-type'] || '';
      if (status >= 400 && /\/api\/|\/cuenta\//.test(url)) {
        const text = await r.text().catch(() => '');
        let storeStatus = '?';
        let activeSessions = '?';
        try {
          storeStatus = sql(`select status from commerce_stores where id='${storeId}'`);
          activeSessions = sql(`select count(*) from commerce_buyer_sessions where flikker_account_id='${accountId}' and revoked_at is null`);
        } catch {}
        run.record({
          tag,
          method: r.request().method(),
          url: safeUrl(url),
          status,
          requestId: r.headers()['x-request-id'] || null,
          body: sanitizeErrorBody(text),
          storeStatus,
          activeBuyerSessions: activeSessions,
          cleanupRunning: false,
        });
      }
      if (/text\/html|application\/json/.test(type) && status < 300) {
        const text = await r.text().catch(() => '');
        for (const s of [...secretsToHunt(), ...seenCodes]) if (s && text.includes(s)) report.secrets.push(`${tag}: secreto en ${safeUrl(url)}`);
      }
    });
  }

  async function audit(p, name) {
    report.overflow[name] = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await p.addScriptTag({ path: axePath });
    report.axe[name] = await p.evaluate(async () => {
      // eslint-disable-next-line no-undef
      const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } });
      return r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target}`));
    });
  }

  /** Sin tokens ni códigos en el almacenamiento del navegador ni en document.cookie. */
  async function noSecretsInBrowser(p, name) {
    const dump = await p.evaluate(() => JSON.stringify({ c: document.cookie, l: { ...localStorage }, s: { ...sessionStorage }, h: document.documentElement.outerHTML }));
    const leaks = [...secretsToHunt(), ...seenCodes].filter((s) => s && dump.includes(s));
    check(leaks.length === 0, `${name}: sin sesión central ni código en HTML/cookies JS/storage`);
    check(!/flk_store_session|flk_store_auth|flk_account/.test(JSON.parse(dump).c), `${name}: las cookies de sesión no son legibles por JS`);
  }

  try {
    const allDay = JSON.stringify(Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]])));
    sql(`update commerce_stores set status='ACTIVE', loyalty_stamps_enabled=true, order_hours='${allDay}'::jsonb where id='${storeId}'`);
    sql(`insert into flikker_accounts (id, phone_e164, updated_at) values ('${accountId}', '${phoneE164}', now())`);
    const hash = crypto.createHash('sha256').update(centralToken).digest('hex');
    sql(`insert into flikker_account_sessions (id, flikker_account_id, token_hash, expires_at) values ('${crypto.randomUUID()}', '${accountId}', '${hash}', now() + interval '1 day')`);

    // ── Escritorio: persona con sesión central ──
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.addCookies([{ name: 'flk_account', value: centralToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    instrument(page, 'escritorio');
    const placed = [];
    page.on('response', async (r) => {
      if (!/checkout\/place/.test(r.url())) return;
      const text = await r.text().catch(() => '');
      try {
        const id = JSON.parse(text)?.order?.id;
        if (id) (run.ownOrder(id), placed.push(id));
      } catch {}
    });
    const shot = (p, n, full = true) => p.screenshot({ path: `${out}/${n}.png`, fullPage: full });

    async function toCheckout(p) {
      await p.goto(`${STORE}/p/medialuna-de-manteca`, { waitUntil: 'domcontentloaded', timeout: 180000 });
      await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /Agregar al carrito/.test(x.textContent || '') && !x.disabled), null, { timeout: 120000 });
      await p.getByRole('button', { name: /Agregar al carrito/ }).click();
      const sheet = p.getByRole('dialog', { name: 'Tu carrito' });
      await sheet.waitFor({ timeout: 15000 });
      await sheet.getByRole('link', { name: 'Continuar con la compra' }).click();
      await p.getByRole('heading', { name: 'Finalizar compra' }).waitFor({ timeout: 120000 });
      await settle(p);
    }
    async function settle(p) {
      await p.waitForTimeout(400);
      await p.waitForFunction(() => {
        const dl = document.querySelector('aside dl[aria-busy]');
        return !dl || dl.getAttribute('aria-busy') === 'false';
      }, null, { timeout: 30000 });
    }
    const cont = async (p, name = 'Continuar') => {
      await p.waitForFunction((n) => [...document.querySelectorAll('section button')].some((x) => x.textContent?.trim() === n && !x.disabled), name, { timeout: 30000 });
      await p.getByRole('button', { name, exact: true }).click();
    };
    const waitStep = (p, re) => p.waitForFunction((src) => new RegExp(src).test(document.querySelector('section h2[tabindex="-1"]')?.textContent || ''), re.source, { timeout: 30000 });

    /** Recotización con la respuesta demorada: axe con el estado de carga activo. */
    async function auditWhileQuoting(p, name) {
      await p.route('**/checkout/quote', async (route) => {
        await new Promise((r) => setTimeout(r, 3000));
        // Si ya se quitó la intercepción, la ruta pudo resolverse sola.
        await route.continue().catch(() => undefined);
      });
      // Recarga con la cotización demorada: el resumen queda recalculando.
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.getByRole('heading', { name: 'Finalizar compra' }).waitFor({ timeout: 60000 });
      const busy = await p
        .waitForFunction(() => document.querySelector('aside dl[aria-busy="true"]'), null, { timeout: 5000 })
        .then(() => true)
        .catch(() => false);
      check(busy, `${name}: el resumen quedó en estado de carga`);
      check(await p.getByText('Actualizando precios…').first().isVisible(), `${name}: indicador "Actualizando precios…" visible`);
      const opacity = await p.evaluate(() => getComputedStyle(document.querySelector('aside dl[aria-busy]')).opacity);
      check(opacity === '1', `${name}: los importes mantienen opacidad 1 durante la carga (${opacity})`);
      await audit(p, name);
      await p.unroute('**/checkout/quote');
      await settle(p);
    }

    async function finishAndPlace(p) {
      await cont(p);
      await waitStep(p, /2\. Entrega/);
      await settle(p);
      await p.getByText('Retiro en el local').click();
      await cont(p);
      await waitStep(p, /3\. Retiro/);
      await cont(p);
      await waitStep(p, /4\. Pago/);
      await settle(p);
      await p.getByText('Efectivo al retirar').click();
      await cont(p, 'Revisar el pedido');
      await waitStep(p, /5\. Resumen/);
      await settle(p);
      const before = placed.length;
      const placeResponse = p.waitForResponse((r) => /checkout\/place/.test(r.url()), { timeout: 60000 });
      await p.locator('section button[aria-describedby]').filter({ hasText: /Confirmar pedido/ }).click();
      const res = await placeResponse;
      // Esperar a que el listener registre el id devuelto (nunca tomar "el último pedido").
      for (let i = 0; i < 20 && placed.length === before; i++) await p.waitForTimeout(100);
      mustCheck(res.status() === 201 && placed.length === before + 1, `confirmar pedido → ${res.status()} (rid ${res.headers()['x-request-id'] || '-'})`);
      await p.getByRole('heading', { name: /Tu pedido #\d+|pedido #\d+ (está confirmado|creado)/ }).waitFor({ timeout: 60000 });
      return placed[placed.length - 1];
    }

    // 1. Checkout como invitado: aparece "Continuar con Mi Flikker".
    await run.critical('checkout', () => toCheckout(page));
    const connectLink = page.getByRole('link', { name: 'Continuar con Mi Flikker' });
    mustCheck(await connectLink.isVisible(), 'tienda: botón "Continuar con Mi Flikker" visible');
    check(await page.getByRole('button', { name: 'Ingresar con un código' }).isVisible(), 'tienda: el código sigue como alternativa');
    await shot(page, '01-tienda-continuar');
    await audit(page, 'tienda-invitado');
    await auditWhileQuoting(page, 'escritorio-recotizando');
    await shot(page, '01b-recotizando', false);

    // 2. "Continuar con Mi Flikker" → consentimiento en el host central.
    await connectLink.click();
    await page.waitForURL(/localhost:3100\/mi-flikker\/conectar\?/, { timeout: 120000 });
    const consentUrl = new URL(page.url());
    check(consentUrl.host === 'localhost:3100', 'redirige al host central');
    // Path=/cuenta: se busca entre todas las cookies del contexto.
    const auth = (await ctx.cookies()).find((c) => c.name === 'flk_store_auth' && c.domain === 'cafelaesquina.localhost');
    check(Boolean(auth && auth.httpOnly && auth.path === '/cuenta' && auth.domain === 'cafelaesquina.localhost' && auth.sameSite === 'Lax'), `flk_store_auth host-only, httpOnly, Lax, Path=/cuenta (${auth?.domain} ${auth?.path})`);
    check(Boolean(auth) && auth.expires > 0 && auth.expires - Date.now() / 1000 <= 600 + 5, 'flk_store_auth vence en 10 minutos');
    const verifier = auth?.value.split('.')[1];
    check(Boolean(verifier) && !page.url().includes(verifier), 'el code_verifier no viaja en la URL');
    await page.getByRole('heading', { name: STORE_NAME_RE }).waitFor({ timeout: 60000 });
    check(await page.getByText(/9•• ••• \d{3}/).first().isVisible(), 'consentimiento: identidad enmascarada');
    check(await page.getByText('no te suscribe a promociones', { exact: false }).isVisible(), 'consentimiento: aclara que no suscribe a promociones');
    await shot(page, '02-consentimiento');
    await audit(page, 'consentimiento');
    const frameHeaders = (await page.request.get(page.url())).headers();
    check(frameHeaders['x-frame-options'] === 'DENY' && /frame-ancestors 'none'/.test(frameHeaders['content-security-policy'] || ''), 'consentimiento: no se puede embeber (anti-clickjacking)');

    // 3. Confirmar → vuelve a la tienda identificada, URL limpia.
    await page.getByRole('button', { name: /^Continuar en / }).click();
    await page.waitForURL(`${STORE}/checkout`, { timeout: 120000 });
    check(page.url() === `${STORE}/checkout`, `vuelta a una URL limpia (${safeUrl(page.url())})`);
    await page.getByRole('heading', { name: 'Ingresaste con Mi Flikker' }).waitFor({ timeout: 60000 });
    check(true, 'identificada en la tienda sin volver a ingresar un código');
    const storeCookies = await ctx.cookies(STORE);
    const sess = storeCookies.find((c) => c.name === 'flk_store_session');
    check(Boolean(sess && sess.httpOnly && sess.domain === 'cafelaesquina.localhost'), 'flk_store_session host-only httpOnly');
    check(!(await ctx.cookies()).some((c) => c.name === 'flk_store_auth'), 'flk_store_auth borrada al terminar');
    check(!storeCookies.some((c) => c.name === 'flk_account' && c.domain !== 'localhost'), 'la tienda nunca recibió flk_account');
    check(seenCodes.size === 1, 'un solo código emitido y usado');
    await page.getByLabel('Para mí').check();
    const prefilled = await page.getByLabel('Tu celular').inputValue();
    check(prefilled === phoneLocal, `celular precargado (${prefilled ? 'sí' : 'no'})`);
    if (sess?.value) hunted.push(sess.value);
    await noSecretsInBrowser(page, 'tienda identificada');
    await shot(page, '03-identificada');
    await audit(page, 'tienda-identificada');
    const codeRow = sql(`select count(*)||'|'||count(consumed_at) from commerce_buyer_auth_codes where flikker_account_id='${accountId}'`);
    check(codeRow === '1|1', `código consumido una vez en la base (${codeRow})`);

    // 4. Compra vinculada.
    await page.getByLabel('Nombre').fill('Ana Conectada');
    const orderId = await run.critical('compra vinculada', () => finishAndPlace(page));
    await shot(page, '04-pedido-confirmado');
    const [customerId, linkedAccount] = sql(`select coalesce(customer_id,'')||'|'||coalesce(flikker_account_id,'') from commerce_orders where id='${orderId}'`).split('|');
    mustCheck(Boolean(customerId) && linkedAccount === accountId, 'pedido vinculado a la cuenta conectada');
    check(sql(`select count(*) from "Customer" where "businessId"='${CAFE}' and phone_e164='${phoneE164}'`) === '1', 'un solo Customer para la persona');

    // 5. Comercio: aceptar → preparar → listo → retirado → cobro → completar → sello.
    const panelCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const panel = await panelCtx.newPage();
    instrument(panel, 'panel');
    await panel.goto(`${CENTRAL}/login`, { waitUntil: 'networkidle', timeout: 180000 });
    await panel.fill('input[type=email]', 'demo@flikker.local');
    await panel.fill('input[type=password]', 'Demo1234!');
    // Se espera la respuesta del login (no la URL): con varios negocios y sin
    // uno activo, la raíz /dashboard rebota a /login (comportamiento del panel,
    // ajeno a C5.3); se elige el negocio explícitamente abajo.
    const loginRes = panel.waitForResponse((r) => r.url().endsWith('/api/auth/login'), { timeout: 180000 });
    await panel.click('button[type=submit]');
    mustCheck((await loginRes).status() === 200, 'panel: login del comercio');
    await panel.evaluate((id) => fetch('/api/auth/select-business', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ businessId: id }) }), CAFE);
    const api = (p, method = 'GET', body) =>
      panel.evaluate(([p, m, b]) => fetch(p, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then(async (r) => ({ status: r.status })), [p, method, body]);
    const version = () => Number(sql(`select version from commerce_orders where id='${orderId}'`));
    for (const action of ['ACCEPT', 'START_PREPARING', 'MARK_READY', 'MARK_PICKED_UP']) {
      const r = await api(`/api/proxy/commerce/orders/${orderId}/actions`, 'POST', { action, version: version() });
      mustCheck(r.status === 200, `comercio: ${action} (${r.status})`);
    }
    mustCheck((await api(`/api/proxy/commerce/orders/${orderId}/payment/cash`, 'POST')).status === 200, 'comercio: cobro en efectivo');
    mustCheck((await api(`/api/proxy/commerce/orders/${orderId}/actions`, 'POST', { action: 'COMPLETE', version: version() })).status === 200, 'comercio: completar');
    let credit = '';
    for (let i = 0; i < 25 && !credit.startsWith('CREDITED'); i++) {
      await panel.waitForTimeout(1500);
      credit = sql(`select status||'|'||coalesce(unlock_evaluated_at::text,'') from commerce_loyalty_credits where order_id='${orderId}'`);
    }
    check(credit.startsWith('CREDITED|') && credit.split('|')[1] !== '', `sello acreditado por C5.1 (${credit.split('|')[0] || 'sin crédito'})`);
    await panel.goto(`${CENTRAL}/dashboard/customers/${customerId}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
    await panel.waitForTimeout(3500);
    await shot(panel, '05-panel-cliente');

    // 6. Mi Flikker → Cuenta → Tiendas conectadas → Desconectar.
    await page.goto(`${CENTRAL}/mi-flikker?tab=cuenta`, { waitUntil: 'domcontentloaded', timeout: 180000 });
    const section = page.getByRole('region', { name: 'Tiendas conectadas' });
    await section.getByText(STORE_NAME_RE).first().waitFor({ timeout: 60000 });
    check(await section.getByText(/Conectada · desde el/).first().isVisible(), 'Tiendas conectadas: comercio, fecha y estado');
    check(await section.getByText(/Última actividad/).first().isVisible(), 'Tiendas conectadas: última actividad');
    await section.scrollIntoViewIfNeeded();
    await shot(page, '06-tiendas-conectadas');
    await audit(page, 'mi-flikker-cuenta');
    await section.getByRole('button', { name: /^Desconectar Caf/ }).click();
    await section.getByText(/Desconectada · desde el/).first().waitFor({ timeout: 30000 });
    check(sql(`select count(*) from commerce_buyer_sessions where flikker_account_id='${accountId}' and revoked_at is null`) === '0', 'revocada en el servidor');
    await toCheckout(page);
    await page.getByRole('link', { name: 'Continuar con Mi Flikker' }).waitFor({ timeout: 60000 });
    check(true, 'la tienda ya no la reconoce (aunque la cookie siga en su dominio)');

    // 7. Cancelar en el consentimiento.
    await page.getByRole('link', { name: 'Continuar con Mi Flikker' }).click();
    await page.waitForURL(/\/mi-flikker\/conectar\?/, { timeout: 60000 });
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await page.waitForURL(`${STORE}/checkout?miflikker=cancelado`, { timeout: 60000 });
    await page.getByText('Cancelaste la conexión con Mi Flikker').waitFor({ timeout: 30000 });
    check(!(await ctx.cookies()).some((c) => c.name === 'flk_store_auth'), 'cancelar borra flk_store_auth');
    await shot(page, '07-cancelado', false);

    // 8. state manipulado / código inventado: error, sin sesión.
    await page.goto(`${STORE}/cuenta/vuelta?code=${'C'.repeat(43)}&state=${'S'.repeat(43)}`, { waitUntil: 'domcontentloaded' });
    check(page.url() === `${STORE}/checkout?miflikker=error`, 'state manipulado → error sin canje');

    // 9. Sin sesión central: el ingreso existente de Mi Flikker (sin enviar códigos).
    const anon = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const a = await anon.newPage();
    instrument(a, 'sin-sesion');
    await toCheckout(a);
    await a.getByRole('link', { name: 'Continuar con Mi Flikker' }).click();
    await a.waitForURL(/\/mi-flikker\/conectar\?/, { timeout: 60000 });
    await a.getByText('Una tienda te pidió continuar con Mi Flikker').waitFor({ timeout: 60000 });
    check(true, 'sin sesión central: se ofrece el ingreso de Mi Flikker y se vuelve a la conexión');
    await shot(a, '08-sin-sesion-central', false);

    // 10. Invitado sigue comprando.
    await toCheckout(a);
    await a.getByLabel('Para mí').check();
    await a.getByLabel('Nombre').fill('Invitado C53');
    await a.getByLabel('Tu celular').fill('099 000 333');
    const guestPlaced = placed.length;
    a.on('response', async (r) => {
      if (!/checkout\/place/.test(r.url())) return;
      try {
        const id = JSON.parse(await r.text())?.order?.id;
        if (id) (run.ownOrder(id), placed.push(id));
      } catch {}
    });
    await run.critical('compra invitado', () => finishAndPlace(a));
    const guestId = placed[guestPlaced];
    check(sql(`select coalesce(customer_id,'') from commerce_orders where id='${guestId}'`) === '', 'compra como invitado: sin vínculo');

    // ── Celular ──
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await mobile.addCookies([{ name: 'flk_account', value: centralToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    const m = await mobile.newPage();
    instrument(m, 'celular');
    await toCheckout(m);
    await auditWhileQuoting(m, 'celular-recotizando');
    await m.getByRole('link', { name: 'Continuar con Mi Flikker' }).click();
    await m.waitForURL(/\/mi-flikker\/conectar\?/, { timeout: 60000 });
    await m.getByRole('button', { name: /^Continuar en / }).waitFor({ timeout: 60000 });
    await shot(m, '09-celular-consentimiento');
    await audit(m, 'celular-consentimiento');
    await m.getByRole('button', { name: /^Continuar en / }).click();
    await m.waitForURL(`${STORE}/checkout`, { timeout: 120000 });
    await m.getByRole('heading', { name: 'Ingresaste con Mi Flikker' }).waitFor({ timeout: 60000 });
    check(true, 'celular: conectada sin código');
    await noSecretsInBrowser(m, 'celular identificada');
    await shot(m, '10-celular-identificada');
    await audit(m, 'celular-identificada');
    check(report.secrets.length === 0, `ningún secreto en respuestas HTML/JSON (${report.secrets.length})`);
  } catch (e) {
    report.failures.push(`detenido: ${e.message}`);
    console.error(e instanceof CriticalStepFailed ? `DETENIDO: ${e.message}` : e);
  } finally {
    cleanup();
    report.diagnostics = run.diagnostics;
    fs.writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ failures: report.failures, errors: report.errors, secrets: report.secrets, axe: report.axe, overflow: report.overflow, diagnostics: run.diagnostics }, null, 2));
    await browser.close();
  }
})();
