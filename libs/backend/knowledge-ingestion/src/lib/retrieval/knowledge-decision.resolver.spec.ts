/**
 * The decision gate and the decision resolver (batch B8).
 *
 * What this suite pins:
 *   - One decision area matches; zero or two match NOTHING, which is the safe
 *     direction (U9 limit 2).
 *   - The decision state the user set for a project wins over the record's
 *     fallback, and `resolvedByFallback` becomes false with it.
 *   - Without a user-set state the adapter's answer stands unchanged, which in
 *     version 1 is the `open` branch.
 *   - A null workspace root and a store that throws both resolve to `open`
 *     rather than throwing, because both are ordinary states.
 */
import {
  KnowledgeDecisionGate,
  KnowledgeDecisionResolver,
  type KnowledgeProjectDecisionReader,
} from './knowledge-decision.resolver';
import {
  ScopeDecisionsAdapter,
  type ScopeDecisionsFileReader,
} from './scope-decisions.adapter';
import {
  KNOWLEDGE_RELEASE_BRANCHES,
  type KnowledgeReleaseBranch,
} from '@ptah-extension/knowledge-contracts';
import { releaseBranchOf } from '../store/knowledge-rows';

const silentLogger = { debug: () => undefined, warn: () => undefined };

function askQuestion(question: string, options: readonly string[] = []) {
  return {
    toolName: 'AskUserQuestion',
    toolInput: {
      questions: [
        {
          question,
          header: 'Decision',
          options: options.map((label) => ({ label, description: '' })),
        },
      ],
    },
  };
}

function adapterWith(text: string | null): ScopeDecisionsAdapter {
  const reader: ScopeDecisionsFileReader = { read: async () => text };
  return new ScopeDecisionsAdapter(reader, silentLogger);
}

function projects(
  branch: KnowledgeReleaseBranch | null,
): KnowledgeProjectDecisionReader {
  return { decisionBranchFor: () => branch };
}

/** A valid v2 record, so the adapter returns a real row rather than a fallback. */
function record(status: string): string {
  return [
    '# Decisions',
    '',
    '```tech-decisions',
    JSON.stringify({
      version: 2,
      decisions: [
        { id: 'authentication', status, choice: 'OIDC' },
        { id: 'tenancy-model', status: 'product-accepted', choice: 'pooled' },
      ],
    }),
    '```',
    '',
  ].join('\n');
}

describe('KnowledgeDecisionGate', () => {
  const gate = new KnowledgeDecisionGate();

  it.each([
    ['How should we authenticate users?', 'authentication'],
    ['Which tenancy model should the database use?', 'tenancy-model'],
    ['What billing model do we charge with?', 'billing-model'],
  ])('matches %s to %s', (question, area) => {
    expect(gate.matchDecisionArea(askQuestion(question))).toBe(area);
  });

  it('matches on an option label, not only the question text', () => {
    expect(
      gate.matchDecisionArea(
        askQuestion('Which approach?', [
          'Row-level security',
          'Separate schemas',
        ]),
      ),
    ).toBe('tenancy-model');
  });

  it('matches nothing when the question spans two areas', () => {
    // Tenancy and billing in one breath has no single decision to look up, and
    // guessing one would inject the wrong half.
    expect(
      gate.matchDecisionArea(
        askQuestion('Should each tenant get its own subscription and invoice?'),
      ),
    ).toBeNull();
  });

  it('uses the capability the search tool names, even when the query mentions another area', () => {
    expect(
      gate.matchDecisionArea({
        toolName: 'mcp__ptah__ptah_knowledge_search',
        toolInput: {
          query: 'how are invoices charged per tenant',
          capability: 'authentication',
        },
      }),
    ).toBe('authentication');
  });

  it('ignores a capability that is not a decision area, or sits on another tool', () => {
    expect(
      gate.matchDecisionArea({
        toolName: 'ptah_knowledge_search',
        toolInput: { query: 'how does login work', capability: 'paging' },
      }),
    ).toBe('authentication');
    expect(
      gate.matchDecisionArea({
        toolName: 'AskUserQuestion',
        toolInput: { capability: 'billing-model' },
      }),
    ).toBeNull();
  });

  it('matches nothing for an unrelated question', () => {
    expect(
      gate.matchDecisionArea(askQuestion('Which colour should the button be?')),
    ).toBeNull();
  });

  it('matches nothing when the input carries no text', () => {
    expect(
      gate.matchDecisionArea({ toolName: 'AskUserQuestion', toolInput: {} }),
    ).toBeNull();
    expect(
      gate.matchDecisionArea({ toolName: 'AskUserQuestion', toolInput: null }),
    ).toBeNull();
  });

  it('reads the artifact title and nothing else', () => {
    expect(
      gate.matchDecisionArea({
        toolName: 'ptah_artifact_publish',
        toolInput: {
          title: 'Authentication plan',
          body: 'tenant tenant tenant',
        },
      }),
    ).toBe('authentication');
  });

  it('reads the prompt of the chat seam', () => {
    expect(
      gate.matchDecisionArea({
        toolName: 'UserPromptSubmit',
        toolInput: { prompt: 'we will charge per seat, so seat-based pricing' },
      }),
    ).toBe('billing-model');
  });

  it('matches nothing for a tool it does not inject on', () => {
    expect(
      gate.matchDecisionArea({
        toolName: 'Bash',
        toolInput: { command: 'echo authentication' },
      }),
    ).toBeNull();
  });
});

describe('KnowledgeDecisionResolver', () => {
  const gate = new KnowledgeDecisionGate();

  it('resolves open with no workspace open', async () => {
    const resolver = new KnowledgeDecisionResolver(
      gate,
      adapterWith(record('product-accepted')),
      projects('product-accepted'),
    );

    const context = await resolver.resolveForTool({
      ...askQuestion('How should we authenticate users?'),
      workspaceRoot: null,
    });

    expect(context.branch).toBe('open');
    expect(context.resolvedByFallback).toBe(true);
  });

  it('resolves open when no decision area matched', async () => {
    const resolver = new KnowledgeDecisionResolver(
      gate,
      adapterWith(record('product-accepted')),
      projects('product-accepted'),
    );

    const context = await resolver.resolveForTool({
      ...askQuestion('Which colour should the button be?'),
      workspaceRoot: '/tmp/fixture/project',
    });

    expect(context.branch).toBe('open');
  });

  it('takes the record when the user set no decision state', async () => {
    const resolver = new KnowledgeDecisionResolver(
      gate,
      adapterWith(record('class-accepted')),
      projects(null),
    );

    const context = await resolver.resolveForTool({
      ...askQuestion('How should we authenticate users?'),
      workspaceRoot: '/tmp/fixture/project',
    });

    expect(context.branch).toBe('class-accepted');
    expect(context.resolvedByFallback).toBe(false);
    expect(context.tenancyModel).toBe('pooled');
  });

  it('resolves open with no record and no user-set state, the version 1 default', async () => {
    const resolver = new KnowledgeDecisionResolver(
      gate,
      adapterWith(null),
      projects(null),
    );

    const context = await resolver.resolveForTool({
      ...askQuestion('How should we authenticate users?'),
      workspaceRoot: '/tmp/fixture/project',
    });

    expect(context.branch).toBe('open');
    expect(context.resolvedByFallback).toBe(true);
  });

  it("prefers the user's decision state over the record's fallback", async () => {
    // This is the whole point of the control: without it version 1 withholds
    // every class-bound and vendor-specific passage forever.
    const resolver = new KnowledgeDecisionResolver(
      gate,
      adapterWith(null),
      projects('product-accepted'),
    );

    const context = await resolver.resolveForTool({
      ...askQuestion('How should we authenticate users?'),
      workspaceRoot: '/tmp/fixture/project',
    });

    expect(context.branch).toBe('product-accepted');
    expect(context.resolvedByFallback).toBe(false);
  });

  it("prefers the user's decision state over a real record row too", async () => {
    const resolver = new KnowledgeDecisionResolver(
      gate,
      adapterWith(record('open')),
      projects('class-accepted'),
    );

    const context = await resolver.resolveForTool({
      ...askQuestion('How should we authenticate users?'),
      workspaceRoot: '/tmp/fixture/project',
    });

    expect(context.branch).toBe('class-accepted');
    // The other fields still come from the record: it is the only source for a
    // tenancy model or a class dimension.
    expect(context.tenancyModel).toBe('pooled');
  });

  it('falls back to the record when the project store throws', async () => {
    const throwing: KnowledgeProjectDecisionReader = {
      decisionBranchFor: () => {
        throw new Error('database is locked');
      },
    };
    const resolver = new KnowledgeDecisionResolver(
      gate,
      adapterWith(record('class-accepted')),
      throwing,
    );

    const context = await resolver.resolveForTool({
      ...askQuestion('How should we authenticate users?'),
      workspaceRoot: '/tmp/fixture/project',
    });

    expect(context.branch).toBe('class-accepted');
  });
});

describe('the stored decision state narrows as well as widens', () => {
  const gate = new KnowledgeDecisionGate();

  it('narrows a record that claims more than the user settled on', async () => {
    // The user is still deciding; the file in the repository says the product
    // is picked. The user's own answer wins in BOTH directions, or the gate
    // would release vendor-specific material they never agreed to.
    const resolver = new KnowledgeDecisionResolver(
      gate,
      adapterWith(record('product-accepted')),
      projects('open'),
    );

    const context = await resolver.resolveForTool({
      ...askQuestion('How should we authenticate users?'),
      workspaceRoot: '/tmp/fixture/project',
    });

    expect(context.branch).toBe('open');
    expect(context.resolvedByFallback).toBe(false);
  });

  it('tells a stored open apart from no stored state at all', async () => {
    const stored = new KnowledgeDecisionResolver(
      gate,
      adapterWith(null),
      projects('open'),
    );
    const unset = new KnowledgeDecisionResolver(
      gate,
      adapterWith(null),
      projects(null),
    );
    const question = {
      ...askQuestion('How should we authenticate users?'),
      workspaceRoot: '/tmp/fixture/project',
    };

    // Both release the same branch, but only one of them is the user's answer,
    // and `provenance` is now what says which: a stored `open` is the user
    // setting, an absent one is the fail-soft fallback.
    expect(await stored.resolveForTool(question)).toMatchObject({
      branch: 'open',
      resolvedByFallback: false,
      provenance: 'user-setting',
    });
    expect(await unset.resolveForTool(question)).toMatchObject({
      branch: 'open',
      resolvedByFallback: true,
      provenance: 'fallback',
    });
  });
});

describe('releaseBranchOf', () => {
  it.each(KNOWLEDGE_RELEASE_BRANCHES.map((branch) => [branch]))(
    'reads %s back as itself',
    (branch: string) => {
      expect(releaseBranchOf(branch)).toBe(branch);
    },
  );

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty string', ''],
    ['the wrong case', 'OPEN'],
    ['an unknown branch', 'all'],
    ['a number', 123],
    ['an object', {}],
  ])(
    'reads %s as not set, so the gate stays narrow',
    (_name: string, value: unknown) => {
      expect(releaseBranchOf(value)).toBeNull();
    },
  );
});
