import { LAYOUT_BREAKPOINT_QUERIES } from '@ptah-extension/core';

interface TailwindConfigShape {
  theme?: {
    extend?: {
      screens?: Record<string, { raw?: string }>;
    };
  };
  plugins?: Array<{
    handler?: (api: {
      addVariant: (name: string, definition: string) => void;
    }) => void;
  }>;
}

const tailwindConfig = require('../../tailwind.config.js') as TailwindConfigShape;

describe('Tailwind layout breakpoints parity', () => {
  it('matches LAYOUT_BREAKPOINT_QUERIES from @ptah-extension/core', () => {
    const screens = tailwindConfig.theme?.extend?.screens;
    expect(screens).toBeDefined();
    expect(screens?.['compact']).toEqual({
      raw: LAYOUT_BREAKPOINT_QUERIES.compact,
    });
    expect(screens?.['medium']).toEqual({
      raw: LAYOUT_BREAKPOINT_QUERIES.medium,
    });
    expect(screens?.['expanded']).toEqual({
      raw: LAYOUT_BREAKPOINT_QUERIES.expanded,
    });
  });

  it('registers cq-narrow and cq-wide container query variants', () => {
    const variants = new Map<string, string>();
    const addVariant = (name: string, definition: string): void => {
      variants.set(name, definition);
    };

    for (const entry of tailwindConfig.plugins ?? []) {
      if (typeof entry?.handler !== 'function') continue;
      try {
        entry.handler({ addVariant });
      } catch {
        // Other plugins (e.g. daisyui) require full Tailwind plugin helpers; skip safely.
      }
    }

    expect(variants.get('cq-narrow')).toBe('@container (max-width: 479.98px)');
    expect(variants.get('cq-wide')).toBe('@container (min-width: 720px)');
  });
});
