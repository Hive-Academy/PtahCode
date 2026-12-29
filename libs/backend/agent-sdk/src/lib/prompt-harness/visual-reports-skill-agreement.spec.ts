import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  VISUAL_REPORTS_FORM_TABLE,
  VISUAL_REPORTS_TEXT,
} from './visual-reports-text';

/**
 * Agreement rule (TASK_2026_2652 component 9): the skill copy of the form
 * table and of its verdict rule matches the switch text word for word, so the
 * two cannot drift.
 */
const SKILL_PATH = resolve(
  __dirname,
  '../../../../../../plugins/ptah-core/skills/ptah-surface-authoring/SKILL.md',
);

describe('ptah-surface-authoring skill form table', () => {
  it('carries each row of the switch text table', () => {
    const skill = readFileSync(SKILL_PATH, 'utf8');
    const rows = VISUAL_REPORTS_FORM_TABLE.split('\n').filter((line) =>
      /^\| \d \|/.test(line),
    );
    expect(rows).toHaveLength(7);
    for (const row of rows) expect(skill).toContain(row);
  });

  it('carries the verdict rule that sends "Should I merge?" to row 7', () => {
    const skill = readFileSync(SKILL_PATH, 'utf8');
    const rules = VISUAL_REPORTS_TEXT.split('\n').filter((line) =>
      line.includes('asks for a verdict: row 7'),
    );
    expect(rules).toHaveLength(1);
    expect(skill).toContain(rules[0].replace(/^- /, ''));
  });
});
