import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss, { type AtRule, type Rule } from 'postcss';

const field = readFileSync(join(__dirname, 'ptah-field.css'), 'utf8');
const family = readFileSync(join(__dirname, 'ptah-form-controls.css'), 'utf8');
const select = readFileSync(
  join(__dirname, 'rich-select', 'ptah-select.css'),
  'utf8',
);

describe('compact form targets', () => {
  const breakpointSource = readFileSync(
    join(__dirname, '../../../../core/src/lib/layout/layout-breakpoints.ts'),
    'utf8',
  );
  const compactQuery = breakpointSource.match(/compact:\s*'([^']+)'/)?.[1];
  const compactRules = (css: string): Rule[] => {
    const media = postcss
      .parse(css)
      .nodes.find(
        (node): node is AtRule =>
          node.type === 'atrule' &&
          node.name === 'media' &&
          node.params === compactQuery,
      );
    return (media?.nodes ?? []).filter(
      (node): node is Rule => node.type === 'rule',
    );
  };

  it('sets input and select targets after their size rules, without touching textarea', () => {
    expect(compactQuery).toBeDefined();
    const rule = compactRules(family).find((item) =>
      item.selector.includes(
        ".input[data-ptah-control][data-ptah-control='input']",
      ),
    );
    expect(rule?.selector).toContain(
      ".select[data-ptah-control][data-ptah-control='select']",
    );
    expect(rule?.selector).not.toContain('.textarea');
    expect(rule?.toString()).toContain('min-height: var(--ptah-touch-target)');
    expect(rule?.toString()).not.toContain('!important');
    expect(family.indexOf(`@media ${compactQuery}`)).toBeGreaterThan(
      family.indexOf('.input-xs'),
    );
    expect(family.indexOf('.input-xs')).toBeGreaterThan(-1);
  });

  it('gives the rich select trigger and options a compact target with stronger size specificity', () => {
    const rule = compactRules(select).find((item) =>
      item.selector.includes('.ptah-select__trigger'),
    );
    expect(rule?.selector).toContain('#ptah-control');
    expect(rule?.toString()).toContain('min-height: var(--ptah-touch-target)');
    expect(rule?.toString()).not.toContain('!important');
    const optionRule = compactRules(select).find(
      (item) => item.selector === '.ptah-select__option',
    );
    expect(optionRule?.toString()).toContain(
      'min-height: var(--ptah-touch-target)',
    );
    expect(optionRule?.toString()).not.toContain('!important');
    expect(select.indexOf(`@media ${compactQuery}`)).toBeGreaterThan(
      select.indexOf('.ptah-select__option {'),
    );
    for (const size of ['xs', 'md']) {
      const sizeRule = select.indexOf(
        `.ptah-select[data-size='${size}'] .ptah-select__trigger`,
      );
      expect(sizeRule).toBeGreaterThan(-1);
      expect(select.indexOf(`@media ${compactQuery}`)).toBeGreaterThan(
        sizeRule,
      );
    }
  });

  it('gives a wrapped control its compact target through the field box, except for a textarea', () => {
    const [rule] = compactRules(field);
    expect(rule?.selector).toContain("[data-size='sm']");
    expect(rule?.selector).toContain(
      "[data-appearance='stacked']:not([data-size='lg'])",
    );
    expect(rule?.selector).toContain('.ptah-field__box:not(:has(textarea))');
    expect(rule?.toString()).toContain(
      'min-height: calc(var(--ptah-touch-target) + 2 * var(--ptah-border-width))',
    );
    for (const base of [
      ".ptah-field[data-size='sm'] .ptah-field__box",
      ".ptah-field[data-appearance='stacked'] .ptah-field__box",
    ]) {
      expect(field.indexOf(base)).toBeGreaterThan(-1);
      expect(field.indexOf(`@media ${compactQuery}`)).toBeGreaterThan(
        field.indexOf(base),
      );
    }
  });
});

describe('form control look contract', () => {
  it('uses one focus border in glass without changing the standard theme focus recipe', () => {
    expect(family).toMatch(
      /:root\[data-glass='on'\] :is\(\.input, \.textarea, \.select\)\[data-ptah-control\]:is\(:focus, \[data-state='focus'\]\)[^{]*\{[^}]*border-color: var\(--ptah-focus-ring-color\);[^}]*outline: none;[^}]*box-shadow: inset 0 0 0 calc\(var\(--ptah-focus-ring-width\) - var\(--ptah-border-width\)\) var\(--ptah-focus-ring-color\);/,
    );
    expect(family).not.toMatch(
      /:root\[data-glass='on'\][^{]*\{[^}]*border-width: var\(--ptah-focus-ring-width\)/,
    );
    expect(family).toMatch(
      /:root\[data-glass='on'\] :is\(\.input, \.textarea, \.select\)\[data-ptah-control\]:is\(:focus-visible, \[data-state='focus'\]\)[^{]*\{[^}]*outline: none;[^}]*box-shadow: inset 0 0 0 /,
    );
    expect(family).toMatch(
      /:root\[data-glass='on'\] :is\(\.input, \.textarea, \.select\)\[data-ptah-control\][^{]*\{\s*background-clip: padding-box;/,
    );
    expect(family).toContain('outline-offset: var(--ptah-focus-ring-offset);');
  });

  it('keeps the glass fill inside the field box and the standalone trigger border', () => {
    expect(field).toMatch(
      /^\.ptah-field__box:where\(:root\[data-glass='on'\] \*\) \{\s*background-clip: padding-box;\s*\}/m,
    );
    expect(select).toMatch(
      /^\.ptah-select__trigger:where\(:root\[data-glass='on'\] \*\) \{\s*background-clip: padding-box;\s*\}/m,
    );
    const focus = select.match(
      /^\.ptah-select :is\(\.ptah-select__trigger, #ptah-control\):is\(:focus, :focus-visible\):where\(:root\[data-glass='on'\] \*\) \{([^}]*)\}/m,
    );
    expect(focus).not.toBeNull();
    for (const declaration of [
      'border-color: var(--ptah-focus-ring-color);',
      'outline: none;',
      'box-shadow: inset 0 0 0 calc(var(--ptah-focus-ring-width) - var(--ptah-border-width)) var(--ptah-focus-ring-color);',
    ]) {
      expect(focus?.[1]).toContain(declaration);
    }
    expect(family).not.toContain('.ptah-select__trigger');
  });
  it('hides the browser search action only for a field-owned search control', () => {
    const rule = field.match(
      /^\.ptah-field__body input\[type='search'\]::-webkit-search-cancel-button,\s*\.ptah-field__body input\[type='search'\]::-webkit-search-decoration \{([^}]*)\}/m,
    );
    expect(rule?.[1]).toContain('display: none;');
    for (const css of [family, field, select]) {
      const selectors =
        css.match(
          /[^{}]*::-webkit-search-(?:cancel-button|decoration)[^{]*\{/g,
        ) ?? [];
      for (const selector of selectors) {
        for (const part of selector.replace('{', '').split(',')) {
          expect(part.replace(/\/\*[\s\S]*?\*\//g, '').trim()).toMatch(
            /^\.ptah-field__body /,
          );
        }
      }
    }
    expect(family).not.toContain('::-webkit-search-cancel-button');
  });

  it('resets a native field control without a family data attribute', () => {
    const reset = field.match(
      /:is\(\.ptah-field__body, #ptah-field\) :is\(input, textarea, select\):is\([^)]*\),\s*:is\(\.ptah-field__body, #ptah-field\) \.ptah-select__trigger \{([^}]*)\}/,
    );
    expect(reset).not.toBeNull();
    const body = reset?.[1] ?? '';
    for (const declaration of [
      'flex: 1 1 auto;',
      'border: 0;',
      'border-radius: 0;',
      'background-color: transparent;',
      'box-shadow: none;',
      'outline: none;',
    ]) {
      expect(body).toContain(declaration);
    }
    expect(field).toMatch(
      /:is\(\.ptah-field__body, #ptah-field\) textarea:is\([^)]*\) \{[^}]*resize: none;/,
    );
  });

  it('draws one contiguous field edge on click and keyboard focus', () => {
    const focus = field.match(
      /\.ptah-field \.ptah-field__box:has\(\.ptah-field__body :focus\) \{([^}]*)\}/,
    );
    expect(focus).not.toBeNull();
    expect(focus?.[1]).toContain('border-color: var(--ptah-focus-ring-color);');
    expect(focus?.[1]).toContain(
      'box-shadow: inset 0 0 0 calc(var(--ptah-focus-ring-width) - var(--ptah-border-width)) var(--ptah-focus-ring-color);',
    );
    expect(focus?.[1]).toContain('outline: none;');
    expect(field).not.toMatch(
      /\.ptah-field__box:has\([^)]*:focus-visible\)[^{]*\{[^}]*outline-offset:/,
    );
  });

  it('removes every inner control edge in mouse and keyboard focus states', () => {
    const focusReset = field.match(
      /:is\(\.ptah-field__body, #ptah-field\) :is\(input, textarea, select\):is\(:focus, :focus-visible\):is\([^)]*\),\s*:is\(\.ptah-field__body, #ptah-field\) \.ptah-select__trigger:is\(:focus, :focus-visible\):is\([^)]*\) \{([^}]*)\}/,
    );
    expect(focusReset).not.toBeNull();
    for (const declaration of [
      'outline: none;',
      'box-shadow: none;',
      'border: 0;',
    ]) {
      expect(focusReset?.[1]).toContain(declaration);
    }
  });

  it('does not add the rail as a second focus mark', () => {
    expect(field).not.toContain(':focus-within .ptah-field__rail');
    expect(field).not.toContain('[data-open]) .ptah-field__rail');
  });

  it('grows the rich select and centers its action group in the field', () => {
    expect(select).toMatch(
      /\.ptah-field__body > \.ptah-select \{\s*flex: 1 1 auto;/,
    );
    expect(select).toMatch(
      /\.ptah-select__actions \{[^}]*justify-self: end;[^}]*align-self: center;/,
    );
    expect(select).not.toContain('margin-block-start');
  });

  it('gives the panel search no own focus box', () => {
    expect(select).toMatch(
      /^\.ptah-select__panel \.ptah-select__search:focus-visible[^{}]*\{\s*outline: none;\s*box-shadow: none;/m,
    );
  });
});
