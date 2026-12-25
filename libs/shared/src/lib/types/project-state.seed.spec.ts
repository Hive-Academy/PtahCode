import { randomUUID } from 'node:crypto';

import { buildSeedProjectState } from './project-state.seed';
import type { ProjectState } from './project-state.types';
import { PROJECT_STATE_LIMITS } from './project-state.types';
import type { NewProjectIntake } from './rpc/rpc-harness.types';

const NOW = '2026-03-04T05:06:07.000Z';

function seeded(intake: NewProjectIntake, newId = randomUUID): ProjectState {
  const result = buildSeedProjectState(intake, NOW, newId);
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result.issues));
  return result.state;
}

describe('buildSeedProjectState', () => {
  const textIntake: NewProjectIntake = {
    what: 'A paid community for woodworkers',
    facts: [
      {
        id: 'what',
        label: 'What',
        value: 'A paid community',
        source: 'text',
        quote: 'paid community',
      },
      {
        id: 'earning',
        label: 'How it earns',
        value: 'Monthly plans',
        source: 'user',
        editedFrom: 'Subscriptions',
      },
    ],
    groups: [{ id: 'members', label: 'Members', source: 'text' }],
    unknown: [
      { id: 'deadline', label: 'Deadline', why: 'Sets the plan length' },
      { id: 'what', label: 'Duplicate of a stated fact' },
    ],
    blueprint: { id: 'paid-community', version: '1' },
  };

  it('moves facts and groups into the state', () => {
    const state = seeded(textIntake);
    expect(state.facts.slice(0, 2)).toEqual(textIntake.facts);
    expect(state.groups).toEqual(textIntake.groups);
    expect(state.blueprint).toEqual({ id: 'paid-community', version: '1' });
  });

  it('keeps unknown facts null and never fills them in', () => {
    const state = seeded(textIntake);
    const deadline = state.facts.find((fact) => fact.id === 'deadline');
    expect(deadline).toEqual({
      id: 'deadline',
      label: 'Deadline',
      value: null,
      source: 'unknown',
      why: 'Sets the plan length',
    });
    expect(state.facts.filter((fact) => fact.id === 'what')).toHaveLength(1);
  });

  it('confirms the brief and starts at revision 1, working, not created', () => {
    const state = seeded(textIntake);
    expect(state).toMatchObject({
      schemaVersion: 1,
      revision: 1,
      updatedAt: NOW,
      status: 'working',
      gate: { briefConfirmed: true, created: false },
      parts: [],
      decisions: [],
      questions: [],
      roadmap: [],
    });
    expect(state.stage.index).toBeLessThanOrEqual(state.stage.total);
  });

  it('mints a new stateId on every call', () => {
    const a = seeded(textIntake);
    const b = seeded(textIntake);
    expect(a.stateId).not.toBe(b.stateId);
    expect(a.stateId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('omits the blueprint when none was chosen', () => {
    const state = seeded({ what: 'A thing', facts: [] });
    expect('blueprint' in state).toBe(false);
  });

  describe('classic form intake', () => {
    it('seeds audience as unknown when the intake has none', () => {
      const state = seeded({ what: 'A booking tool' });
      expect(state.facts.find((fact) => fact.id === 'audience')).toMatchObject({
        value: null,
        source: 'unknown',
      });
      expect(state.facts.find((fact) => fact.id === 'what')).toMatchObject({
        value: 'A booking tool',
        source: 'user',
      });
    });

    it('treats "unsure" as unknown and keeps a stated audience', () => {
      const unsure = seeded({ what: 'x', audience: 'unsure' });
      expect(unsure.facts.find((f) => f.id === 'audience')?.value).toBeNull();
      const stated = seeded({ what: 'x', audience: 'b2b' });
      expect(stated.facts.find((f) => f.id === 'audience')).toMatchObject({
        value: 'Businesses',
        source: 'user',
      });
    });

    it('records constraints, platform and stack only when given', () => {
      const bare = seeded({ what: 'x' });
      expect(bare.facts.map((f) => f.id)).toEqual(['what', 'audience']);
      const full = seeded({
        what: 'x',
        audience: 'internal',
        constraints: 'Offline first',
        platform: 'dotnet',
        stack: 'other',
        stackOther: 'Rust and Leptos',
      });
      expect(full.facts.map((f) => f.id)).toEqual([
        'what',
        'audience',
        'constraints',
        'platform',
        'stack',
      ]);
      expect(full.facts.find((f) => f.id === 'stack')?.value).toBe(
        'Rust and Leptos',
      );
    });

    it('shortens a text longer than the state allows instead of failing', () => {
      const state = seeded({
        what: 'x'.repeat(PROJECT_STATE_LIMITS.maxText + 500),
      });
      expect(state.facts[0].value).toHaveLength(PROJECT_STATE_LIMITS.maxText);
    });
  });

  it('reports invalid input as issues instead of throwing', () => {
    const result = buildSeedProjectState(
      {
        what: 'x',
        facts: [
          { id: 'a', label: 'A', value: 'v', source: 'text' },
          { id: 'a', label: 'A again', value: 'v', source: 'text' },
        ],
      },
      NOW,
      randomUUID,
    );
    expect(result.kind).toBe('invalid');
    expect(result.kind === 'invalid' && result.issues[0].path).toBe(
      'facts[1].id',
    );
  });
});
