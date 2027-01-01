/** @jest-environment node */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LAYOUT_BREAKPOINT_QUERIES,
  PHONE_WIDTH_QUERY,
} from '@ptah-extension/core';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import type { Config } from 'tailwindcss';

const tailwindConfig = require('../../tailwind.config.js') as Config;

const TEST_MARKUP =
  '<div class="compact:hidden medium:flex expanded:block cq-narrow:hidden cq-wide:flex min-[600px]:flex max-[700px]:hidden max-[479.98px]:hidden md:flex lg:grid">';

function normalizeCss(css: string): string {
  return css.replace(/\s+/g, ' ').trim();
}

describe('Tailwind layout breakpoints parity and compile', () => {
  let compiledCss = '';

  beforeAll(async () => {
    const configWithContentOverride: Config = {
      ...tailwindConfig,
      content: [{ raw: TEST_MARKUP, extension: 'html' }],
    };

    const result = await postcss([
      tailwindcss(configWithContentOverride),
    ]).process('@tailwind utilities;', { from: undefined });
    compiledCss = normalizeCss(result.css);
  });

  it('does not define theme.extend.screens (keeps arbitrary min/max variants working)', () => {
    expect(tailwindConfig.theme?.extend?.screens).toBeUndefined();
  });

  it('compiles compact, medium, and expanded blocks matching LAYOUT_BREAKPOINT_QUERIES', () => {
    expect(compiledCss).toContain(
      `@media ${LAYOUT_BREAKPOINT_QUERIES.compact} { .compact\\:hidden { display: none } }`,
    );
    expect(compiledCss).toContain(
      `@media ${LAYOUT_BREAKPOINT_QUERIES.medium} { .medium\\:flex { display: flex } }`,
    );
    expect(compiledCss).toContain(
      `@media ${LAYOUT_BREAKPOINT_QUERIES.expanded} { .expanded\\:block { display: block } }`,
    );
  });

  it('still generates arbitrary min-[...], max-[...], and default screen utilities (B1 regression pin)', () => {
    expect(compiledCss).toContain('.min-\\[600px\\]\\:flex { display: flex }');
    expect(compiledCss).toContain(
      '.max-\\[700px\\]\\:hidden { display: none }',
    );
    expect(compiledCss).toContain('.md\\:flex { display: flex }');
    expect(compiledCss).toContain('.lg\\:grid { display: grid }');
  });

  it('generates @container rules for cq-narrow and cq-wide', () => {
    expect(compiledCss).toContain(
      '@container (max-width: 479.98px) { .cq-narrow\\:hidden { display: none } }',
    );
    expect(compiledCss).toContain(
      '@container (min-width: 720px) { .cq-wide\\:flex { display: flex } }',
    );
  });

  it('matches the phone line to the max-[479.98px] variant and the cq-narrow container', () => {
    expect(compiledCss).toContain(
      `@media ${PHONE_WIDTH_QUERY} { .max-\\[479\\.98px\\]\\:hidden { display: none } }`,
    );
    expect(compiledCss).toContain(
      `@container ${PHONE_WIDTH_QUERY} { .cq-narrow\\:hidden { display: none } }`,
    );
  });

  it('pins the compact media query verbatim in styles.css (M3)', () => {
    const stylesCss = readFileSync(join(__dirname, '..', 'styles.css'), 'utf8');
    expect(stylesCss).toContain(LAYOUT_BREAKPOINT_QUERIES.compact);
  });
});
