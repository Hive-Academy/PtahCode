import { getBlueprint } from '@ptah-extension/shared/schemas';
import type { Blueprint } from '@ptah-extension/shared';
import {
  buildBlueprintIntake,
  costlyDecisions,
  countParts,
  emptyDraft,
  isDraftValid,
  listItemSource,
  optionalFeatures,
  parseWeeks,
  validateDraft,
} from './blueprint-flow.model';
import { isNewProjectIntakeValid } from './new-project-intake.model';

function community(): Blueprint {
  const blueprint = getBlueprint('paid-community');
  if (!blueprint) throw new Error('paid-community is missing');
  return blueprint;
}

describe('blueprint flow model', () => {
  it('starts with every optional feature off and every answer unknown', () => {
    const blueprint = community();
    const draft = emptyDraft(blueprint);
    expect(Object.values(draft.features)).toEqual(
      optionalFeatures(blueprint).map(() => false),
    );
    expect(optionalFeatures(blueprint).length).toBeGreaterThan(0);
    expect(draft.name).toBe('');
    expect(draft.deadlineUnknown).toBe(true);
    expect(Object.values(draft.texts).every((text) => text === '')).toBe(true);
    expect(draft.lists['groups']?.map((item) => item.text)).toEqual([
      'Members',
      'Creators',
      'Platform staff',
    ]);
  });

  it('requires a name and a whole number of weeks once a deadline is given', () => {
    const draft = emptyDraft(community());
    expect(validateDraft(draft).name).toContain('project name');
    expect(isDraftValid({ ...draft, name: 'Club' })).toBe(true);
    const bad = {
      ...draft,
      name: 'Club',
      deadlineUnknown: false,
      deadlineWeeks: 'soon',
    };
    expect(validateDraft(bad).deadline).toContain('whole number');
    expect(parseWeeks('12')).toBe(12);
    expect(parseWeeks('0')).toBeNull();
    expect(parseWeeks('1.5')).toBeNull();
  });

  it('marks list entries as from the blueprint, edited or added', () => {
    const items = emptyDraft(community()).lists['groups'] ?? [];
    expect(listItemSource(items[0])).toBe('blueprint');
    expect(listItemSource({ ...items[0], text: 'Fans' })).toBe('edited');
    expect(listItemSource({ id: 'x', text: 'Guests', origin: null })).toBe(
      'added',
    );
  });

  it('builds an intake that keeps unknown answers out and records every optional feature', () => {
    const blueprint = community();
    const draft = emptyDraft(blueprint);
    const firstOptional = optionalFeatures(blueprint)[0].id;
    const intake = buildBlueprintIntake(blueprint, {
      ...draft,
      name: '  Pebble Club ',
      features: { ...draft.features, [firstOptional]: true },
      texts: { ...draft.texts, countries: ' Germany ' },
    });
    expect(intake.blueprint).toEqual({
      id: 'paid-community',
      version: blueprint.version,
      status: 'draft',
      estimateNote: blueprint.provenance.estimateNote,
    });
    const input = intake.blueprintInput;
    expect(input?.name).toBe('Pebble Club');
    expect(input?.groups).toEqual(['Members', 'Creators', 'Platform staff']);
    expect(input?.featureChoices).toEqual(
      Object.fromEntries(
        optionalFeatures(blueprint).map(({ id }) => [id, id === firstOptional]),
      ),
    );
    expect(input?.gapAnswers).toEqual({ countries: 'Germany' });
    expect(input?.deadlineWeeks).toBeUndefined();
    expect(isNewProjectIntakeValid(intake)).toBe(true);
  });

  it('sends the deadline only when the user gave a number', () => {
    const blueprint = community();
    const draft = { ...emptyDraft(blueprint), name: 'Club' };
    const given = buildBlueprintIntake(blueprint, {
      ...draft,
      deadlineUnknown: false,
      deadlineWeeks: '12',
    });
    expect(given.blueprintInput?.deadlineWeeks).toBe(12);
    const unknown = buildBlueprintIntake(blueprint, {
      ...draft,
      deadlineUnknown: true,
      deadlineWeeks: '12',
    });
    expect(unknown.blueprintInput?.deadlineWeeks).toBeUndefined();
  });

  it('counts parts by class and adds an optional part only when its feature is on', () => {
    const blueprint = community();
    const draft = emptyDraft(blueprint);
    const off = countParts(blueprint, draft.features);
    expect(off.build + off.adopt + off.outside).toBe(off.total);
    const on = countParts(
      blueprint,
      Object.fromEntries(Object.keys(draft.features).map((id) => [id, true])),
    );
    expect(on.total).toBeGreaterThan(off.total);
  });

  it('finds the costly decisions, including those costly only after launch', () => {
    const blueprint = community();
    expect(costlyDecisions(blueprint).length).toBeGreaterThanOrEqual(6);
  });

  it('rejects blueprint inputs without the blueprint reference or without a name', () => {
    const blueprint = community();
    const intake = buildBlueprintIntake(blueprint, {
      ...emptyDraft(blueprint),
      name: 'Club',
    });
    expect(isNewProjectIntakeValid({ ...intake, blueprint: undefined })).toBe(
      false,
    );
    expect(
      isNewProjectIntakeValid({
        ...intake,
        blueprintInput: { name: '  ' },
      }),
    ).toBe(false);
  });
});
