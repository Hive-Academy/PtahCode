/**
 * @jest-environment jsdom
 *
 * Guards the page kit of the `ptah-surface-authoring` skill: five complete
 * report pages that share one CSS block and one script block, so that an agent
 * copies a page and edits only its `DATA` object. The specs pin that the shared
 * blocks cannot drift, that the required theme bridge is the one from SKILL.md,
 * and that the pages draw `DATA` as text with honest unknown values.
 */
import * as fs from 'fs';
import * as path from 'path';

function findRepoRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, 'nx.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Could not locate the Nx workspace root from ' + __dirname);
}

const REPO_ROOT = findRepoRoot();
const SKILL = 'skills/ptah-surface-authoring';
const PLUGIN_SKILL = path.join(REPO_ROOT, 'plugins/ptah-core', SKILL);
const MIRROR_SKILL = path.join(REPO_ROOT, '.claude', SKILL);
const PAGES = [
  'page-kit.html',
  'report-status.html',
  'report-review.html',
  'report-comparison.html',
  'report-plan.html',
];
const MAX_PAGE_BYTES = 60 * 1024;

const readPage = (file: string): string =>
  fs.readFileSync(path.join(PLUGIN_SKILL, 'references', file), 'utf8');

/** The text between one pair of markers; fails when the pair is not unique. */
function region(html: string, name: 'css' | 'js' | 'data'): string {
  const start = `/* ptah-page-kit:${name}:start */`;
  const end = `/* ptah-page-kit:${name}:end */`;
  expect(html.split(start)).toHaveLength(2);
  expect(html.split(end)).toHaveLength(2);
  return html.slice(html.indexOf(start) + start.length, html.indexOf(end));
}

/** Loads a page and runs its scripts, optionally with another DATA object or source. */
function render(
  file: string,
  data?: unknown,
): { document: Document; errors: unknown[]; text: string } {
  let html = readPage(file);
  if (data !== undefined) {
    const source =
      typeof data === 'string'
        ? data
        : `\nconst DATA = ${JSON.stringify(data)};\n`;
    html = html.replace(region(html, 'data'), () => source);
  }
  // Each page gets its own window, as it does in the host's frame.
  const frame = document.body.appendChild(document.createElement('iframe'));
  const view = frame.contentWindow;
  const page = frame.contentDocument;
  if (!view || !page) throw new Error('jsdom gave the frame no window');
  const errors: unknown[] = [];
  Object.assign(view, {
    // jsdom has no layout; the bridge only needs the constructor.
    ResizeObserver: class {
      observe(): void {
        return;
      }
    },
    console: { ...console, error: (...args: unknown[]) => errors.push(args) },
    onerror: (message: unknown) => errors.push(message),
  });
  page.open();
  page.write(html);
  page.close();
  const body = page.body.cloneNode(true) as HTMLElement;
  body.querySelectorAll('script').forEach((script) => script.remove());
  return { document: page, errors, text: body.textContent ?? '' };
}

const texts = (root: ParentNode, selector: string): string[] =>
  [...root.querySelectorAll(selector)].map((node) => node.textContent ?? '');

function sectionOf(document: Document, heading: string): Element {
  const found = [...document.querySelectorAll('main > section')].find(
    (section) => section.querySelector('h2')?.textContent === heading,
  );
  if (!found) throw new Error(`No section "${heading}"`);
  return found;
}

describe('page kit files', () => {
  it.each(PAGES)('%s matches its .claude mirror', (file) => {
    const mirror = path.join(MIRROR_SKILL, 'references', file);
    expect(fs.readFileSync(mirror, 'utf8')).toBe(readPage(file));
  });

  it('replaced report-template.html', () => {
    for (const root of [PLUGIN_SKILL, MIRROR_SKILL]) {
      const old = path.join(root, 'references/report-template.html');
      expect(fs.existsSync(old)).toBe(false);
    }
  });

  it.each(PAGES)('%s shares the kit CSS and script', (file) => {
    const kit = readPage('page-kit.html');
    const page = readPage(file);
    expect(region(page, 'css')).toBe(region(kit, 'css'));
    expect(region(page, 'js')).toBe(region(kit, 'js'));
    expect(region(page, 'data').trim()).toMatch(
      /^const DATA = \{[\s\S]*\n\};$/,
    );
  });

  it.each(PAGES)('%s is small, inline and safe', (file) => {
    const page = readPage(file);
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(MAX_PAGE_BYTES);
    expect(page).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/,
    );
    expect(page).not.toMatch(
      /src=["']?http|@import|\bfetch\(|XMLHttpRequest|<link/i,
    );
    expect(region(page, 'css')).not.toMatch(/\d[sld]?vh\b|url\(/);
  });

  it('keeps the theme, height and link bridge of SKILL.md', () => {
    const skill = fs.readFileSync(path.join(PLUGIN_SKILL, 'SKILL.md'), 'utf8');
    const artifacts = skill.slice(skill.indexOf('## HTML artifacts'));
    const bridge = /```html\n<script>\n([\s\S]*?)<\/script>/.exec(artifacts);
    // SKILL.md is formatted by Prettier, so only line wrapping may differ.
    const squeeze = (code: string): string =>
      code.replace(/\s+/g, '').replace(/,([)}\]])/g, '$1');
    const expected = squeeze(bridge?.[1] ?? '');
    expect(expected).toContain('constCHANNEL_VARS');
    expect(squeeze(region(readPage('page-kit.html'), 'js'))).toContain(
      expected,
    );
  });
});

describe('page kit rendering', () => {
  afterEach(() => document.body.replaceChildren());

  const MARKUP = '<img src=x onerror=alert(1)>';
  const base = {
    kind: 'status',
    title: 'Sample title',
    headline: 'Sample headline',
    asOf: null,
    sources: ['Sample source'],
    notChecked: [],
    tiles: [
      { label: 'First', value: null },
      { label: 'Second', value: 1234, key: true },
      { label: 'Third', value: '5 (estimate)' },
    ],
    risks: [],
  };

  it.each(PAGES)('%s draws its sample data without a fault', (file) => {
    const { document, errors, text } = render(file);
    expect(errors).toEqual([]);
    expect(text).not.toMatch(/could not be drawn|undefined|NaN|\[object/);
    expect(text).not.toMatch(/\berror\b/i);
    expect(document.title).toMatch(/sample data/i);
    const count = document.querySelectorAll('.tile').length;
    expect(count).toBeGreaterThanOrEqual(3);
    expect(count).toBeLessThanOrEqual(5);
    const headings = texts(document, 'main > section > h2');
    expect(headings.slice(-3)).toEqual(['Needs you', 'Risks', 'Details']);
  });

  it('shows the headline, each tile and an unknown value that is not 0', () => {
    const { document, text } = render('page-kit.html', base);
    expect(texts(document, '.headline')).toEqual(['Sample headline']);
    expect(texts(document, '.tile dt')).toEqual(['First', 'Second', 'Third']);
    expect(texts(document, '.tile .val')).toEqual([
      'unknown',
      '1,234',
      '5 estimate',
    ]);
    expect(texts(document, '.tile .chip')).toEqual(['unknown', 'estimate']);
    expect(document.querySelectorAll('.tile.key')).toHaveLength(1);
    expect(text).toContain('Data time: unknown');
  });

  it('keeps Risks when the list is empty and omits other empty parts', () => {
    const { document } = render('page-kit.html', base);
    expect(texts(document, 'main h2')).toEqual(['Risks']);
    expect(sectionOf(document, 'Risks').textContent).toContain(
      'No risk named.',
    );
  });

  it('sorts risks by level and never collapses them', () => {
    const { document } = render('page-kit.html', {
      ...base,
      risks: [
        { level: 'low', text: 'c' },
        { level: 'high', text: 'a' },
        { level: 'medium', text: 'b' },
      ],
    });
    const risks = sectionOf(document, 'Risks');
    expect(texts(risks, 'li b')).toEqual(['a', 'b', 'c']);
    expect(risks.querySelector('details')).toBeNull();
  });

  it('numbers the decisions and marks one recommended option in each', () => {
    const { document } = render('page-kit.html', {
      ...base,
      needs: [
        {
          title: 'One',
          options: [
            { label: 'A', recommended: true },
            { label: 'B', recommended: true },
          ],
        },
        { title: 'Two', options: [{ label: 'C' }] },
      ],
    });
    const needs = sectionOf(document, 'Needs you');
    expect(texts(needs, '.need > .n')).toEqual(['1', '2']);
    expect(texts(needs, '.rec')).toEqual(['Recommended']);
  });

  it('writes DATA as text and never as markup', () => {
    const cell = { text: MARKUP, state: 'done' };
    const { document, text } = render('page-kit.html', {
      ...base,
      title: MARKUP,
      headline: MARKUP,
      sources: [MARKUP],
      tiles: [{ label: MARKUP, value: MARKUP, note: MARKUP }],
      visual: {
        type: 'compare',
        title: MARKUP,
        columns: [MARKUP],
        rows: [[cell]],
        pick: 0,
        pickWhy: MARKUP,
      },
      needs: [{ title: MARKUP, options: [{ label: MARKUP, why: MARKUP }] }],
      risks: [{ level: 'high', text: MARKUP, detail: MARKUP }],
      details: [{ title: MARKUP, columns: [MARKUP], rows: [[MARKUP]] }],
    });
    expect(document.querySelectorAll('img')).toHaveLength(0);
    expect(text).toContain(MARKUP);
  });

  it('sorts findings by severity and does not call them an error', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'findings',
        title: 'Findings',
        verdict: { state: 'error', label: 'Do not merge yet' },
        items: [
          { severity: 'passed', text: 'd' },
          { severity: 'note', text: 'c' },
          { severity: 'fix', text: 'b' },
          { severity: 'blocking', text: 'a', location: 'sample.ts:1' },
        ],
      },
    });
    const findings = sectionOf(document, 'Findings');
    expect(texts(findings, 'li p:first-child')).toEqual(['a', 'b', 'c', 'd']);
    const words = texts(findings, 'li .st').map((word) => word.slice(1));
    expect(words).toEqual(['Blocking', 'Should fix', 'Note', 'Passed']);
    expect(findings.textContent).not.toMatch(/error/i);
  });

  it('sorts bars, keeps unknown rows last and adds a data table', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'bars',
        title: 'Bars',
        unit: 'min',
        rows: [
          { label: 'x', value: null },
          { label: 'y', value: 2 },
          { label: 'z', value: 8 },
        ],
      },
    });
    const bars = sectionOf(document, 'Bars');
    expect(texts(bars, '.num')).toEqual(['8 min', '2 min', 'unknown']);
    expect(texts(bars, 'tbody th')).toEqual(['z', 'y', 'x']);
  });

  it('names the baseline and leaves a gap for an unknown point', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'line',
        title: 'Line',
        baseline: { label: 'Target', value: 5 },
        points: [
          { x: 'a', y: 9 },
          { x: 'b', y: null },
          { x: 'c', y: 4 },
        ],
      },
    });
    const line = sectionOf(document, 'Line');
    const svg = line.querySelector('svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toContain('below Target (5)');
    expect(line.querySelector('.series')?.getAttribute('d')).not.toContain('L');
    expect(texts(line, '.keys').join()).toContain('Target: 5');
    expect(texts(line, 'tbody td')).toEqual(['9', 'unknown', '4', '5']);
  });

  it('marks only the first running step as current', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'steps',
        title: 'Steps',
        steps: [
          { label: 'a', state: 'done' },
          { label: 'b', state: 'running' },
          { label: 'c', state: 'running' },
        ],
      },
    });
    const current = document.querySelectorAll('[aria-current="step"]');
    expect(current).toHaveLength(1);
    expect(current[0].querySelector('h3')?.textContent).toBe('b');
  });

  it('starts a table of more than 12 rows closed, with its row count', () => {
    const rows = Array.from({ length: 13 }, (_, i) => [`r${i}`]);
    const { document } = render('page-kit.html', {
      ...base,
      details: [
        { title: 'Long', columns: ['Row'], rows, open: true },
        { title: 'Short', columns: ['Row'], rows: rows.slice(1) },
      ],
    });
    const [long, short] = document.querySelectorAll('main details');
    expect(long.hasAttribute('open')).toBe(false);
    expect(long.querySelector('summary')?.textContent).toBe('Long (13 rows)');
    expect(short.hasAttribute('open')).toBe(true);
  });

  it('keeps the other sections when one part of DATA is wrong', () => {
    const { document, errors, text } = render('page-kit.html', {
      ...base,
      visual: { type: 'pie', title: 'Pie' },
    });
    expect(errors).toHaveLength(1);
    expect(text).toContain('could not be drawn. Check DATA.visual.');
    expect(sectionOf(document, 'Risks')).toBeTruthy();
  });

  it('draws a closing script tag that is written with \\u003c', () => {
    const sample = 'Sample: one key dependency has no owner.';
    const source = region(readPage('report-status.html'), 'data');
    expect(source).toContain(sample);
    const { document, errors } = render(
      'report-status.html',
      source.replace(sample, () => '\\u003c/script>\\u003cimg src=x>'),
    );
    expect(errors).toEqual([]);
    expect(sectionOf(document, 'Risks').textContent).toContain(
      '</script><img src=x>',
    );
    expect(document.querySelectorAll('img')).toHaveLength(0);
  });

  it('puts an unknown severity or level first and names it', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'findings',
        title: 'Findings',
        verdict: { state: 'warn', label: 'Check first' },
        items: [
          { severity: 'blocking', text: 'b' },
          { severity: 'critical', text: 'a' },
        ],
      },
      risks: [
        { level: 'high', text: 'b' },
        { level: 'severe', text: 'a' },
      ],
    });
    const findings = sectionOf(document, 'Findings');
    expect(texts(findings, 'li p:first-child')).toEqual(['a', 'b']);
    expect(texts(findings, 'li .chip')).toEqual(['?Unknown']);
    expect(texts(findings, '.verdict .muted')).toEqual([
      '1 unknown, 1 blocking',
    ]);
    const risks = sectionOf(document, 'Risks');
    expect(texts(risks, 'li b')).toEqual(['a', 'b']);
    expect(texts(risks, 'li .chip')).toEqual(['?Unknown']);
  });

  it.each([
    [{ risks: 'one risk' }, 'DATA.risks must be a list'],
    [{ risks: ['text'] }, 'DATA.risks[0] must be an object'],
    [{ needs: { title: 'x' } }, 'DATA.needs must be a list'],
    [{ tiles: 'x' }, 'DATA.tiles must be a list'],
    [{ sources: 'x' }, 'DATA.sources must be a list'],
    [
      { details: [{ title: 'x', columns: ['a'], rows: ['b'] }] },
      'DATA.details[0].rows[0] must be a list',
    ],
    [
      { visual: { type: 'findings', title: 'x', items: 'y' } },
      'DATA.visual.items must be a list',
    ],
  ])('shows a visible line for wrong DATA %j', (wrong, message) => {
    const { text } = render('page-kit.html', { ...base, ...wrong });
    expect(text).toContain(message);
    expect(text.includes('No risk named.')).toBe(!('risks' in wrong));
    expect(text).toContain('Data time: unknown');
  });

  it('draws a line with one point', () => {
    const { document, errors } = render('page-kit.html', {
      ...base,
      visual: { type: 'line', title: 'Line', points: [{ x: 'a', y: 9 }] },
    });
    const line = sectionOf(document, 'Line');
    expect(errors).toEqual([]);
    expect(texts(line, '.summary')[0]).toMatch(/^Latest: 9 \(a\)\./);
    expect(line.querySelectorAll('.dot')).toHaveLength(1);
    expect(line.innerHTML).not.toMatch(/NaN|Infinity/);
  });

  it.each([
    [0, 0],
    [4, 4],
  ])('names no highest bar for the values %d and %d', (a, b) => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'bars',
        title: 'Bars',
        rows: [
          { label: 'x', value: a },
          { label: 'y', value: b },
        ],
      },
    });
    expect(texts(sectionOf(document, 'Bars'), '.summary')).toEqual([
      'No highest value. 2 rows.',
    ]);
  });

  it('gives no total when each part is unknown', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'segments',
        title: 'Parts',
        parts: [
          { label: 'x', value: -1, state: 'done' },
          { label: 'y', value: '5', state: 'done' },
          { label: 'z', value: null, state: 'done' },
        ],
      },
    });
    const parts = sectionOf(document, 'Parts');
    expect(texts(parts, '.summary')).toEqual(['Total unknown.']);
    expect(texts(parts, '.legend b')).toEqual(Array(3).fill('unknown'));
  });

  it('clamps the percent of a step in the text and in the bar', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'steps',
        title: 'Steps',
        steps: [
          { label: 'a', state: 'done', percent: 140 },
          { label: 'b', state: 'running', percent: -5 },
        ],
      },
    });
    const steps = sectionOf(document, 'Steps');
    expect(texts(steps, 'li .st')).toEqual(['Done, 100%', 'Running, 0%']);
    const widths = [...steps.querySelectorAll<HTMLElement>('.track > i')].map(
      (fill) => fill.style.width,
    );
    expect(widths).toEqual(['100%', '0%']);
  });

  it('omits a steps visual without steps', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: { type: 'steps', title: 'Steps', steps: [] },
    });
    expect(texts(document, 'main h2')).toEqual(['Risks']);
  });

  it('keeps the state word unless the text is exactly that word', () => {
    const { document, text } = render('page-kit.html', {
      ...base,
      tiles: [{ label: 'Flag', value: false }],
      sources: ['Sample source', 7, { a: 1 }],
      details: [
        {
          title: 'States',
          columns: ['State'],
          rows: [
            [{ text: 'Token', state: 'ok' }],
            [{ text: 'ok', state: 'ok' }],
          ],
        },
      ],
    });
    expect(texts(document, 'tbody th .sr')).toEqual([' (OK)']);
    expect(texts(document, '.tile .val')).toEqual(['unknown']);
    expect(text).toContain('Sources: Sample sourceNot checked');
  });
});
