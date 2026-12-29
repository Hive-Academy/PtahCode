import {
  BotDraftInputSchema,
  type BotDraftSurface,
  type BotEditable,
  type BotRecord,
  type BotRuntime,
  type BotScope,
} from '@ptah-extension/shared';
import { BotDraftAcceptCoordinator } from './bot-draft-accept';
import { BotDraftError } from './bot-draft-errors';
import { computeBotDraftHash } from './bot-draft-hash';
import { buildInitialDraftRow } from './bot-draft-mapping';
import type {
  BotDraftBotsPort,
  BotDraftRepositoryPort,
  BotDraftRow,
  BotDraftRowStatus,
} from './bot-draft-ports';

const WS_A = '/workspaces/alpha';

class FakeRepo implements BotDraftRepositoryPort {
  rows = new Map<string, BotDraftRow>();
  insert(row: BotDraftRow): void {
    this.rows.set(row.draftId, { ...row });
  }
  get(draftId: string): BotDraftRow | null {
    const row = this.rows.get(draftId);
    return row ? { ...row } : null;
  }
  findByClientKey(): BotDraftRow | null {
    return null;
  }
  findPendingCreateByName(): BotDraftRow[] {
    return [];
  }
  countPending(): number {
    return 0;
  }
  replaceRevision(): boolean {
    return false;
  }
  setStatus(
    draftId: string,
    from: readonly BotDraftRowStatus[],
    to: BotDraftRowStatus,
  ): boolean {
    const row = this.rows.get(draftId);
    if (!row || !from.includes(row.status)) return false;
    this.rows.set(draftId, { ...row, status: to });
    return true;
  }
  claimAccept(
    draftId: string,
    draftRevision: number,
    proposedHash: string,
    claim: string,
    now: number,
  ): boolean {
    const row = this.rows.get(draftId);
    if (
      !row ||
      row.status !== 'pending-review' ||
      row.draftRevision !== draftRevision ||
      row.proposedHash !== proposedHash
    ) {
      return false;
    }
    this.rows.set(draftId, {
      ...row,
      status: 'accepting',
      acceptClaim: claim,
      acceptClaimedAt: now,
    });
    return true;
  }
  completeAccept(
    draftId: string,
    claim: string,
    status: 'created' | 'updated',
    resultJson: string,
    editedByUser: boolean,
    finalName: string,
    now: number,
  ): boolean {
    const row = this.rows.get(draftId);
    if (!row || row.status !== 'accepting' || row.acceptClaim !== claim)
      return false;
    this.rows.set(draftId, {
      ...row,
      status,
      acceptClaim: null,
      acceptClaimedAt: null,
      resultJson,
      editedByUser,
      finalName,
      updatedAt: now,
    });
    return true;
  }
  releaseAccept(draftId: string, claim: string): boolean {
    const row = this.rows.get(draftId);
    if (!row || row.status !== 'accepting' || row.acceptClaim !== claim)
      return false;
    this.rows.set(draftId, {
      ...row,
      status: 'pending-review',
      acceptClaim: null,
      acceptClaimedAt: null,
    });
    return true;
  }
  listStaleAccepting(claimedBefore: number): BotDraftRow[] {
    return [...this.rows.values()]
      .filter(
        (r) =>
          r.status === 'accepting' &&
          r.acceptClaimedAt !== null &&
          r.acceptClaimedAt < claimedBefore,
      )
      .map((r) => ({ ...r }));
  }
  expireDue(): string[] {
    return [];
  }
  expireSession(): number {
    return 0;
  }
}

class FakeBots implements BotDraftBotsPort {
  bots = new Map<string, BotRecord>();
  originDrafts = new Map<string, string>();
  failCreate = false;
  async listVisible(): Promise<BotRecord[]> {
    return [...this.bots.values()];
  }
  async get(id: string): Promise<BotRecord | null> {
    return this.bots.get(id) ?? null;
  }
  async catalog(_scope: BotScope) {
    return {
      status: 'available' as const,
      skillIds: ['pr-checklist'],
      toolIds: ['read_file'],
      runtimeAvailable: (_runtime: BotRuntime) => true,
    };
  }
  async create(input: {
    definition: BotEditable;
    enabled: boolean;
    origin: {
      kind: 'agent-draft';
      draftId: string;
      surface: BotDraftSurface;
      inactiveTriggerNotes: string[];
    };
  }) {
    if (this.failCreate) throw new Error('boom');
    const id = '10000000-0000-4000-8000-000000000001';
    this.bots.set(id, {
      schemaVersion: 2,
      id,
      revision: 1,
      enabled: input.enabled,
      createdAt: 1000,
      updatedAt: 1000,
      archivedAt: null,
      ...input.definition,
      origin: { kind: 'manual' },
    });
    this.originDrafts.set(input.origin.draftId, id);
    return { id, revision: 1, enabled: input.enabled };
  }
  async update(): Promise<{ id: string; revision: number; enabled: boolean }> {
    throw new Error('unused');
  }
  async findByOriginDraft(draftId: string) {
    const id = this.originDrafts.get(draftId);
    const bot = id ? this.bots.get(id) : undefined;
    return bot
      ? { id: bot.id, revision: bot.revision, enabled: bot.enabled }
      : null;
  }
}

describe('BotDraftAcceptCoordinator', () => {
  it('claims, creates, completes, replays, and recovers stale claims', async () => {
    let now = 1_000_000;
    let seq = 0;
    const repo = new FakeRepo();
    const bots = new FakeBots();
    const coordinator = new BotDraftAcceptCoordinator({
      repository: repo,
      bots,
      now: () => now,
      newId: () => `claim-${++seq}`,
    });

    const proposed = BotDraftInputSchema.parse({
      name: 'Accept Bot',
      whyBot: 'Why',
      instructions: 'Do work',
      approvalMode: 'auto',
    });
    const draftId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
    const proposedHash = computeBotDraftHash({
      operation: 'create',
      targetBotId: null,
      baseRevision: null,
      workspaceRoot: WS_A,
      rationale: null,
      proposed,
    });
    repo.insert(
      buildInitialDraftRow({
        draftId,
        sessionId: 's1',
        rootSessionId: 's1',
        sessionKind: 'top-level',
        sessionTitle: null,
        workspaceRoot: WS_A,
        surface: 'chat',
        operation: 'create',
        targetBotId: null,
        baseRevision: null,
        clientKey: null,
        normalizedName: 'accept bot',
        proposed,
        proposedHash,
        rationale: null,
        hints: [],
        suggested: { approvalMode: 'auto' },
        now,
      }),
    );

    // Requires autoApproval confirmation
    await expect(
      coordinator.accept(
        {
          operation: 'create',
          draftId,
          draftRevision: 1,
          proposedHash,
          instructionsShown: true,
          confirmations: {},
          definition: proposed,
          enableAfterCreate: false,
        },
        { workspaceRoots: [WS_A] },
      ),
    ).rejects.toThrow(BotDraftError);

    // Releases claim when create fails
    bots.failCreate = true;
    await expect(
      coordinator.accept(
        {
          operation: 'create',
          draftId,
          draftRevision: 1,
          proposedHash,
          instructionsShown: true,
          confirmations: { autoApproval: true },
          definition: proposed,
          enableAfterCreate: false,
        },
        { workspaceRoots: [WS_A] },
      ),
    ).rejects.toThrow('boom');
    expect(repo.get(draftId)?.status).toBe('pending-review');

    // Simulate stale claim without bot -> recovered to pending-review, then created
    repo.claimAccept(draftId, 1, proposedHash, 'stale-claim', now);
    now += 5 * 60 * 1000 + 1;
    bots.failCreate = false;
    const created = await coordinator.accept(
      {
        operation: 'create',
        draftId,
        draftRevision: 1,
        proposedHash,
        instructionsShown: true,
        confirmations: { autoApproval: true },
        definition: proposed,
        enableAfterCreate: false,
      },
      { workspaceRoots: [WS_A] },
    );
    expect(created.status).toBe('created');
    expect(created.enabled).toBe(false);
    expect(created.replayed).toBe(false);

    // Replay returns stored result
    const replayed = await coordinator.accept(
      {
        operation: 'create',
        draftId,
        draftRevision: 1,
        proposedHash,
        instructionsShown: true,
        confirmations: { autoApproval: true },
        definition: proposed,
        enableAfterCreate: true,
      },
      { workspaceRoots: [WS_A] },
    );
    expect(replayed).toEqual({ ...created, replayed: true });
  });
});
