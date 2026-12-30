import {
  BOT_DRAFT_ERROR_MESSAGES,
  BOT_DRAFT_TOKENS,
  BotDraftError,
  BotDraftService,
  computeBotDraftHash,
  fromBotRecordToDraftInput,
  normalizeBotName,
  sanitizeAndInspectBotDraft,
  toBotEditable,
  type BotDraftBotsPort,
  type BotDraftCaller,
  type BotDraftChangeListener,
  type BotDraftDesktopControlPort,
  type BotDraftRepositoryPort,
  type BotDraftRow,
  type BotDraftViewer,
} from './index';

describe('bot-draft-ports and folder barrel', () => {
  it('exports the full draft domain surface and port contracts', () => {
    expect(typeof BotDraftError).toBe('function');
    expect(typeof BotDraftService).toBe('function');
    expect(typeof computeBotDraftHash).toBe('function');
    expect(typeof sanitizeAndInspectBotDraft).toBe('function');
    expect(typeof toBotEditable).toBe('function');
    expect(typeof fromBotRecordToDraftInput).toBe('function');
    expect(typeof normalizeBotName).toBe('function');
    expect(BOT_DRAFT_ERROR_MESSAGES.NOT_FOUND).toBeDefined();
    expect(BOT_DRAFT_ERROR_MESSAGES.DESKTOP_CONTROL_ACTIVE).toBe(
      'An agent controls this desktop. Stop desktop control to create this bot.',
    );
    expect(BOT_DRAFT_TOKENS.SERVICE).toBe(Symbol.for('PtahBotDraftService'));
    expect(BOT_DRAFT_TOKENS.REPOSITORY).toBe(
      Symbol.for('PtahBotDraftRepository'),
    );
    expect(BOT_DRAFT_TOKENS.DESKTOP_CONTROL).toBe(
      Symbol.for('PtahBotDraftDesktopControl'),
    );
    expect(BOT_DRAFT_TOKENS.CHANGE_NOTIFIER).toBe(
      Symbol.for('PtahBotDraftChangeNotifier'),
    );
    expect(BOT_DRAFT_TOKENS.BOTS_PORT).toBe(Symbol.for('PtahBotDraftBotsPort'));

    const caller: BotDraftCaller = {
      sessionId: 'session-1',
      rootSessionId: 'session-1',
      sessionKind: 'top-level',
      sessionTitle: 'Main chat',
      workspaceRoot: '/repo',
      surface: 'chat',
    };
    const viewer: BotDraftViewer = { workspaceRoots: ['/repo'] };
    const row: BotDraftRow = {
      draftId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      sessionId: caller.sessionId,
      rootSessionId: caller.rootSessionId,
      sessionKind: caller.sessionKind,
      sessionTitle: caller.sessionTitle,
      workspaceRoot: caller.workspaceRoot,
      surface: caller.surface,
      operation: 'create',
      targetBotId: null,
      baseRevision: null,
      status: 'pending-review',
      draftRevision: 1,
      clientKey: null,
      normalizedName: 'bot',
      proposedJson: '{}',
      proposedHash: 'a'.repeat(64),
      rationale: null,
      hintsJson: '[]',
      suggestedJson: '{}',
      createdAt: 0,
      updatedAt: 0,
      expiresAt: 1,
      absoluteExpiresAt: 2,
      supersededBy: null,
      acceptClaim: null,
      acceptClaimedAt: null,
      resultJson: null,
      editedByUser: false,
      finalName: null,
    };
    expect(viewer.workspaceRoots).toContain(row.workspaceRoot);

    const repoRef: BotDraftRepositoryPort | null = null;
    const botsRef: BotDraftBotsPort | null = null;
    const desktopControlRef: BotDraftDesktopControlPort | null = null;
    const listenerRef: BotDraftChangeListener | null = null;
    expect(repoRef).toBeNull();
    expect(botsRef).toBeNull();
    expect(desktopControlRef).toBeNull();
    expect(listenerRef).toBeNull();
  });
});
