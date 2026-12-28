import { randomUUID } from 'node:crypto';

import {
  TECHNICAL_TERM_LIST,
  listSimpleViewTerms,
} from './project-state.terms';
import type { ProjectState } from './project-state.types';

function state(over: Partial<ProjectState> = {}): ProjectState {
  return {
    schemaVersion: 1,
    stateId: randomUUID(),
    revision: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Start' },
    status: 'working',
    facts: [],
    groups: [],
    parts: [],
    decisions: [],
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
    ...over,
  };
}

const part = (id: string, what: string) => ({
  id,
  name: id,
  class: 'build' as const,
  role: 'r',
  talksTo: [],
  removable: true,
  included: true,
  color: 'c1' as const,
  glyph: 'P',
  source: 'agent' as const,
  simple: { what, meaning: 'Saves time' },
});

describe('TECHNICAL_TERM_LIST plain words', () => {
  it('does not report the ordinary word "rest" as a technical term', () => {
    const rows = listSimpleViewTerms(
      state({ parts: [part('p1', 'The rest of the plan stays the same')] }),
    );
    expect(rows.map((row) => row.term)).not.toContain('rest');
  });
});

describe('TECHNICAL_TERM_LIST', () => {
  it('has about 60 unique lower-case entries', () => {
    expect(TECHNICAL_TERM_LIST.length).toBeGreaterThanOrEqual(55);
    expect(TECHNICAL_TERM_LIST.length).toBeLessThanOrEqual(70);
    expect(new Set(TECHNICAL_TERM_LIST).size).toBe(TECHNICAL_TERM_LIST.length);
    for (const term of TECHNICAL_TERM_LIST) {
      expect(term).toBe(term.toLowerCase());
    }
  });
});

describe('listSimpleViewTerms', () => {
  it('returns nothing when no Simple text uses a listed term', () => {
    expect(
      listSimpleViewTerms(state({ parts: [part('p', 'A place for posts')] })),
    ).toEqual([]);
  });

  it('reports a defined term as glossary and an undefined one as missing, with the ids using it', () => {
    const rows = listSimpleViewTerms(
      state({
        parts: [
          part('db', 'Stores everything in a Database'),
          part('hook', 'Uses a webhook to tell the shop'),
        ],
        terms: [
          { id: 'database', term: 'database', plain: 'A place that remembers' },
        ],
      }),
    );
    expect(rows).toEqual([
      { term: 'database', where: 'glossary', usedIn: ['db'] },
      { term: 'webhook', where: 'missing', usedIn: ['hook'] },
    ]);
  });

  it('matches whole words and phrases only, case-insensitively, and allows a plural', () => {
    const rows = listSimpleViewTerms(
      state({
        parts: [
          part('a', 'Several APIs and Row-Level Access'),
          part('b', 'A rapid pipelines idea and a tokenizer'),
        ],
      }),
    );
    expect(rows.map((r) => [r.term, r.usedIn])).toEqual([
      ['api', ['a']],
      ['row-level access', ['a']],
      ['pipeline', ['b']],
    ]);
  });

  it('reads every Simple text and the labels and titles that show in both views, but not Technical text that has a plain twin', () => {
    const rows = listSimpleViewTerms(
      state({
        facts: [
          {
            id: 'f',
            label: 'cache',
            value: 'token',
            source: 'text',
            simple: {
              what: 'plain',
              meaning: 'plain',
              example: 'like a tenant',
            },
          },
        ],
        questions: [
          {
            id: 'q',
            label: 'Q',
            answer: null,
            source: 'agent',
            simple: { what: 'Do you want sso?', meaning: 'm' },
          },
        ],
        decisions: [
          {
            id: 'd',
            title: 'Uses a queue',
            explain: 'a migration',
            expensive: false,
            affects: [],
            options: [
              {
                id: 'o1',
                label: 'x',
                description: 'server',
                costNow: '',
                costLater: '',
                simple: { label: 'Own server', meaning: 'm' },
              },
              {
                id: 'o2',
                label: 'y',
                description: '',
                costNow: '',
                costLater: '',
              },
            ],
            status: 'open',
            source: 'agent',
            simple: { what: 'w', meaning: 'Needs a backup plan' },
          },
        ],
      }),
    );
    expect(rows.map((r) => [r.term, r.usedIn])).toEqual([
      ['server', ['d/o1']],
      ['tenant', ['f']],
      ['sso', ['q']],
      ['cache', ['f']],
      ['queue', ['d']],
      ['backup', ['d']],
    ]);
  });

  it('reads the Technical option text when an option has no Simple text', () => {
    const rows = listSimpleViewTerms(
      state({
        decisions: [
          {
            id: 'd',
            title: 'T',
            explain: 'e',
            expensive: false,
            affects: [],
            options: [
              {
                id: 'o1',
                label: 'One tenant per row',
                description: 'plain',
                costNow: '',
                costLater: '',
              },
              {
                id: 'o2',
                label: 'plain',
                description: 'Needs a schema',
                costNow: '',
                costLater: '',
              },
              {
                id: 'o3',
                label: 'Own tenant',
                description: 'an API',
                costNow: '',
                costLater: '',
                simple: { label: 'Own space', meaning: 'Plain words' },
              },
            ],
            status: 'open',
            source: 'agent',
          },
        ],
      }),
    );
    expect(rows.map((r) => [r.term, r.usedIn])).toEqual([
      ['schema', ['d/o2']],
      ['tenant', ['d/o1']],
    ]);
  });

  it('uses a custom term list', () => {
    expect(
      listSimpleViewTerms(state({ parts: [part('p', 'A widget')] }), [
        'widget',
      ]),
    ).toEqual([{ term: 'widget', where: 'missing', usedIn: ['p'] }]);
  });
});
