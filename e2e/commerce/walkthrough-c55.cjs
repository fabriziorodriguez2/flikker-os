// C5.5 — Recorrido "Mis compras" en Mi Flikker (base demo local): dos comercios,
// lista única, filtro, detalle histórico, sello efectivo / cubierto por visita /
// revertido / pendiente, compra reclamada, acceso ajeno, despublicado, vacío,
// seguimiento, teclado, celular y axe. Mismas garantías de guard.cjs.
// Uso: igual que walkthrough-c54.cjs.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const { Run, CriticalStepFailed, sanitizeErrorBody, safeUrl } = require('./guard.cjs');

const pw = require(process.argv[2]);
const axePath = process.argv[3];
const out = process.argv[4];
const outbox = process.argv[5];
const CENTRAL = 'http://localhost:3100';
const STORE = 'http://cafelaesquina.localhost:3100';
const SUB = 'cafelaesquina';
const ALM = 'b2000000-0000-4000-8000-000000000002';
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
      const cust = `select id from "Customer" where "businessId" in ('${CAFE}','${ALM}') and phone_e164 in (${phones})`;
      sql(`delete from visits where customer_id in (${cust})`);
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

    const almStore = sql(`select id from commerce_stores where business_id='${ALM}'`);
    const uuid = () => crypto.randomUUID();
    const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
    /** Persona con sesión central abierta (directo en la base: sin OTP). */
    function person() {
      const p = testPhone();
      const token = crypto.randomBytes(32).toString('base64url');
      const id = uuid();
      sql(`insert into flikker_accounts (id, phone_e164, updated_at) values ('${id}','${p.e164}',now())`);
      sql(`insert into flikker_account_sessions (id, flikker_account_id, token_hash, expires_at) values ('${uuid()}','${id}','${hash(token)}', now() + interval '1 day')`);
      return { ...p, id, token };
    }
    function customer(biz, who) {
      const id = uuid();
      sql(`insert into "Customer" (id,"businessId",name,phone_e164,flikker_account_id,"createdAt","updatedAt") values ('${id}','${biz}','Ana Compras','${who.e164}','${who.id}',now(),now())`);
      return id;
    }
    let num = 900000 + Math.floor(Math.random() * 90000);
    /** Pedido histórico vinculado (con su ítem de snapshot). El sello lo decide el worker real. */
    function history(biz, store, cust, acc, { days, status = 'COMPLETED', pay = 'PAID', total = 550, emit = true }) {
      const id = uuid();
      run.ownOrder(id);
      const at = `date_trunc('day', now()) - interval '${days} days' + interval '15 hours'`;
      const done = status === 'COMPLETED' ? at : 'null';
      sql(`insert into commerce_orders (id,business_id,store_id,number,idempotency_key,quote_hash,status,payment_status,payment_method,fulfillment,customer_id,flikker_account_id,buyer_linked_at,buyer_name,buyer_phone_e164,currency,subtotal,delivery_fee,total,store_snapshot,terms_version,withdrawal,placed_at,completed_at,paid_at,fulfilled_at,ordered_for,purchaser_phone_e164,updated_at)
        values ('${id}','${biz}','${store}',${++num},'${uuid()}','h','${status}','${pay}','CASH_ON_PICKUP','PICKUP','${cust}','${acc.id}',${at},'Ana','${acc.e164}','UYU',${total},0,${total},'{"address":"Avenida Brasil","city":"Montevideo"}','t','{}',${at},${done},${pay === 'PAID' ? at : 'null'},${done},'SELF','${acc.e164}',now())`);
      sql(`insert into commerce_order_items (id,order_id,business_id,position,product_name,variant_name,options,base_price,options_total,unit_price,quantity,line_total,snapshot) values ('${uuid()}','${id}','${biz}',0,'Medialuna histórica','Grande','[{"name":"Dulce de leche"}]',${total / 2},0,${total / 2},2,${total},'{}')`);
      if (emit) outbox_(id, biz, status === 'COMPLETED' ? 'order_completed' : 'order_accepted');
      return { id, number: num };
    }
    function outbox_(order, biz, type) {
      sql(`insert into commerce_order_outbox (id,business_id,order_id,type,dedupe_key,payload,status,attempts,available_at,created_at) values ('${uuid()}','${biz}','${order}','${type}','${order}:${type}','{}','PENDING',0,now(),now())`);
    }
    const creditOf = (id) => sql(`select coalesce((select status||'|'||reason from commerce_loyalty_credits where order_id='${id}'),'')`);
    async function waitCredit(id, re) {
      for (let i = 0; i < 30 && !re.test(creditOf(id)); i++) await panel.waitForTimeout(1000);
      return creditOf(id);
    }

    const ana = person();
    const cafeCust = customer(CAFE, ana);
    const almCust = customer(ALM, ana);
    const inc = sql(`select id from retention_incentive_definitions where business_id='${CAFE}' limit 1`);
    sql(`insert into customer_reward_goals (id,business_id,customer_id,incentive_definition_id,starting_visit_count,target_additional_visits,reason_code,segment_at_creation,activated_at,created_at,updated_at) values ('${uuid()}','${CAFE}','${cafeCust}','${inc}',0,10,'E2E','NEW',now()-interval '30 days',now()-interval '30 days',now())`);
    const eff = history(CAFE, storeId, cafeCust, ana, { days: 2 });
    const vis = history(CAFE, storeId, cafeCust, ana, { days: 4 });
    const ref = history(CAFE, storeId, cafeCust, ana, { days: 6 });
    const pend = history(CAFE, storeId, cafeCust, ana, { days: 0, status: 'PREPARING', pay: 'PENDING' });
    const alm = history(ALM, almStore, almCust, ana, { days: 3, total: 120 });
    for (let i = 0; i < 20; i++) history(CAFE, storeId, cafeCust, ana, { days: 20 + i, status: 'CANCELLED', pay: 'VOIDED', emit: false });
    for (const o of [eff, vis, ref]) mustCheck(/^CREDITED/.test(await waitCredit(o.id, /^CREDITED/)), `C5.1 acreditó (${creditOf(o.id)})`);
    const visDay = sql(`select local_day from commerce_loyalty_credits where order_id='${vis.id}'`);
    sql(`insert into visits (id,business_id,customer_id,occurred_at,visit_day_key,verification_type,created_at) values ('${uuid()}','${CAFE}','${cafeCust}','${visDay} 12:00:00','${visDay}','persistent_session',now())`);
    sql(`update commerce_orders set payment_status='REFUNDED', refunded_at=now() where id='${ref.id}'`);
    outbox_(ref.id, CAFE, 'refund_completed');
    mustCheck(/^REVERSED/.test(await waitCredit(ref.id, /^REVERSED/)), `C5.1 revirtió (${creditOf(ref.id)})`);

    // ── Compra reclamada: invitado real → completa → reclamo con código simulado ──
    const shopCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const shop = await shopCtx.newPage();
    instrument(shop, 'tienda');
    const claimed = await run.critical('compra invitado', () => buy(shop, ana));
    await completeAndPay(claimed.id);

    async function central(who, opts) {
      const ctx = await browser.newContext(opts);
      await ctx.addCookies([{ name: 'flk_account', value: who.token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
      const p = await ctx.newPage();
      instrument(p, opts.isMobile ? 'mf-celular' : 'mf-escritorio');
      return p;
    }
    const desk = { viewport: { width: 1366, height: 900 } };
    const p = await central(ana, desk);
    const list = p.getByRole('region', { name: 'Mis compras' });
    async function open(pg = p) {
      await pg.goto(`${CENTRAL}/mi-flikker?tab=compras`, { waitUntil: 'domcontentloaded', timeout: 180000 });
      await pg.locator('section[aria-label="Mis compras"][aria-busy="false"]').waitFor({ timeout: 60000 });
    }
    await open();
    const total = Number(sql(`select count(*) from commerce_orders where flikker_account_id='${ana.id}'`));
    check(!(await list.getByText(`Pedido #${sql(`select number from commerce_orders where id='${claimed.id}'`)} `).count()), 'invitado sin reclamar: no aparece');

    await openClaim(shop, claimed.trackUrl);
    await shop.getByRole('button', { name: 'Sumar a Mi Flikker' }).click();
    await shop.getByRole('button', { name: 'Sí, mandame el código' }).click();
    await shop.getByLabel('Código de 6 números').waitFor({ timeout: 30000 });
    await shop.getByLabel('Código de 6 números').fill(lastCode(ana.e164));
    await shop.getByRole('button', { name: 'Sumar a Mi Flikker' }).click();
    await shop.getByRole('heading', { name: '¡Listo! Sumaste esta compra a Mi Flikker' }).waitFor({ timeout: 60000 });

    // ── Lista única ──
    await open();
    const cards = () => list.locator('li').filter({ hasText: 'Pedido #' });
    check((await cards().count()) === 20, 'primera página: 20 compras');
    const card = (o) => list.locator('li').filter({ hasText: `Pedido #${o.number} ` });
    claimed.number = sql(`select number from commerce_orders where id='${claimed.id}'`);
    check(await card(claimed).getByText('Sumó un sello').isVisible(), 'reclamada: aparece y sumó un sello');
    check(await card(eff).getByText('Sumó un sello', { exact: true }).isVisible(), 'compra que suma sello');
    check(await card(vis).getByText('Sello del día por tu visita').isVisible(), 'cubierta por visita: no dice que sumó');
    check(await card(ref).getByText('Sello revertido').isVisible(), 'reembolsada: sello revertido');
    check(await card(pend).getByText('Sello pendiente').isVisible() && (await card(pend).getByText('Total a pagar').isVisible()), 'pendiente: sello pendiente y total a pagar');
    check(await card(alm).isVisible() && (await card(alm).getByText('Ir a la tienda').count()) === 0, 'comercio despublicado: en la lista, sin enlace a la tienda');
    check(await card(eff).getByRole('link', { name: /Ir a la tienda/ }).isVisible(), 'comercio publicado: enlace a la tienda');
    await shot(p, '01-lista');
    await audit(p, 'lista');
    await list.getByRole('button', { name: 'Ver más compras' }).click();
    await p.waitForFunction((n) => document.querySelectorAll('section[aria-label="Mis compras"] a[href^="/mi-flikker/compras/"]').length === n, total + 1, { timeout: 30000 });
    check(!(await list.getByRole('button', { name: 'Ver más compras' }).count()), `carga incremental completa (${total + 1})`);

    // ── Filtro ──
    const select = p.getByLabel('Comercio');
    check((await select.locator('option').first().textContent()) === 'Todos los comercios' && (await select.inputValue()) === '', 'filtro: "Todos los comercios" por defecto');
    await select.selectOption(ALM);
    await p.locator('section[aria-label="Mis compras"][aria-busy="false"]').waitFor();
    await p.waitForFunction(() => document.querySelectorAll('section[aria-label="Mis compras"] a[href^="/mi-flikker/compras/"]').length === 1, null, { timeout: 30000 });
    check(await card(alm).isVisible(), 'filtro por comercio');
    await shot(p, '02-filtro', false);

    // ── Detalle (con teclado) ──
    await open();
    const link = card(eff).getByRole('link', { name: /Ver detalle/ });
    await link.focus();
    check(await link.evaluate((el) => el === document.activeElement && getComputedStyle(el).boxShadow !== 'none'), 'teclado: foco visible en la compra');
    await p.keyboard.press('Enter');
    await p.waitForURL(`**/mi-flikker/compras/${eff.id}`, { timeout: 60000 });
    await p.getByRole('heading', { name: 'Productos' }).waitFor({ timeout: 60000 });
    for (const t of ['Medialuna histórica', 'Grande · Dulce de leche', '$ 275 c/u', 'Total pagado', 'Se agregó a tu tarjeta.']) check(await p.getByText(t).first().isVisible(), `detalle: ${t}`);
    check(await p.getByText('Esta compra no tiene un enlace de seguimiento vigente.').isVisible(), 'sin enlace: lo explica y el historial queda');
    await shot(p, '03-detalle');
    await audit(p, 'detalle');
    await p.goto(`${CENTRAL}/mi-flikker/compras/${ref.id}`, { waitUntil: 'domcontentloaded' });
    await p.getByText('Devolución hecha').waitFor({ timeout: 60000 });
    await shot(p, '04-reembolsada');
    await audit(p, 'reembolsada');
    await p.goto(`${CENTRAL}/mi-flikker/compras/${alm.id}`, { waitUntil: 'domcontentloaded' });
    await p.getByText('La tienda online no está disponible ahora').waitFor({ timeout: 60000 });
    check(true, 'detalle de comercio despublicado disponible');

    // ── Seguimiento ──
    await p.goto(`${CENTRAL}/mi-flikker/compras/${claimed.id}`, { waitUntil: 'domcontentloaded' });
    await p.getByText(/Comprobante RC-/).waitFor({ timeout: 60000 });
    const token = claimed.trackUrl.split('/').pop();
    check(!(await p.content()).includes(token), 'el token de seguimiento no está en el HTML');
    await shot(p, '05-reclamada');
    await p.getByRole('button', { name: 'Seguir el pedido' }).click();
    await p.waitForURL((u) => u.host === 'cafelaesquina.localhost:3100' && u.pathname === `/pedido/${token}`, { timeout: 60000 });
    check(true, 'seguimiento: abre el de la tienda');
    await p.goto(`${CENTRAL}/mi-flikker?tab=compras`, { waitUntil: 'domcontentloaded' });
    check(!(await p.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }) + document.cookie)).includes(token), 'el token no quedó en el navegador de Mi Flikker');
    sql(`update commerce_orders set tracking_token_expires_at=now()-interval '1 day' where id='${claimed.id}'`);
    await p.goto(`${CENTRAL}/mi-flikker/compras/${claimed.id}`, { waitUntil: 'domcontentloaded' });
    await p.getByText('El enlace de seguimiento ya venció').waitFor({ timeout: 60000 });
    check(!(await p.getByRole('button', { name: 'Seguir el pedido' }).count()), 'enlace vencido: sin botón, con historial');

    // ── Mis lugares ──
    await p.goto(`${CENTRAL}/mi-flikker/${CAFE}`, { waitUntil: 'domcontentloaded' });
    const prog = p.getByRole('region', { name: 'Tu progreso en detalle' });
    await prog.waitFor({ timeout: 60000 });
    const lines = (await prog.locator('dl').innerText()).replace(/\s+/g, ' ');
    check(/Visitas al local 1/.test(lines) && /Compras online 2/.test(lines), `Mis lugares: desglose real (${lines})`);
    check(await prog.getByRole('link', { name: 'Ir a la tienda online' }).isVisible(), 'Mis lugares: enlace a la tienda');
    await shot(p, '06-mis-lugares');

    // ── Otra cuenta y vacío ──
    const beto = person();
    const q = await central(beto, desk);
    await open(q);
    await q.getByText('Todavía no tenés compras online').waitFor({ timeout: 60000 });
    await shot(q, '07-vacio', false);
    await audit(q, 'vacio');
    await q.goto(`${CENTRAL}/mi-flikker/compras/${eff.id}`, { waitUntil: 'domcontentloaded' });
    await q.getByText('No encontramos esa compra').waitFor({ timeout: 60000 });
    const direct = await q.evaluate(([id, acc]) => Promise.all([fetch(`/api/mi-flikker/purchases/${id}`), fetch(`/api/mi-flikker/purchases?flikkerAccountId=${acc}`).then((r) => r.json())]).then(([a, b]) => [a.status, b.items.length]), [eff.id, ana.id]);
    check(direct[0] === 404 && direct[1] === 0, 'otra cuenta: 404 y lista vacía aunque pida la cuenta ajena');

    // ── Estado de carga y de error ──
    await p.route('**/api/mi-flikker/purchases?**', async (r) => {
      await new Promise((x) => setTimeout(x, 2500));
      await r.abort().catch(() => undefined);
    });
    await p.goto(`${CENTRAL}/mi-flikker?tab=compras`, { waitUntil: 'domcontentloaded' });
    await p.locator('section[aria-label="Mis compras"][aria-busy="true"]').waitFor({ timeout: 30000 });
    await audit(p, 'cargando');
    await p.getByText('No pudimos cargar tus compras').waitFor({ timeout: 30000 });
    await audit(p, 'error');
    await p.unroute('**/api/mi-flikker/purchases?**');
    await p.getByRole('button', { name: 'Probar de nuevo' }).click();
    await card(eff).waitFor({ timeout: 30000 });
    check(true, 'error: reintentar recupera la lista');

    // ── Celular ──
    const m = await central(ana, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await open(m);
    await m.getByText('Sumó un sello').first().waitFor({ timeout: 60000 });
    await shot(m, '08-celular-lista', false);
    await audit(m, 'celular-lista');
    await m.goto(`${CENTRAL}/mi-flikker/compras/${vis.id}`, { waitUntil: 'domcontentloaded' });
    await m.getByRole('heading', { name: 'Productos' }).waitFor({ timeout: 60000 });
    await shot(m, '09-celular-detalle');
    await audit(m, 'celular-detalle');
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
