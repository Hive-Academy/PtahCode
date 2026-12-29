import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VISUAL_REPORTS_FORM_TABLE } from './visual-reports-text';

/**
 * Agreement rule (TASK_2026_2652 component 9): the skill copy of the form
 * table matches the switch text word for word, so the two cannot drift.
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
});
