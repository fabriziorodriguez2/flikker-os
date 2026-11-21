const { randomBytes } = require('node:crypto');

const baseUrl = required('JARVIS_BASE_URL').replace(/\/$/, '');
const token = required('JARVIS_TOKEN');
const limitedToken = process.env.JARVIS_LIMITED_TOKEN;
const timeoutMs = positiveInt('JARVIS_SMOKE_TIMEOUT_MS', 10_000);
const maxResponseMs = positiveInt('JARVIS_SMOKE_MAX_RESPONSE_MS', 5_000);
const testRateLimit = process.env.JARVIS_SMOKE_RATE_LIMIT === 'true';

const forbiddenKeys = new Set([
  'email',
  'phone',
  'phoneE164',
  'birthday',
  'birthDate',
  'firstName',
  'lastName',
  'otp',
  'sessionToken',
  'refreshToken',
]);

async function main() {
  await expectStatus('disabled-or-auth-gate', '/health', undefined, [401, 503]);
  await expectStatus(
    'invalid-token',
    '/health',
    `fkj_${randomBytes(8).toString('hex')}_${randomBytes(32).toString('hex')}`,
    [401],
  );

  const health = await ok('health', '/health');
  assert(health.status === 'ok' && health.readOnly === true, 'health contract');

  const businesses = await ok(
    'businesses-page-1',
    '/businesses?page=1&pageSize=1',
  );
  assertPage(businesses, 1, 1, 'businesses');
  assertNoConsumerPii(businesses);

  await ok('metrics', `/metrics?${range(30)}&granularity=day`, assertAggregate);
  const subscriptions = await ok(
    'subscriptions-page-1',
    '/subscriptions?page=1&pageSize=1',
  );
  assertPage(subscriptions, 1, 1, 'subscriptions');
  assertNoConsumerPii(subscriptions);

  const billing = await ok('billing-page-1', '/billing?page=1&pageSize=1');
  assertPage(billing, 1, 1, 'billing');
  assert(
    billing.availability?.invoices === false &&
      billing.availability?.confirmedPayments === false,
    'billing must not invent unavailable SaaS invoices or payments',
  );
  await ok('product', '/product');

  const businessId = businesses.data?.[0]?.id;
  if (businessId) {
    const encoded = encodeURIComponent(businessId);
    await ok(
      `business-summary`,
      `/businesses/${encoded}/summary`,
      assertAggregate,
    );
    await ok(
      `business-activity`,
      `/businesses/${encoded}/activity?${range(30)}&granularity=day`,
      assertAggregate,
    );
  } else {
    report('SKIP', 'business-specific', 'no businesses returned');
  }

  if (limitedToken) {
    await expectStatus('insufficient-scope', '/metrics', limitedToken, [403]);
  } else {
    report('SKIP', 'insufficient-scope', 'JARVIS_LIMITED_TOKEN not set');
  }

  if (testRateLimit) {
    let saw429 = false;
    for (let i = 0; i < 31; i++) {
      const result = await request(
        '/health',
        `Bearer ${randomBytes(24).toString('hex')}`,
      );
      if (result.status === 429) {
        saw429 = true;
        break;
      }
      assert(
        result.status === 401,
        `rate-limit probe ${i + 1} returned ${result.status}`,
      );
    }
    assert(saw429, 'rate limiter did not return 429 within 31 attempts');
    report('PASS', 'rate-limit', '429 observed');
  } else {
    report(
      'SKIP',
      'rate-limit',
      'set JARVIS_SMOKE_RATE_LIMIT=true to run last',
    );
  }

  report('PASS', 'smoke', 'all requested checks completed');
}

async function ok(label, path, validate) {
  const result = await request(path, `Bearer ${token}`);
  assert(result.status === 200, `${label} returned ${result.status}`);
  assert(
    result.elapsedMs <= maxResponseMs,
    `${label} exceeded ${maxResponseMs}ms`,
  );
  assert(
    result.body && typeof result.body === 'object',
    `${label} returned no JSON object`,
  );
  assertNoConsumerPii(result.body);
  if (validate) validate(result.body);
  report('PASS', label, `${result.status} ${result.elapsedMs}ms`);
  return result.body;
}

async function expectStatus(label, path, credential, expected) {
  const authorization = credential ? `Bearer ${credential}` : undefined;
  const result = await request(path, authorization);
  assert(
    expected.includes(result.status),
    `${label} returned ${result.status}`,
  );
  report('PASS', label, `${result.status} ${result.elapsedMs}ms`);
}

async function request(path, authorization) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const headers = authorization ? { Authorization: authorization } : {};
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'GET',
      headers,
      signal: controller.signal,
      redirect: 'error',
    });
    const type = response.headers.get('content-type') || '';
    const body = type.includes('application/json')
      ? await response.json()
      : null;
    return { status: response.status, body, elapsedMs: Date.now() - started };
  } finally {
    clearTimeout(timeout);
  }
}

function assertPage(body, page, pageSize, label) {
  assert(
    Array.isArray(body.data) || Array.isArray(body.upcomingRenewals),
    `${label} data`,
  );
  assert(body.pagination?.page === page, `${label} pagination.page`);
  assert(
    body.pagination?.pageSize === pageSize,
    `${label} pagination.pageSize`,
  );
  assert(Number.isInteger(body.pagination?.total), `${label} pagination.total`);
  assert(
    Number.isInteger(body.pagination?.totalPages),
    `${label} pagination.totalPages`,
  );
}

function assertAggregate(value) {
  visit(value, (key, item) => {
    if (typeof item === 'number')
      assert(Number.isFinite(item) && item >= 0, `aggregate ${key}`);
  });
}

function assertNoConsumerPii(value) {
  visit(value, (key) => {
    assert(!forbiddenKeys.has(key), `consumer PII field present: ${key}`);
  });
}

function visit(value, callback) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value))
    return value.forEach((item) => visit(item, callback));
  for (const [key, item] of Object.entries(value)) {
    callback(key, item);
    visit(item, callback);
  }
}

function range(days) {
  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  return `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function positiveInt(name, fallback) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value <= 0)
    throw new Error(`${name} must be a positive integer`);
  return value;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function report(status, label, detail) {
  process.stdout.write(`${status} ${label}: ${detail}\n`);
}

main().catch((error) => {
  process.stderr.write(
    `FAIL smoke: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
