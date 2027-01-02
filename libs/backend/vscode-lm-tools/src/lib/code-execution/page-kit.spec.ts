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

const observers: MutationObserver[] = [];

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
  const page = frame.contentDocument;
  const view = page?.defaultView;
  if (!view || !page) throw new Error('jsdom gave the frame no window');
  const errors: unknown[] = [];
  page.open();
  view.addEventListener('error', (event) => {
    errors.push(event.message);
    event.preventDefault();
  });
  Object.assign(view, {
    MutationObserver: class extends view.MutationObserver {
      constructor(callback: MutationCallback) {
        super(callback);
        observers.push(this);
      }
    },
    // jsdom has no layout; the bridge only needs the constructor.
    ResizeObserver: class {
      observe(): void {
        return;
      }
    },
    console: { ...console, error: (...args: unknown[]) => errors.push(args) },
  });
  page.write(html);
  page.close();
  const body = page.body.cloneNode(true) as HTMLElement;
  body.querySelectorAll('script').forEach((script) => script.remove());
  return { document: page, errors, text: body.textContent ?? '' };
}

/** Sends the host's theme message and checks that the page takes the theme. */
function bridgeWorks(page: Document): boolean {
  const target = page.defaultView;
  if (!target) return false;
  // jsdom has no layout, so the height calculation needs a range with a box.
  Object.assign(Object.getPrototypeOf(page.createRange()), {
    getBoundingClientRect: () => ({ bottom: 0 }),
  });
  const heights: unknown[] = [];
  const listen = jest
    .spyOn(window, 'postMessage')
    .mockImplementation((message: unknown) => void heights.push(message));
  const event = page.createEvent('MessageEvent');
  Object.defineProperty(event, 'source', { value: window });
  Object.defineProperty(event, 'data', {
    value: { type: 'theme', mode: 'dark', nonce: 'n1', vars: {} },
  });
  event.initEvent('message', false, false);
  target.dispatchEvent(event);
  listen.mockRestore();
  return (
    page.documentElement.dataset['theme'] === 'dark' &&
    JSON.stringify(heights).includes('"height"')
  );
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
  afterEach(() => {
    // A pending height callback would run after its frame lost its document.
    for (const observer of observers.splice(0)) observer.disconnect();
    document.body.replaceChildren();
  });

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

  it('clears the sample tab title when the report title is blank', () => {
    const { document } = render('page-kit.html', { ...base, title: ' ' });
    expect(document.title).toBe('Report');
    expect(texts(document, '#kit-header .fault')).toEqual([
      expect.stringContaining('DATA.title'),
    ]);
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

  const needsWith = (...marks: (boolean | string)[][]): Element[] => {
    const { document } = render('page-kit.html', {
      ...base,
      needs: marks.map((flags, n) => ({
        title: `Decision ${n + 1}`,
        options: flags.map((recommended, i) => ({
          label: `${n + 1}${'ABC'[i]}`,
          recommended,
        })),
      })),
    });
    const needs = sectionOf(document, 'Needs you');
    expect(texts(needs, '.need > .n')).toEqual(
      marks.map((_, n) => String(n + 1)),
    );
    return [...needs.querySelectorAll('.need')];
  };
  const recommendedOf = (need: Element): string[] =>
    [...need.querySelectorAll('.opts li')]
      .filter((option) => option.querySelector('.rec'))
      .map((option) => option.querySelector('b')?.textContent ?? '');

  it('marks the recommended option of each decision', () => {
    const needs = needsWith([false, true], [true, false, false]);
    expect(needs.map(recommendedOf)).toEqual([['1B'], ['2A']]);
    expect(needs.flatMap((need) => texts(need, '.fault'))).toEqual([]);
  });

  it('marks no option when the author recommends none', () => {
    const [need] = needsWith([false, false]);
    expect(recommendedOf(need)).toEqual([]);
    expect(texts(need, '.fault')).toEqual([]);
  });

  it('rejects text in a recommendation flag and keeps the option', () => {
    const [need] = needsWith(['false']);
    expect(recommendedOf(need)).toEqual([]);
    expect(texts(need, '.opts b')).toEqual(['1A']);
    expect(texts(need, '.fault')).toEqual([
      expect.stringContaining('DATA.needs[0].options[0].recommended'),
    ]);
  });

  it('shows a fault for two recommended options in one decision', () => {
    const [first, second] = needsWith([true, true], [false, true]);
    expect(recommendedOf(first)).toEqual([]);
    expect(texts(first, '.opts b')).toEqual(['1A', '1B']);
    expect(texts(first, '.fault')).toEqual([
      expect.stringContaining('DATA.needs[0].options. Only one option'),
    ]);
    expect(recommendedOf(second)).toEqual(['2B']);
    expect(texts(second, '.fault')).toEqual([]);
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
    [0, 0, 'No value above 0. 2 rows.'],
    [-2, -50, 'No value above 0. 2 rows.'],
    [4, 4, 'Highest: x and 1 more, 4. 2 rows, highest first.'],
    [-2, 3, 'Highest: y, 3. 2 rows, highest first.'],
    [null, null, 'No known value. 2 rows.'],
  ])('sums up bars with the values %j and %j', (a, b, summary) => {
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
    expect(texts(sectionOf(document, 'Bars'), '.summary')).toEqual([summary]);
  });

  it('gives no total when each part is unknown', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'segments',
        title: 'Parts',
        parts: [
          { label: 'x', value: -1, state: 'done' },
          { label: 'y', value: 'five', state: 'done' },
          { label: 'z', value: null, state: 'done' },
        ],
      },
    });
    const parts = sectionOf(document, 'Parts');
    expect(texts(parts, '.summary')).toEqual(['Total unknown.']);
    expect(texts(parts, '.legend b')).toEqual(Array(3).fill('unknown'));
  });

  it('shows a fault, not a clamped percent, for a step outside 0 to 100', () => {
    const { document, text } = render('page-kit.html', {
      ...base,
      visual: {
        type: 'steps',
        title: 'Steps',
        steps: [
          { label: 'a', state: 'done', percent: 140 },
          { label: 'b', state: 'running', percent: -5 },
          { label: 'c', state: 'running', percent: 100 },
        ],
      },
    });
    const steps = sectionOf(document, 'Steps');
    expect(texts(steps, 'li .st')).toEqual([
      'Done',
      expect.stringContaining('DATA.visual.steps[0].percent'),
      'Running',
      expect.stringContaining('DATA.visual.steps[1].percent'),
      'Running, 100%',
    ]);
    expect(text).not.toContain('140%');
    expect(text).toContain('DATA.visual.steps[0].percent');
    expect(text).toContain('DATA.visual.steps[1].percent');
    const widths = [...steps.querySelectorAll<HTMLElement>('.track > i')].map(
      (fill) => fill.style.width,
    );
    expect(widths).toEqual(['100%']);
  });

  it('shows a fault for a hole in a list that a script wrote', () => {
    // JSON turns a hole into null, so only a DATA source text can hold one.
    const source = `const DATA = ${JSON.stringify({
      ...base,
      sources: ['a'],
      notChecked: [],
      risks: [],
    })
      .replace('"sources":["a"]', '"sources":[,"a"]')
      .replace('"notChecked":[]', '"notChecked":[,]')
      .replace('"risks":[]', '"risks":[,]')};`;
    const { text } = render('page-kit.html', source);
    expect(text).toContain('DATA.risks[0]');
    expect(text).toContain('DATA.sources[0]');
    expect(text).toContain('DATA.notChecked[0]');
    expect(text).not.toContain('No risk named');
    expect(text).not.toContain('nothing named');
  });

  it.each([
    ['steps', { type: 'steps', title: 'Plan', steps: [] }, 'no steps'],
    ['steps', { type: 'steps', title: 'Plan' }, 'no steps'],
    [
      'compare',
      { type: 'compare', title: 'Options', columns: ['A', 'B'], rows: [] },
      'no rows',
    ],
    ['compare', { type: 'compare', title: 'Options' }, 'no rows'],
  ])(
    'shows a fault for a %s visual with nothing to draw (%#)',
    (_n, visual, word) => {
      const { document } = render('page-kit.html', { ...base, visual });
      const faults = texts(document, 'main .fault');
      expect(faults).toHaveLength(1);
      expect(faults[0]).toContain(`has ${word}`);
      expect(document.querySelectorAll('main table')).toHaveLength(0);
    },
  );

  it('shows a fault for a hole in the list of visuals', () => {
    const bars = {
      type: 'bars',
      title: 'Bars',
      rows: [{ label: 'a', value: 1 }],
    };
    const source = `const DATA = ${JSON.stringify({
      ...base,
      visual: ['HOLE', bars],
    }).replace('"HOLE"', '')};`;
    const { document, text } = render('page-kit.html', source);
    expect(text).toContain('The visual type is unknown');
    expect(texts(document, 'main .fault')).toHaveLength(1);
    expect(sectionOf(document, 'Bars')).toBeTruthy();
  });

  it('shows a fault for a hole in the columns of a table', () => {
    const source = `const DATA = ${JSON.stringify({
      ...base,
      visual: {
        type: 'compare',
        title: 'Options',
        columns: ['A', 'B', 'C'],
        rows: [['x', 'y', 'z']],
      },
    }).replace('"B"', '')};`;
    const { document } = render('page-kit.html', source);
    const faults = texts(document, 'main .fault');
    expect(faults).toHaveLength(1);
    expect(faults[0]).toContain('columns[1]');
  });

  it.each(['', '   '])(
    'reads a blank asOf %j as an unknown data time',
    (asOf) => {
      const { document } = render('page-kit.html', { ...base, asOf });
      expect(texts(document, '#kit-footer .chip')).toContain('unknown');
      expect(document.querySelector('#kit-footer')?.textContent).not.toContain(
        'As of',
      );
    },
  );

  it('marks a highest-value tie that holds an estimate', () => {
    const { visual } = view({
      type: 'bars',
      rows: [
        { label: 'a', value: '42' },
        { label: 'b', value: '42 (estimate)' },
        { label: 'c', value: 5 },
      ],
    });
    expect(texts(visual, '.summary')[0]).toContain('42 (some are estimates)');
  });

  it.each([
    [99.999, '99.999'],
    [99.9999999, '99.9999999'],
    [0.9996, '0.9996'],
    [1234567.001, '1,234,567.001'],
    [99.5, '99.5'],
    [100, '100'],
    [12.345, '12.35'],
  ])(
    'prints the tile value %s as %s, never as a round number',
    (value, shown) => {
      const { document } = render('page-kit.html', {
        ...base,
        tiles: [{ label: 'Coverage', value }],
      });
      expect(texts(document, '.tile .val')).toEqual([shown]);
    },
  );

  it.each([
    'NaN',
    'undefined',
    'missing',
    'no data',
    'No evidence',
    'n.a.',
    'could not verify login',
    "didn't test the retry",
    'Unable to run the suite',
    '\u2014',
  ])('takes the success away from the text %j', (value) => {
    const { document } = render('page-kit.html', {
      ...base,
      tiles: [{ label: 'a', value, state: 'ok' }],
      visual: {
        type: 'findings',
        title: 'Findings',
        verdict: { state: 'ok', label: 'Ready' },
        items: [{ severity: 'passed', text: value }],
      },
    });
    expect(document.querySelectorAll('.t-done')).toHaveLength(0);
    expect(texts(document, '.sr').join()).not.toContain('OK');
    expect(texts(document, '.sr').join()).not.toContain('Passed');
  });

  it.each([
    ['report-status.html', ['segments', 'bars']],
    ['report-review.html', ['findings']],
    ['report-comparison.html', ['compare']],
    ['report-plan.html', ['steps']],
  ])('keeps the visual type of %s as the skill table says', (file, types) => {
    const data = region(readPage(file), 'data');
    const visual = /visual:\s*\{\s*type:\s*'(\w+)'/.exec(data);
    expect(types).toContain(visual?.[1]);
    const skill = fs.readFileSync(path.join(PLUGIN_SKILL, 'SKILL.md'), 'utf8');
    const row = skill
      .split('\n')
      .find((line) => line.includes(`references/${file}`));
    expect(row).toBeDefined();
    for (const type of types) expect(row).toContain(`\`${type}\``);
  });

  it('keeps the state word unless the text is exactly that word', () => {
    const { document, text } = render('page-kit.html', {
      ...base,
      tiles: [{ label: 'Flag', value: false }],
      sources: ['Sample source', 7],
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
    expect(text).toContain('Sources: Sample source; 7Not checked');
  });

  const view = (visual: Record<string, unknown>) => {
    const page = render('page-kit.html', {
      ...base,
      visual: { title: 'Visual', ...visual },
    });
    return { ...page, visual: sectionOf(page.document, 'Visual') };
  };

  it.each(['ok', 'done', 'running'])(
    'never shows an uncertain value with the state %s',
    (state) => {
      const { document } = render('page-kit.html', {
        ...base,
        tiles: [
          { label: 'a', value: null, state },
          { label: 'b', value: 'not run', state },
        ],
        details: [
          {
            title: 'Cells',
            columns: ['Check', 'Result'],
            rows: [
              'not run',
              'Unknown',
              'unavailable',
              'not measured',
              '',
              null,
            ].map((text) => ['x', { text, state }]),
          },
        ],
      });
      expect(document.querySelectorAll('.st, td .sr')).toHaveLength(0);
      expect(texts(document, '.tile .chip')).toEqual(['unknown', 'not run']);
      expect(texts(document, 'td .chip')).toEqual([
        'not run',
        'Unknown',
        'unavailable',
        'not measured',
        'unknown',
        'unknown',
      ]);
      const parts = view({
        type: 'segments',
        parts: [
          { label: 'x', value: null, state },
          { label: 'y', value: 2, state },
        ],
      });
      expect(texts(parts.visual, '.legend .st')).toHaveLength(1);
      const bars = view({
        type: 'bars',
        rows: [{ label: 'x', value: null, state }],
      });
      expect(bars.visual.querySelectorAll('.st')).toHaveLength(0);
    },
  );

  it('keeps the estimate chip in a cell that has a state', () => {
    const { document } = render('page-kit.html', {
      ...base,
      tiles: [{ label: 'a', value: '3 days (estimate)', state: 'ok' }],
      details: [
        {
          title: 'Cells',
          columns: ['Time'],
          rows: [[{ text: '3 days (estimate)', state: 'warn' }]],
        },
      ],
    });
    expect(texts(document, 'tbody .chip')).toEqual(['estimate']);
    expect(texts(document, 'tbody .sr')).toEqual([' (Warning)']);
    expect(texts(document, '.tile .chip')).toEqual(['estimate']);
  });

  it.each(['sources', 'notChecked'])(
    'shows a fault for an unsafe number in %s',
    (key) => {
      const { document, text } = render('page-kit.html', {
        ...base,
        [key]: ['Kept', 7, 1e300, -(2 ** 53), 9007199254740991],
      });
      expect(text).toContain('Kept; 7; 9007199254740991');
      expect(text).not.toContain('e+300');
      expect(text).not.toContain('9007199254740992');
      const faults = texts(document, '#kit-footer .fault');
      expect(faults).toHaveLength(2);
      expect(faults[0]).toContain(`DATA.${key}[2]`);
      expect(faults[1]).toContain(`DATA.${key}[3]`);
    },
  );

  it.each(['sources', 'notChecked'])('shows a bad item of %s', (key) => {
    const { document, text } = render('page-kit.html', {
      ...base,
      [key]: ['Kept', 7, { text: 'Load' }, null],
    });
    expect(text).toContain('Kept; 7');
    const faults = texts(document, '#kit-footer .fault');
    expect(faults).toHaveLength(2);
    expect(faults[0]).toContain(`DATA.${key}[2]`);
    expect(faults[1]).toContain(`DATA.${key}[3]`);
  });

  it.each([
    ['an unquoted word', "const DATA = { title: 'x', tiles: [done] };"],
    ['a type fault', 'const DATA = { title: null.x };'],
    ['a syntax fault', "const DATA = { title: 'x' tiles: [] };"],
    ['a list', 'const DATA = [];'],
  ])('reports %s in DATA and still starts the bridge', (_name, source) => {
    const { document, text } = render('page-kit.html', source);
    expect(text).toContain('DATA could not be read.');
    expect(bridgeWorks(document)).toBe(true);
  });

  it('survives a text that cannot become a string', () => {
    const { document, text } = render('page-kit.html', {
      ...base,
      title: { toString: null },
      risks: [{ level: 'high', text: 'Data loss' }],
    });
    expect(texts(document, '#kit-header .fault')).toHaveLength(1);
    expect(texts(document, '.headline')).toEqual(['Sample headline']);
    expect(text).toContain('Data loss');
    expect(bridgeWorks(document)).toBe(true);
  });

  it('keeps the good items beside a bad one in each list', () => {
    const bad = { toString: null };
    const { document } = render('page-kit.html', {
      ...base,
      tiles: [{ value: 3 }, { label: 'Good tile', value: 1 }],
      visual: {
        type: 'findings',
        title: 'Findings',
        verdict: 'Do not merge yet',
        items: [
          { severity: 'fix' },
          { severity: 'fix', text: 'Good finding' },
          { severity: 'note', text: 'x', location: bad },
        ],
      },
      needs: [
        { why: 'x' },
        {
          title: 'Good need',
          options: [{ why: 'x' }, { label: 'Good option' }],
        },
      ],
      risks: [null, { level: 'high', title: 'x' }, { text: 'Good risk' }],
      details: [
        { title: 'x', columns: ['a'], rows: 'y' },
        { title: 'Good table', columns: ['a'], rows: [['Good row'], 'bad'] },
      ],
    });
    const faults = texts(document, '.fault').join('\n');
    for (const name of [
      'DATA.tiles[0].label is missing',
      'DATA.visual.verdict must be an object',
      'DATA.visual.items[0].text is missing',
      'Check DATA.visual.items[2].',
      'DATA.needs[0].title is missing',
      'DATA.needs[1].options[0].label is missing',
      'Check DATA.risks[0].',
      'DATA.risks[1].text is missing',
      'DATA.details[0].rows must be a list',
      'DATA.details[1].rows[1] must be a list',
    ]) {
      expect(faults).toContain(name);
    }
    expect(texts(document, '.fault')).toHaveLength(10);
    expect(texts(document, '.tile dt')).toEqual(['Good tile']);
    const findings = sectionOf(document, 'Findings');
    expect(texts(findings, 'li p')).toEqual(['Good finding']);
    expect(findings.textContent).not.toContain('No verdict given');
    expect(texts(document, '.need h3')).toEqual(['Good need']);
    expect(texts(document, '.opts b')).toEqual(['Good option']);
    expect(texts(sectionOf(document, 'Risks'), 'li b')).toEqual(['Good risk']);
    expect(texts(document, 'tbody th')).toEqual(['Good row']);
  });

  it('keeps the good steps beside a bad one', () => {
    const { visual } = view({
      type: 'steps',
      steps: [{ state: 'done' }, { label: 'b', state: 'done' }, null],
    });
    expect(texts(visual, 'h3')).toEqual(['b']);
    expect(texts(visual, '.fault')).toHaveLength(2);
    expect(texts(visual, '.summary')).toEqual([
      '3 steps: 1 done, 2 not readable.',
    ]);
  });

  it('never rounds a value to 0', () => {
    const { document } = render('page-kit.html', {
      ...base,
      tiles: [0.004, -0.001, 0.0012345, -0, 1.239].map((value) => ({
        label: 'x',
        value: Object.is(value, -0) ? 0 : value,
      })),
    });
    expect(texts(document, '.val')).toEqual([
      '0.004',
      '-0.001',
      '0.00123',
      '0',
      '1.24',
    ]);
    const { visual } = view({
      type: 'line',
      points: [
        { x: 'a', y: 0.001 },
        { x: 'b', y: 0.004 },
      ],
    });
    expect(texts(visual, '.summary')).toEqual([
      'Latest: 0.004 (b), up 0.003 from a.',
    ]);
  });

  it('gives the total 0 when each part is 0', () => {
    const { visual } = view({
      type: 'segments',
      parts: [{ label: 'x', value: 0, state: 'queued' }],
    });
    expect(texts(visual, '.summary')).toEqual(['Total 0.']);
  });

  it('reads numeric texts and estimates in each chart', () => {
    const values = ['7', '42 (estimate)', 'many'];
    const bars = view({
      type: 'bars',
      rows: values.map((value) => ({ label: value, value })),
    });
    expect(texts(bars.visual, '.num')).toEqual(['42 estimate', '7', 'unknown']);
    expect(texts(bars.visual, 'tbody td:nth-child(2)')).toEqual([
      '42 estimate',
      '7',
      'unknown',
    ]);
    const parts = view({
      type: 'segments',
      parts: values.map((value) => ({ label: 'x', value, state: 'queued' })),
    });
    expect(texts(parts.visual, '.legend b')).toEqual([
      '7',
      '42 estimate',
      'unknown',
    ]);
    expect(texts(parts.visual, '.summary')).toEqual([
      'Total 49 (estimate), without 1 part of unknown size.',
    ]);
    const line = view({
      type: 'line',
      baseline: { label: 'Target', value: '20' },
      points: values.map((y, i) => ({ x: `p${i}`, y })),
    });
    expect(texts(line.visual, 'tbody td')).toEqual([
      '7',
      '42 estimate',
      'unknown',
      '20',
    ]);
    expect(line.visual.querySelector('.baseline')).not.toBeNull();
  });

  it('shows a negative bar as text with no length', () => {
    const { visual } = view({
      type: 'bars',
      rows: [
        { label: 'x', value: -2 },
        { label: 'y', value: 4 },
      ],
    });
    expect(texts(visual, '.num')).toEqual(['4', '-2']);
    const widths = [...visual.querySelectorAll<HTMLElement>('.track > i')].map(
      (fill) => fill.style.width,
    );
    expect(widths).toEqual(['100%', '0%']);
  });

  it('gives a change in percent as points', () => {
    const { visual } = view({
      type: 'line',
      unit: '%',
      points: [
        { x: 'a', y: 40 },
        { x: 'b', y: 60 },
      ],
    });
    expect(texts(visual, '.summary')).toEqual([
      'Latest: 60% (b), up 20 points from a. The axis starts at 40, not at 0.',
    ]);
  });

  it.each([
    '[]',
    "['  ']",
    '[null]',
    '[{state:"ok"}]',
    'false',
    '',
    '["A",,3]',
    '["A",{}]',
    '[NaN]',
  ])(
    'withholds the recommendation and reason for an unusable row %s',
    (source) => {
      const { document } = render(
        'page-kit.html',
        `const DATA = {
        title: 'Review', headline: 'Compare options',
        visual: { type: 'compare', rows: [${source}, ['B']], pick: 0, pickWhy: 'Because' }
      };`,
      );
      expect(texts(document, 'tbody th')).toEqual(['B']);
      expect(texts(document, '.fault')).toEqual([
        expect.stringContaining('DATA.visual.rows[0]'),
      ]);
      expect(document.querySelector('.rec, .why, .pick')).toBeNull();
    },
  );

  it('shows the reason for a rendered comparison pick', () => {
    const { visual } = view({
      type: 'compare',
      rows: [[{ text: 'A' }], ['B']],
      pick: 0,
      pickWhy: 'Faster',
    });
    expect(texts(visual, '.pick .rec')).toEqual(['Recommended']);
    expect(texts(visual, '.why')).toEqual(['Why A: Faster']);
  });

  it.each([2, -1, 0.5, '0'])('shows a fault for the pick %j', (pick) => {
    const { visual } = view({
      type: 'compare',
      columns: ['Option'],
      rows: [['A'], ['B']],
      pick,
      pickWhy: 'Because',
    });
    expect(texts(visual, 'tbody th')).toEqual(['A', 'B']);
    expect(texts(visual, '.fault').join()).toContain('DATA.visual.pick');
    expect(visual.querySelector('.rec')).toBeNull();
  });

  it.each([
    ['error', 'Error'],
    ['warn', ' ERROR '],
    ['ok', 'error'],
  ])(
    'puts no decision in place of the bare %s verdict "%s"',
    (state, label) => {
      const { visual } = view({
        type: 'findings',
        verdict: { state, label },
        items: [{ severity: 'passed', text: 'Good' }],
      });
      const words = texts(visual, '.verdict .st')[0].replace(/^[^A-Za-z]/, '');
      expect(words).toBe('No clear verdict');
      expect(visual.textContent).not.toMatch(/error|merge|fix first/i);
      expect(visual.querySelector('.verdict .t-done')).toBeNull();
    },
  );

  const blocker = [{ severity: 'blocking', text: 'Blocker' }];
  const passed = [{ severity: 'passed', text: 'Good' }];

  it.each([
    ['Error: tests not run', 'Error: tests not run', 'not run'],
    [
      'No errors in 3 files; load test not run',
      'No errors in 3 files; load test not run',
      'not run',
    ],
    ['No errors (estimate)', 'No errors estimate', 'estimate'],
    ['Checks unavailable', 'Checks unavailable', 'unavailable'],
    ['Not checked yet', 'Not checked yet', 'Not checked'],
    ['Review pending', 'Review pending', 'pending'],
    ['N/A', 'N/A', 'N/A'],
    ['TBD', 'TBD', 'TBD'],
    ['Tests skipped', 'Tests skipped', 'skipped'],
    ['not \u00a0 run', 'not run', 'not run'],
  ])('draws the uncertain verdict "%s" neutral', (label, words, chip) => {
    const { visual } = view({
      type: 'findings',
      verdict: { state: 'ok', label },
      items: passed,
    });
    expect(texts(visual, '.verdict .st')).toEqual([words]);
    expect(texts(visual, '.verdict .chip')).toEqual([chip]);
    expect(visual.querySelector('.verdict .t-done')).toBeNull();
  });

  it.each(['ok', 'done'])('draws a proven %s verdict green', (state) => {
    const { visual } = view({
      type: 'findings',
      verdict: { state, label: 'Ready to merge' },
      items: [...passed, { severity: 'note', text: 'Small' }],
    });
    expect(texts(visual, '.verdict .t-done')).toEqual(['\u2713Ready to merge']);
    expect(visual.textContent).not.toContain('Not shown as a success');
  });

  it.each([
    ['a blocking item', { items: [...passed, ...blocker] }, 'blocking'],
    ['no items key', {}, 'no finding'],
    ['a mistyped key', { itm: passed }, 'no finding'],
    ['an empty list', { items: [] }, 'no finding'],
    ['items of a wrong type', { items: {} }, 'readable'],
    [
      'an item without text',
      { items: [...passed, { severity: 'note' }] },
      'readable',
    ],
    [
      'an item that cannot be drawn',
      { items: [...passed, { severity: 'note', text: 'x', location: {} }] },
      'readable',
    ],
    [
      'an unknown severity',
      { items: [...passed, { severity: 'critical', text: 'x' }] },
      'no known result',
    ],
  ])('does not draw an ok verdict green with %s', (_name, data, reason) => {
    const { visual } = view({
      type: 'findings',
      verdict: { state: 'ok', label: 'Ready to merge' },
      ...data,
    });
    expect(visual.querySelector('.verdict .t-done')).toBeNull();
    expect(texts(visual, '.verdict .st')).toEqual(['Ready to merge']);
    expect(texts(visual, '.verdict .muted').join()).toMatch(
      new RegExp(`Not shown as a success: .*${reason}`),
    );
  });

  it('does not count a check that did not run as passed', () => {
    const { visual } = view({
      type: 'findings',
      verdict: { state: 'ok', label: 'Ready to merge' },
      items: [...passed, { severity: 'passed', text: 'Load test not  run' }],
    });
    expect(texts(visual, '.verdict .muted')[0]).toBe('1 unknown, 1 passed');
    expect(texts(visual, 'li .t-done')).toHaveLength(1);
    expect(texts(visual, 'li p .chip')).toEqual(['not run']);
    expect(visual.querySelector('.verdict .t-done')).toBeNull();
  });

  it.each([
    'No errors found, but fix the retry first',
    'Error-free build',
    'Errors found',
    'ERROR: retry',
  ])('shows the verdict "%s" as written', (label) => {
    const { visual } = view({
      type: 'findings',
      verdict: { state: 'warn', label },
      items: blocker,
    });
    expect(texts(visual, '.verdict .st')).toEqual([`!${label}`]);
  });

  it('reads the percent of a step from a text and keeps its estimate', () => {
    const { visual, errors } = view({
      type: 'steps',
      steps: ['50 (estimate)', '60%', '70% (estimate)', 'half', null].map(
        (percent, i) => ({ label: `s${i}`, state: 'running', percent }),
      ),
    });
    expect(texts(visual, 'h3 + .st')).toEqual([
      'Running, 50% estimate',
      'Running, 60%',
      'Running, 70% estimate',
      'Running',
      'Running',
    ]);
    expect(texts(visual, '.chip')).toEqual(['estimate', 'estimate']);
    expect(texts(visual, '.fault')).toEqual([
      expect.stringContaining('DATA.visual.steps[3].percent'),
    ]);
    expect(texts(visual, 'h3')).toHaveLength(5);
    expect(errors).toHaveLength(1);
  });

  it('never prints 100% for a step that is below 100', () => {
    const { visual } = view({
      type: 'steps',
      steps: [99.999, 99.9999999, '99.99999 (estimate)', 100, 99.5].map(
        (percent, i) => ({ label: `s${i}`, state: 'running', percent }),
      ),
    });
    expect(texts(visual, 'h3 + .st')).toEqual([
      'Running, 99.999%',
      'Running, 99.9999999%',
      'Running, 99.99999% estimate',
      'Running, 100%',
      'Running, 99.5%',
    ]);
  });

  it('flags a percent that contradicts a done or queued step', () => {
    const { visual } = view({
      type: 'steps',
      steps: [
        { label: 'a', state: 'done', percent: 10 },
        { label: 'b', state: 'queued', percent: '100% (estimate)' },
        { label: 'c', state: 'failed', percent: 50 },
      ],
    });
    expect(texts(visual, 'h3 + .st')).toEqual([
      'Done',
      'Queued',
      'Failed, 50%',
    ]);
    expect(texts(visual, '.fault')).toEqual([
      expect.stringContaining('contradicts the done state'),
      expect.stringContaining('contradicts the queued state'),
    ]);
    expect(visual.querySelectorAll('.track')).toHaveLength(1);
  });

  it('shows no estimate chip next to a percent it rejects', () => {
    const { visual } = view({
      type: 'steps',
      steps: [
        { label: 'a', state: 'running', percent: '150 (estimate)' },
        { label: 'b', state: 'running', percent: '40 (estimate)' },
      ],
    });
    expect(texts(visual, 'h3 + .st')).toEqual([
      'Running',
      'Running, 40% estimate',
    ]);
    expect(texts(visual, '.chip')).toEqual(['estimate']);
    expect(texts(visual, '.fault')).toEqual([
      expect.stringContaining('DATA.visual.steps[0].percent'),
    ]);
  });

  /** Checks that the axis labels are evenly spaced, as their positions are. */
  const axisOf = (visual: Element): string[] => {
    const labels = [...visual.querySelectorAll<HTMLElement>('.yax b')];
    const values = labels.map((label) => Number(label.textContent));
    const span = values[values.length - 1] - values[0];
    labels.forEach((label, i) => {
      const share = 100 - ((values[i] - values[0]) / span) * 100;
      expect(parseFloat(label.style.top)).toBeCloseTo(share, 6);
    });
    return values.map(String);
  };

  it.each([
    [0.012, 0.014, 'Latest: 0.014 (b), up 0.002 from a.', ['0.012', '0.014']],
    [0, 0.1, 'Latest: 0.1 (b), up 0.1 from a.', ['0', '0.1']],
    [5, 5.004, 'Latest: 5.004 (b), up 0.004 from a.', ['5', '5.004']],
  ])('keeps the line %d to %d true', (from, to, summary, cells) => {
    const { visual } = view({
      type: 'line',
      points: [
        { x: 'a', y: from },
        { x: 'b', y: to },
      ],
    });
    const axis = axisOf(visual);
    expect(axis).toHaveLength(5);
    expect(new Set(axis).size).toBe(5);
    expect(texts(visual, '.summary')[0]).toContain(summary);
    expect(texts(visual, 'tbody td')).toEqual(cells);
  });

  it.each([
    [[1, 2, 3], '', undefined, 'up 2 from p0.'],
    [[40, 41], '%', 1, 'up 1 point from p0.'],
    [[3, 2, 1], 'min', undefined, 'down 2 min from p0.'],
    [[0.3, 0.1 + 0.2], '', undefined, 'slightly up from p0.'],
    [[4, 4], '', undefined, 'the same as p0.'],
    [[3e12, 3e12 + 1], '', undefined, 'up 1 from p0.'],
    [[3e12 + 1, 3e12], '', 3e12, 'It is equal to Base (3,000,000,000,000).'],
    [[0.1, 0.7], '', undefined, 'up 0.6 from p0.'],
    [[1000000.012, 1000000.014], '', undefined, 'up 0.002 from p0.'],
  ])('states the change of %j%s without noise', (ys, unit, base, words) => {
    const { visual } = view({
      type: 'line',
      unit,
      baseline: base === undefined ? null : { label: 'Base', value: base },
      points: ys.map((y, i) => ({ x: `p${i}`, y })),
    });
    expect(texts(visual, '.summary')[0]).toContain(words);
  });

  it('keeps isolated samples visible in long line charts', () => {
    const { visual } = view({
      type: 'line',
      points: Array.from({ length: 25 }, (_, i) => ({
        x: String(i),
        y: i % 12 === 0 ? i : null,
      })),
    });
    expect(visual.querySelectorAll('.dot')).toHaveLength(3);
  });

  it('shows a fault when the line axis step underflows', () => {
    const { document } = render('page-kit.html', {
      ...base,
      visual: { type: 'line', points: [{ x: 'a', y: Number.MIN_VALUE }] },
    });
    expect(texts(document, 'main .fault')).toEqual([
      expect.stringContaining('too small for the line axis'),
    ]);
    expect(document.querySelector('svg')).toBeNull();
  });

  it('keeps a single bar below 100% in the label and summary', () => {
    const { visual } = view({
      type: 'bars',
      unit: '%',
      rows: [{ label: 'Coverage', value: 99.999 }],
    });
    expect(texts(visual, '.num')).toEqual(['99.999%']);
    expect(texts(visual, '.summary')[0]).toContain('99.999%');
  });

  it('keeps different bar values different', () => {
    const { visual } = view({
      type: 'bars',
      rows: [
        { label: 'x', value: 5.001 },
        { label: 'y', value: 5.004 },
      ],
    });
    expect(texts(visual, '.num')).toEqual(['5.004', '5.001']);
  });

  it('says so when two different values must look the same', () => {
    const rows = [0.3, 0.1 + 0.2].map((value) => ({ label: 'x', value }));
    const points = rows.map(({ value }, i) => ({ x: `p${i}`, y: value }));
    const parts = rows.map((row) => ({ ...row, state: 'queued' }));
    for (const data of [
      { type: 'bars', rows },
      { type: 'line', points },
      { type: 'segments', parts },
    ]) {
      expect(texts(view(data).visual, '.summary')[0]).toContain(
        'Some values that look the same differ slightly.',
      );
    }
  });

  it('never draws an estimated line change as exact', () => {
    const line = (from: unknown, to: unknown, extra = {}): string => {
      const { visual } = view({
        type: 'line',
        points: [
          { x: 'a', y: from },
          { x: 'b', y: to },
        ],
        ...extra,
      });
      const [summary] = texts(visual, '.summary');
      const label = visual.querySelector('svg')?.getAttribute('aria-label');
      expect(label).toBe(`Visual. ${summary}`);
      return summary;
    };
    expect(line('40 (estimate)', 60)).toContain('up 20 (estimate) from a.');
    expect(line(40, '60 (estimate)')).toContain('up 20 (estimate) from a.');
    expect(line('40 (estimate)', 40)).toContain('the same as a (estimate).');
    expect(line(40, 60)).not.toContain('estimate');
    const baseline = { label: 'Target', value: 50 };
    expect(line(40, '60 (estimate)', { baseline })).toContain(
      'It is, by estimate, above Target (50).',
    );
  });

  const sharesOf = (...values: unknown[]) => {
    const { visual } = view({
      type: 'segments',
      parts: values.map((value, i) => ({
        label: `s${i}`,
        value,
        state: 'done',
      })),
    });
    return {
      visual,
      shares: texts(visual, 'tbody td:last-child'),
      strip: texts(visual, '.seg b'),
    };
  };

  it('gives no share while one part is unknown', () => {
    const { visual, shares } = sharesOf(5, null);
    expect(shares).toEqual(['unknown', 'unknown']);
    expect(visual.textContent).not.toContain('100%');
    expect(sharesOf(5, 'many', 5).shares).toEqual(Array(3).fill('unknown'));
  });

  it('marks each share and strip count that comes from an estimate', () => {
    const { shares, strip } = sharesOf(5, '5 (estimate)');
    expect(shares).toEqual(['50% estimate', '50% estimate']);
    expect(strip).toEqual(['5', '5 (estimate)']);
    expect(sharesOf(1, 3).shares).toEqual(['25%', '75%']);
  });

  it('keeps a share below 100% when another part has a count', () => {
    const { shares } = sharesOf(999999, 1);
    expect(shares).toEqual(['99.9999%', '0.0001%']);
  });

  it('draws only the legend when the parts do not fit the strip', () => {
    expect(sharesOf(...Array(66).fill(1)).strip).toHaveLength(66);
    const { visual } = sharesOf(...Array(67).fill(1));
    expect(visual.querySelector('.seg')).toBeNull();
    expect(texts(visual, '.legend li')).toHaveLength(67);
  });

  it.each(['not  run', 'Not\nrun', 'not\u00a0run', 'not checked', 'TBD'])(
    'takes the success away from %j and gives it a chip',
    (value) => {
      const { document } = render('page-kit.html', {
        ...base,
        tiles: [{ label: 'a', value, state: 'ok' }],
        details: [
          {
            title: 'Cells',
            columns: ['Result'],
            rows: [[{ text: value, state: 'ok' }]],
          },
        ],
      });
      const words = value.replace(/\s+/g, ' ');
      expect(texts(document, '.tile .chip, tbody .chip')).toEqual([
        words,
        words,
      ]);
      expect(document.querySelectorAll('.t-done')).toHaveLength(0);
      expect(texts(document, '.sr').join()).not.toContain('OK');
    },
  );

  it('keeps the state word Skipped without a second chip', () => {
    const { document } = render('page-kit.html', {
      ...base,
      details: [
        {
          title: 'Cells',
          columns: ['Result'],
          rows: [[{ text: 'Skipped', state: 'skipped' }]],
        },
      ],
    });
    expect(texts(document, 'tbody .st')).toEqual(['\u2013Skipped']);
    expect(texts(document, 'tbody .chip')).toEqual([]);
  });

  it('draws the name of a part without a chip', () => {
    const { visual } = view({
      type: 'segments',
      parts: [{ label: 'Pending', value: 2, state: 'queued' }],
    });
    expect(texts(visual, '.legend li')).toEqual(['\u25CBPending (Queued) 2']);
    expect(texts(visual, 'tbody th')).toEqual(['Pending']);
    expect(texts(visual, '.chip')).toEqual([]);
  });

  it('never counts an item that cannot be drawn', () => {
    const steps = view({
      type: 'steps',
      steps: [
        { label: 'Test', state: 'done', note: {} },
        { label: 'b', state: 'done' },
      ],
    });
    expect(texts(steps.visual, '.summary')).toEqual([
      '2 steps: 1 done, 1 not readable.',
    ]);
    expect(texts(steps.visual, '.fault')).toHaveLength(1);
    const findings = view({
      type: 'findings',
      verdict: { state: 'warn', label: 'Fix first' },
      items: [{ severity: 'passed', text: 'x', location: {} }],
    });
    expect(texts(findings.visual, '.verdict .muted')).toEqual([
      '1 not readable',
    ]);
    const bars = view({
      type: 'bars',
      rows: [
        { label: 'x', value: 9, note: {} },
        { label: 'y', value: 2 },
      ],
    });
    expect(texts(bars.visual, '.summary')[0]).toContain('Highest: y, 2.');
    expect(texts(bars.visual, 'tbody th')).toEqual(['y']);
  });

  it.each([
    [{ type: 'steps', steps: {} }, 'steps'],
    [{ type: 'bars', rows: {} }, 'rows'],
    [{ type: 'segments', parts: 'x' }, 'parts'],
    [{ type: 'line', points: {} }, 'points'],
    [
      {
        type: 'findings',
        verdict: { state: 'warn', label: 'Fix first' },
        items: {},
      },
      'items',
    ],
  ])('shows one fault and no count for %j', (data, key) => {
    const { visual } = view(data);
    expect(texts(visual, '.fault')).toEqual([
      expect.stringContaining(`DATA.visual.${key} must be a list`),
    ]);
    expect(texts(visual, '.summary, .verdict .muted')).toEqual([]);
    expect(visual.textContent).not.toMatch(/\d|Total|No known|No finding/);
  });

  it('gives no decision count for needs of a wrong type', () => {
    const { document, text } = render('page-kit.html', { ...base, needs: {} });
    expect(texts(document, 'main .fault')).toHaveLength(1);
    expect(text).not.toMatch(/decision/);
  });

  it.each([
    ['closed by the author', [['ok'], 'bad'], '2 rows'],
    ['long', ['bad', ...Array(12).fill(['ok'])], '13 rows'],
  ])('names a bad row outside a table that is %s', (_name, rows, count) => {
    const { document } = render('page-kit.html', {
      ...base,
      details: [{ title: 'D', columns: ['a'], rows, open: false }],
    });
    const details = document.querySelector('main details');
    expect(details?.hasAttribute('open')).toBe(false);
    expect(details?.querySelector('summary')?.textContent).toBe(
      `D (${count}) 1 row not readable`,
    );
    expect(texts(document, 'td.fault')[0]).toContain(
      `DATA.details[0].rows[${rows.indexOf('bad')}]`,
    );
  });

  it('rejects a percent whose fraction disappears during conversion', () => {
    const { visual } = view({
      type: 'steps',
      steps: [
        { label: 'a', state: 'running', percent: '99.99999999999999999%' },
        { label: 'b', state: 'running', percent: '90.00%' },
      ],
    });
    expect(texts(visual, '.fault')).toEqual([
      expect.stringContaining('DATA.visual.steps[0]'),
    ]);
    expect(texts(visual, 'h3 + .st')).toEqual(['Running, 90%']);
    expect(visual.textContent).not.toContain('100%');
  });

  it.each([
    '9007199254740993',
    '-9007199254740993',
    '9'.repeat(310),
    '9007199254740991.1',
  ])('shows a fault for the number %s that would change', (big) => {
    const kinds: [Record<string, unknown>, string][] = [
      [{ type: 'bars', rows: [{ label: 'x', value: big }] }, 'rows[0]'],
      [{ type: 'segments', parts: [{ label: 'x', value: big }] }, 'parts[0]'],
      [{ type: 'line', points: [{ x: 'x', y: big }] }, 'points[0]'],
      [
        {
          type: 'line',
          points: [{ x: 'x', y: 1 }],
          baseline: { label: 'B', value: big },
        },
        'baseline',
      ],
      [
        {
          type: 'steps',
          steps: [{ label: 'x', state: 'running', percent: big }],
        },
        'steps[0]',
      ],
    ];
    for (const [data, where] of kinds) {
      const { visual } = view(data);
      expect(texts(visual, '.fault')).toEqual([
        expect.stringContaining(`DATA.visual.${where}. The number is too`),
      ]);
      expect(visual.textContent).not.toMatch(/9,007|\u221e|100%/);
    }
    const exact = view({
      type: 'bars',
      rows: [{ label: 'x', value: '9007199254740991' }],
    });
    expect(texts(exact.visual, '.num')).toEqual(['9,007,199,254,740,991']);
  });

  it('lets a segment shrink below the width of its count', () => {
    const css = region(readPage('page-kit.html'), 'css');
    const rules = css.match(/\.seg[^{}]*\{[^}]*\}/g)?.join('\n') ?? '';
    expect(rules).not.toContain('max-content');
    expect(rules).toMatch(/\.seg \{[^}]*overflow: hidden/);
    expect(rules).toMatch(/\.seg > span \{[^}]*min-width: 3px/);
  });
});
