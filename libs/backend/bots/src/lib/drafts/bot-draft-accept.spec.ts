import {
  BotDraftInputSchema,
  type BotEditable,
  type BotRecord,
  type BotRuntime,
  type BotScope,
} from '@ptah-extension/shared';
import { BotDraftAcceptCoordinator } from './bot-draft-accept';
import { BOT_DRAFT_ERROR_MESSAGES, BotDraftError } from './bot-draft-errors';
import { computeBotDraftHash } from './bot-draft-hash';
import { buildInitialDraftRow } from './bot-draft-mapping';
import type {
  BotDraftBotsPort,
  BotDraftDesktopControlPort,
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
    accepted?: { editedByUser: boolean; finalName: string },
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
      ...accepted,
      status: 'accepting',
      acceptClaim: claim,
      acceptClaimedAt: now,
    });
    return true;
  }
  failComplete = false;
  completeAccept(
    draftId: string,
    claim: string,
    status: 'created' | 'updated',
    resultJson: string,
    editedByUser: boolean,
    finalName: string,
    now: number,
  ): boolean {
    if (this.failComplete) throw new Error('disk full');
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
      editedByUser: false,
      finalName: null,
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
  expireSession(): string[] {
    return [];
  }
}

class FakeBots implements BotDraftBotsPort {
  isHostDeniedTool = () => false;
  bots = new Map<string, BotRecord>();
  originDrafts = new Map<string, string>();
  createCalls = 0;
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
    draftId: string;
  }) {
    this.createCalls++;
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
      origin: { kind: 'wizard-generated', generationId: input.draftId },
    });
    this.originDrafts.set(input.draftId, id);
    return { id, revision: 1, enabled: input.enabled };
  }
  async update(): Promise<{ id: string; revision: number; enabled: boolean }> {
    throw new Error('unused');
  }
  async setEnabled(): Promise<{
    id: string;
    revision: number;
    enabled: boolean;
  }> {
    throw new Error('unused');
  }
  brokenOriginDrafts = new Set<string>();
  async findByOriginDraft(draftId: string) {
    if (this.brokenOriginDrafts.has(draftId)) throw new Error('corrupt bot');
    const id = this.originDrafts.get(draftId);
    const bot = id ? this.bots.get(id) : undefined;
    return bot
      ? {
          id: bot.id,
          revision: bot.revision,
          enabled: bot.enabled,
          record: bot,
        }
      : null;
  }
}

describe('BotDraftAcceptCoordinator', () => {
  it('refuses an old create draft with dangerous grants without tool confirmation', async () => {
    const now = 1_000_000;
    let seq = 0;
    const repo = new FakeRepo();
    const bots = new FakeBots();
    const desktopControl: BotDraftDesktopControlPort = {
      isAgentDesktopControlActive: async () => false,
    };
    const coordinator = new BotDraftAcceptCoordinator({
      repository: repo,
      bots,
      desktopControl,
      now: () => now,
      newId: () => `claim-${++seq}`,
    });

    const proposed = BotDraftInputSchema.parse({
      name: 'Accept Bot',
      whyBot: 'Why',
      instructions: 'Do work',
      toolRequirements: { allow: ['Bash'], deny: [] },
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
        suggested: {},
        now,
      }),
    );

    // Requires explicit confirmation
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
    ).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
  });

  it('claims, creates, completes, replays, and recovers stale claims', async () => {
    let now = 1_000_000;
    let seq = 0;
    const repo = new FakeRepo();
    const bots = new FakeBots();
    const desktopControl: BotDraftDesktopControlPort = {
      isAgentDesktopControlActive: async () => false,
    };
    const coordinator = new BotDraftAcceptCoordinator({
      repository: repo,
      bots,
      desktopControl,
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
        definition: { ...proposed, name: 'Another name' },
        enableAfterCreate: true,
      },
      { workspaceRoots: [WS_A] },
    );
    // The answer names the saved bot, not the name in the repeated request.
    expect(created).not.toHaveProperty('name');
    expect(replayed).toEqual({
      ...created,
      replayed: true,
      name: proposed.name,
    });
  });

  it('refuses accept when desktop control is active, throws, or turns active mid-accept, while allowing replay and preserving hash checks', async () => {
    const now = 1_000_000;
    let seq = 0;
    const repo = new FakeRepo();
    const bots = new FakeBots();
    let controlFn: () => Promise<boolean> = async () => true;
    const coordinator = new BotDraftAcceptCoordinator({
      repository: repo,
      bots,
      desktopControl: {
        isAgentDesktopControlActive: () => controlFn(),
      },
      now: () => now,
      newId: () => `claim-${++seq}`,
    });

    const proposed = BotDraftInputSchema.parse({
      name: 'Guarded Bot',
      whyBot: 'Why',
      instructions: 'Do work',
    });
    const draftId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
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
        normalizedName: 'guarded bot',
        proposed,
        proposedHash,
        rationale: null,
        hints: [],
        suggested: {},
        now,
      }),
    );

    const params = {
      operation: 'create' as const,
      draftId,
      draftRevision: 1,
      proposedHash,
      instructionsShown: true as const,
      confirmations: {},
      definition: proposed,
      enableAfterCreate: false,
    };

    // 1. Active desktop control -> refused before create
    await expect(
      coordinator.accept(params, { workspaceRoots: [WS_A] }),
    ).rejects.toMatchObject({
      code: 'DESKTOP_CONTROL_ACTIVE',
      message: BOT_DRAFT_ERROR_MESSAGES.DESKTOP_CONTROL_ACTIVE,
    });
    expect(bots.createCalls).toBe(0);
    expect(repo.get(draftId)?.status).toBe('pending-review');

    // 2. Throwing port -> refused
    controlFn = async () => {
      throw new Error('setting read failed');
    };
    await expect(
      coordinator.accept(params, { workspaceRoots: [WS_A] }),
    ).rejects.toMatchObject({
      code: 'DESKTOP_CONTROL_ACTIVE',
      message: BOT_DRAFT_ERROR_MESSAGES.DESKTOP_CONTROL_ACTIVE,
    });
    expect(bots.createCalls).toBe(0);

    // 3. Non-boolean return -> refused
    controlFn = async () => 'yes' as unknown as boolean;
    await expect(
      coordinator.accept(params, { workspaceRoots: [WS_A] }),
    ).rejects.toMatchObject({ code: 'DESKTOP_CONTROL_ACTIVE' });
    expect(bots.createCalls).toBe(0);

    // 4. Becomes active between first check and second check -> claim released, nothing saved
    let checks = 0;
    controlFn = async () => {
      checks++;
      return checks >= 2;
    };
    await expect(
      coordinator.accept(params, { workspaceRoots: [WS_A] }),
    ).rejects.toMatchObject({ code: 'DESKTOP_CONTROL_ACTIVE' });
    expect(checks).toBe(2);
    expect(bots.createCalls).toBe(0);
    expect(repo.get(draftId)).toMatchObject({
      status: 'pending-review',
      acceptClaim: null,
    });

    // 5. Hash mismatch behaviour stays as DRAFT_CHANGED when desktop control is inactive
    controlFn = async () => false;
    await expect(
      coordinator.accept(
        { ...params, proposedHash: '0'.repeat(64) },
        { workspaceRoots: [WS_A] },
      ),
    ).rejects.toMatchObject({ code: 'DRAFT_CHANGED' });
    expect(bots.createCalls).toBe(0);

    // 6. Succeeds when inactive, and replay still works even when desktop control becomes active
    const created = await coordinator.accept(params, {
      workspaceRoots: [WS_A],
    });
    expect(created.status).toBe('created');
    expect(created.replayed).toBe(false);
    expect(bots.createCalls).toBe(1);

    let replayChecks = 0;
    controlFn = async () => {
      replayChecks++;
      return true;
    };
    const replayed = await coordinator.accept(params, {
      workspaceRoots: [WS_A],
    });
    expect(replayed).toMatchObject({ ...created, replayed: true });
    expect(replayChecks).toBe(0);
  });

  describe('after the bot was saved', () => {
    function setup() {
      let now = 1_000_000;
      let seq = 0;
      const repo = new FakeRepo();
      const bots = new FakeBots();
      const coordinator = new BotDraftAcceptCoordinator({
        repository: repo,
        bots,
        desktopControl: { isAgentDesktopControlActive: async () => false },
        now: () => now,
        newId: () => `claim-${++seq}`,
      });
      const proposed = BotDraftInputSchema.parse({
        name: 'Saved Bot',
        whyBot: 'Why',
        instructions: 'Do work',
      });
      const insertDraft = (draftId: string) => {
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
            normalizedName: 'saved bot',
            proposed,
            proposedHash,
            rationale: null,
            hints: [],
            suggested: {},
            now,
          }),
        );
        return {
          operation: 'create' as const,
          draftId,
          draftRevision: 1,
          proposedHash,
          instructionsShown: true as const,
          confirmations: {},
          definition: proposed,
          enableAfterCreate: false,
        };
      };
      return {
        repo,
        bots,
        coordinator,
        insertDraft,
        advance: (ms: number) => {
          now += ms;
        },
      };
    }

    it('keeps the claim when finishing the row fails, and recovery finishes it from the saved bot', async () => {
      const { repo, bots, coordinator, insertDraft, advance } = setup();
      const draftId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
      const params = insertDraft(draftId);

      params.definition = { ...params.definition, name: 'Edited saved name' };
      repo.failComplete = true;
      await expect(
        coordinator.accept(params, { workspaceRoots: [WS_A] }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });
      repo.failComplete = false;

      // The bot exists, so the row must not go back to pending-review.
      expect(bots.createCalls).toBe(1);
      expect(repo.get(draftId)?.status).toBe('accepting');

      advance(5 * 60 * 1000 + 1);
      const replayed = await coordinator.accept(params, {
        workspaceRoots: [WS_A],
      });
      expect(replayed).toMatchObject({ status: 'created', replayed: true });
      expect(repo.get(draftId)).toMatchObject({
        finalName: 'Edited saved name',
        editedByUser: true,
      });
      expect(bots.createCalls).toBe(1);
    });

    it('recovers draft-only edits from claim metadata even if the bot changes later', async () => {
      const { repo, bots, coordinator, insertDraft, advance } = setup();
      const draftId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009';
      const params = insertDraft(draftId);
      params.definition = {
        ...params.definition,
        whyBot: 'User changed the rationale',
      };
      repo.failComplete = true;
      await expect(
        coordinator.accept(params, { workspaceRoots: [WS_A] }),
      ).rejects.toMatchObject({ code: 'PERSISTENCE_UNAVAILABLE' });
      repo.failComplete = false;
      for (const [id, bot] of bots.bots)
        bots.bots.set(id, { ...bot, name: 'Later rename' });
      advance(300001);
      await coordinator.recover();
      expect(repo.get(draftId)).toMatchObject({
        finalName: 'Saved Bot',
        editedByUser: true,
        status: 'created',
      });
    });

    it('does not let one broken stale row block another accept', async () => {
      const { repo, bots, coordinator, insertDraft, advance } = setup();
      const brokenId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004';
      const brokenParams = insertDraft(brokenId);
      repo.claimAccept(
        brokenId,
        1,
        brokenParams.proposedHash,
        'crashed',
        1_000_000,
      );
      bots.brokenOriginDrafts.add(brokenId);
      advance(5 * 60 * 1000 + 1);

      const okId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005';
      const okParams = insertDraft(okId);
      const created = await coordinator.accept(okParams, {
        workspaceRoots: [WS_A],
      });
      expect(created.status).toBe('created');
      expect(repo.get(brokenId)?.status).toBe('accepting');
    });
  });

  it('gives up on a catalog read that never answers, so the next accept can run', async () => {
    const repo = new FakeRepo();
    const bots = new FakeBots();
    const coordinator = new BotDraftAcceptCoordinator({
      repository: repo,
      bots,
      desktopControl: { isAgentDesktopControlActive: async () => false },
      now: () => 1_000_000,
      newId: () => 'claim-1',
      externalCallTimeoutMs: 20,
    });
    const proposed = BotDraftInputSchema.parse({
      name: 'Slow Catalog',
      whyBot: 'Why',
      instructions: 'Do work',
    });
    const draftId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006';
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
        normalizedName: 'slow catalog',
        proposed,
        proposedHash,
        rationale: null,
        hints: [],
        suggested: {},
        now: 1_000_000,
      }),
    );
    const params = {
      operation: 'create' as const,
      draftId,
      draftRevision: 1,
      proposedHash,
      instructionsShown: true as const,
      confirmations: {},
      definition: proposed,
      enableAfterCreate: false,
    };

    const originalCatalog = bots.catalog.bind(bots);
    bots.catalog = () => new Promise(() => undefined);
    await expect(
      coordinator.accept(params, { workspaceRoots: [WS_A] }),
    ).rejects.toMatchObject({ code: 'CATALOG_UNAVAILABLE' });
    expect(bots.createCalls).toBe(0);
    expect(repo.get(draftId)?.status).toBe('pending-review');

    bots.catalog = originalCatalog;
    const created = await coordinator.accept(params, {
      workspaceRoots: [WS_A],
    });
    expect(created.status).toBe('created');
  });
});
