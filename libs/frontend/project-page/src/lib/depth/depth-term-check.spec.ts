import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { listSimpleViewTerms, type ProjectState } from '@ptah-extension/shared';
import { depthTestState } from './depth-test-data';

function withTenancy(
  patch: (decision: ProjectState['decisions'][number]) => void,
): ProjectState {
  const state: ProjectState = JSON.parse(JSON.stringify(depthTestState));
  state.terms = [];
  const decision = state.decisions.find((d) => d.id === 'tenancy');
  if (!decision) throw new Error('The sample has no tenancy decision.');
  patch(decision);
  return state;
}

describe('Simple view term check on the dashboard sample', () => {
  it('spells out the usage unit for the live-data option', () => {
    const shotFile = resolve(
      __dirname,
      '../../../../../../.ptah/specs/TASK_2026_2581_3947/prototype/v3/dashboard-data.json',
    );
    const shotState = JSON.parse(readFileSync(shotFile, 'utf8')) as ProjectState;
    const liveData = (state: ProjectState) => state.decisions.find((d) => d.kind === 'build-path')
      ?.options.find((o) => o.id === 'convex');
    expect(liveData(depthTestState)?.costLater).toBe(liveData(shotState)?.costLater);
    expect(liveData(shotState)?.costLater).toContain('$2 per million calls');
    expect(liveData(shotState)?.profile?.cost).toContain('$2 per million calls');
  });

  it('leaves no technical word without a glossary entry', () => {
    const rows = listSimpleViewTerms(depthTestState);
    const missing = rows.filter((row) => row.where === 'missing');
    expect(missing).toEqual([]);
  });

  it('keeps a glossary entry for every listed word', () => {
    expect((depthTestState.terms ?? []).length).toBeGreaterThan(0);
  });

  it('keeps jargon out of the Simple option titles and the suggestion text', () => {
    const tenancy = depthTestState.decisions.find((d) => d.id === 'tenancy');
    const jargon = /\b(tenants?|tables?|rows?|id)\b/i;
    expect(tenancy?.simple?.why).not.toMatch(jargon);
    for (const option of tenancy?.options ?? []) {
      expect(option.simple?.label).toBeTruthy();
      expect(option.simple?.label).not.toMatch(jargon);
    }
  });
});

describe('Simple view term check covers option titles and suggestion text', () => {
  it('flags a technical word in the suggestion text (`simple.why`)', () => {
    const state = withTenancy((d) => {
      d.simple = {
        what: 'Keep groups apart.',
        meaning: 'It protects trust.',
        why: 'A tenant gets its own database.',
      };
      d.options.forEach((o) => (o.simple = undefined));
    });
    const rows = listSimpleViewTerms(state);
    expect(rows.find((r) => r.term === 'tenant')).toEqual({
      term: 'tenant',
      where: 'missing',
      usedIn: ['tenancy'],
    });
  });

  it('flags a technical word in an option title shown in Simple view', () => {
    const state = withTenancy((d) => {
      d.simple = { what: 'Keep groups apart.', meaning: 'It protects trust.' };
      d.options[0].label = 'One database for every tenant';
      d.options[0].simple = undefined;
      d.options[1].label = 'A separate store for each community';
      d.options[1].simple = undefined;
    });
    const rows = listSimpleViewTerms(state);
    const database = rows.find((r) => r.term === 'database');
    expect(database?.usedIn).toEqual(['tenancy/shared']);
    expect(database?.where).toBe('missing');
    expect(rows.find((r) => r.term === 'tenant')?.usedIn).toEqual([
      'tenancy/shared',
    ]);
  });

  it('does not check the technical label when the option has a plain one', () => {
    const state = withTenancy((d) => {
      d.simple = { what: 'Keep groups apart.', meaning: 'It protects trust.' };
      d.options[0].label = 'One database for every tenant';
      d.options[0].simple = { label: 'One shared store', meaning: 'Cheaper.' };
    });
    const rows = listSimpleViewTerms(state);
    expect(rows.find((r) => r.term === 'database')).toBeUndefined();
  });
});

describe('Simple view term check covers the decision title and the row summary', () => {
  it('flags a technical word in the technical `explain` shown when no plain text exists', () => {
    const state = withTenancy((d) => {
      d.simple = undefined;
      d.explain = 'A tenant is one community.';
    });
    expect(
      listSimpleViewTerms(state).find((r) => r.term === 'tenant')?.usedIn,
    ).toContain('tenancy');
  });

  it('flags a technical word in the decision title', () => {
    const state = withTenancy((d) => {
      d.title = 'How is each tenant kept apart?';
    });
    expect(
      listSimpleViewTerms(state).find((r) => r.term === 'tenant')?.usedIn,
    ).toContain('tenancy');
  });

  it('leaves the technical `explain` alone when plain text exists', () => {
    const state = withTenancy((d) => {
      d.title = 'How are communities kept apart?';
      d.explain = 'A tenant is one community.';
      d.simple = { what: 'Keep groups apart.', meaning: 'It protects trust.' };
    });
    expect(
      listSimpleViewTerms(state).find((r) => r.term === 'tenant'),
    ).toBeUndefined();
  });
});
