import {
  BACKGROUNDS,
  colorProblem,
  contrast,
  DEFAULT_SETTINGS,
  normalizeHex,
  normalizeSettings,
  validateSettings,
} from './design-rules';
import { availableThemes, resolveTheme, THEME_CATALOG } from './theme-catalog';

describe('design-rules (C2.5)', () => {
  it('normalizeSettings completa con valores válidos y descarta basura', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    const n = normalizeSettings({
      background: 'neon',
      typography: 'modern',
      hero: { layout: 'split', align: 'diagonal' },
      cards: '<script>',
      catalog: { layout: 'list' },
      sections: { featured: false, hours: false, extra: true },
      css: 'body{display:none}',
    });
    expect(n.background).toBe('cream');
    expect(n.typography).toBe('modern');
    expect(n.hero).toEqual({ layout: 'split', align: 'left' });
    expect(n.cards).toBe('rounded');
    expect(n.catalog).toEqual({ layout: 'list', density: 'comfortable' });
    expect(n.sections.featured).toBe(false);
    expect(Object.keys(n.sections)).not.toContain('hours');
    expect(JSON.stringify(n)).not.toContain('display:none');
  });

  it('validateSettings rechaza claves desconocidas, valores fuera de lista y ocultar lo esencial', () => {
    expect(validateSettings(DEFAULT_SETTINGS)).toEqual({
      ok: true,
      value: DEFAULT_SETTINGS,
    });
    const bad = (patch: object) =>
      validateSettings({ ...DEFAULT_SETTINGS, ...patch });
    expect(bad({ css: 'x' }).ok).toBe(false);
    expect(bad({ background: '#000000' }).ok).toBe(false);
    expect(bad({ typography: 'Comic Sans' }).ok).toBe(false);
    expect(
      bad({ hero: { layout: 'banner', align: 'left', html: '<b>' } }).ok,
    ).toBe(false);
    expect(bad({ cards: 'brutalist' }).ok).toBe(false);
    expect(bad({ catalog: { layout: 'grid', density: 'huge' } }).ok).toBe(
      false,
    );
    const hide = bad({
      sections: { ...DEFAULT_SETTINGS.sections, hours: false },
    });
    expect(hide).toEqual({
      ok: false,
      message: expect.stringContaining('siempre se muestran'),
    });
    expect(bad({ sections: { hero: 'no' } }).ok).toBe(false);
    // Las secciones omitidas quedan con su valor por defecto.
    const partial = bad({ sections: { featured: false } });
    expect(partial.ok && partial.value.sections).toEqual({
      ...DEFAULT_SETTINGS.sections,
      featured: false,
    });
  });

  it('colores: texto de botones legible (4.5:1) y principal distinguible del fondo (3:1)', () => {
    expect(normalizeHex('#ABC')).toBe('#aabbcc');
    expect(normalizeHex('red')).toBeNull();
    expect(colorProblem('#2e5e4e', 'primary', 'cream')).toBeNull();
    expect(colorProblem('#111111', 'primary', 'white')).toBeNull();
    // Gris medio: ni blanco ni negro llegan a 4.5.
    expect(colorProblem('#777777', 'primary', 'cream')).toMatch(/no se leería/);
    // Amarillo pálido: legible con texto oscuro, pero se pierde sobre el fondo claro.
    expect(colorProblem('#fff1a8', 'primary', 'white')).toMatch(
      /se confunde con el fondo/,
    );
    expect(colorProblem('#fff1a8', 'secondary', 'white')).toBeNull();
    for (const bg of Object.values(BACKGROUNDS)) {
      expect(contrast(bg, '#14110f')).toBeGreaterThan(15);
    }
  });

  it('temas: el estándar siempre; uno a medida solo con permiso; sin permiso vuelve al estándar sin perder opciones', () => {
    expect(availableThemes([]).map((t) => t.key)).toEqual(['standard']);
    expect(availableThemes(['atelier']).map((t) => t.key)).toEqual([
      'standard',
      'atelier',
    ]);
    const stored = {
      themeKey: 'atelier',
      themeVersion: 1,
      themeSettings: { ...DEFAULT_SETTINGS, typography: 'warm' },
    };
    const withGrant = resolveTheme(stored, ['atelier']);
    expect(withGrant.theme.key).toBe('atelier');
    expect(withGrant.settings.typography).toBe('warm');
    const revoked = resolveTheme(stored, []);
    expect(revoked).toMatchObject({
      fallback: true,
      theme: { key: 'standard' },
    });
    expect(revoked.settings.typography).toBe('warm');
    // Tema inexistente (retirado): estándar.
    expect(
      resolveTheme({ ...stored, themeKey: 'viejo' }, ['viejo']).theme.key,
    ).toBe('standard');
    // Sin opciones guardadas: los valores propios del tema.
    expect(
      resolveTheme({ ...stored, themeSettings: null }, ['atelier']).settings
        .typography,
    ).toBe('elegant');
    expect(new Set(THEME_CATALOG.map((t) => t.key)).size).toBe(
      THEME_CATALOG.length,
    );
  });

  it('una versión nueva de un tema migra las opciones guardadas con la versión anterior', () => {
    const entry = {
      ...THEME_CATALOG[0],
      version: 2,
      migrate: (s: unknown) => ({ ...(s as object), cards: 'minimal' }),
    };
    const original = THEME_CATALOG[0];
    (THEME_CATALOG as unknown as (typeof entry)[])[0] = entry;
    try {
      const r = resolveTheme(
        {
          themeKey: 'standard',
          themeVersion: 1,
          themeSettings: DEFAULT_SETTINGS,
        },
        [],
      );
      expect(r.settings.cards).toBe('minimal');
      const same = resolveTheme(
        {
          themeKey: 'standard',
          themeVersion: 2,
          themeSettings: DEFAULT_SETTINGS,
        },
        [],
      );
      expect(same.settings.cards).toBe('rounded');
    } finally {
      (THEME_CATALOG as unknown as (typeof original)[])[0] = original;
    }
  });
});
