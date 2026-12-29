/**
 * The per-area decision state, end to end through the resolver (batch B8).
 *
 * The control exists because of a hole the release table opened: a branch on
 * its own moves `product-accepted` no further than `open`, since
 * `vendorAllowList` licenses vendors from the CHOICE or the accepted CLASS.
 * These tests pin that the state carries those fields and that the gate reads
 * them, because a setting that silently changes nothing is worse than no
 * setting at all.
 *
 * `provenance` is pinned alongside: the search response reports where the
 * branch came from, and "the choice is open" and "you set this to open" are
 * different facts.
 */
import {
  isPassageReleasable,
  vendorAllowList,
  type KnowledgeDecisionArea,
  type KnowledgeDecisionContext,
  type KnowledgeDecisionState,
  type KnowledgeReleaseBranch,
} from '@ptah-extension/knowledge-contracts';
import { KnowledgeDecisionResolver } from './knowledge-decision.resolver';
import type { ScopeDecisionsAdapter } from './scope-decisions.adapter';

const AREA: KnowledgeDecisionArea = 'authentication';

function recordContext(
  overrides: Partial<KnowledgeDecisionContext> = {},
): KnowledgeDecisionContext {
  return {
    branch: 'open',
    tenancyModel: null,
    choice: null,
    classes: {},
    conditions: [],
    resolvedByFallback: false,
    provenance: 'record',
    ...overrides,
  };
}

function state(
  overrides: Partial<KnowledgeDecisionState> = {},
): KnowledgeDecisionState {
  return {
    area: AREA,
    branch: 'product-accepted',
    choice: 'Auth0',
    className: null,
    updatedAt: 1,
    ...overrides,
  };
}

function setup(options: {
  readonly record?: KnowledgeDecisionContext;
  readonly branch?: KnowledgeReleaseBranch | null;
  readonly state?: KnowledgeDecisionState | null;
  readonly stateThrows?: boolean;
}) {
  const adapter = {
    resolve: jest.fn().mockResolvedValue({
      context: options.record ?? recordContext(),
      fallback: null,
      rows: [],
    }),
  } as unknown as ScopeDecisionsAdapter;
  const gate = { matchDecisionArea: () => AREA } as never;
  const resolver = new KnowledgeDecisionResolver(gate, adapter, {
    decisionBranchFor: () => options.branch ?? null,
    decisionStateFor: () => {
      if (options.stateThrows) throw new Error('store is gone');
      return options.state ?? null;
    },
  });
  return { resolver, adapter };
}

function resolve(resolver: KnowledgeDecisionResolver) {
  return resolver.resolveForTool({
    toolName: 'AskUserQuestion',
    toolInput: { question: 'which identity provider' },
    workspaceRoot: '/workspace/project',
  });
}

describe('the state the user set wins over the record', () => {
  it('replaces the branch AND reports the user as the source', async () => {
    const { resolver } = setup({
      record: recordContext({ branch: 'open' }),
      state: state(),
    });

    const context = await resolve(resolver);

    expect(context.branch).toBe('product-accepted');
    expect(context.provenance).toBe('user-setting');
    // Not a fallback: the user stated this, which is the opposite of absence.
    expect(context.resolvedByFallback).toBe(false);
  });

  it('carries the product through to the vendor allow list', async () => {
    // THE POINT OF THE WHOLE CONTROL. Without `choice`, the branch alone
    // licenses nothing and the setting is decoration.
    const { resolver } = setup({ state: state({ choice: 'Auth0' }) });

    const context = await resolve(resolver);

    expect(vendorAllowList(context)).toEqual(['auth0']);
    expect(isPassageReleasable('vendor-specific', ['Auth0'], context)).toBe(
      true,
    );
    expect(isPassageReleasable('vendor-specific', ['Okta'], context)).toBe(
      false,
    );
  });

  it('carries the class through on class-accepted', async () => {
    const { resolver } = setup({
      state: state({
        branch: 'class-accepted',
        choice: null,
        className: 'managed auth',
      }),
    });

    const context = await resolve(resolver);

    expect(context.classes).toEqual({ [AREA]: 'managed auth' });
    expect(vendorAllowList(context)).toEqual(['managed auth']);
  });

  it('replaces the record classes rather than adding to them', async () => {
    // A user who states "product accepted: Auth0" has named the choice.
    // Carrying the record's old classes alongside would license vendors they
    // never named, which is the gate widening itself behind their back.
    const { resolver } = setup({
      record: recordContext({
        branch: 'class-accepted',
        classes: { [AREA]: 'self-hosted auth' },
      }),
      state: state({ branch: 'product-accepted', choice: 'Auth0' }),
    });

    const context = await resolve(resolver);

    expect(context.classes).toEqual({});
    expect(vendorAllowList(context)).toEqual(['auth0']);
  });

  it('can narrow the gate as well as widen it', async () => {
    // The control is not a widening device. A user who moves an accepted area
    // back to `open` must actually lose the vendor passages.
    const { resolver } = setup({
      record: recordContext({ branch: 'product-accepted', choice: 'Auth0' }),
      state: state({ branch: 'open', choice: null }),
    });

    const context = await resolve(resolver);

    expect(context.branch).toBe('open');
    expect(vendorAllowList(context)).toEqual([]);
    expect(isPassageReleasable('vendor-specific', ['Auth0'], context)).toBe(
      false,
    );
  });
});

describe('what happens without a state', () => {
  it('falls back to the project-wide branch, still as a user setting', async () => {
    const { resolver } = setup({ state: null, branch: 'class-accepted' });

    const context = await resolve(resolver);

    expect(context.branch).toBe('class-accepted');
    expect(context.provenance).toBe('user-setting');
    // The coarse control carries no class, so it licenses no vendor. Stated
    // here rather than hidden: it is exactly why the per-area control exists.
    expect(vendorAllowList(context)).toEqual([]);
  });

  it('falls back to the record when the user has set nothing', async () => {
    const { resolver } = setup({
      record: recordContext({ branch: 'product-accepted', choice: 'Okta' }),
      state: null,
      branch: null,
    });

    const context = await resolve(resolver);

    expect(context.branch).toBe('product-accepted');
    expect(context.provenance).toBe('record');
    expect(vendorAllowList(context)).toEqual(['okta']);
  });

  it('reports fallback when neither the record nor a setting answered', async () => {
    const { resolver } = setup({
      record: recordContext({
        branch: 'open',
        resolvedByFallback: true,
        provenance: 'fallback',
      }),
      state: null,
      branch: null,
    });

    const context = await resolve(resolver);

    expect(context.provenance).toBe('fallback');
    expect(context.branch).toBe('open');
  });

  it('resolves to the open fallback with no workspace at all', async () => {
    const { resolver } = setup({ state: state() });

    const context = await resolver.resolveForTool({
      toolName: 'AskUserQuestion',
      toolInput: {},
      workspaceRoot: null,
    });

    expect(context).toMatchObject({
      branch: 'open',
      provenance: 'fallback',
      resolvedByFallback: true,
    });
  });
});

describe('a broken store never breaks the gate', () => {
  it('falls through to the record when the state read throws', async () => {
    const { resolver } = setup({
      record: recordContext({ branch: 'class-accepted' }),
      stateThrows: true,
      branch: null,
    });

    const context = await resolve(resolver);

    // Withholds MORE, never less: the failure direction is the safe one.
    expect(context.branch).toBe('class-accepted');
    expect(context.provenance).toBe('record');
  });

  it('works against a port that has no decisionStateFor at all', async () => {
    // The method is optional so a host that has not wired the table still
    // resolves. An absent method reads as "no state set", not as an error.
    const adapter = {
      resolve: jest.fn().mockResolvedValue({
        context: recordContext({ branch: 'proposed' }),
        fallback: null,
        rows: [],
      }),
    } as unknown as ScopeDecisionsAdapter;
    const resolver = new KnowledgeDecisionResolver(
      { matchDecisionArea: () => AREA } as never,
      adapter,
      { decisionBranchFor: () => null },
    );

    await expect(resolve(resolver)).resolves.toMatchObject({
      branch: 'proposed',
      provenance: 'record',
    });
  });
});
