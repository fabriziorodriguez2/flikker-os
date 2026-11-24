// C5.4 — Recorrido "Sumá esta compra a Mi Flikker" en la tienda demo local:
//   invitado compra → el comercio cobra y completa → seguimiento → código
//   SIMULADO al celular declarado → vínculo → sello (C5.1).
//   Además: regalo sin celular propio (no reclamable), regalo con celular
//   propio (el código va a quien compró, nunca a quien recibe), compra ya
//   vinculada, código incorrecto, celular y axe.
//
// Mismas garantías que walkthrough-c53.cjs (guard.cjs): base autorizada, lock,
// limpieza solo de lo propio (también si el proceso se cae), diagnósticos sin
// secretos. Uso:
//   E2E_ALLOWED_DBS=flikker_e2e_demo node e2e/commerce/walkthrough-c54.cjs <playwright> <axe.min.js> <capturas> <buzón-otp>
'use strict';
const fs = require('fs');
const { Run, CriticalStepFailed, sanitizeErrorBody, safeUrl } = require('./guard.cjs');

const pw = require(process.argv[2]);
const axePath = process.argv[3];
const out = process.argv[4];
const outbox = process.argv[5];
const CENTRAL = 'http://localhost:3100';
const STORE = 'http://cafelaesquina.localhost:3100';
const SUB = 'cafelaesquina';
const CAFE = '2cfb980d-af4d-41f0-b684-57b2a87d57d6';
fs.mkdirSync(out, { recursive: true });

const run = new Run({ db: 'flikker_e2e_demo' });
const sql = (q) => run.sql(q);
const report = { run: run.id, axe: {}, overflow: {}, notes: [], failures: [], errors: [] };
const note = (s) => (report.notes.push(s), console.log('-', s));
const check = (ok, s) => {
  note(`${ok ? 'OK ' : 'FALLA '} ${s}`);
  if (!ok) report.failures.push(s);
  return ok;
};
const mustCheck = (ok, s) => {
  if (!check(ok, s)) throw new CriticalStepFailed(s);
};

/** Celulares de prueba únicos de esta corrida (nunca reales: prefijo 0996/0997/0998 + reloj). */
let n = 0;
function testPhone() {
  const local = `099${6 + (n % 3)}${String(Date.now() + n++).slice(-5)}`;
  const e164 = `+598${local.slice(1)}`;
  run.ownPhone(e164);
  return { local, e164, last3: local.slice(-3) };
}

/** Último código del buzón simulado para ese celular (nunca se imprime). */
function lastCode(e164) {
  const lines = fs.existsSync(outbox) ? fs.readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean) : [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const r = JSON.parse(lines[i]);
    if (r.phone === e164) return r.code;
  }
  return null;
}
const codesSentTo = (e164) =>
  (fs.existsSync(outbox) ? fs.readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean) : []).filter((l) => JSON.parse(l).phone === e164).length;

(async () => {
  const storeId = sql(`select id from commerce_stores where subdomain='${SUB}'`);
  const original = {
    status: sql(`select status from commerce_stores where id='${storeId}'`),
    hours: sql(`select coalesce(order_hours::text,'null') from commerce_stores where id='${storeId}'`),
    stamps: sql(`select loyalty_stamps_enabled from commerce_stores where id='${storeId}'`),
    orders: Number(sql(`select count(*) from commerce_orders where business_id='${CAFE}'`)),
  };
  note(`corrida ${run.id} · tienda ${original.status} · pedidos previos ${original.orders}`);

  const cleanup = run.onAbort(() => {
    try {
      sql(`update commerce_stores set status='${original.status}', loyalty_stamps_enabled=${original.stamps === 't'}, order_hours=${original.hours === 'null' ? 'null' : `'${original.hours.replace(/'/g, "''")}'::jsonb`} where id='${storeId}'`);
      const removed = run.deleteOwnOrders();
      const phones = [...run.created.phones].map((p) => `'${p}'`).join(',') || "''";
      sql(`delete from flikker_account_verifications where phone_e164 in (${phones})`);
      const cust = `select id from "Customer" where "businessId"='${CAFE}' and phone_e164 in (${phones})`;
      sql(`delete from benefit_participations where customer_id in (${cust})`);
      sql(`delete from customer_reward_goals where customer_id in (${cust})`);
      sql(`delete from "Customer" where id in (${cust})`);
      sql(`delete from flikker_accounts where phone_e164 in (${phones})`);
      const after = Number(sql(`select count(*) from commerce_orders where business_id='${CAFE}'`));
      check(after === original.orders, `limpieza: ${removed} pedidos propios borrados; pedidos previos intactos (${after}/${original.orders})`);
      note(`restaurado: ${sql(`select status||'|'||loyalty_stamps_enabled from commerce_stores where id='${storeId}'`)}`);
    } catch (e) {
      report.failures.push(`limpieza: ${String(e.message).slice(0, 200)}`);
    }
  });

  const browser = await pw.chromium.launch();
  const placed = [];

  function instrument(page, tag) {
    page.on('pageerror', (e) => report.errors.push(`${tag} pageerror @ ${safeUrl(page.url())}: ${e.message.slice(0, 160)}`));
    page.on('console', (m) => {
      if (m.type() !== 'error' || /favicon|Failed to load resource.*(404|401|400|409)/.test(m.text())) return;
      report.errors.push(`${tag} console @ ${safeUrl(page.url())}: ${m.text().replace(/\s+/g, ' ').replace(/[A-Za-z0-9_-]{24,}/g, '[oculto]').slice(0, 220)}`);
    });
    page.on('response', async (r) => {
      const url = r.url();
      if (/checkout\/place/.test(url)) {
        try {
          const id = JSON.parse(await r.text())?.order?.id;
          if (id) (run.ownOrder(id), placed.push(id));
        } catch {}
      }
      // Diagnóstico seguro de errores (el 404 intermitente de C5.2 incluido).
      if (r.status() >= 400 && /\/api\/storefront\//.test(url) && !/\/claim\/confirm$/.test(new URL(url).pathname)) {
        const text = await r.text().catch(() => '');
        let storeStatus = '?';
        try {
          storeStatus = sql(`select status from commerce_stores where id='${storeId}'`);
        } catch {}
        run.record({ tag, method: r.request().method(), url: safeUrl(url).replace(/\/orders\/[A-Za-z0-9_-]{43}/, '/orders/[token]'), status: r.status(), requestId: r.headers()['x-request-id'] || null, body: sanitizeErrorBody(text), storeStatus });
      }
    });
  }

  async function audit(p, name) {
    report.overflow[name] = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await p.addScriptTag({ path: axePath });
    report.axe[name] = await p.evaluate(async () => {
      // eslint-disable-next-line no-undef
      const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } });
      return r.violations.flatMap((v) => v.nodes.map((nd) => `${v.id} ${nd.target}`));
    });
  }
  const shot = (p, name, full = true) => p.screenshot({ path: `${out}/${name}.png`, fullPage: full });

  async function settle(p) {
    await p.waitForTimeout(400);
    await p.waitForFunction(() => {
      const dl = document.querySelector('aside dl[aria-busy]');
      return !dl || dl.getAttribute('aria-busy') === 'false';
    }, null, { timeout: 30000 });
  }
  const cont = async (p, name = 'Continuar') => {
    await p.waitForFunction((t) => [...document.querySelectorAll('section button')].some((x) => x.textContent?.trim() === t && !x.disabled), name, { timeout: 30000 });
    await p.getByRole('button', { name, exact: true }).click();
  };
  const waitStep = (p, re) => p.waitForFunction((src) => new RegExp(src).test(document.querySelector('section h2[tabindex="-1"]')?.textContent || ''), re.source, { timeout: 30000 });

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

  /** Compra como invitado. `gift` = { recipient, own? }. Devuelve { id, trackUrl }. */
  async function buy(p, who, opts = {}) {
    await toCheckout(p);
    if (opts.gift) {
      await p.getByLabel('Para otra persona').check();
      await p.getByLabel('Nombre de quien recibe o retira').fill('Bruno Destinatario');
      await p.getByLabel('Celular de quien recibe o retira').fill(opts.gift.recipient.local);
      if (opts.gift.own) await p.getByLabel(/Tu celular/).fill(opts.gift.own.local);
      if (opts.shotStep1) {
        // Fuera del puntero y pasada la transición de la selección.
        await p.mouse.move(5, 5);
        await p.waitForTimeout(500);
        await shot(p, opts.shotStep1, false);
        await audit(p, opts.shotStep1);
      }
    } else {
      await p.getByLabel('Para mí').check();
      await p.getByLabel('Nombre').fill('Ana Compradora');
      await p.getByLabel('Tu celular').fill(who.local);
    }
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
    const res = p.waitForResponse((r) => /checkout\/place/.test(r.url()), { timeout: 60000 });
    await p.locator('section button[aria-describedby]').filter({ hasText: /Confirmar pedido/ }).click();
    const r = await res;
    for (let i = 0; i < 20 && placed.length === before; i++) await p.waitForTimeout(100);
    mustCheck(r.status() === 201 && placed.length === before + 1, `confirmar pedido → ${r.status()} (rid ${r.headers()['x-request-id'] || '-'})`);
    const link = p.getByRole('link', { name: 'Seguir mi pedido' });
    await link.waitFor({ timeout: 60000 });
    const href = await link.getAttribute('href');
    return { id: placed[placed.length - 1], trackUrl: new URL(href, STORE).toString() };
  }

  async function openClaim(p, trackUrl) {
    await p.goto(trackUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await p.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 60000 });
  }

  try {
    const allDay = JSON.stringify(Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ open: '00:00', close: '24:00' }]])));
    sql(`update commerce_stores set status='ACTIVE', loyalty_stamps_enabled=true, order_hours='${allDay}'::jsonb where id='${storeId}'`);

    // ── Comercio (para completar y cobrar) ──
    const panelCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const panel = await panelCtx.newPage();
    instrument(panel, 'panel');
    await panel.goto(`${CENTRAL}/login`, { waitUntil: 'networkidle', timeout: 180000 });
    await panel.fill('input[type=email]', 'demo@flikker.local');
    await panel.fill('input[type=password]', 'Demo1234!');
    const loginRes = panel.waitForResponse((r) => r.url().endsWith('/api/auth/login'), { timeout: 180000 });
    await panel.click('button[type=submit]');
    mustCheck((await loginRes).status() === 200, 'panel: login del comercio');
    await panel.evaluate((id) => fetch('/api/auth/select-business', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ businessId: id }) }), CAFE);
    const api = (path, method = 'GET', body) =>
      panel.evaluate(([pt, m, b]) => fetch(pt, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then((r) => r.status), [path, method, body]);
    async function completeAndPay(orderId) {
      const version = () => Number(sql(`select version from commerce_orders where id='${orderId}'`));
      for (const action of ['ACCEPT', 'START_PREPARING', 'MARK_READY', 'MARK_PICKED_UP']) {
        mustCheck((await api(`/api/proxy/commerce/orders/${orderId}/actions`, 'POST', { action, version: version() })) === 200, `comercio: ${action}`);
      }
      mustCheck((await api(`/api/proxy/commerce/orders/${orderId}/payment/cash`, 'POST')) === 200, 'comercio: cobro en efectivo');
      mustCheck((await api(`/api/proxy/commerce/orders/${orderId}/actions`, 'POST', { action: 'COMPLETE', version: version() })) === 200, 'comercio: completar');
    }

    // ── 1. Escritorio: invitado "para mí" → completa y cobra → reclamo → sello ──
    const desk = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await desk.newPage();
    instrument(page, 'escritorio');
    const ana = testPhone();
    await toCheckout(page);
    check(await page.getByRole('group', { name: '¿Para quién es el pedido?' }).isVisible(), 'checkout: pregunta "¿Para quién es el pedido?"');
    check(!(await page.getByLabel('Para mí').isChecked()) && !(await page.getByLabel('Para otra persona').isChecked()), 'D1: nada preseleccionado');
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Elegí para quién es el pedido' }).waitFor({ timeout: 15000 });
    check(true, 'D1: sin elegir no se avanza');
    await audit(page, 'checkout-sin-elegir');
    await page.getByLabel('Para otra persona').check();
    await page.getByLabel('Nombre de quien recibe o retira').fill('Bruno');
    await page.getByLabel('Para mí').check();
    check((await page.getByLabel('Nombre').inputValue()) === '', 'D1: cambiar de modalidad no arrastra los datos de la otra');
    await shot(page, '01-checkout-para-mi', false);
    await audit(page, 'checkout-para-mi');
    const o1 = await run.critical('compra invitado', () => buy(page, ana));
    check(sql(`select ordered_for||'|'||coalesce(purchaser_phone_e164,'') from commerce_orders where id='${o1.id}'`) === `SELF|${ana.e164}`, 'pedido: comprador declarado = celular de contacto');
    await completeAndPay(o1.id);
    let pending = '';
    for (let i = 0; i < 20 && !pending; i++) {
      await page.waitForTimeout(1000);
      pending = sql(`select status||'|'||reason from commerce_loyalty_credits where order_id='${o1.id}'`);
    }
    check(pending === 'PENDING|GUEST_ORDER', `antes del reclamo: sello en espera de vínculo (${pending})`);

    await openClaim(page, o1.trackUrl);
    const box = page.getByRole('region', { name: 'Sumá esta compra a Mi Flikker' });
    await box.waitFor({ timeout: 60000 });
    check(await box.getByText('Si cumple las condiciones del comercio, suma un sello').isVisible(), 'seguimiento: no promete el sello');
    await shot(page, '02-seguimiento-disponible');
    await audit(page, 'seguimiento-disponible');
    await box.getByRole('button', { name: 'Sumar a Mi Flikker' }).click();
    const masked = await page.getByText(/el celular que dejaste como tuyo al comprar/).textContent();
    check(masked.includes(`••• ${ana.last3}`) && !masked.includes(ana.local), 'confirmación: celular enmascarado del comprador');
    await shot(page, '03-confirmar', false);
    const sentBefore = codesSentTo(ana.e164);
    await page.getByRole('button', { name: 'Sí, mandame el código' }).click();
    await page.getByLabel('Código de 6 números').waitFor({ timeout: 30000 });
    check(await page.getByRole('button', { name: /Pedir otro código en/ }).isDisabled(), 'reenvío: contador visible y bloqueado');
    check(codesSentTo(ana.e164) === sentBefore + 1, 'código SIMULADO al celular declarado (sin WhatsApp)');
    const code1 = lastCode(ana.e164);
    await page.getByLabel('Código de 6 números').fill(code1 === '000000' ? '111111' : '000000');
    await page.getByRole('button', { name: 'Sumar a Mi Flikker' }).click();
    await page.getByRole('alert').filter({ hasText: 'El código no es correcto' }).waitFor({ timeout: 30000 });
    check(true, 'código incorrecto: mensaje claro');
    await shot(page, '04-codigo-incorrecto', false);
    await audit(page, 'codigo-incorrecto');
    await page.getByLabel('Código de 6 números').fill(code1);
    await page.getByRole('button', { name: 'Sumar a Mi Flikker' }).click();
    await page.getByRole('heading', { name: '¡Listo! Sumaste esta compra a Mi Flikker' }).waitFor({ timeout: 60000 });
    check(await page.getByText(/Sumaste un sello en/).isVisible(), 'resultado: sello acreditado');
    check(await page.getByText(/Comprobante RC-[0-9A-Z]{8}/).isVisible(), 'resultado: comprobante del reclamo');
    check(await page.getByRole('link', { name: 'Ir a Mi Flikker' }).isVisible(), 'resultado: ir a Mi Flikker');
    await shot(page, '05-sello-acreditado');
    await audit(page, 'sello-acreditado');
    const credit = sql(`select status||'|'||coalesce(unlock_evaluated_at::text,'') from commerce_loyalty_credits where order_id='${o1.id}'`);
    check(credit.startsWith('CREDITED|') && credit.split('|')[1] !== '', `C5.1: sello CREDITED y desbloqueo evaluado`);
    check(sql(`select count(*) from commerce_order_claims where order_id='${o1.id}'`) === '1', 'comprobante único en la base');
    check(sql(`select count(*) from "Customer" where "businessId"='${CAFE}' and phone_e164='${ana.e164}'`) === '1', 'un solo Customer');

    // Ya vinculada: cualquiera con el enlace ve que ya está, sin poder reclamar.
    const other = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const op = await other.newPage();
    instrument(op, 'otro-navegador');
    await openClaim(op, o1.trackUrl);
    await op.getByRole('region', { name: 'Esta compra ya está en Mi Flikker' }).waitFor({ timeout: 60000 });
    check(!(await op.getByRole('button', { name: 'Sumar a Mi Flikker' }).count()), 'ya vinculada: otro navegador no puede reclamarla');
    await shot(op, '06-ya-vinculada', false);

    // ── 2. Regalo sin celular propio: no se puede reclamar; nada al destinatario ──
    const bruno = testPhone();
    const g1 = await run.critical('regalo sin celular propio', () => buy(page, null, { gift: { recipient: bruno }, shotStep1: '07-checkout-para-otra-persona' }));
    check(sql(`select ordered_for||'|'||coalesce(purchaser_phone_e164,'-') from commerce_orders where id='${g1.id}'`) === 'OTHER|-', 'regalo: el contacto NO quedó como comprador');
    await openClaim(page, g1.trackUrl);
    const giftBox = page.getByRole('region', { name: 'Sumá esta compra a Mi Flikker' });
    await giftBox.getByText('para otra persona sin dejar un celular propio').waitFor({ timeout: 60000 });
    check(!(await giftBox.getByRole('button').count()), 'regalo sin celular propio: sin botón de reclamo');
    check(codesSentTo(bruno.e164) === 0, 'regalo: ningún código al destinatario');
    await shot(page, '08-regalo-no-reclamable', false);
    await audit(page, 'regalo-no-reclamable');

    // ── 3. Regalo con celular propio: el código va a quien compró ──
    const carla = testPhone();
    const diego = testPhone();
    const g2 = await run.critical('regalo con celular propio', () => buy(page, null, { gift: { recipient: diego, own: carla } }));
    check(sql(`select ordered_for||'|'||purchaser_phone_e164||'|'||buyer_phone_e164 from commerce_orders where id='${g2.id}'`) === `OTHER|${carla.e164}|${diego.e164}`, 'regalo: comprador = celular propio; contacto = destinatario');
    await openClaim(page, g2.trackUrl);
    const g2box = page.getByRole('region', { name: 'Sumá esta compra a Mi Flikker' });
    await g2box.getByRole('button', { name: 'Sumar a Mi Flikker' }).click();
    const g2text = await page.getByText(/el celular que dejaste como tuyo al comprar/).textContent();
    check(g2text.includes(`••• ${carla.last3}`) && !g2text.includes(`••• ${diego.last3}`), 'regalo: el código se ofrece al celular de quien compró, no al del destinatario');
    await page.getByRole('button', { name: 'Sí, mandame el código' }).click();
    await page.getByLabel('Código de 6 números').waitFor({ timeout: 30000 });
    check(codesSentTo(diego.e164) === 0, 'regalo: el destinatario no recibió ningún código');
    await page.getByLabel('Código de 6 números').fill(lastCode(carla.e164));
    await page.getByRole('button', { name: 'Sumar a Mi Flikker' }).click();
    await page.getByRole('heading', { name: '¡Listo! Sumaste esta compra a Mi Flikker' }).waitFor({ timeout: 60000 });
    check(await page.getByText('Compra vinculada, pendiente de completarse').isVisible(), 'sin completar: vinculada, sello pendiente (no prometido)');
    check(sql(`select c.phone_e164 from commerce_orders o join "Customer" c on c.id=o.customer_id where o.id='${g2.id}'`) === carla.e164, 'regalo: vinculado a quien compró');
    await shot(page, '09-pendiente-de-completarse', false);

    // ── 4. Celular ──
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const m = await mobile.newPage();
    instrument(m, 'celular');
    const eva = testPhone();
    const o3 = await run.critical('compra celular', () => buy(m, eva));
    await completeAndPay(o3.id);
    await m.waitForTimeout(2500);
    await openClaim(m, o3.trackUrl);
    const mbox = m.getByRole('region', { name: 'Sumá esta compra a Mi Flikker' });
    await mbox.waitFor({ timeout: 60000 });
    await shot(m, '10-celular-disponible');
    await audit(m, 'celular-disponible');
    await mbox.getByRole('button', { name: 'Sumar a Mi Flikker' }).click();
    await m.getByRole('button', { name: 'Sí, mandame el código' }).click();
    await m.getByLabel('Código de 6 números').waitFor({ timeout: 30000 });
    await shot(m, '11-celular-codigo', false);
    await audit(m, 'celular-codigo');
    await m.getByLabel('Código de 6 números').fill(lastCode(eva.e164));
    await m.getByRole('button', { name: 'Sumar a Mi Flikker' }).click();
    await m.getByRole('heading', { name: '¡Listo! Sumaste esta compra a Mi Flikker' }).waitFor({ timeout: 60000 });
    check(await m.getByText(/Sumaste un sello en/).isVisible(), 'celular: sello acreditado');
    await shot(m, '12-celular-sello');
    await audit(m, 'celular-sello');
    check(!(await m.evaluate(() => document.documentElement.outerHTML)).includes(eva.e164), 'celular: el celular completo nunca está en el HTML');
  } catch (e) {
    report.failures.push(`detenido: ${e.message}`);
    console.error(e instanceof CriticalStepFailed ? `DETENIDO: ${e.message}` : e);
  } finally {
    cleanup();
    report.diagnostics = run.diagnostics;
    fs.writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ failures: report.failures, errors: report.errors, axe: report.axe, overflow: report.overflow, diagnostics: run.diagnostics }, null, 2));
    await browser.close();
  }
})();
