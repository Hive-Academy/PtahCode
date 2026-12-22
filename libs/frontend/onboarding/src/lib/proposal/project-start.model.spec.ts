import type { ProjectFact } from '@ptah-extension/shared';
import {
  buildIntakeFromFacts,
  factBadge,
  factRowState,
  isSampleOrEmpty,
  newUserGroup,
  newUserRow,
  rowsFromExtraction,
  rowsFromText,
  START_EXAMPLES,
  unknownRowCount,
} from './project-start.model';
import { isNewProjectIntakeValid } from './new-project-intake.model';

const FACTS: ProjectFact[] = [
  {
    id: 'what',
    label: 'What it is',
    value: 'A paid community',
    source: 'text',
    quote: 'paid community',
  },
  { id: 'money', label: 'How it earns', value: 'Monthly fees', source: 'text' },
  { id: 'platform', label: 'Platform', value: null, source: 'unknown' },
];

describe('project start model', () => {
  it('starts a fact with no value as Unknown and one with a value as From your text', () => {
    const rows = rowsFromExtraction(FACTS);
    expect(rows.map((row) => factBadge(row).label)).toEqual([
      'From your text',
      'From your text',
      'Unknown',
    ]);
    expect(unknownRowCount(rows)).toBe(1);
  });

  it('changes the badge when the user edits, fills, clears or restores a value', () => {
    const [what, , platform] = rowsFromExtraction(FACTS);
    expect(factRowState({ ...what, value: 'Something else' })).toBe('edited');
    expect(factRowState({ ...what, value: 'A paid community  ' })).toBe('text');
    expect(factRowState({ ...what, value: '   ' })).toBe('unknown');
    expect(factRowState({ ...platform, value: 'Web only' })).toBe('added');
    expect(factBadge({ ...platform, value: 'Web only' }).label).toBe(
      'You added',
    );
  });

  it('sends an empty fact as unknown and never as a value', () => {
    const rows = rowsFromExtraction(FACTS);
    const intake = buildIntakeFromFacts('A paid community', rows, []);
    expect(intake.unknown).toEqual([{ id: 'platform', label: 'Platform' }]);
    expect(intake.facts?.map((fact) => fact.id)).toEqual(['what', 'money']);
    expect(intake.facts?.[0]).toMatchObject({
      source: 'text',
      quote: 'paid community',
    });
  });

  it('records an edited fact as the user own with the value it replaced', () => {
    const rows = rowsFromExtraction(FACTS).map((row) =>
      row.id === 'money' ? { ...row, value: 'Yearly fees' } : row,
    );
    const money = buildIntakeFromFacts('t', rows, []).facts?.find(
      (fact) => fact.id === 'money',
    );
    expect(money).toEqual({
      id: 'money',
      label: 'How it earns',
      value: 'Yearly fees',
      source: 'user',
      editedFrom: 'Monthly fees',
    });
  });

  it('does not set audience, stack or platform, and the intake stays valid', () => {
    const intake = buildIntakeFromFacts(
      '  A paid community  ',
      rowsFromExtraction(FACTS),
      [],
    );
    expect(intake.what).toBe('A paid community');
    expect('audience' in intake).toBe(false);
    expect('stack' in intake).toBe(false);
    expect('platform' in intake).toBe(false);
    expect(isNewProjectIntakeValid(intake)).toBe(true);
  });

  it('keeps the user text as the what fact when no extracted fact carries it', () => {
    const rows = rowsFromExtraction([FACTS[1]]);
    const intake = buildIntakeFromFacts('My idea', rows, []);
    expect(intake.facts?.[0]).toMatchObject({
      id: 'what',
      value: 'My idea',
      source: 'text',
    });
  });

  it('replaces a what row left unknown with the description as the what fact', () => {
    const rows = rowsFromExtraction([
      { id: 'what', label: 'What it is', value: null, source: 'unknown' },
      FACTS[1],
    ]);
    const intake = buildIntakeFromFacts('My idea', rows, []);
    expect(intake.facts?.[0]).toMatchObject({
      id: 'what',
      value: 'My idea',
      source: 'text',
    });
    expect(intake.unknown?.some((item) => item.id === 'what')).toBe(false);
  });

  it('builds the text-only path from the user words alone', () => {
    const rows = rowsFromText(' My idea ');
    expect(rows).toHaveLength(1);
    expect(buildIntakeFromFacts(' My idea ', rows, []).facts).toEqual([
      {
        id: 'what',
        label: 'What you are building',
        value: 'My idea',
        source: 'text',
      },
    ]);
  });

  it('replaces ids the project state would refuse and ids that repeat', () => {
    const rows = rowsFromExtraction([
      { id: 'a b', label: 'One', value: 'x', source: 'text' },
      { id: 'dup', label: 'Two', value: 'y', source: 'text' },
      { id: 'dup', label: 'Three', value: 'z', source: 'text' },
    ]);
    const ids = rows.map((row) => row.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id))).toBe(
      true,
    );
  });

  it('adds user rows and groups with fresh ids marked as the user own', () => {
    const rows = rowsFromExtraction(FACTS);
    const added = newUserRow(
      'Budget',
      '',
      rows.map((row) => row.id),
    );
    expect(factBadge(added).label).toBe('Unknown');
    expect(factBadge({ ...added, value: '10k' }).label).toBe('You added');
    const group = newUserGroup('Admins', ['group-1']);
    expect(group).toMatchObject({ label: 'Admins', source: 'user' });
    expect(group.id).not.toBe('group-1');
  });

  it('offers sample text only to an empty box or one still holding a sample', () => {
    expect(isSampleOrEmpty('')).toBe(true);
    expect(isSampleOrEmpty(START_EXAMPLES[0].text)).toBe(true);
    expect(isSampleOrEmpty('my own words')).toBe(false);
  });
});

describe('classic intake helpers with optional audience and stack', () => {
  it('accepts an absent audience and stack and rejects a wrong one', () => {
    expect(isNewProjectIntakeValid({ what: 'x' })).toBe(true);
    expect(isNewProjectIntakeValid({ what: 'x', audience: 'nobody' })).toBe(
      false,
    );
    expect(isNewProjectIntakeValid({ what: 'x', stack: 'nope' })).toBe(false);
    expect(isNewProjectIntakeValid({ what: ' ' })).toBe(false);
  });
});
