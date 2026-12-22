import { randomUUID } from 'node:crypto';

import { ProjectStateSchema } from './project-state.schemas';
import {
  applyProjectStateUpdate,
  parseProjectStateUpdate,
} from './project-state.update';
import type { ProjectStateUpdateResult } from './project-state.update';
import type { ProjectState } from './project-state.types';

const NOW = '2026-02-03T04:05:06.000Z';

/** A project the blueprint seed started: it holds a blueprint reference and blueprint facts. */
function seeded(): ProjectState {
  return ProjectStateSchema.parse({
    schemaVersion: 1,
    stateId: randomUUID(),
    revision: 4,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Start' },
    status: 'working',
    blueprint: {
      id: 'online-store',
      version: '1',
      status: 'draft',
      estimateNote: 'Estimates only.',
    },
    facts: [{ id: 'what', label: 'What', value: 'Shop', source: 'text' }],
    groups: [{ id: 'buyers', label: 'Buyers', source: 'blueprint' }],
    parts: [],
    decisions: [],
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
  });
}

function apply(raw: unknown): ProjectStateUpdateResult {
  const parsed = parseProjectStateUpdate(raw);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return applyProjectStateUpdate(
    { kind: 'ok', state: seeded() },
    parsed.update,
    NOW,
    randomUUID,
  );
}

function messages(result: ProjectStateUpdateResult): string {
  return result.kind === 'rejected'
    ? result.issues.map((i) => `${i.path}: ${i.message}`).join('\n')
    : '';
}

describe('applyProjectStateUpdate: blueprint values belong to the host', () => {
  it('refuses a patch that sets the blueprint reference', () => {
    const parsed = parseProjectStateUpdate({
      set: {
        blueprint: { id: 'paid-community', version: '9', status: 'reviewed' },
      },
    });
    expect(parsed.ok).toBe(false);
  });

  it('keeps the blueprint reference through other writes', () => {
    const result = apply({ set: { title: 'Better title' } });
    expect(result.kind).toBe('written');
    if (result.kind === 'written') {
      expect(result.state.blueprint).toEqual(seeded().blueprint);
    }
  });

  it.each([
    ['facts', { id: 'forged', label: 'F', value: 'x', source: 'blueprint' }],
    ['groups', { id: 'forged', label: 'G', source: 'blueprint' }],
  ])('refuses a new %s item marked source blueprint', (key, item) => {
    const result = apply({ upsert: { [key]: [item] } });
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('set by the blueprint seed only');
  });

  it('refuses to mark an existing item of another source as blueprint', () => {
    const result = apply({
      upsert: { facts: [{ id: 'what', source: 'blueprint' }] },
    });
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('set by the blueprint seed only');
  });

  it('lets a patch repeat source blueprint on an item that already has it', () => {
    const result = apply({
      upsert: {
        groups: [{ id: 'buyers', label: 'Shoppers', source: 'blueprint' }],
      },
    });
    expect(result.kind).toBe('written');
    if (result.kind === 'written') {
      expect(result.state.groups[0]).toMatchObject({
        label: 'Shoppers',
        source: 'blueprint',
      });
    }
  });
});
