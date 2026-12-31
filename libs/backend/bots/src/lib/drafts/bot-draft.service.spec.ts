import {
  BOT_DRAFT_LIMITS,
  BOT_GET_DATA_NOTE,
  BotDraftViewSchema,
  BotProposeToolResultSchema,
  revealHiddenCharacters,
  type BotDraftAcceptResult,
  type BotEditable,
  type BotRecord,
  type BotRuntime,
  type BotScope,
} from '@ptah-extension/shared';
import { BotDraftError } from './bot-draft-errors';
import { computeBotDraftHash } from './bot-draft-hash';
import type {
  BotDraftBotsPort,
  BotDraftCaller,
  BotDraftChangeListener,
  BotDraftDesktopControlPort,
  BotDraftRepositoryPort,
  BotDraftRow,
  BotDraftRowStatus,
  BotDraftViewer,
} from './bot-draft-ports';
import { BotDraftService } from './bot-draft.service';

const WS_A = '/workspaces/acme';
const WS_B = '/workspaces/other';

class InMemoryDraftRepository implements BotDraftRepositoryPort {
  rows = new Map<string, BotDraftRow>();

  insert(row: BotDraftRow): void {
    if (row.clientKey !== null) {
      const dup = this.findByClientKey(row.sessionId, row.clientKey);
      if (dup) {
        throw new Error('UNIQUE constraint failed: sessionId, clientKey');
      }
    }
    this.rows.set(row.draftId, { ...row });
  }

  get(draftId: string): BotDraftRow | null {
    const row = this.rows.get(draftId);
    return row ? { ...row } : null;
  }

  findByClientKey(sessionId: string, clientKey: string): BotDraftRow | null {
    for (const row of this.rows.values()) {
      if (row.sessionId === sessionId && row.clientKey === clientKey) {
        return { ...row };
      }
    }
    return null;
  }

  findPendingCreateByName(
    sessionId: string,
    normalizedName: string,
  ): BotDraftRow[] {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.sessionId === sessionId &&
          row.status === 'pending-review' &&
          row.operation === 'create' &&
          row.normalizedName === normalizedName,
      )
      .map((row) => ({ ...row }));
  }

  countPending(filter: { rootSessionId?: string }): number {
    let count = 0;
    for (const row of this.rows.values()) {
      if (row.status !== 'pending-review') continue;
      if (
        filter.rootSessionId !== undefined &&
        row.rootSessionId !== filter.rootSessionId
      ) {
        continue;
      }
      count++;
    }
    return count;
  }

  replaceRevision(
    draftId: string,
    expectedRevision: number,
    patch: Pick<
      BotDraftRow,
      | 'draftRevision'
      | 'normalizedName'
      | 'proposedJson'
      | 'proposedHash'
      | 'rationale'
      | 'hintsJson'
      | 'suggestedJson'
      | 'updatedAt'
      | 'expiresAt'
    >,
  ): boolean {
    const row = this.rows.get(draftId);
    if (
      !row ||
      row.status !== 'pending-review' ||
      row.draftRevision !== expectedRevision
    ) {
      return false;
    }
    this.rows.set(draftId, { ...row, ...patch });
    return true;
  }

  setStatus(
    draftId: string,
    from: readonly BotDraftRowStatus[],
    to: BotDraftRowStatus,
    patch?: Partial<
      Pick<
        BotDraftRow,
        | 'supersededBy'
        | 'updatedAt'
        | 'expiresAt'
        | 'draftRevision'
        | 'proposedHash'
      >
    >,
    expectedRevision?: number,
  ): boolean {
    const row = this.rows.get(draftId);
    if (!row || !from.includes(row.status)) return false;
    if (
      expectedRevision !== undefined &&
      row.draftRevision !== expectedRevision
    )
      return false;
    this.rows.set(draftId, { ...row, ...patch, status: to });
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
    if (!row || row.status !== 'accepting' || row.acceptClaim !== claim) {
      return false;
    }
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
    if (!row || row.status !== 'accepting' || row.acceptClaim !== claim) {
      return false;
    }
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
        (row) =>
          row.status === 'accepting' &&
          row.acceptClaimedAt !== null &&
          row.acceptClaimedAt < claimedBefore,
      )
      .map((row) => ({ ...row }));
  }

  expireDue(now: number): string[] {
    const expired: string[] = [];
    for (const [id, row] of this.rows) {
      if (
        row.status === 'pending-review' &&
        (now > row.expiresAt || now > row.absoluteExpiresAt)
      ) {
        this.rows.set(id, { ...row, status: 'expired', updatedAt: now });
        expired.push(id);
      }
    }
    return expired;
  }

  expireSession(sessionId: string, now: number): string[] {
    const expired: string[] = [];
    for (const [id, row] of this.rows) {
      if (row.sessionId === sessionId && row.status === 'pending-review') {
        this.rows.set(id, { ...row, status: 'expired', updatedAt: now });
        expired.push(id);
      }
    }
    return expired;
  }
}

class InMemoryBotsPort implements BotDraftBotsPort {
  isHostDeniedTool = (id: string) => id === 'mcp__ptah__execute_code';
  bots = new Map<string, BotRecord>();
  originDrafts = new Map<string, string>();
  catalogStatus: 'available' | 'partial' | 'unavailable' = 'available';
  catalogThrows = false;
  installedSkills = new Set<string>(['pr-checklist', 'ts-lint']);
  availableTools = new Set<string>([
    'read_file',
    'grep',
    'run_command',
    'bash',
    'write_file',
  ]);
  unavailableRuntime = false;
  createInputs: Array<{
    definition: BotEditable;
    enabled: boolean;
    draftId: string;
  }> = [];
  updateInputs: Array<{
    id: string;
    expectedRevision: number;
    definition: BotEditable;
  }> = [];
  setEnabledInputs: Array<{
    id: string;
    expectedRevision: number;
    enabled: true;
  }> = [];
  createShouldThrow: Error | null = null;
  updateShouldThrow: Error | null = null;
  setEnabledShouldThrow: Error | null = null;
  private botCounter = 0;

  async listVisible(workspaceRoot: string | null): Promise<BotRecord[]> {
    return [...this.bots.values()].filter(
      (bot) =>
        bot.archivedAt === null &&
        (bot.scope.kind === 'user' ||
          (workspaceRoot !== null &&
            bot.scope.kind === 'workspace' &&
            bot.scope.workspaceRoot === workspaceRoot)),
    );
  }

  async get(id: string): Promise<BotRecord | null> {
    return this.bots.get(id) ?? null;
  }

  async catalog(
    _scope: BotScope,
    _selection?: Parameters<BotDraftBotsPort['catalog']>[1],
  ): ReturnType<BotDraftBotsPort['catalog']> {
    if (this.catalogThrows) throw new Error('Catalog crashed');
    return {
      status: this.catalogStatus,
      skillIds: [...this.installedSkills],
      toolIds: [...this.availableTools],
      runtimeAvailable: (_runtime: BotRuntime) => !this.unavailableRuntime,
    };
  }

  async create(input: {
    definition: BotEditable;
    enabled: boolean;
    draftId: string;
  }): Promise<{ id: string; revision: number; enabled: boolean }> {
    this.createInputs.push(input);
    if (this.createShouldThrow) throw this.createShouldThrow;
    this.botCounter++;
    const id = `10000000-0000-4000-8000-${String(this.botCounter).padStart(12, '0')}`;
    const record: BotRecord = {
      schemaVersion: 2,
      id,
      revision: 1,
      enabled: input.enabled,
      createdAt: 1000,
      updatedAt: 1000,
      archivedAt: null,
      ...input.definition,
      origin: { kind: 'wizard-generated', generationId: input.draftId },
    };
    this.bots.set(id, record);
    this.originDrafts.set(input.draftId, id);
    return { id, revision: 1, enabled: input.enabled };
  }

  async update(input: {
    id: string;
    expectedRevision: number;
    definition: BotEditable;
  }): Promise<{ id: string; revision: number; enabled: boolean }> {
    this.updateInputs.push(input);
    if (this.updateShouldThrow) throw this.updateShouldThrow;
    const existing = this.bots.get(input.id);
    if (!existing || existing.revision !== input.expectedRevision) {
      throw new BotDraftError('REVISION_CONFLICT');
    }
    const nextRevision = existing.revision + 1;
    const updated: BotRecord = {
      ...existing,
      ...input.definition,
      revision: nextRevision,
      enabled: existing.enabled,
      updatedAt: existing.updatedAt + 1,
    };
    this.bots.set(input.id, updated);
    return {
      id: updated.id,
      revision: updated.revision,
      enabled: updated.enabled,
    };
  }

  async setEnabled(input: {
    id: string;
    expectedRevision: number;
    enabled: true;
  }): Promise<{ id: string; revision: number; enabled: boolean }> {
    this.setEnabledInputs.push(input);
    if (this.setEnabledShouldThrow) throw this.setEnabledShouldThrow;
    const existing = this.bots.get(input.id);
    if (!existing || existing.revision !== input.expectedRevision) {
      throw new BotDraftError('REVISION_CONFLICT');
    }
    const updated: BotRecord = {
      ...existing,
      revision: existing.revision + 1,
      enabled: input.enabled,
      updatedAt: existing.updatedAt + 1,
    };
    this.bots.set(input.id, updated);
    return {
      id: updated.id,
      revision: updated.revision,
      enabled: updated.enabled,
    };
  }

  async findByOriginDraft(
    draftId: string,
  ): Promise<{ id: string; revision: number; enabled: boolean } | null> {
    const botId = this.originDrafts.get(draftId);
    if (!botId) return null;
    const bot = this.bots.get(botId);
    return bot
      ? { id: bot.id, revision: bot.revision, enabled: bot.enabled }
      : null;
  }
}

function makeUuid(n: number): string {
  return `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
}

function makeBotRecord(
  id: string,
  overrides: Partial<BotRecord> = {},
): BotRecord {
  return {
    schemaVersion: 2,
    id,
    revision: 1,
    enabled: true,
    createdAt: 100,
    updatedAt: 100,
    archivedAt: null,
    name: 'Existing Bot',
    description: 'Existing description',
    instructions: 'Follow instructions.',
    scope: { kind: 'workspace', workspaceRoot: WS_A },
    skills: [{ id: 'pr-checklist' }],
    runtime: { kind: 'default' },
    memoryScope: { kind: 'private' },
    toolRequirements: { allow: ['read_file'], deny: ['bash'] },
    triggers: [],
    approvalRules: { mode: 'ask' },
    origin: { kind: 'manual' },
    ...overrides,
  };
}

function createHarness(
  initialNow = 1_000_000,
  options: {
    desktopControl?: BotDraftDesktopControlPort;
    onChanged?: BotDraftChangeListener;
  } = {},
) {
  let currentNow = initialNow;
  let idSeq = 0;
  const repository = new InMemoryDraftRepository();
  const bots = new InMemoryBotsPort();
  const logger = { warn: jest.fn() };
  let desktopControlActive = false;
  const desktopControl: BotDraftDesktopControlPort = options.desktopControl ?? {
    isAgentDesktopControlActive: async () => desktopControlActive,
  };
  const onChanged = jest.fn<void, [readonly string[]]>(options.onChanged);
  const service = new BotDraftService({
    repository,
    bots,
    desktopControl,
    onChanged,
    now: () => currentNow,
    newId: () => makeUuid(++idSeq),
    logger,
  });
  const caller: BotDraftCaller = {
    sessionId: 'session-1',
    rootSessionId: 'session-1',
    sessionKind: 'top-level',
    sessionTitle: null,
    workspaceRoot: WS_A,
    surface: 'chat',
  };
  const viewer: BotDraftViewer = { workspaceRoots: [WS_A] };
  return {
    service,
    repository,
    bots,
    logger,
    onChanged,
    caller,
    viewer,
    setDesktopControlActive: (active: boolean) => {
      desktopControlActive = active;
    },
    setNow: (t: number) => {
      currentNow = t;
    },
    advance: (ms: number) => {
      currentNow += ms;
    },
  };
}

const expectDraftError = async (
  promise: Promise<unknown>,
  code: BotDraftError['code'],
  field?: string,
) => {
  try {
    await promise;
    throw new Error(`Expected BotDraftError(${code}), got resolved`);
  } catch (error) {
    expect(error).toBeInstanceOf(BotDraftError);
    const err = error as BotDraftError;
    expect(err.code).toBe(code);
    if (field !== undefined) {
      expect(err.field).toBe(field);
    }
    return err;
  }
};

describe('BotDraftService', () => {
  describe('propose defaults, validation, and limits', () => {
    it('applies defaults, strips hidden characters, records hints, and computes workspaceLabel', async () => {
      const { service, caller, viewer } = createHarness();
      const res = await service.propose(
        {
          draft: {
            name: 'PR\u200B Reviewer',
            whyBot: 'Remembers review style.',
            instructions: 'Check https://example.com\nRead token safely\u202E',
          },
        },
        caller,
      );

      expect(res.status).toBe('pending-review');
      expect(res.draftRevision).toBe(1);

      const view = await service.view(res.draftId, viewer);
      expect(view.workspaceLabel).toBe('acme');
      expect(view.proposed).toEqual({
        name: 'PR Reviewer',
        description: '',
        whyBot: 'Remembers review style.',
        instructions: 'Check https://example.com\nRead token safely',
        scope: 'workspace',
        runtime: { kind: 'default' },
        skills: [],
        toolRequirements: { allow: [], deny: [] },
        memory: 'private',
        approvalMode: 'ask',
        triggerNotes: [],
      });
      expect(view.hints).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'hidden-characters-removed',
            field: 'name',
          }),
          expect.objectContaining({
            code: 'hidden-characters-removed',
            field: 'instructions',
            line: 2,
          }),
          expect.objectContaining({
            code: 'link',
            field: 'instructions',
            line: 1,
          }),
          expect.objectContaining({
            code: 'sensitive-word',
            field: 'instructions',
            line: 2,
          }),
        ]),
      );
    });

    it('hashes and installs the stored text, shows what is left as hidden characters, and refuses display text', async () => {
      const { service, caller, viewer, bots } = createHarness();
      // U+200B is stripped with a hint; U+00AD (soft hyphen) is not in the
      // strip set, so it stays in the stored text and must be shown.
      const res = await service.propose(
        {
          draft: {
            name: 'Hidden\u200B Bot',
            whyBot: 'Checks reviews.',
            instructions: 'Keep the soft\u00ADhyphen.',
          },
        },
        caller,
      );
      const view = await service.view(res.draftId, viewer);

      // The user is told that something was removed, and the stored name is clean.
      expect(view.proposed.name).toBe('Hidden Bot');
      expect(view.hints).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'hidden-characters-removed',
            field: 'name',
          }),
        ]),
      );
      // What is left is listed from the stored text.
      expect(view.hiddenCharacters).toEqual([
        { field: 'instructions', codePoint: 'U+00AD', count: 1 },
      ]);
      // The hash covers the stored bytes, soft hyphen included.
      expect(view.proposed.instructions).toBe('Keep the soft\u00ADhyphen.');
      expect(view.proposedHash).toBe(
        computeBotDraftHash({
          operation: 'create',
          targetBotId: null,
          baseRevision: null,
          workspaceRoot: WS_A,
          rationale: null,
          proposed: view.proposed,
        }),
      );

      // Sending the display text back is refused and nothing is created.
      const displayText = revealHiddenCharacters(
        view.proposed.instructions,
      ).text;
      expect(displayText).not.toBe(view.proposed.instructions);
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: res.draftId,
            draftRevision: view.draftRevision,
            proposedHash: view.proposedHash,
            instructionsShown: true,
            definition: { ...view.proposed, instructions: displayText },
            enableAfterCreate: false,
          },
          viewer,
        ),
        'INVALID_PARAMS',
      );
      expect(bots.createInputs).toHaveLength(0);

      // The stored text is accepted unchanged: not edited, soft hyphen kept.
      await service.accept(
        {
          operation: 'create',
          draftId: res.draftId,
          draftRevision: view.draftRevision,
          proposedHash: view.proposedHash,
          instructionsShown: true,
          definition: view.proposed,
          enableAfterCreate: false,
        },
        viewer,
      );
      expect(bots.createInputs[0].definition.instructions).toBe(
        'Keep the soft\u00ADhyphen.',
      );
    });

    it('rejects invalid input with first issue path, >64 KB payloads, and workspace scope with null root', async () => {
      const { service, caller } = createHarness();
      await expectDraftError(
        service.propose(
          { draft: { name: '', whyBot: 'x', instructions: 'y' } },
          caller,
        ),
        'INVALID_PARAMS',
        'draft.name',
      );

      await expectDraftError(
        service.propose(
          {
            draft: {
              name: '\u200B',
              whyBot: 'valid',
              instructions: 'valid',
            },
          },
          caller,
        ),
        'INVALID_PARAMS',
        'name',
      );

      // 16,000 4-byte emojis = 64,000 bytes + other fields > 64 KB
      await expectDraftError(
        service.propose(
          {
            draft: {
              name: 'Big Bot',
              whyBot: '😀'.repeat(500),
              instructions: '😀'.repeat(16_000),
            },
          },
          caller,
        ),
        'INVALID_PARAMS',
      );

      await expectDraftError(
        service.propose(
          {
            draft: {
              name: 'Scoped',
              whyBot: 'Needs workspace',
              instructions: 'Do work',
              scope: 'workspace',
            },
          },
          { ...caller, workspaceRoot: null },
        ),
        'NO_REVIEW_SURFACE',
      );
    });

    it('enforces 5 pending per session, 20 total pending, 10 calls per 10 min, and 20 revisions', async () => {
      const { service, caller, viewer, advance } = createHarness();

      for (let i = 1; i <= BOT_DRAFT_LIMITS.pendingPerSession; i++) {
        await service.propose(
          {
            draft: {
              name: `Bot ${i}`,
              whyBot: 'Why',
              instructions: 'Do',
            },
          },
          caller,
        );
      }

      await expectDraftError(
        service.propose(
          { draft: { name: 'Bot 6', whyBot: 'Why', instructions: 'Do' } },
          caller,
        ),
        'DRAFT_LIMIT',
      );

      // 20 total across 4 root sessions (5 each)
      for (let s = 2; s <= 4; s++) {
        for (let i = 1; i <= 5; i++) {
          await service.propose(
            {
              draft: {
                name: `S${s} Bot ${i}`,
                whyBot: 'Why',
                instructions: 'Do',
              },
            },
            {
              ...caller,
              sessionId: `session-${s}`,
              rootSessionId: `session-${s}`,
            },
          );
        }
      }
      await expectDraftError(
        service.propose(
          { draft: { name: 'Bot 21', whyBot: 'Why', instructions: 'Do' } },
          { ...caller, sessionId: 'session-5', rootSessionId: 'session-5' },
        ),
        'DRAFT_LIMIT',
      );

      // 10 proposal calls per 10 min on a fresh root session (superseding same name keeps pending count at 1)
      const rateCaller: BotDraftCaller = {
        ...caller,
        sessionId: 'rate-session',
        rootSessionId: 'rate-session',
      };
      // Clear store pending first by expiring session-4
      await service.expireSession('session-4');
      for (let i = 1; i <= BOT_DRAFT_LIMITS.proposalCallsPerWindow; i++) {
        await service.propose(
          {
            draft: {
              name: 'Same Name',
              whyBot: 'Why',
              instructions: `Instruction v${i}`,
            },
          },
          rateCaller,
        );
      }
      await expectDraftError(
        service.propose(
          {
            draft: {
              name: 'Same Name',
              whyBot: 'Why',
              instructions: 'Instruction v11',
            },
          },
          rateCaller,
        ),
        'DRAFT_LIMIT',
      );

      // After 10 minutes pass, rate limit resets
      advance(BOT_DRAFT_LIMITS.proposalCallWindowMs + 1);
      const afterWait = await service.propose(
        {
          draft: {
            name: 'Keyed Bot',
            whyBot: 'Why',
            instructions: 'v1',
          },
          clientKey: 'rev-key',
        },
        rateCaller,
      );
      expect(afterWait.draftRevision).toBe(1);

      // 20 revisions limit via clientKey
      for (let r = 2; r <= BOT_DRAFT_LIMITS.revisionsMax; r++) {
        advance(BOT_DRAFT_LIMITS.proposalCallWindowMs + 1);
        const updated = await service.propose(
          {
            draft: {
              name: 'Keyed Bot',
              whyBot: 'Why',
              instructions: `v${r}`,
            },
            clientKey: 'rev-key',
          },
          rateCaller,
        );
        expect(updated.draftRevision).toBe(r);
      }
      advance(BOT_DRAFT_LIMITS.proposalCallWindowMs + 1);
      await expectDraftError(
        service.propose(
          {
            draft: {
              name: 'Keyed Bot',
              whyBot: 'Why',
              instructions: 'v21',
            },
            clientKey: 'rev-key',
          },
          rateCaller,
        ),
        'DRAFT_LIMIT',
      );
      advance(BOT_DRAFT_LIMITS.idleTtlMs + 1);
      expect(await service.view(afterWait.draftId, viewer)).toMatchObject({
        status: 'expired',
        cannotRenew: true,
      });
    });
  });

  describe('clientKey idempotency and supersede by name', () => {
    it('returns existing draft on identical clientKey+content and bumps revision on new content', async () => {
      const { service, caller, viewer, advance } = createHarness();
      const first = await service.propose(
        {
          draft: { name: 'Alpha', whyBot: 'Why', instructions: 'v1' },
          clientKey: 'alpha-key',
        },
        caller,
      );
      const replay = await service.propose(
        {
          draft: { name: 'Alpha', whyBot: 'Why', instructions: 'v1' },
          clientKey: 'alpha-key',
        },
        caller,
      );
      expect(replay.draftId).toBe(first.draftId);
      expect(replay.draftRevision).toBe(1);

      advance(60_000);
      const next = await service.propose(
        {
          draft: { name: 'Alpha', whyBot: 'Why', instructions: 'v2' },
          clientKey: 'alpha-key',
        },
        caller,
      );
      expect(next.draftId).toBe(first.draftId);
      expect(next.draftRevision).toBe(2);
      await expectDraftError(
        service.reject(
          { draftId: first.draftId, draftRevision: first.draftRevision },
          viewer,
        ),
        'DRAFT_CHANGED',
      );

      const view = await service.view(first.draftId, viewer);
      expect(view.proposed.instructions).toBe('v2');
      expect(view.status).toBe('pending-review');
      expect(view.updatedAt).toBe(1_060_000);
    });

    it('supersedes prior pending create draft with same normalized name when clientKey is omitted', async () => {
      const { service, caller, viewer } = createHarness();
      const first = await service.propose(
        {
          draft: {
            name: '  PR  Reviewer ',
            whyBot: 'Why',
            instructions: 'v1',
          },
        },
        caller,
      );
      const second = await service.propose(
        {
          draft: {
            name: 'pr  reviewer',
            whyBot: 'Why',
            instructions: 'v2',
          },
        },
        caller,
      );

      expect(second.draftId).not.toBe(first.draftId);
      const firstView = await service.view(first.draftId, viewer);
      expect(firstView.status).toBe('superseded');
      expect(firstView.supersededBy).toBe(second.draftId);

      const status = await service.statusForAgent(
        { draftId: first.draftId },
        caller,
      );
      expect(status.status).toBe('superseded');
    });
  });

  describe('expiry and renew', () => {
    it('lazily expires after 72 h idle and caps lifetime at 7 days across revisions and renew', async () => {
      const { service, caller, viewer, advance } = createHarness(1_000_000);
      const first = await service.propose(
        {
          draft: { name: 'Expiry Bot', whyBot: 'Why', instructions: 'v1' },
          clientKey: 'exp-key',
        },
        caller,
      );

      // Advance 70 h and update -> expiresAt extends, capped by 7 days from createdAt
      advance(70 * 60 * 60 * 1000);
      await service.propose(
        {
          draft: { name: 'Expiry Bot', whyBot: 'Why', instructions: 'v2' },
          clientKey: 'exp-key',
        },
        caller,
      );
      let view = await service.view(first.draftId, viewer);
      expect(view.status).toBe('pending-review');
      expect(view.expiresAt).toBe(1_000_000 + (70 + 72) * 60 * 60 * 1000);

      // Advance 72 h + 1 ms -> lazily expired
      advance(BOT_DRAFT_LIMITS.idleTtlMs + 1);
      view = await service.view(first.draftId, viewer);
      expect(view.status).toBe('expired');
      expect(view.cannotRenew).toBeUndefined();

      // Renew before 7 days -> pending-review with new revision
      const renewed = await service.renew({ draftId: first.draftId }, viewer);
      expect(renewed.status).toBe('pending-review');
      expect(renewed.draftRevision).toBe(3);
      expect(renewed.expiresAt).toBe(
        1_000_000 + BOT_DRAFT_LIMITS.absoluteTtlMs,
      );

      // Advance past 7 days -> expired and cannot renew past absolute cap
      advance(BOT_DRAFT_LIMITS.absoluteTtlMs);
      await expectDraftError(
        service.renew({ draftId: first.draftId }, viewer),
        'DRAFT_EXPIRED',
      );
      expect((await service.view(first.draftId, viewer)).cannotRenew).toBe(
        true,
      );
    });

    it('strips hidden characters only from the fields an update changes', async () => {
      const { service, bots, caller, viewer } = createHarness(10_000);
      const targetId = makeUuid(51);
      bots.bots.set(
        targetId,
        makeBotRecord(targetId, { revision: 2, name: 'Per\u200Csian Bot' }),
      );

      const upd = await service.proposeUpdate(
        {
          botId: targetId,
          expectedRevision: 2,
          changes: { instructions: 'Check\u200B the diff' },
          rationale: 'Tighten checks',
        },
        caller,
      );
      const view = await service.view(upd.draftId, viewer);

      // The saved name keeps its joiner. The changed field is cleaned.
      expect(view.proposed.name).toBe('Per\u200Csian Bot');
      expect(view.proposed.instructions).toBe('Check the diff');
      expect(view.hints.map((hint) => hint.field)).toEqual(['instructions']);
    });

    it.each(['made_up_tool', 'mcp__ptah__execute_code'])(
      'refuses to create with a forbidden or unknown grant %s',
      async (tool) => {
        const { service, caller, viewer } = createHarness(10_000);
        const res = await service.propose(
          {
            draft: {
              name: 'Tool Bot',
              whyBot: 'Why',
              instructions: 'Do',
              toolRequirements: {
                allow: ['read_file', tool],
                deny: [],
              },
            },
          },
          caller,
        );
        expect(res.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: 'TOOL_UNRESOLVED',
              field: 'toolRequirements',
            }),
          ]),
        );
        const view = await service.view(res.draftId, viewer);
        await expectDraftError(
          service.accept(
            {
              operation: 'create',
              draftId: res.draftId,
              draftRevision: view.draftRevision,
              proposedHash: view.proposedHash,
              instructionsShown: true,
              confirmations: { toolWidening: true },
              definition: view.proposed,
              enableAfterCreate: false,
            },
            viewer,
          ),
          'INVALID_PARAMS',
          'toolRequirements',
        );
      },
    );

    it.each(['create', 'update'] as const)(
      'requires confirmation for an unchecked MCP grant on %s',
      async (operation) => {
        const { service, bots, caller, viewer } = createHarness();
        const botId = makeUuid(52);
        const tool =
          operation === 'create' ? 'mcp__example__deploy' : 'ptah_grep';
        const toolRequirements = { allow: [tool], deny: [] };
        if (operation === 'update') {
          bots.bots.set(
            botId,
            makeBotRecord(botId, {
              revision: 2,
              toolRequirements: { allow: [], deny: [] },
            }),
          );
        }
        const draft =
          operation === 'create'
            ? await service.propose(
                {
                  draft: {
                    name: 'Tool Bot',
                    whyBot: 'Why',
                    instructions: 'Do',
                    toolRequirements,
                  },
                },
                caller,
              )
            : await service.proposeUpdate(
                {
                  botId,
                  expectedRevision: 2,
                  changes: { toolRequirements },
                  rationale: 'Allow a tool',
                },
                caller,
              );
        const view = await service.view(draft.draftId, viewer);
        expect(view.diagnostics).toContainEqual(
          expect.objectContaining({
            code: 'TOOL_UNRESOLVED',
            severity: 'warning',
            message: `Ptah cannot check the tool ${tool}. Check the name before you allow it.`,
          }),
        );
        const params = {
          ...(operation === 'create'
            ? { operation, enableAfterCreate: false }
            : { operation }),
          draftId: view.draftId,
          draftRevision: view.draftRevision,
          proposedHash: view.proposedHash,
          instructionsShown: true as const,
          definition: view.proposed,
        };
        const error = await expectDraftError(
          service.accept(params, viewer),
          'CONFIRMATION_REQUIRED',
        );
        expect(error.confirmations).toEqual(['toolWidening']);
        const result = await service.accept(
          { ...params, confirmations: { toolWidening: true } },
          viewer,
        );
        expect(bots.bots.get(result.botId)?.toolRequirements.allow).toEqual([
          tool,
        ]);
      },
    );

    it('keeps a saved unknown deny through a description-only update', async () => {
      const { service, bots, caller, viewer } = createHarness();
      const botId = makeUuid(52);
      const deny = ['mcp__example__deploy'];
      bots.bots.set(
        botId,
        makeBotRecord(botId, {
          revision: 2,
          toolRequirements: { allow: [], deny },
        }),
      );
      const draft = await service.proposeUpdate(
        {
          botId,
          expectedRevision: 2,
          changes: { description: 'A new description' },
          rationale: 'Clearer text',
        },
        caller,
      );
      const view = await service.view(draft.draftId, viewer);
      expect(view.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'TOOL_UNRESOLVED',
          severity: 'warning',
        }),
      );
      await service.accept(
        {
          operation: 'update',
          draftId: view.draftId,
          draftRevision: view.draftRevision,
          proposedHash: view.proposedHash,
          instructionsShown: true,
          definition: view.proposed,
        },
        viewer,
      );
      expect(bots.bots.get(botId)?.toolRequirements.deny).toEqual(deny);
    });

    it('tells the agent only about new tool grants of an update', async () => {
      const { service, bots, caller } = createHarness();
      const botId = makeUuid(52);
      const saved = ['mcp__example__deploy', 'gone_tool'];
      bots.bots.set(
        botId,
        makeBotRecord(botId, {
          revision: 2,
          toolRequirements: { allow: saved, deny: [] },
        }),
      );
      const toolWarnings = async (
        clientKey: string,
        changes: Record<string, unknown>,
      ) =>
        (
          await service.proposeUpdate(
            {
              botId,
              expectedRevision: 2,
              changes,
              rationale: 'Clearer text',
              clientKey,
            },
            caller,
          )
        ).diagnostics
          .filter(({ code }) => code === 'TOOL_UNRESOLVED')
          .map(({ message }) => message);
      const description = { description: 'A new description' };
      expect(await toolWarnings('same', description)).toEqual([]);
      // The same key again reads the stored draft.
      expect(await toolWarnings('same', description)).toEqual([]);
      expect(
        await toolWarnings('new', {
          toolRequirements: {
            allow: [...saved, 'mcp__example__new'],
            deny: [],
          },
        }),
      ).toEqual([expect.stringContaining('mcp__example__new')]);
      expect(
        (await service.getForAgent({ id: botId }, caller)).diagnostics,
      ).toEqual([
        expect.objectContaining({ message: 'Tool gone_tool is unavailable.' }),
      ]);
    });

    it('treats a tool whose deny is removed as a new grant', async () => {
      const { service, bots, caller, viewer } = createHarness();
      const botId = makeUuid(52);
      const tool = 'mcp__example__deploy';
      bots.bots.set(
        botId,
        makeBotRecord(botId, {
          revision: 2,
          toolRequirements: { allow: [tool], deny: [tool] },
        }),
      );
      const propose = (changes: Record<string, unknown>) =>
        service.proposeUpdate(
          { botId, expectedRevision: 2, changes, rationale: 'Clearer text' },
          caller,
        );
      const warning = expect.objectContaining({
        message: `Ptah cannot check the tool ${tool}. Check the name before you allow it.`,
      });
      const kept = await propose({ description: 'A new description' });
      expect(kept.diagnostics).not.toContainEqual(warning);
      const lifted = await propose({
        toolRequirements: { allow: [tool], deny: [] },
      });
      expect(lifted.diagnostics).toContainEqual(warning);
      const view = await service.view(lifted.draftId, viewer);
      expect(view.diagnostics).toContainEqual(warning);
    });

    it('refuses an unavailable tool whose deny is removed', async () => {
      const { service, bots, caller, viewer } = createHarness();
      const botId = makeUuid(52);
      const tool = 'gone_tool';
      bots.bots.set(
        botId,
        makeBotRecord(botId, {
          revision: 2,
          toolRequirements: { allow: [tool], deny: [tool] },
        }),
      );
      const draft = await service.proposeUpdate(
        {
          botId,
          expectedRevision: 2,
          changes: { toolRequirements: { allow: [tool], deny: [] } },
          rationale: 'Lift the deny',
        },
        caller,
      );
      const view = await service.view(draft.draftId, viewer);
      const error = await expectDraftError(
        service.accept(
          {
            operation: 'update',
            draftId: view.draftId,
            draftRevision: view.draftRevision,
            proposedHash: view.proposedHash,
            instructionsShown: true,
            definition: view.proposed,
            confirmations: { toolWidening: true },
          },
          viewer,
        ),
        'INVALID_PARAMS',
      );
      expect(error.message).toBe('Tool gone_tool is unavailable.');
    });

    it('does not block an update on a saved allowed tool that the catalog no longer lists', async () => {
      const { service, bots, caller, viewer } = createHarness(10_000);
      const targetId = makeUuid(52);
      bots.bots.set(
        targetId,
        makeBotRecord(targetId, {
          revision: 2,
          toolRequirements: { allow: ['gone_tool'], deny: [] },
        }),
      );
      const upd = await service.proposeUpdate(
        {
          botId: targetId,
          expectedRevision: 2,
          changes: { description: 'A new description' },
          rationale: 'Clearer text',
        },
        caller,
      );
      const view = await service.view(upd.draftId, viewer);
      expect(view.diagnostics.map((item) => item.code)).not.toContain(
        'TOOL_UNRESOLVED',
      );
      const updated = await service.accept(
        {
          operation: 'update',
          draftId: upd.draftId,
          draftRevision: view.draftRevision,
          proposedHash: view.proposedHash,
          instructionsShown: true,
          definition: view.proposed,
        },
        viewer,
      );
      expect(updated.status).toBe('updated');
    });

    it('does not renew an expired update whose bot changed since the proposal', async () => {
      const { service, bots, caller, viewer, advance } = createHarness(10_000);
      const targetId = makeUuid(51);
      bots.bots.set(targetId, makeBotRecord(targetId, { revision: 2 }));
      const { draftId } = await service.proposeUpdate(
        {
          botId: targetId,
          expectedRevision: 2,
          changes: { instructions: 'Updated instructions' },
          rationale: 'Tighten checks',
        },
        caller,
      );
      advance(BOT_DRAFT_LIMITS.idleTtlMs + 1);
      const expired = await service.view(draftId, viewer);
      expect(expired.status).toBe('expired');
      expect(expired.cannotRenew).toBeUndefined();

      bots.bots.set(targetId, makeBotRecord(targetId, { revision: 3 }));
      expect((await service.view(draftId, viewer)).cannotRenew).toBe(true);
      await expectDraftError(
        service.renew({ draftId }, viewer),
        'REVISION_CONFLICT',
      );
      expect((await service.view(draftId, viewer)).status).toBe('expired');
    });

    it('expires update drafts lazily when target bot is archived or deleted, and supports expireDue/expireSession', async () => {
      const { service, bots, caller, viewer, advance } = createHarness(10_000);
      const targetId = makeUuid(50);
      bots.bots.set(targetId, makeBotRecord(targetId, { revision: 2 }));

      const upd = await service.proposeUpdate(
        {
          botId: targetId,
          expectedRevision: 2,
          changes: { instructions: 'Updated instructions' },
          rationale: 'Tighten checks',
        },
        caller,
      );
      expect(upd.changedFields).toEqual(['instructions']);

      // Archive target bot -> draft lazily expires
      bots.bots.set(
        targetId,
        makeBotRecord(targetId, { revision: 2, archivedAt: 15_000 }),
      );
      const view = await service.view(upd.draftId, viewer);
      expect(view.status).toBe('expired');
      expect(view.cannotRenew).toBe(true);
      bots.bots.delete(targetId);
      expect((await service.view(upd.draftId, viewer)).cannotRenew).toBe(true);

      // Create another draft and expire via expireSession & expireDue
      const d2 = await service.propose(
        { draft: { name: 'Temp 1', whyBot: 'Why', instructions: 'Do' } },
        caller,
      );
      const d3 = await service.propose(
        { draft: { name: 'Temp 2', whyBot: 'Why', instructions: 'Do' } },
        {
          ...caller,
          sessionId: 'other-session',
          rootSessionId: 'other-session',
        },
      );

      expect(await service.expireSession(caller.sessionId)).toBe(1);
      expect((await service.view(d2.draftId, viewer)).status).toBe('expired');
      expect((await service.view(d3.draftId, viewer)).status).toBe(
        'pending-review',
      );

      advance(BOT_DRAFT_LIMITS.idleTtlMs + 1);
      expect(await service.expireDue()).toBe(1);
      expect((await service.view(d3.draftId, viewer)).status).toBe('expired');
    });
  });

  describe('duplicate names and suggested wider options', () => {
    it('detects NFKC/case-insensitive duplicates against workspace + user bots while ignoring archived and update target', async () => {
      const { service, bots, caller, viewer } = createHarness();
      const wsBotId = makeUuid(60);
      const userBotId = makeUuid(61);
      const archivedId = makeUuid(62);
      const foreignId = makeUuid(63);

      bots.bots.set(wsBotId, makeBotRecord(wsBotId, { name: 'PR Reviewer' }));
      bots.bots.set(
        userBotId,
        makeBotRecord(userBotId, {
          name: 'User Helper',
          scope: { kind: 'user' },
        }),
      );
      bots.bots.set(
        archivedId,
        makeBotRecord(archivedId, {
          name: 'Archived Bot',
          archivedAt: 500,
        }),
      );
      bots.bots.set(
        foreignId,
        makeBotRecord(foreignId, {
          name: 'Foreign Bot',
          scope: { kind: 'workspace', workspaceRoot: WS_B },
        }),
      );

      // Full-width NFKC compatibility match
      const dupRes = await service.propose(
        {
          draft: {
            name: '  ｐｒ reviewer ',
            whyBot: 'Why',
            instructions: 'Do',
          },
        },
        caller,
      );
      expect(dupRes.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'DUPLICATE_NAME', field: 'name' }),
        ]),
      );

      expect(
        await service.checkName(
          { draftId: dupRes.draftId, name: 'USER HELPER' },
          viewer,
        ),
      ).toEqual({ available: false, conflictBotId: userBotId });

      expect(
        await service.checkName(
          { draftId: dupRes.draftId, name: 'Archived Bot' },
          viewer,
        ),
      ).toEqual({ available: true });

      expect(
        await service.checkName(
          { draftId: dupRes.draftId, name: 'Foreign Bot' },
          viewer,
        ),
      ).toEqual({ available: true });

      // Update draft excludes its own targetBotId from duplicate conflict
      const upd = await service.proposeUpdate(
        {
          botId: wsBotId,
          expectedRevision: 1,
          changes: { description: 'Updated desc' },
          rationale: 'Update',
        },
        caller,
      );
      expect(upd.diagnostics).toEqual([]);
      const updView = await service.view(upd.draftId, viewer);
      expect(BotDraftViewSchema.safeParse(updView).success).toBe(true);
      expect(updView.target?.current.whyBot).toBe('');
      expect(
        await service.checkName(
          { draftId: upd.draftId, name: 'pr reviewer' },
          viewer,
        ),
      ).toEqual({ available: true });
    });

    it('keeps wider agent values in proposed and populates suggested', async () => {
      const { service, caller, viewer } = createHarness();
      const res = await service.propose(
        {
          draft: {
            name: 'Wide Bot',
            whyBot: 'Why',
            instructions: 'Do',
            approvalMode: 'auto',
            memory: 'private',
            scope: 'user',
          },
        },
        caller,
      );
      const view = await service.view(res.draftId, viewer);
      expect(view.proposed.approvalMode).toBe('auto');
      expect(view.proposed.scope).toBe('user');
      expect(view.suggested).toEqual({
        approvalMode: 'auto',
        scope: 'user',
      });

      // A user-scope draft still belongs to the workspace it was proposed from.
      for (const roots of [[WS_B], []]) {
        await expectDraftError(
          service.view(res.draftId, { workspaceRoots: roots }),
          'NOT_FOUND',
        );
      }

      const wsWide = await service.propose(
        {
          draft: {
            name: 'Memory Bot',
            whyBot: 'Why',
            instructions: 'Do',
            memory: 'workspace',
          },
        },
        caller,
      );
      const wsView = await service.view(wsWide.draftId, viewer);
      expect(wsView.proposed.memory).toBe('workspace');
      expect(wsView.suggested).toEqual({ memory: 'workspace' });
    });
  });

  describe('accept lifecycle, security gates, concurrency, and recovery', () => {
    it('enforces viewer authorization, replays stored result, and enforces status/hash/operation checks', async () => {
      const { service, bots, caller, viewer } = createHarness();
      const res = await service.propose(
        {
          draft: {
            name: 'Safe Bot',
            whyBot: 'Why',
            instructions: 'Review code',
            skills: ['pr-checklist'],
          },
        },
        caller,
      );
      const view = await service.view(res.draftId, viewer);

      // Foreign viewer refused
      await expectDraftError(
        service.view(res.draftId, { workspaceRoots: [WS_B] }),
        'NOT_FOUND',
      );
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: res.draftId,
            draftRevision: view.draftRevision,
            proposedHash: view.proposedHash,
            instructionsShown: true,
            definition: view.proposed,
            enableAfterCreate: false,
          },
          { workspaceRoots: [WS_B] },
        ),
        'NOT_FOUND',
      );

      // Hash / revision / operation mismatch -> DRAFT_CHANGED
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: res.draftId,
            draftRevision: view.draftRevision + 1,
            proposedHash: view.proposedHash,
            instructionsShown: true,
            definition: view.proposed,
            enableAfterCreate: false,
          },
          viewer,
        ),
        'DRAFT_CHANGED',
      );
      await expectDraftError(
        service.accept(
          {
            operation: 'update',
            draftId: res.draftId,
            draftRevision: view.draftRevision,
            proposedHash: view.proposedHash,
            instructionsShown: true,
            definition: view.proposed,
          },
          viewer,
        ),
        'DRAFT_CHANGED',
      );

      // Accept with enableAfterCreate: false -> bots.create receives enabled: false
      const created = await service.accept(
        {
          operation: 'create',
          draftId: res.draftId,
          draftRevision: view.draftRevision,
          proposedHash: view.proposedHash,
          instructionsShown: true,
          definition: view.proposed,
          enableAfterCreate: false,
        },
        viewer,
      );
      expect(created).toMatchObject({
        status: 'created',
        revision: 1,
        enabled: false,
        replayed: false,
      });
      expect(bots.createInputs[0].enabled).toBe(false);

      // Replay returns stored result with replayed: true
      const replayed = await service.accept(
        {
          operation: 'create',
          draftId: res.draftId,
          draftRevision: view.draftRevision,
          proposedHash: view.proposedHash,
          instructionsShown: true,
          definition: view.proposed,
          enableAfterCreate: true,
        },
        viewer,
      );
      expect(replayed).toEqual({
        ...created,
        replayed: true,
        name: view.proposed.name,
      });
      expect(bots.createInputs).toHaveLength(1);
    });

    it('rejects non-pending and expired drafts on accept and reject', async () => {
      const { service, caller, viewer, advance } = createHarness();
      const d1 = await service.propose(
        { draft: { name: 'Rejectable', whyBot: 'Why', instructions: 'Do' } },
        caller,
      );
      const v1 = await service.view(d1.draftId, viewer);
      expect(
        await service.reject(
          { draftRevision: d1.draftRevision, draftId: d1.draftId },
          viewer,
        ),
      ).toEqual({
        status: 'rejected',
      });
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: d1.draftId,
            draftRevision: v1.draftRevision,
            proposedHash: v1.proposedHash,
            instructionsShown: true,
            definition: v1.proposed,
            enableAfterCreate: false,
          },
          viewer,
        ),
        'DRAFT_NOT_PENDING',
      );

      const d2 = await service.propose(
        { draft: { name: 'Expirable', whyBot: 'Why', instructions: 'Do' } },
        caller,
      );
      const v2 = await service.view(d2.draftId, viewer);
      advance(BOT_DRAFT_LIMITS.idleTtlMs + 1);
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: d2.draftId,
            draftRevision: v2.draftRevision,
            proposedHash: v2.proposedHash,
            instructionsShown: true,
            definition: v2.proposed,
            enableAfterCreate: false,
          },
          viewer,
        ),
        'DRAFT_EXPIRED',
      );
    });

    it('enforces all four confirmation kinds on create and update', async () => {
      const { service, bots, caller, viewer, repository } = createHarness();

      // Create with autoApproval + workspaceMemory
      const dCreate = await service.propose(
        {
          draft: {
            name: 'Wide Create',
            whyBot: 'Why',
            instructions: 'Do',
            approvalMode: 'auto',
            memory: 'workspace',
          },
        },
        caller,
      );
      const vCreate = await service.view(dCreate.draftId, viewer);
      const err1 = await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: dCreate.draftId,
            draftRevision: vCreate.draftRevision,
            proposedHash: vCreate.proposedHash,
            instructionsShown: true,
            definition: vCreate.proposed,
            enableAfterCreate: false,
          },
          viewer,
        ),
        'CONFIRMATION_REQUIRED',
      );
      expect(err1.confirmations).toEqual(['autoApproval', 'workspaceMemory']);

      // User edits scope to 'user' with private memory -> needs userScope confirmation
      const errUser = await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: dCreate.draftId,
            draftRevision: vCreate.draftRevision,
            proposedHash: vCreate.proposedHash,
            instructionsShown: true,
            definition: {
              ...vCreate.proposed,
              scope: 'user',
              memory: 'private',
              approvalMode: 'ask',
            },
            enableAfterCreate: false,
          },
          viewer,
        ),
        'CONFIRMATION_REQUIRED',
      );
      expect(errUser.confirmations).toEqual(['userScope']);

      // With confirmations provided, create succeeds and sets editedByUser: true
      const okUser = await service.accept(
        {
          operation: 'create',
          draftId: dCreate.draftId,
          draftRevision: vCreate.draftRevision,
          proposedHash: vCreate.proposedHash,
          instructionsShown: true,
          confirmations: { userScope: true },
          definition: {
            ...vCreate.proposed,
            name: 'Edited reviewer',
            scope: 'user',
            memory: 'private',
            approvalMode: 'ask',
          },
          enableAfterCreate: false,
        },
        viewer,
      );
      expect(okUser.status).toBe('created');
      expect(
        (await service.view(dCreate.draftId, viewer)).result,
      ).toMatchObject({ name: 'Edited reviewer', scope: 'user' });
      const legacy = repository.rows.get(dCreate.draftId);
      if (!legacy) throw new Error('Missing accepted draft');
      legacy.resultJson = JSON.stringify({ ...okUser, scope: undefined });
      expect((await service.view(dCreate.draftId, viewer)).result?.scope).toBe(
        'user',
      );
      const status = await service.statusForAgent(
        { draftId: dCreate.draftId },
        caller,
      );
      expect(status.editedByUser).toBe(true);

      // Update toolWidening (added allow or removed deny) and update never changes enabled
      const targetId = makeUuid(70);
      bots.bots.set(
        targetId,
        makeBotRecord(targetId, {
          revision: 4,
          enabled: false,
          approvalRules: { mode: 'auto' },
          toolRequirements: { allow: ['read_file'], deny: ['bash', 'rm'] },
        }),
      );
      const dUpdate = await service.proposeUpdate(
        {
          botId: targetId,
          expectedRevision: 4,
          changes: {
            toolRequirements: {
              allow: ['read_file', 'write_file'],
              deny: ['bash'],
            },
          },
          rationale: 'Allow writes and remove rm deny',
        },
        caller,
      );
      const vUpdate = await service.view(dUpdate.draftId, viewer);

      // Existing autoApproval does not need re-confirming, only toolWidening
      const errWiden = await expectDraftError(
        service.accept(
          {
            operation: 'update',
            draftId: dUpdate.draftId,
            draftRevision: vUpdate.draftRevision,
            proposedHash: vUpdate.proposedHash,
            instructionsShown: true,
            definition: vUpdate.proposed,
          },
          viewer,
        ),
        'CONFIRMATION_REQUIRED',
      );
      expect(errWiden.confirmations).toEqual(['toolWidening']);

      const updated = await service.accept(
        {
          operation: 'update',
          draftId: dUpdate.draftId,
          draftRevision: vUpdate.draftRevision,
          proposedHash: vUpdate.proposedHash,
          instructionsShown: true,
          confirmations: { toolWidening: true },
          definition: vUpdate.proposed,
        },
        viewer,
      );
      expect(updated).toEqual({
        status: 'updated',
        botId: targetId,
        revision: 5,
        enabled: false,
        replayed: false,
      });
    });

    it('rejects accept on CATALOG_UNAVAILABLE, SKILL_UNRESOLVED, unavailable runtime, WORKSPACE_CHANGED, DUPLICATE_NAME, and REVISION_CONFLICT', async () => {
      const { service, bots, caller, viewer } = createHarness();
      const d1 = await service.propose(
        {
          draft: {
            name: 'Dep Bot',
            whyBot: 'Why',
            instructions: 'Do',
            skills: ['missing-skill'],
          },
        },
        caller,
      );
      const v1 = await service.view(d1.draftId, viewer);

      // Catalog partial / unavailable -> CATALOG_UNAVAILABLE
      bots.catalogStatus = 'partial';
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: d1.draftId,
            draftRevision: v1.draftRevision,
            proposedHash: v1.proposedHash,
            instructionsShown: true,
            definition: v1.proposed,
            enableAfterCreate: false,
          },
          viewer,
        ),
        'CATALOG_UNAVAILABLE',
      );

      // Skill unresolved -> SKILL_UNRESOLVED
      bots.catalogStatus = 'available';
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: d1.draftId,
            draftRevision: v1.draftRevision,
            proposedHash: v1.proposedHash,
            instructionsShown: true,
            definition: v1.proposed,
            enableAfterCreate: false,
          },
          viewer,
        ),
        'SKILL_UNRESOLVED',
      );

      // Unavailable runtime -> INVALID_PARAMS with field 'runtime'
      bots.unavailableRuntime = true;
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: d1.draftId,
            draftRevision: v1.draftRevision,
            proposedHash: v1.proposedHash,
            instructionsShown: true,
            definition: { ...v1.proposed, skills: ['pr-checklist'] },
            enableAfterCreate: false,
          },
          viewer,
        ),
        'INVALID_PARAMS',
        'runtime',
      );
      bots.unavailableRuntime = false;

      // WORKSPACE_CHANGED: user-scope draft edited to workspace scope when workspace is closed
      const dUser = await service.propose(
        {
          draft: {
            name: 'Scope Switch',
            whyBot: 'Why',
            instructions: 'Do',
            scope: 'user',
          },
        },
        { ...caller, workspaceRoot: null },
      );
      const vUser = await service.view(dUser.draftId, { workspaceRoots: [] });
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: dUser.draftId,
            draftRevision: vUser.draftRevision,
            proposedHash: vUser.proposedHash,
            instructionsShown: true,
            definition: { ...vUser.proposed, scope: 'workspace' },
            enableAfterCreate: false,
          },
          { workspaceRoots: [] },
        ),
        'WORKSPACE_CHANGED',
      );

      // DUPLICATE_NAME at accept
      const existingId = makeUuid(80);
      bots.bots.set(existingId, makeBotRecord(existingId, { name: 'Taken' }));
      await expectDraftError(
        service.accept(
          {
            operation: 'create',
            draftId: d1.draftId,
            draftRevision: v1.draftRevision,
            proposedHash: v1.proposedHash,
            instructionsShown: true,
            definition: { ...v1.proposed, name: 'TAKEN', skills: [] },
            enableAfterCreate: false,
          },
          viewer,
        ),
        'DUPLICATE_NAME',
      );

      // REVISION_CONFLICT on update when target revision moved
      const updTargetId = makeUuid(81);
      bots.bots.set(updTargetId, makeBotRecord(updTargetId, { revision: 2 }));
      const dUpd = await service.proposeUpdate(
        {
          botId: updTargetId,
          expectedRevision: 2,
          changes: { description: 'Changed' },
          rationale: 'Refresh',
        },
        caller,
      );
      const vUpd = await service.view(dUpd.draftId, viewer);
      bots.bots.set(updTargetId, makeBotRecord(updTargetId, { revision: 3 }));
      await expectDraftError(
        service.accept(
          {
            operation: 'update',
            draftId: dUpd.draftId,
            draftRevision: vUpd.draftRevision,
            proposedHash: vUpd.proposedHash,
            instructionsShown: true,
            definition: vUpd.proposed,
          },
          viewer,
        ),
        'REVISION_CONFLICT',
      );
    });

    it('releases claim on error, recovers stale claims after 5 minutes, and serializes concurrent same-name accepts', async () => {
      const { service, repository, bots, caller, viewer, advance } =
        createHarness(1_000_000);

      // 1. Release claim on create error
      const dFail = await service.propose(
        { draft: { name: 'Retryable', whyBot: 'Why', instructions: 'Do' } },
        caller,
      );
      const vFail = await service.view(dFail.draftId, viewer);
      bots.createShouldThrow = new Error('SQLite busy');
      await expect(
        service.accept(
          {
            operation: 'create',
            draftId: dFail.draftId,
            draftRevision: vFail.draftRevision,
            proposedHash: vFail.proposedHash,
            instructionsShown: true,
            definition: vFail.proposed,
            enableAfterCreate: false,
          },
          viewer,
        ),
      ).rejects.toThrow('SQLite busy');
      bots.createShouldThrow = null;
      expect(repository.get(dFail.draftId)?.status).toBe('pending-review');

      // 2. Stale claim recovery (> 5 min): if bot already created -> completes & replays
      repository.claimAccept(
        dFail.draftId,
        vFail.draftRevision,
        vFail.proposedHash,
        'crashed-claim-1',
        1_000_000,
      );
      const createdBot = await bots.create({
        definition: {
          name: 'Retryable',
          description: '',
          instructions: 'Do',
          scope: { kind: 'workspace', workspaceRoot: WS_A },
          skills: [],
          runtime: { kind: 'default' },
          memoryScope: { kind: 'private' },
          toolRequirements: { allow: [], deny: [] },
          triggers: [],
          approvalRules: { mode: 'ask' },
        },
        enabled: false,
        draftId: dFail.draftId,
      });
      advance(5 * 60 * 1000 + 1);
      const replayed = await service.accept(
        {
          operation: 'create',
          draftId: dFail.draftId,
          draftRevision: vFail.draftRevision,
          proposedHash: vFail.proposedHash,
          instructionsShown: true,
          definition: vFail.proposed,
          enableAfterCreate: false,
        },
        viewer,
      );
      expect(replayed).toEqual({
        status: 'created',
        botId: createdBot.id,
        revision: 1,
        enabled: false,
        replayed: true,
        name: vFail.proposed.name,
      });

      // 3. Stale claim recovery (> 5 min) without bot -> releases back to pending-review
      const dRelease = await service.propose(
        {
          draft: { name: 'Recover Release', whyBot: 'Why', instructions: 'Do' },
        },
        caller,
      );
      const vRelease = await service.view(dRelease.draftId, viewer);
      repository.claimAccept(
        dRelease.draftId,
        vRelease.draftRevision,
        vRelease.proposedHash,
        'crashed-claim-2',
        1_300_001,
      );
      advance(5 * 60 * 1000 + 1);
      const createdAfterRelease = await service.accept(
        {
          operation: 'create',
          draftId: dRelease.draftId,
          draftRevision: vRelease.draftRevision,
          proposedHash: vRelease.proposedHash,
          instructionsShown: true,
          definition: vRelease.proposed,
          enableAfterCreate: false,
        },
        viewer,
      );
      expect(createdAfterRelease.status).toBe('created');
      expect(createdAfterRelease.replayed).toBe(false);

      // 4. Two concurrent accepts of different drafts with the same name -> one wins, one gets DUPLICATE_NAME
      const dA = await service.propose(
        { draft: { name: 'Twin Bot', whyBot: 'Why', instructions: 'A' } },
        caller,
      );
      const dB = await service.propose(
        { draft: { name: 'Twin Bot', whyBot: 'Why', instructions: 'B' } },
        { ...caller, sessionId: 'session-2', rootSessionId: 'session-2' },
      );
      const vA = await service.view(dA.draftId, viewer);
      const vB = await service.view(dB.draftId, viewer);

      const results = await Promise.allSettled([
        service.accept(
          {
            operation: 'create',
            draftId: dA.draftId,
            draftRevision: vA.draftRevision,
            proposedHash: vA.proposedHash,
            instructionsShown: true,
            definition: vA.proposed,
            enableAfterCreate: false,
          },
          viewer,
        ),
        service.accept(
          {
            operation: 'create',
            draftId: dB.draftId,
            draftRevision: vB.draftRevision,
            proposedHash: vB.proposedHash,
            instructionsShown: true,
            definition: vB.proposed,
            enableAfterCreate: false,
          },
          viewer,
        ),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
        code: 'DUPLICATE_NAME',
      });
    });
  });

  describe('agent read tools and session isolation', () => {
    it('never returns archived bots, foreign bots, or host paths, and caps list at 50 rows', async () => {
      const { service, bots, caller } = createHarness();
      for (let i = 1; i <= 55; i++) {
        const id = makeUuid(100 + i);
        bots.bots.set(
          id,
          makeBotRecord(id, {
            name: `Bot ${i}`,
            instructions: 'SECRET INSTRUCTIONS',
            scope: { kind: 'workspace', workspaceRoot: WS_A },
          }),
        );
      }
      const userId = makeUuid(200);
      bots.bots.set(
        userId,
        makeBotRecord(userId, {
          name: 'User Bot',
          scope: { kind: 'user' },
          instructions: 'USER INSTRUCTIONS',
        }),
      );
      const archivedId = makeUuid(201);
      bots.bots.set(
        archivedId,
        makeBotRecord(archivedId, {
          name: 'Archived Bot',
          archivedAt: 999,
        }),
      );
      const foreignId = makeUuid(202);
      bots.bots.set(
        foreignId,
        makeBotRecord(foreignId, {
          name: 'Foreign Bot',
          scope: { kind: 'workspace', workspaceRoot: WS_B },
        }),
      );

      const listed = await service.listForAgent({}, caller);
      expect(listed.bots).toHaveLength(BOT_DRAFT_LIMITS.listMaxRows);
      expect(listed.truncated).toBe(true);
      const serialized = JSON.stringify(listed);
      expect(serialized).not.toContain(WS_A);
      expect(serialized).not.toContain(WS_B);
      expect(serialized).not.toContain('SECRET INSTRUCTIONS');

      const userOnly = await service.listForAgent(
        { scopeFilter: 'user' },
        caller,
      );
      expect(userOnly.bots).toHaveLength(1);
      expect(userOnly.bots[0].id).toBe(userId);
      expect(userOnly.bots[0].scopeKind).toBe('user');

      const got = await service.getForAgent({ id: userId }, caller);
      expect(got.note).toBe(BOT_GET_DATA_NOTE);
      expect(got.bot.instructions).toBe('USER INSTRUCTIONS');
      expect(JSON.stringify(got)).not.toContain(WS_A);

      await expectDraftError(
        service.getForAgent({ id: archivedId }, caller),
        'NOT_FOUND',
      );
      await expectDraftError(
        service.getForAgent({ id: foreignId }, caller),
        'NOT_FOUND',
      );
    });

    it('refuses statusForAgent for drafts belonging to another session while allowing proposing session and its root session', async () => {
      const { service, caller } = createHarness();
      const childCaller: BotDraftCaller = {
        ...caller,
        sessionId: 'child-1',
        rootSessionId: caller.sessionId,
        sessionKind: 'child',
        sessionTitle: 'Research sub-tab',
      };
      const siblingChild: BotDraftCaller = {
        ...caller,
        sessionId: 'child-2',
        rootSessionId: caller.sessionId,
        sessionKind: 'child',
        sessionTitle: 'Other sub-tab',
      };
      const created = await service.propose(
        { draft: { name: 'Private Draft', whyBot: 'Why', instructions: 'Do' } },
        childCaller,
      );
      expect(
        (
          await service.statusForAgent(
            { draftId: created.draftId },
            childCaller,
          )
        ).status,
      ).toBe('pending-review');
      expect(
        (await service.statusForAgent({ draftId: created.draftId }, caller))
          .status,
      ).toBe('pending-review');

      await expectDraftError(
        service.statusForAgent({ draftId: created.draftId }, siblingChild),
        'NOT_FOUND',
      );
      await expectDraftError(
        service.statusForAgent(
          { draftId: created.draftId },
          {
            ...caller,
            sessionId: 'other-session',
            rootSessionId: 'other-session',
          },
        ),
        'NOT_FOUND',
      );
    });

    it('shares pending and rate limits across children of one root session, keeps clientKey/supersede per sessionId, and sets proposer on child view', async () => {
      const { service, caller, viewer, advance } = createHarness();
      const childA: BotDraftCaller = {
        ...caller,
        sessionId: 'child-a',
        rootSessionId: 'root-x',
        sessionKind: 'child',
        sessionTitle: 'Child A Tab',
      };
      const childB: BotDraftCaller = {
        ...caller,
        sessionId: 'child-b',
        rootSessionId: 'root-x',
        sessionKind: 'child',
        sessionTitle: 'Child B Tab',
      };

      // Child A creates 3, Child B creates 2 -> 5 pending for root-x
      for (let i = 1; i <= 3; i++) {
        await service.propose(
          { draft: { name: `A-${i}`, whyBot: 'Why', instructions: 'Do' } },
          childA,
        );
      }
      for (let i = 1; i <= 2; i++) {
        await service.propose(
          { draft: { name: `B-${i}`, whyBot: 'Why', instructions: 'Do' } },
          childB,
        );
      }
      // Child B's 6th pending draft for root-x hits DRAFT_LIMIT
      await expectDraftError(
        service.propose(
          { draft: { name: 'B-3', whyBot: 'Why', instructions: 'Do' } },
          childB,
        ),
        'DRAFT_LIMIT',
      );

      // Child draft view includes proposer metadata from row
      const childDraft = await service.propose(
        {
          draft: { name: 'B-1', whyBot: 'Why', instructions: 'Updated B-1' },
        },
        childB,
      );
      const childView = await service.view(childDraft.draftId, viewer);
      expect(childView.proposer).toEqual({
        sessionKind: 'child',
        sessionTitle: 'Child B Tab',
      });

      // clientKey and supersede-by-name stay per sessionId (do not collide across childA and childB)
      const childADupName = await service.propose(
        {
          draft: { name: 'Shared Name', whyBot: 'Why', instructions: 'From A' },
          clientKey: 'same-key',
        },
        { ...childA, rootSessionId: 'root-y' },
      );
      const childBDupName = await service.propose(
        {
          draft: { name: 'Shared Name', whyBot: 'Why', instructions: 'From B' },
          clientKey: 'same-key',
        },
        { ...childB, rootSessionId: 'root-z' },
      );
      expect(childADupName.draftId).not.toBe(childBDupName.draftId);
      expect((await service.view(childADupName.draftId, viewer)).status).toBe(
        'pending-review',
      );

      // Two children of one root share the 10-call/10-min rate limit
      const rateRootA: BotDraftCaller = {
        ...childA,
        sessionId: 'rate-child-a',
        rootSessionId: 'rate-root',
      };
      const rateRootB: BotDraftCaller = {
        ...childB,
        sessionId: 'rate-child-b',
        rootSessionId: 'rate-root',
      };
      for (let i = 1; i <= 6; i++) {
        await service.propose(
          { draft: { name: 'Rate A', whyBot: 'Why', instructions: `A-${i}` } },
          rateRootA,
        );
      }
      for (let i = 1; i <= 4; i++) {
        await service.propose(
          { draft: { name: 'Rate B', whyBot: 'Why', instructions: `B-${i}` } },
          rateRootB,
        );
      }
      await expectDraftError(
        service.propose(
          { draft: { name: 'Rate B', whyBot: 'Why', instructions: 'B-5' } },
          rateRootB,
        ),
        'DRAFT_LIMIT',
      );
      advance(BOT_DRAFT_LIMITS.proposalCallWindowMs + 1);
      await expect(
        service.propose(
          { draft: { name: 'Rate B', whyBot: 'Why', instructions: 'B-6' } },
          rateRootB,
        ),
      ).resolves.toMatchObject({ status: 'pending-review' });
    });
  });

  describe('enable and change notifications', () => {
    it('enables a created disabled bot without editing its body, is idempotent if already enabled, and enforces checks', async () => {
      const {
        service,
        bots,
        caller,
        viewer,
        setDesktopControlActive,
        onChanged,
      } = createHarness();

      const proposed = await service.propose(
        {
          draft: {
            name: 'Enable Me',
            description: 'Original description',
            whyBot: 'Why',
            instructions: 'Original instructions',
          },
        },
        caller,
      );
      const view = await service.view(proposed.draftId, viewer);

      // Pending draft -> DRAFT_NOT_PENDING
      await expectDraftError(
        service.enable({ draftId: proposed.draftId }, viewer),
        'DRAFT_NOT_PENDING',
      );

      const accepted = await service.accept(
        {
          operation: 'create',
          draftId: proposed.draftId,
          draftRevision: view.draftRevision,
          proposedHash: view.proposedHash,
          instructionsShown: true,
          definition: view.proposed,
          enableAfterCreate: false,
        },
        viewer,
      );
      expect(accepted.enabled).toBe(false);
      onChanged.mockClear();

      // Viewer without workspace -> NOT_FOUND
      await expectDraftError(
        service.enable(
          { draftId: proposed.draftId },
          { workspaceRoots: [WS_B] },
        ),
        'NOT_FOUND',
      );

      // Active desktop control -> DESKTOP_CONTROL_ACTIVE
      setDesktopControlActive(true);
      await expectDraftError(
        service.enable({ draftId: proposed.draftId }, viewer),
        'DESKTOP_CONTROL_ACTIVE',
      );
      expect(bots.setEnabledInputs).toHaveLength(0);

      // Throwing desktop control -> DESKTOP_CONTROL_ACTIVE (fail closed)
      const throwingHarness = createHarness(1_000_000, {
        desktopControl: {
          isAgentDesktopControlActive: async () => {
            throw new Error('boom');
          },
        },
      });
      const td = await throwingHarness.service.propose(
        { draft: { name: 'Fail Closed', whyBot: 'Why', instructions: 'Do' } },
        caller,
      );
      const tRow = throwingHarness.repository.get(td.draftId);
      if (tRow) {
        throwingHarness.repository.rows.set(td.draftId, {
          ...tRow,
          status: 'created',
          resultJson: JSON.stringify({
            status: 'created',
            botId: makeUuid(99),
            revision: 1,
            enabled: false,
            replayed: false,
          }),
        });
      }
      await expectDraftError(
        throwingHarness.service.enable({ draftId: td.draftId }, viewer),
        'DESKTOP_CONTROL_ACTIVE',
      );

      // Inactive desktop control -> enables bot via setEnabled without editing body
      setDesktopControlActive(false);
      const enabledResult = await service.enable(
        { draftId: proposed.draftId },
        viewer,
      );
      expect(enabledResult).toEqual({
        botId: accepted.botId,
        revision: 2,
        enabled: true,
      });
      expect(bots.setEnabledInputs).toEqual([
        { id: accepted.botId, expectedRevision: 1, enabled: true },
      ]);
      expect(bots.updateInputs).toHaveLength(0);
      expect(await bots.get(accepted.botId)).toMatchObject({
        name: 'Enable Me',
        description: 'Original description',
        instructions: 'Original instructions',
        enabled: true,
        revision: 2,
      });

      // A reopened card shows the bot as it is now, not as it was accepted
      const shown = async () =>
        (await service.view(proposed.draftId, viewer)).result;
      expect(await shown()).toMatchObject({ enabled: true, revision: 2 });
      const enabledBot = await bots.get(accepted.botId);
      if (!enabledBot) throw new Error('Expected enabled bot');
      bots.bots.set(accepted.botId, {
        ...enabledBot,
        enabled: false,
        revision: 3,
      });
      expect(await shown()).toMatchObject({
        enabled: false,
        changedSinceAccept: true,
      });
      await expectDraftError(
        service.enable({ draftId: proposed.draftId }, viewer),
        'REVISION_CONFLICT',
      );
      bots.bots.set(accepted.botId, {
        ...enabledBot,
        enabled: false,
        archivedAt: 1,
        revision: 3,
      });
      expect(await shown()).toMatchObject({
        enabled: false,
        revision: 3,
        changedSinceAccept: true,
      });
      expect(await shown()).not.toHaveProperty('removed');
      bots.bots.delete(accepted.botId);
      expect(await shown()).toMatchObject({ enabled: false, removed: true });
      bots.bots.set(accepted.botId, enabledBot);

      expect(onChanged.mock.calls).toEqual([[[proposed.draftId]]]);

      // Already enabled -> returns unchanged without another setEnabled call
      const alreadyEnabled = await service.enable(
        { draftId: proposed.draftId },
        viewer,
      );
      expect(alreadyEnabled).toEqual({
        botId: accepted.botId,
        revision: 2,
        enabled: true,
      });
      expect(bots.setEnabledInputs).toHaveLength(1);

      // Stale revision from bots.setEnabled -> REVISION_CONFLICT
      const savedBot = await bots.get(accepted.botId);
      if (!savedBot) throw new Error('Expected saved bot');
      bots.bots.set(accepted.botId, {
        ...savedBot,
        enabled: false,
        revision: accepted.revision,
      });
      bots.setEnabledShouldThrow = new BotDraftError('REVISION_CONFLICT');
      await expectDraftError(
        service.enable({ draftId: proposed.draftId }, viewer),
        'REVISION_CONFLICT',
      );
      bots.setEnabledShouldThrow = null;

      // The bot was edited after the card created it -> refused, not turned on
      const setEnabledCalls = bots.setEnabledInputs.length;
      bots.bots.set(accepted.botId, {
        ...savedBot,
        enabled: false,
        revision: accepted.revision + 3,
      });
      await expectDraftError(
        service.enable({ draftId: proposed.draftId }, viewer),
        'REVISION_CONFLICT',
      );
      expect(bots.setEnabledInputs).toHaveLength(setEnabledCalls);

      // Missing bot -> NOT_FOUND
      bots.bots.delete(accepted.botId);
      await expectDraftError(
        service.enable({ draftId: proposed.draftId }, viewer),
        'NOT_FOUND',
      );

      // Rejected draft -> DRAFT_NOT_PENDING
      const rejectedDraft = await service.propose(
        { draft: { name: 'Rejected', whyBot: 'Why', instructions: 'Do' } },
        caller,
      );
      await service.reject(
        {
          draftRevision: rejectedDraft.draftRevision,
          draftId: rejectedDraft.draftId,
        },
        viewer,
      );
      await expectDraftError(
        service.enable({ draftId: rejectedDraft.draftId }, viewer),
        'DRAFT_NOT_PENDING',
      );
    });

    it('tells the card when another proposal or a status read expires a draft', async () => {
      const { service, bots, caller, viewer, onChanged, advance } =
        createHarness();
      const draft = (name: string) => ({
        draft: { name, whyBot: 'Why', instructions: 'v1' },
      });
      const first = await service.propose(draft('First'), caller);
      advance(BOT_DRAFT_LIMITS.idleTtlMs + 1);
      onChanged.mockClear();
      const second = await service.propose(draft('Second'), caller);
      expect(onChanged.mock.calls).toEqual([
        [[first.draftId]],
        [[second.draftId]],
      ]);

      advance(BOT_DRAFT_LIMITS.idleTtlMs + 1);
      onChanged.mockClear();
      const status = await service.statusForAgent(
        { draftId: second.draftId },
        caller,
      );
      expect(status.status).toBe('expired');
      expect(onChanged.mock.calls).toEqual([[[second.draftId]]]);

      const id = '10000000-0000-4000-8000-000000000001';
      const record = makeBotRecord(id);
      bots.bots.set(id, record);
      const update = await service.proposeUpdate(
        {
          botId: id,
          expectedRevision: 1,
          changes: { instructions: 'v2' },
          rationale: 'Why',
        },
        caller,
      );
      const view = await service.view(update.draftId, viewer);
      onChanged.mockClear();
      // The target goes away between the two reads of one accept.
      jest
        .spyOn(bots, 'get')
        .mockResolvedValueOnce(record)
        .mockResolvedValueOnce(null);
      await expectDraftError(
        service.accept(
          {
            operation: 'update',
            draftId: update.draftId,
            draftRevision: view.draftRevision,
            proposedHash: view.proposedHash,
            instructionsShown: true,
            definition: view.proposed,
          },
          viewer,
        ),
        'DRAFT_EXPIRED',
      );
      expect(onChanged.mock.calls).toEqual([[[update.draftId]]]);
    });

    it('calls onChanged once per state change (including superseded drafts) and ignores listener throws', async () => {
      const { service, bots, caller, viewer, onChanged, advance } =
        createHarness();

      // 1. propose
      const d1 = await service.propose(
        { draft: { name: 'Notify Bot', whyBot: 'Why', instructions: 'v1' } },
        caller,
      );
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(onChanged).toHaveBeenLastCalledWith([d1.draftId]);

      // 2. propose superseding d1 -> passes both new and superseded draft ids
      const d2 = await service.propose(
        { draft: { name: 'Notify Bot', whyBot: 'Why', instructions: 'v2' } },
        caller,
      );
      expect(onChanged).toHaveBeenCalledTimes(2);
      expect(onChanged).toHaveBeenLastCalledWith([d2.draftId, d1.draftId]);

      // 3. clientKey idempotent replay does NOT notify; clientKey update DOES notify
      const dKey = await service.propose(
        {
          draft: { name: 'Keyed', whyBot: 'Why', instructions: 'v1' },
          clientKey: 'key-1',
        },
        caller,
      );
      expect(onChanged).toHaveBeenCalledTimes(3);
      await service.propose(
        {
          draft: { name: 'Keyed', whyBot: 'Why', instructions: 'v1' },
          clientKey: 'key-1',
        },
        caller,
      );
      expect(onChanged).toHaveBeenCalledTimes(3);
      await service.propose(
        {
          draft: { name: 'Keyed', whyBot: 'Why', instructions: 'v2' },
          clientKey: 'key-1',
        },
        caller,
      );
      expect(onChanged).toHaveBeenCalledTimes(4);
      expect(onChanged).toHaveBeenLastCalledWith([dKey.draftId]);

      // 4. accept notifies once; replay accept does NOT notify
      const v2 = await service.view(d2.draftId, viewer);
      const acceptRes = await service.accept(
        {
          operation: 'create',
          draftId: d2.draftId,
          draftRevision: v2.draftRevision,
          proposedHash: v2.proposedHash,
          instructionsShown: true,
          definition: v2.proposed,
          enableAfterCreate: false,
        },
        viewer,
      );
      expect(onChanged).toHaveBeenCalledTimes(5);
      expect(onChanged).toHaveBeenLastCalledWith([d2.draftId]);

      await service.accept(
        {
          operation: 'create',
          draftId: d2.draftId,
          draftRevision: v2.draftRevision,
          proposedHash: v2.proposedHash,
          instructionsShown: true,
          definition: v2.proposed,
          enableAfterCreate: false,
        },
        viewer,
      );
      expect(onChanged).toHaveBeenCalledTimes(5);

      // 5. proposeUpdate notifies once
      const updateTarget = await bots.get(acceptRes.botId);
      if (!updateTarget) throw new Error('Expected update target bot');
      const dUpd = await service.proposeUpdate(
        {
          botId: acceptRes.botId,
          expectedRevision: updateTarget.revision,
          changes: { description: 'Updated' },
          rationale: 'Clarify',
        },
        caller,
      );
      expect(onChanged).toHaveBeenCalledTimes(6);
      expect(onChanged).toHaveBeenLastCalledWith([dUpd.draftId]);

      // 6. reject notifies once
      await service.reject(
        { draftRevision: dUpd.draftRevision, draftId: dUpd.draftId },
        viewer,
      );
      expect(onChanged).toHaveBeenCalledTimes(7);
      expect(onChanged).toHaveBeenLastCalledWith([dUpd.draftId]);

      // 7. expireSession notifies affected ids; no-op expireSession does not
      expect(await service.expireSession(caller.sessionId)).toBe(1);
      expect(onChanged).toHaveBeenCalledTimes(8);
      expect(onChanged).toHaveBeenLastCalledWith([dKey.draftId]);
      expect(await service.expireSession(caller.sessionId)).toBe(0);
      expect(onChanged).toHaveBeenCalledTimes(8);

      // 8. renew notifies once
      await service.renew({ draftId: dKey.draftId }, viewer);
      expect(onChanged).toHaveBeenCalledTimes(9);
      expect(onChanged).toHaveBeenLastCalledWith([dKey.draftId]);

      // 9. expireDue notifies affected ids; no-op expireDue does not
      advance(BOT_DRAFT_LIMITS.idleTtlMs + 1);
      expect(await service.expireDue()).toBe(1);
      expect(onChanged).toHaveBeenCalledTimes(10);
      expect(onChanged).toHaveBeenLastCalledWith([dKey.draftId]);
      expect(await service.expireDue()).toBe(0);
      expect(onChanged).toHaveBeenCalledTimes(10);

      // 10. throwing listener is logged and never fails the operation
      const throwingHarness = createHarness(1_000_000, {
        onChanged: () => {
          throw new Error('listener boom');
        },
      });
      await expect(
        throwingHarness.service.propose(
          { draft: { name: 'Resilient', whyBot: 'Why', instructions: 'Do' } },
          caller,
        ),
      ).resolves.toMatchObject({ status: 'pending-review' });
      expect(throwingHarness.logger.warn).toHaveBeenCalledTimes(1);
    });
  });
});

describe('review regressions', () => {
  it.each([
    ['MODEL_UNRESOLVED', 'runtime.model', 'runtime'],
    ['EFFORT_UNSUPPORTED', 'runtime.effort', 'runtime'],
    ['MODEL_TIER_UNSUPPORTED', 'runtime.modelTier', 'runtime'],
    ['TOOL_UNRESOLVED', 'toolRequirements', 'toolRequirements'],
  ])(
    'shows %s once and refuses fatal runtime choices on accept',
    async (code, field, draftField) => {
      const { service, bots, caller, viewer } = createHarness();
      const diagnostic = {
        code,
        field,
        message: 'Selected value is unavailable.',
        severity: 'warning' as const,
      };
      jest.spyOn(bots, 'catalog').mockResolvedValue({
        status: 'available',
        skillIds: [],
        toolIds: [],
        diagnostics: [diagnostic, diagnostic],
        runtimeAvailable: () => true,
      });
      const draft = await service.propose(
        {
          draft: {
            name: 'Warning bot',
            whyBot: 'Why',
            instructions: 'Do',
            runtime: { kind: 'main', providerId: 'provider', model: 'missing' },
          },
        },
        caller,
      );
      const expected = [{ ...diagnostic, field: draftField }];
      expect(draft.diagnostics).toEqual(expected);
      const view = await service.view(draft.draftId, viewer);
      expect(view.diagnostics).toEqual(expected);
      const accepting = service.accept(
        {
          operation: 'create',
          draftId: draft.draftId,
          draftRevision: view.draftRevision,
          proposedHash: view.proposedHash,
          instructionsShown: true,
          definition: view.proposed,
          enableAfterCreate: false,
        },
        viewer,
      );
      if (code === 'MODEL_UNRESOLVED' || code === 'EFFORT_UNSUPPORTED') {
        await expect(accepting).rejects.toMatchObject({
          code: 'INVALID_PARAMS',
          field: 'runtime',
        });
        expect(bots.createInputs).toHaveLength(0);
        return;
      }
      const result = await accepting;
      expect(result.status).toBe('created');
      expect(
        (await service.getForAgent({ id: result.botId }, caller)).diagnostics,
      ).toEqual(expected);
    },
  );

  it('keeps blocking diagnostics as errors in the review when the catalog reports them as warnings', async () => {
    const { service, bots, caller, viewer } = createHarness();
    const diagnostics = [
      { code: 'SKILL_UNRESOLVED', field: 'skills' },
      { code: 'RUNTIME_UNRESOLVED', field: 'runtime' },
      { code: 'CATALOG_UNAVAILABLE' },
    ].map((diagnostic) => ({
      ...diagnostic,
      message: 'Catalog warning.',
      severity: 'warning' as const,
    }));
    jest.spyOn(bots, 'catalog').mockResolvedValue({
      status: 'partial',
      skillIds: [],
      toolIds: [],
      diagnostics,
      runtimeAvailable: () => false,
    });
    const draft = await service.propose(
      {
        draft: {
          name: 'Fallback warnings',
          whyBot: 'Why',
          instructions: 'Do',
          skills: ['missing-one', 'missing-two'],
        },
      },
      caller,
    );
    const expected = (severity: 'warning' | 'error') => [
      {
        code: 'CATALOG_UNAVAILABLE',
        message: 'Bot catalog is unavailable.',
        severity,
      },
      ...['missing-one', 'missing-two'].map((id) => ({
        code: 'SKILL_UNRESOLVED',
        ...(severity === 'error' ? { skillId: id } : {}),
        message: `Skill ${id} is not installed.`,
        field: 'skills',
        severity,
      })),
      {
        code: 'RUNTIME_UNRESOLVED',
        message: 'Selected runtime is unavailable.',
        field: 'runtime',
        severity,
      },
    ];
    expect(draft.diagnostics).toEqual(expected('warning'));
    expect((await service.view(draft.draftId, viewer)).diagnostics).toEqual(
      expected('error'),
    );
  });

  it('uses the selected catalog for propose, view, diagnostics and accept despite unrelated discovery failure', async () => {
    const { service, bots, caller, viewer } = createHarness();
    const catalog = jest
      .spyOn(bots, 'catalog')
      .mockImplementation(async (_scope, selection) => ({
        status: selection?.runtime.kind === 'default' ? 'available' : 'partial',
        skillIds: [],
        toolIds: [],
        runtimeAvailable: () => true,
      }));
    const draft = await service.propose(
      { draft: { name: 'Selected bot', whyBot: 'Why', instructions: 'Do' } },
      caller,
    );
    expect(draft.diagnostics).toEqual([]);
    const view = await service.view(draft.draftId, viewer);
    expect(view.diagnostics).toEqual([]);
    const result = await service.accept(
      {
        operation: 'create',
        draftId: draft.draftId,
        draftRevision: view.draftRevision,
        proposedHash: view.proposedHash,
        instructionsShown: true,
        definition: view.proposed,
        enableAfterCreate: false,
      },
      viewer,
    );
    expect(result.status).toBe('created');
    expect(
      (await service.getForAgent({ id: result.botId }, caller)).diagnostics,
    ).toEqual([]);
    expect(catalog).toHaveBeenCalledWith(expect.anything(), {
      runtime: { kind: 'default' },
      skills: [],
      toolRequirements: { allow: [], deny: [] },
    });
  });

  it('preserves saved values beyond agent limits through proposal, view and accept', async () => {
    const { service, bots, caller, viewer } = createHarness();
    const id = makeUuid(900);
    const saved = makeBotRecord(id, {
      name: 'N'.repeat(61),
      description: 'D'.repeat(301),
      instructions: 'Line one\r\n' + 'I'.repeat(16001) + '\u200b',
      skills: Array.from({ length: 13 }, (_, i) => ({ id: `skill-${i}` })),
      origin: {
        kind: 'legacy',
        source: {
          kind: 'preset',
          presetId: 'preset',
          sourceLocationId: 'source',
          itemId: 'item',
        },
        fingerprint: 'fingerprint',
        originalRole: 'role',
        originalInstructions: 'instructions',
        inactiveTriggers: Array.from({ length: 4 }, () => 'T'.repeat(201)),
        inactiveModes: [],
      },
    });
    bots.bots.set(id, saved);
    saved.skills.forEach((skill) => bots.installedSkills.add(skill.id));
    const draft = await service.proposeUpdate(
      {
        botId: id,
        expectedRevision: 1,
        changes: { approvalMode: 'deny' },
        rationale: 'Require denial',
      },
      caller,
    );
    const view = BotDraftViewSchema.parse(
      await service.view(draft.draftId, viewer),
    );
    expect(view.proposed).toMatchObject({
      name: saved.name,
      description: saved.description,
      instructions: saved.instructions,
      skills: saved.skills.map((skill) => skill.id),
      triggerNotes:
        saved.origin.kind === 'legacy' ? saved.origin.inactiveTriggers : [],
    });
    expect(view.changedFields).toEqual(['approvalMode']);
    const params = {
      operation: 'update',
      draftId: draft.draftId,
      draftRevision: view.draftRevision,
      proposedHash: view.proposedHash,
      instructionsShown: true,
      definition: view.proposed,
    };
    await expect(
      service.accept(
        {
          ...params,
          definition: { ...view.proposed, description: 'X'.repeat(301) },
        },
        viewer,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(
      service.proposeUpdate(
        {
          botId: id,
          expectedRevision: 1,
          changes: { instructions: 'X'.repeat(16001) },
          rationale: 'Change instructions',
        },
        caller,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect((await service.accept(params, viewer)).status).toBe('updated');
    expect(bots.updateInputs[0].definition).toMatchObject({
      name: saved.name,
      description: saved.description,
      instructions: saved.instructions,
      skills: saved.skills,
    });
    bots.bots.set(id, { ...saved, revision: 3, description: 'D'.repeat(1000) });
    expect(
      BotDraftViewSchema.parse(await service.view(draft.draftId, viewer)).target
        ?.current.description,
    ).toBe('D'.repeat(1000));
  });

  it.each(['accept', 'sweep'] as const)(
    'never credits an unrelated edit during stale update recovery via %s',
    async (via) => {
      const { service, bots, repository, caller, viewer, advance, onChanged } =
        createHarness();
      const id = makeUuid(901);
      const saved = makeBotRecord(id);
      bots.bots.set(id, saved);
      const draft = await service.proposeUpdate(
        {
          botId: id,
          expectedRevision: 1,
          changes: { instructions: 'Proposed change' },
          rationale: 'Why',
        },
        caller,
      );
      const view = await service.view(draft.draftId, viewer);
      repository.claimAccept(
        draft.draftId,
        view.draftRevision,
        view.proposedHash,
        'interrupted',
        1_000_000,
      );
      bots.bots.set(id, {
        ...saved,
        revision: 2,
        description: 'Unrelated manual edit',
      });
      advance(300_001);
      onChanged.mockClear();
      if (via === 'accept') {
        await expect(
          service.accept(
            {
              operation: 'update',
              draftId: draft.draftId,
              draftRevision: view.draftRevision,
              proposedHash: view.proposedHash,
              instructionsShown: true,
              definition: view.proposed,
            },
            viewer,
          ),
        ).rejects.toMatchObject({ code: 'DRAFT_EXPIRED' });
      } else {
        await service.expireDue();
        expect(onChanged).toHaveBeenCalledWith([draft.draftId]);
      }
      expect(repository.get(draft.draftId)).toMatchObject({
        status: 'expired',
        resultJson: null,
      });
      expect(bots.updateInputs).toHaveLength(0);
    },
  );

  it('keeps the creation baseline for edited origin matches, including previously recovered rows', async () => {
    const { service, bots, repository, caller, viewer, advance } =
      createHarness();
    const { draftId } = await service.propose(
      { draft: { name: 'Saved', whyBot: 'Why', instructions: 'Do' } },
      caller,
    );
    const view = await service.view(draftId, viewer);
    repository.claimAccept(
      draftId,
      view.draftRevision,
      view.proposedHash,
      'interrupted',
      1_000_000,
    );
    const botId = makeUuid(902);
    bots.bots.set(botId, makeBotRecord(botId, { enabled: false, revision: 2 }));
    bots.originDrafts.set(draftId, botId);
    advance(300_001);
    await service.expireDue();
    const row = repository.get(draftId);
    if (!row?.resultJson) throw new Error('Missing recovered result');
    const result = JSON.parse(row.resultJson) as BotDraftAcceptResult;
    expect(result.revision).toBe(1);
    for (const revision of [1, 2]) {
      repository.rows.set(draftId, {
        ...row,
        resultJson: JSON.stringify({ ...result, revision }),
      });
      expect((await service.view(draftId, viewer)).result).toMatchObject({
        changedSinceAccept: true,
        enabled: false,
        revision: 2,
      });
      await expectDraftError(
        service.enable({ draftId }, viewer),
        'REVISION_CONFLICT',
      );
    }
    expect(bots.setEnabledInputs).toHaveLength(0);
  });

  it('checks working skills without replacing the proposal or counting draft notes as saved changes', async () => {
    const { service, bots, caller, viewer } = createHarness();
    const botId = makeUuid(50);
    bots.bots.set(botId, makeBotRecord(botId, { revision: 2 }));
    const { draftId } = await service.proposeUpdate(
      {
        botId,
        expectedRevision: 2,
        changes: { triggerNotes: ['After lunch'] },
        rationale: 'Timing',
      },
      caller,
    );
    const { proposed } = await service.view(draftId, viewer);
    const checked = await service.view(draftId, viewer, {
      ...proposed,
      skills: ['missing-one'],
    });
    expect(checked.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'SKILL_UNRESOLVED',
        skillId: 'missing-one',
      }),
    );
    expect(checked.proposed).toEqual(proposed);
    expect(checked.changedFields).toEqual([]);
    expect((await service.view(draftId, viewer)).diagnostics).not.toEqual(
      checked.diagnostics,
    );
  });

  it('sweeps stale creates after a saved bot and releases unwritten claims without an accept', async () => {
    const { service, bots, repository, caller, viewer, advance, onChanged } =
      createHarness();
    const saved = await service.propose(
      { draft: { name: 'Saved', whyBot: 'Why', instructions: 'Do' } },
      caller,
    );
    const pending = await service.propose(
      { draft: { name: 'Pending', whyBot: 'Why', instructions: 'Do' } },
      caller,
    );
    for (const draft of [saved, pending]) {
      const view = await service.view(draft.draftId, viewer);
      repository.claimAccept(
        draft.draftId,
        view.draftRevision,
        view.proposedHash,
        draft.draftId,
        1_000_000,
      );
    }
    const botId = makeUuid(902);
    bots.bots.set(botId, makeBotRecord(botId));
    bots.originDrafts.set(saved.draftId, botId);
    advance(300_001);
    onChanged.mockClear();
    await service.expireDue();
    expect(repository.get(saved.draftId)?.status).toBe('created');
    expect(repository.get(pending.draftId)?.status).toBe('pending-review');
    expect(onChanged).toHaveBeenCalledWith([saved.draftId]);
    expect(onChanged).toHaveBeenCalledWith([pending.draftId]);
    expect(bots.createInputs).toHaveLength(0);
    await service.reject(
      { draftRevision: pending.draftRevision, draftId: pending.draftId },
      viewer,
    );
    expect(repository.get(pending.draftId)?.status).toBe('rejected');
  });
});

it('does not write an update twice when completion fails after a user-edited save', async () => {
  const { service, bots, repository, caller, viewer, advance } =
    createHarness();
  const id = makeUuid(903);
  bots.bots.set(id, makeBotRecord(id));
  const draft = await service.proposeUpdate(
    {
      botId: id,
      expectedRevision: 1,
      changes: { instructions: 'Proposed change' },
      rationale: 'Why',
    },
    caller,
  );
  const view = await service.view(draft.draftId, viewer);
  const params = {
    operation: 'update',
    draftId: draft.draftId,
    draftRevision: view.draftRevision,
    proposedHash: view.proposedHash,
    instructionsShown: true,
    definition: { ...view.proposed, instructions: 'User-edited change' },
  };
  jest.spyOn(repository, 'completeAccept').mockImplementationOnce(() => {
    throw new Error('write unavailable');
  });
  await expect(service.accept(params, viewer)).rejects.toMatchObject({
    code: 'PERSISTENCE_UNAVAILABLE',
  });
  expect(repository.get(draft.draftId)?.status).toBe('accepting');
  expect(bots.bots.get(id)?.instructions).toBe('User-edited change');
  advance(300_001);
  await service.expireDue();
  await expect(service.accept(params, viewer)).rejects.toMatchObject({
    code: 'DRAFT_EXPIRED',
  });
  expect(bots.updateInputs).toHaveLength(1);
  expect(repository.get(draft.draftId)?.resultJson).toBeNull();
});

it('leaves fresh claims alone and releases unchanged stale update claims before expiry', async () => {
  const { service, bots, repository, caller, viewer, advance } =
    createHarness();
  const id = makeUuid(904);
  bots.bots.set(id, makeBotRecord(id));
  const draft = await service.proposeUpdate(
    {
      botId: id,
      expectedRevision: 1,
      changes: { instructions: 'Proposed change' },
      rationale: 'Why',
    },
    caller,
  );
  const view = await service.view(draft.draftId, viewer);
  repository.claimAccept(
    draft.draftId,
    view.draftRevision,
    view.proposedHash,
    'claim',
    1_000_000,
  );
  await service.expireDue();
  expect(repository.get(draft.draftId)?.status).toBe('accepting');
  advance(300_001);
  await service.expireDue();
  expect(repository.get(draft.draftId)?.status).toBe('pending-review');
  expect(bots.updateInputs).toHaveLength(0);
  repository.claimAccept(
    draft.draftId,
    view.draftRevision,
    view.proposedHash,
    'claim-2',
    1_300_001,
  );
  advance(BOT_DRAFT_LIMITS.idleTtlMs);
  expect(await service.expireDue()).toBe(1);
  expect(repository.get(draft.draftId)?.status).toBe('expired');
});

it('saves parsed changed values and preserves untouched saved text', async () => {
  const { service, bots, caller, viewer, repository } = createHarness();
  const id = makeUuid(950);
  const instructions = 'Unchanged\r\n' + 'I'.repeat(16001);
  bots.bots.set(id, makeBotRecord(id, { instructions }));
  const draft = await service.proposeUpdate(
    {
      botId: id,
      expectedRevision: 1,
      changes: { name: 'New name' },
      rationale: 'Why',
    },
    caller,
  );
  const view = await service.view(draft.draftId, viewer);
  await service.accept(
    {
      operation: 'update',
      draftId: draft.draftId,
      draftRevision: view.draftRevision,
      proposedHash: view.proposedHash,
      instructionsShown: true,
      confirmations: { toolWidening: true },
      definition: {
        ...view.proposed,
        name: 'New name' + ' '.repeat(1000) + '\r',
        toolRequirements: { allow: [' read_file '], deny: [' bash '] },
      },
    },
    viewer,
  );
  expect(bots.updateInputs[0].definition).toMatchObject({
    name: 'New name',
    instructions,
    toolRequirements: { allow: ['read_file'], deny: ['bash'] },
  });
  expect(repository.get(draft.draftId)?.finalName).toBe('New name');
});

it('bounds and deduplicates diagnostics for large saved skill lists', async () => {
  const { service, bots, caller, viewer } = createHarness();
  const id = makeUuid(951);
  bots.bots.set(
    id,
    makeBotRecord(id, {
      skills: [
        ...Array.from({ length: 200000 }, () => ({ id: 'missing' })),
        ...Array.from({ length: 150 }, (_, i) => ({
          id: String(i) + 'x'.repeat(290),
        })),
      ],
    }),
  );
  const draft = BotProposeToolResultSchema.parse(
    await service.proposeUpdate(
      {
        botId: id,
        expectedRevision: 1,
        changes: { description: 'Changed' },
        rationale: 'Why',
      },
      caller,
    ),
  );
  expect(draft.diagnostics.length).toBeLessThanOrEqual(100);
  expect(
    draft.diagnostics.filter(
      (d) => d.message === 'Skill missing is not installed.',
    ),
  ).toHaveLength(1);
  BotDraftViewSchema.parse(await service.view(draft.draftId, viewer));
});

it('does not insert a proposal when collecting diagnostics fails', async () => {
  const { service, bots, caller, repository } = createHarness();
  jest.spyOn(bots, 'listVisible').mockRejectedValue(new Error('unavailable'));
  await expect(
    service.propose(
      { draft: { name: 'New', whyBot: 'Why', instructions: 'Do' } },
      caller,
    ),
  ).rejects.toThrow();
  expect(repository.rows.size).toBe(0);
});

it('keeps an unwritten update claim until its workspace can be inspected', async () => {
  const { service, bots, caller, viewer, repository, advance } =
    createHarness();
  const id = makeUuid(952);
  bots.bots.set(id, makeBotRecord(id));
  const draft = await service.proposeUpdate(
    {
      botId: id,
      expectedRevision: 1,
      changes: { description: 'Changed' },
      rationale: 'Why',
    },
    caller,
  );
  const view = await service.view(draft.draftId, viewer);
  repository.claimAccept(
    draft.draftId,
    view.draftRevision,
    view.proposedHash,
    'interrupted',
    1000000,
  );
  const get = jest
    .spyOn(bots, 'get')
    .mockImplementation(async (_id, ...args: unknown[]) => {
      if (args[0] === WS_A) throw new BotDraftError('WORKSPACE_CHANGED');
      return null;
    });
  advance(300001);
  await service.expireDue();
  expect(repository.get(draft.draftId)?.status).toBe('accepting');
  get.mockRestore();
  await service.expireDue();
  expect(repository.get(draft.draftId)?.status).toBe('pending-review');
});
