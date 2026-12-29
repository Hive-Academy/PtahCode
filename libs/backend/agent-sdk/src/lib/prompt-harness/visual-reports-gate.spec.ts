import type {
  AnswerAudience,
  VisualReportsSelection,
} from '@ptah-extension/shared';
import { visualReportsActive } from './visual-reports-gate';
import {
  VISUAL_REPORTS_FORM_TABLE,
  VISUAL_REPORTS_TEXT,
  VISUAL_REPORTS_TEXT_CODEX,
} from './visual-reports-text';

/** The design 5.1 rows, word for word. */
const FORM_ROWS = [
  '| 1 | for a lane, a subagent, another agent, a file, a commit or a pull request | plain text |',
  '| 2 | in a session that cannot render ptah-ui (no ptah-ui hint) | text form (Markdown) |',
  '| 3 | a yes-or-no or one-fact answer, an explanation, code, or a question back | plain text, 1-4 sentences |',
  '| 4 | an explicit request for a report, dashboard, audit or overview page | page |',
  '| 5 | more than 3 sections, more than 20 rows, more than 6 phases, more than 3 options, or images | page |',
  '| 6 | a status of at most 12 items, a verdict, a comparison of 2-3 options, a plan of at most 6 phases, a decision, test or CI results, a recap, changed files, usage | one block |',
  '| 7 | the same status that changes during long work | panel (`display <id>`) |',
];

describe('visualReportsActive', () => {
  const bools = [true, false];
  const rows = bools.flatMap((hint) =>
    bools.flatMap((enabled) =>
      bools.flatMap((user) =>
        bools.map((otherStyle) => ({ hint, enabled, user, otherStyle })),
      ),
    ),
  );

  it.each(rows)(
    'hint=$hint enabled=$enabled user=$user otherStyle=$otherStyle',
    ({ hint, enabled, user, otherStyle }) => {
      const setting: VisualReportsSelection = {
        enabled,
        selectedStyleName: otherStyle ? 'Team concise' : 'Visual Reports',
      };
      const answerAudience: AnswerAudience = user ? 'user' : 'agent';
      expect(
        visualReportsActive({ ptahUiHint: hint, answerAudience }, setting),
      ).toBe(hint && enabled && user && otherStyle);
    },
  );

  it('has exactly one true row in the 16-row table', () => {
    expect(rows).toHaveLength(16);
    const active = rows.filter(({ hint, enabled, user, otherStyle }) =>
      visualReportsActive(
        { ptahUiHint: hint, answerAudience: user ? 'user' : 'agent' },
        {
          enabled,
          selectedStyleName: otherStyle ? 'Team concise' : 'Visual Reports',
        },
      ),
    );
    expect(active).toEqual([
      { hint: true, enabled: true, user: true, otherStyle: true },
    ]);
  });

  it('fails closed when answerAudience is absent', () => {
    expect(
      visualReportsActive(
        { ptahUiHint: true },
        { enabled: true, selectedStyleName: null },
      ),
    ).toBe(false);
  });

  it('fails closed when the setting is absent', () => {
    expect(
      visualReportsActive(
        { ptahUiHint: true, answerAudience: 'user' },
        undefined,
      ),
    ).toBe(false);
  });

  it('is on with no style selected', () => {
    expect(
      visualReportsActive(
        { ptahUiHint: true, answerAudience: 'user' },
        { enabled: true, selectedStyleName: null },
      ),
    ).toBe(true);
  });

  it.each([
    ['Visual Reports', false],
    ['visual reports', true],
    ['plugin:Visual Reports', true],
    ['Visual Reports v2', true],
  ])('matches the style name %j exactly (active: %s)', (name, expected) => {
    expect(
      visualReportsActive(
        { ptahUiHint: true, answerAudience: 'user' },
        { enabled: true, selectedStyleName: name },
      ),
    ).toBe(expected);
  });
});

describe('visual reports texts', () => {
  it.each([
    ['Claude', VISUAL_REPORTS_TEXT],
    ['Codex', VISUAL_REPORTS_TEXT_CODEX],
  ])('the %s text carries the 5.1 form table verbatim', (_name, text) => {
    expect(text).toContain(VISUAL_REPORTS_FORM_TABLE);
    for (const row of FORM_ROWS) expect(text).toContain(row);
  });

  it('the table has exactly the 7 design rows', () => {
    const rows = VISUAL_REPORTS_FORM_TABLE.split('\n').filter((line) =>
      /^\| \d \|/.test(line),
    );
    expect(rows).toEqual(FORM_ROWS);
  });

  it('the Claude text names the skill to load before a page', () => {
    expect(VISUAL_REPORTS_TEXT).toContain(
      'load the `ptah-surface-authoring` skill',
    );
  });

  it('the Codex text has no skill-load sentence', () => {
    expect(VISUAL_REPORTS_TEXT_CODEX).not.toMatch(/\bload\b/i);
    expect(VISUAL_REPORTS_TEXT_CODEX).not.toMatch(/skill/i);
    expect(VISUAL_REPORTS_TEXT_CODEX).not.toContain('ptah-surface-authoring');
    expect(VISUAL_REPORTS_TEXT_CODEX).not.toContain('theme bridge');
  });

  it('the Codex text carries the theme message contract itself', () => {
    expect(VISUAL_REPORTS_TEXT_CODEX).toContain(
      "`{ type: 'theme', mode: 'light' | 'dark', vars, nonce }`",
    );
    expect(VISUAL_REPORTS_TEXT_CODEX).toContain(
      "`{ type: 'height', px, nonce }`",
    );
    expect(VISUAL_REPORTS_TEXT_CODEX).toContain('from 160 to 1600');
    // Both triggers: a static page must report its height once it has a nonce.
    expect(VISUAL_REPORTS_TEXT_CODEX).toContain(
      'on each theme message and whenever the content height changes',
    );
  });

  it('the two texts differ only in the page-build sentence', () => {
    const claudeLines = VISUAL_REPORTS_TEXT.split('\n');
    const codexLines = VISUAL_REPORTS_TEXT_CODEX.split('\n');
    expect(codexLines).toHaveLength(claudeLines.length);
    const differing = claudeLines.filter((line, i) => line !== codexLines[i]);
    expect(differing).toHaveLength(1);
    expect(differing[0]).toContain('ptah-surface-authoring');
  });

  it('is not a style: no frontmatter and no HTML comment', () => {
    for (const text of [VISUAL_REPORTS_TEXT, VISUAL_REPORTS_TEXT_CODEX]) {
      expect(text.startsWith('# Visual reports\n')).toBe(true);
      expect(text).not.toContain('<!--');
      expect(text).not.toMatch(/^---$/m);
    }
  });
});
