import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss, { type AtRule, type Rule } from 'postcss';

const css = readFileSync(join(__dirname, 'ptah-button.css'), 'utf8');
const rules = css
  .split('}')
  .map((chunk) => chunk.trim())
  .filter((chunk) => chunk.includes('{'))
  .map((chunk) => chunk.split('{')[0].trim());

describe('ptah-button.css compact touch targets', () => {
  const root = postcss.parse(css);
  const breakpointSource = readFileSync(join(__dirname, '../../../../core/src/lib/layout/layout-breakpoints.ts'), 'utf8');
  const compactQuery = breakpointSource.match(/compact:\s*'([^']+)'/)?.[1];
  const compact = root.nodes.find(
    (node): node is AtRule => node.type === 'atrule' && node.name === 'media' && node.params === compactQuery,
  );
  const rule = (selector: string): Rule | undefined =>
    compact?.nodes?.find((node): node is Rule => node.type === 'rule' && node.selector === selector);
  const value = (selector: string, property: string): string | undefined => {
    let result: string | undefined;
    rule(selector)?.walkDecls(property, (declaration) => { result = declaration.value; });
    return result;
  };

  it('uses the core compact query and lets text wrap inside a 44 px target', () => {
    expect(compactQuery).toBeDefined();
    expect(compact).toBeDefined();
    const selector = '.btn[data-ptah-button]:not(.btn-link[data-no-padding]):is(.btn, #ptah-button)';
    expect(value(selector, 'min-height')).toBe('var(--ptah-touch-target)');
    expect(value(selector, 'min-width')).toBe('var(--ptah-touch-target)');
    expect(value(selector, 'height')).toBe('auto');
    expect(value(selector, 'white-space')).toBe('normal');
  });

  it('overrides compact density and square sizes without clipped hit-area pseudos', () => {
    const dense = ".btn[data-ptah-button][data-density='compact']:not(.btn-link[data-no-padding]):is(.btn, #ptah-button)";
    const square = '.btn[data-ptah-button].btn-square:not(.btn-link[data-no-padding]):is(.btn, #ptah-button)';
    expect(value(dense, 'min-height')).toBe('var(--ptah-touch-target)');
    expect(value(square, 'width')).toBe('var(--ptah-touch-target)');
    expect(value(square, 'min-width')).toBe('var(--ptah-touch-target)');
  });

  it('keeps no-padding links at inline text height', () => {
    const selector = '.btn[data-ptah-button].btn-link[data-no-padding]:is(.btn, #ptah-button)';
    expect(value(selector, 'min-height')).toBe('0');
    expect(value(selector, 'padding-block')).toBe('0');
  });

  it('places compact target rules after the smaller density and square rules', () => {
    const compactPosition = css.indexOf(`@media ${compactQuery}`);
    expect(compactPosition).toBeGreaterThan(css.indexOf("[data-density='compact']"));
    expect(compactPosition).toBeGreaterThan(css.indexOf('.btn-square'));
    expect(rule('.btn[data-ptah-button].btn-square:not(.btn-link[data-no-padding]):is(.btn, #ptah-button)')).toBeDefined();
  });
});

describe('ptah-button.css host motion', () => {
  it('turns off the DaisyUI button-pop animation, so a host never scales past its box', () => {
    const base = css.split('.btn[data-ptah-button]:is(.btn, #ptah-button) {')[1]?.split('}')[0] ?? '';
    expect(base).toMatch(/transform:\s*none;/);
    expect(base).toMatch(/animation:\s*none;/);
  });
});

describe('ptah-button.css owner input rules', () => {
  it('scopes danger tone rules to the ghost variant, so other variants ignore them', () => {
    const toneRules = rules.filter(
      (selector) =>
        selector.includes('[data-tone') && !selector.includes("[data-tone='warning']"),
    );
    expect(toneRules.length).toBeGreaterThan(0);
    toneRules.forEach((selector) => expect(selector).toContain('.btn-ghost'));
  });

  it('scopes warning tone rules to the filled primary and outline variants', () => {
    const warningRules = rules.filter((selector) =>
      selector.includes("[data-tone='warning']"),
    );
    expect(warningRules.length).toBeGreaterThan(0);
    warningRules.forEach((selector) =>
      expect(/\.btn-(primary|outline)\[data-tone='warning'\]/.test(selector)).toBe(true),
    );
  });

  it('keeps the disabled look on a selected host', () => {
    const selectedRules = rules.filter((selector) =>
      selector.includes('[data-selected]'),
    );
    expect(selectedRules.length).toBeGreaterThan(0);
    selectedRules.forEach((selector) =>
      expect(selector).toContain(":not(:disabled, [disabled], [aria-disabled='true'])"),
    );
  });

  it('ignores selection on filled primary and danger variants', () => {
    const selectedRules = rules.filter((selector) =>
      selector.includes('[data-selected]'),
    );
    selectedRules.forEach((selector) =>
      expect(selector).toContain(':not(.btn-primary, .btn-error)'),
    );
  });

  it('applies selection to the outline variant and ignores tone there', () => {
    const selectedRules = rules.filter((selector) =>
      selector.includes('[data-selected]'),
    );
    selectedRules.forEach((selector) => expect(selector).not.toContain('btn-outline'));
    const toneRules = rules.filter(
      (selector) =>
        selector.includes('[data-tone') && !selector.includes("[data-tone='warning']"),
    );
    toneRules.forEach((selector) => expect(selector).not.toContain('btn-outline'));
  });

  it('limits the ghost hover tint to danger tones, so warning keeps its own ink', () => {
    const ghostToneHover = rules.filter(
      (selector) =>
        selector.includes('.btn-ghost') &&
        selector.includes('[data-tone') &&
        selector.includes(':hover'),
    );
    expect(ghostToneHover.length).toBeGreaterThan(0);
    ghostToneHover.forEach((selector) => {
      expect(selector).toContain("[data-tone='danger']");
      expect(selector).not.toContain("[data-tone='warning']");
    });
  });
});
