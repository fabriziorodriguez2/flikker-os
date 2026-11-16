import {
  isTrustedStorefrontProxy,
  STOREFRONT_PROXY_KEY_HEADER,
} from './storefront-throttler.guard';

describe('isTrustedStorefrontProxy', () => {
  const key = 'k'.repeat(32);
  const req = (value?: string) => ({
    headers: value ? { [STOREFRONT_PROXY_KEY_HEADER]: value } : {},
  });

  it('acepta solo la clave exacta', () => {
    expect(isTrustedStorefrontProxy(req(key), key)).toBe(true);
    expect(isTrustedStorefrontProxy(req(`${key}x`), key)).toBe(false);
    expect(isTrustedStorefrontProxy(req('k'.repeat(31) + 'j'), key)).toBe(
      false,
    );
    expect(isTrustedStorefrontProxy(req(), key)).toBe(false);
  });

  it('sin clave configurada (o demasiado corta) nunca confía', () => {
    expect(isTrustedStorefrontProxy(req('abc'), undefined)).toBe(false);
    expect(isTrustedStorefrontProxy(req('corta'), 'corta')).toBe(false);
  });
});
