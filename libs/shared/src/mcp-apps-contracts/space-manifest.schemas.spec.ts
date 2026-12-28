import {
  SPACE_MANIFEST_LIMITS,
  SpaceManifestSchema,
  resolveSpaceText,
} from './space-manifest.schemas';

const manifest = {
  version: 1,
  title: { ar: 'مثال', en: 'Example' },
  home: '/overview',
  menu: [
    {
      id: 'main',
      label: { ar: 'رئيسي', en: 'Main' },
      items: [
        {
          id: 'overview',
          path: '/overview',
          label: { ar: 'نظرة عامة', en: 'Overview' },
          icon: 'layout-dashboard',
          count: 4,
        },
        { id: 'clients', path: '/clients', label: { en: 'Clients' } },
      ],
    },
  ],
};

describe('SpaceManifestSchema', () => {
  it('accepts the issue example', () => {
    expect(SpaceManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('keeps a missing count as undefined, never zero', () => {
    const parsed = SpaceManifestSchema.parse(manifest);
    expect(parsed.menu[0].items[1].count).toBeUndefined();
  });

  it.each([
    ['another version', { version: 2 }],
    ['a home that is not an app path', { home: 'https://evil.example/' }],
    ['an empty title', { title: {} }],
    ['a title with a bad locale key', { title: { 'en US': 'x' } }],
  ])('refuses %s', (_label, patch) => {
    expect(
      SpaceManifestSchema.safeParse({ ...manifest, ...patch }).success,
    ).toBe(false);
  });

  it.each([
    ['a negative count', { count: -1 }],
    ['a fractional count', { count: 1.5 }],
    ['a count that is not a number', { count: '4' }],
    ['a path that is a URL', { path: '//evil.example' }],
    [
      'a long label',
      { label: { en: 'x'.repeat(SPACE_MANIFEST_LIMITS.labelMax + 1) } },
    ],
  ])('refuses an item with %s', (_label, patch) => {
    const bad = structuredClone(manifest);
    Object.assign(bad.menu[0].items[0], patch);
    expect(SpaceManifestSchema.safeParse(bad).success).toBe(false);
  });

  it('refuses too many items', () => {
    const bad = structuredClone(manifest);
    bad.menu[0].items = Array.from(
      { length: SPACE_MANIFEST_LIMITS.itemsMax + 1 },
      (_, i) => ({
        id: `i${i}`,
        path: `/i${i}`,
        label: { en: `Item ${i}` },
      }),
    );
    expect(SpaceManifestSchema.safeParse(bad).success).toBe(false);
  });
});

describe('resolveSpaceText', () => {
  const text = { 'ar-EG': 'مصري', ar: 'عربي', en: 'English', fr: 'Français' };

  it.each([
    ['ar-EG', 'مصري'],
    ['ar-SA', 'عربي'],
    ['ar', 'عربي'],
    ['de-DE', 'English'],
    ['EN-us', 'English'],
  ])('resolves %p as %p', (locale, expected) => {
    expect(resolveSpaceText(text, locale)).toBe(expected);
  });

  it('falls back to the first key when there is no English text', () => {
    expect(resolveSpaceText({ fr: 'Bonjour', de: 'Hallo' }, 'ja')).toBe(
      'Bonjour',
    );
  });
});
