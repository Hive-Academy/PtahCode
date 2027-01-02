import { z } from 'zod';
import {
  BOT_PROMPT_MAX_LENGTH,
  BOT_RUNS_MAX_LIMIT,
  BOT_TRANSCRIPT_MAX_LIMIT,
  BOT_TRANSCRIPT_TEXT_MAX_LENGTH,
  BOTS_BOT_CHANGED_EVENT,
  BOTS_CONVERSATION_CHANGED_EVENT,
  BotCallerCapSchema,
  BotConversationSchema,
  BotResolvedConfigSchema,
  BotRunPolicySnapshotSchema,
  BotRunSchema,
  BotRunStateSchema,
  BotRunUsageSchema,
  BotSessionLinkSchema,
  BotTranscriptEntrySchema,
  BotsBotChangedEventSchema,
  BotsConversationRpcSchemas,
  BotsConversationChangedEventSchema,
  BotsMessageParamsSchema,
  BotsOpenParamsSchema,
  BotsOpenResultSchema,
  BotsPromoteToSteerParamsSchema,
  BotsPromoteToSteerResultSchema,
  BotsRolloverResultSchema,
  BotsRunsParamsSchema,
  BotsRunsResultSchema,
  BotsStartParamsSchema,
  BotsStatusResultSchema,
  BotsStopResultSchema,
  BotsTranscriptParamsSchema,
  BotsTranscriptResultSchema,
  BotsWithdrawParamsSchema,
  BotsWithdrawResultSchema,
} from './rpc-bots-conversation.schemas';
import { CHAT_TURN_ATTACHMENT_LIMITS } from './rpc/rpc-chat.types';

const botId = 'b4a8bb4a-67e9-4b59-a943-4f5873c40d16';
const conversationId = '3e401c31-93f8-4f25-88c5-6721f56de7b1';
const runId = '01955b3c-8f8a-7f2a-9a3b-1a2b3c4d5e6f';
const linkId = '2d6f49e8-23a1-4b54-9e77-c43f48f5a1e9';
const successorId = '8f3c5c9c-1f25-44dc-8a2b-98b2c4e1c2e3';
const clientMessageId = '7a11a5a1-7e52-49d0-94db-36a7a85d0b1c';
const workspaceRoot = '/workspace/project';

const policy = {
  mode: 'ask' as const,
  initialLevel: 'ask' as const,
  allow: ['Read'],
  deny: ['Bash'],
  hostDeny: ['execute_code'],
};

const config = {
  schemaVersion: 1 as const,
  runtime: 'claude-sdk' as const,
  providerId: 'claude-cli',
  model: 'claude-sonnet-4-6',
  effort: 'high',
  accountLabel: 'user@example.com',
  skills: [{ id: 'skill-a' }],
  memoryScope: { kind: 'private' as const },
  policy,
};

const activeLink = {
  id: linkId,
  ordinal: 1,
  tabId: 'tab-1',
  sessionId: 'sdk-session-1',
  state: 'active' as const,
  predecessorId: null,
  successorId: null,
  failure: null,
  createdAt: 100,
  endedAt: null,
};

const activeRun = {
  id: runId,
  sequence: 1,
  kind: 'message' as const,
  source: 'ui' as const,
  state: 'running' as const,
  prompt: 'Check status',
  botName: 'Helper',
  revision: 1,
  config,
  steersRunId: null,
  sessionId: 'sdk-session-1',
  error: null,
  queuedAt: 100,
  startedAt: 101,
  endedAt: null,
};

const conversation = {
  id: conversationId,
  botId,
  botName: 'Helper',
  workspaceRoot,
  phase: 'working' as const,
  currentRevision: 1,
  activeRun,
  queued: [],
  activeLink,
  rolloverPrompt: null,
  lastRolloverFailure: null,
};

describe('bot conversation contracts', () => {
  it('defines all eight conversation RPC DTOs as strict ZodObjects', () => {
    expect(Object.keys(BotsConversationRpcSchemas)).toEqual([
      'bots:start',
      'bots:message',
      'bots:stop',
      'bots:status',
      'bots:rollover',
      'bots:runs',
      'bots:transcript',
      'bots:open',
    ]);
    for (const entry of Object.values(BotsConversationRpcSchemas)) {
      expect(entry.params).toBeInstanceOf(z.ZodObject);
      expect(entry.result).toBeInstanceOf(z.ZodObject);
      expect(entry.params.safeParse({ injected: true }).success).toBe(false);
      expect(entry.result.safeParse({ injected: true }).success).toBe(false);
    }
  });

  it.each([
    'queued',
    'starting',
    'running',
    'completed',
    'failed',
    'stopped',
    'steered',
    'interrupted',
    'cancelled',
  ])('accepts BotRunState %s', (state) => {
    expect(BotRunStateSchema.parse(state)).toBe(state);
  });

  it('rejects unknown BotRunState values', () => {
    expect(BotRunStateSchema.safeParse('pending').success).toBe(false);
  });

  it('validates BotRunPolicySnapshot, BotResolvedConfig, and BotConversation', () => {
    expect(BotRunPolicySnapshotSchema.parse(policy)).toEqual(policy);
    expect(
      BotRunPolicySnapshotSchema.parse({ ...policy, noTools: true }),
    ).toEqual({ ...policy, noTools: true });
    expect(
      BotRunPolicySnapshotSchema.safeParse({ ...policy, noTools: 'yes' })
        .success,
    ).toBe(false);
    expect(BotResolvedConfigSchema.parse(config)).toEqual(config);
    expect(BotConversationSchema.parse(conversation)).toEqual(conversation);
    expect(
      BotResolvedConfigSchema.safeParse({ ...config, runtime: 'codex' })
        .success,
    ).toBe(false);
    expect(
      BotResolvedConfigSchema.safeParse({ ...config, schemaVersion: 2 })
        .success,
    ).toBe(false);
    expect(
      BotConversationSchema.safeParse({
        ...conversation,
        rolloverPrompt: { usedTokens: 180_000, limitTokens: 200_000 },
      }).success,
    ).toBe(true);
    expect(
      BotConversationSchema.safeParse({ ...conversation, extra: 1 }).success,
    ).toBe(false);
  });

  it('requires derived nullable successorId on BotSessionLinkSchema', () => {
    const withSuccessor = {
      ...activeLink,
      state: 'superseded' as const,
      successorId,
      endedAt: 200,
    };
    expect(BotSessionLinkSchema.parse(withSuccessor).successorId).toBe(
      successorId,
    );
    expect(BotSessionLinkSchema.parse(activeLink).successorId).toBeNull();
    const { successorId: omitted, ...missingSuccessor } = activeLink;
    expect(omitted).toBeNull();
    expect(BotSessionLinkSchema.safeParse(missingSuccessor).success).toBe(
      false,
    );
  });

  it('allows null revision and config on queued or cancelled runs and enforces prompt bound', () => {
    const queuedRun = {
      ...activeRun,
      state: 'queued' as const,
      revision: null,
      config: null,
      sessionId: null,
      startedAt: null,
    };
    expect(BotRunSchema.parse(queuedRun)).toEqual(queuedRun);
    expect(
      BotRunSchema.safeParse({
        ...queuedRun,
        prompt: 'a'.repeat(BOT_PROMPT_MAX_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      BotRunSchema.safeParse({
        ...queuedRun,
        prompt: 'a'.repeat(BOT_PROMPT_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      BotRunSchema.safeParse({
        ...activeRun,
        botName: '   ',
      }).success,
    ).toBe(false);
    const { botName: omittedBotName, ...withoutBotName } = activeRun;
    expect(omittedBotName).toBe('Helper');
    expect(BotRunSchema.safeParse(withoutBotName).success).toBe(false);
  });

  it('enforces prompt length, non-blank prompt, and host-owned source on bots:message', () => {
    const valid = {
      botId,
      workspaceRoot,
      prompt: '  Keep leading and trailing whitespace  ',
      clientMessageId,
      mode: 'queue' as const,
    };
    expect(BotsMessageParamsSchema.parse(valid)).toEqual(valid);
    expect(
      BotsMessageParamsSchema.safeParse({ ...valid, source: 'cli' }).success,
    ).toBe(false);
    expect(
      BotsMessageParamsSchema.safeParse({ ...valid, prompt: '   \n  ' })
        .success,
    ).toBe(false);
    expect(
      BotsMessageParamsSchema.safeParse({
        ...valid,
        prompt: 'x'.repeat(BOT_PROMPT_MAX_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      BotsMessageParamsSchema.safeParse({
        ...valid,
        prompt: 'x'.repeat(BOT_PROMPT_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      BotsMessageParamsSchema.safeParse({
        ...valid,
        clientMessageId: 'not-a-uuid',
      }).success,
    ).toBe(false);
  });

  it('accepts bots:message files and images within the chat turn bounds', () => {
    const valid = {
      botId,
      workspaceRoot,
      prompt: 'Look at these',
      clientMessageId,
      mode: 'queue' as const,
      files: ['/workspace/project/a.ts'],
      images: [{ data: 'aGVsbG8=', mediaType: 'image/png' }],
      voice: true as const,
    };
    expect(BotsMessageParamsSchema.parse(valid)).toEqual(valid);
    const L = CHAT_TURN_ATTACHMENT_LIMITS;
    const ok = (patch: Record<string, unknown>) =>
      BotsMessageParamsSchema.safeParse({ ...valid, ...patch }).success;
    expect(ok({ files: Array(L.maxFiles).fill('/a') })).toBe(true);
    expect(ok({ files: Array(L.maxFiles + 1).fill('/a') })).toBe(false);
    expect(ok({ files: [''] })).toBe(false);
    expect(ok({ files: ['x'.repeat(L.maxFilePathLength + 1)] })).toBe(false);
    // A control character in a path would reach the embedded `<file>` tag.
    for (const bad of ['/w/a\nb.ts', '/w/a\tb.ts', '/w/a\u0000b.ts']) {
      expect(ok({ files: [bad] })).toBe(false);
    }
    for (const code of [0x00, 0x0d, 0x1b, 0x1f, 0x7f]) {
      expect(ok({ files: [`/w/a${String.fromCharCode(code)}b.ts`] })).toBe(
        false,
      );
    }
    const refused = BotsMessageParamsSchema.safeParse({
      ...valid,
      files: ['/w/a\nb.ts'],
    });
    expect(refused.error?.issues.map((issue) => issue.message)).toContain(
      'File path must not contain control characters',
    );
    // An attachment tag in a path would hide the file from the strip pass.
    for (const bad of [
      '/w/<file path="x',
      '<file path="',
      '/w/a<file path="b.ts',
      // The tag writer's closing quote would complete the opening text.
      '/w/<file path=',
    ]) {
      expect(ok({ files: [bad] })).toBe(false);
    }
    const tagged = BotsMessageParamsSchema.safeParse({
      ...valid,
      files: ['/w/<file path="x'],
    });
    expect(tagged.error?.issues.map((issue) => issue.message)).toContain(
      'File path must not contain an attachment tag',
    );
    for (const good of [
      '/w/<file>.ts',
      '/w/file path.md',
      '/w/<file path=x.md',
      '/w/<file name="x".md',
      '/workspace/project/a b.ts',
      'C:\\repo\\notes.md',
      '/w/caf\u00e9 \u20ac.md',
      '/w/a"b>c.ts',
    ]) {
      expect(ok({ files: [good] })).toBe(true);
    }
    const image = { data: 'aGVsbG8=', mediaType: 'image/png' };
    expect(ok({ images: Array(L.maxImages).fill(image) })).toBe(true);
    expect(ok({ images: Array(L.maxImages + 1).fill(image) })).toBe(false);
    expect(
      ok({
        images: [{ ...image, data: 'a'.repeat(L.maxImageDataLength + 1) }],
      }),
    ).toBe(false);
    expect(ok({ images: [{ ...image, data: '' }] })).toBe(false);
    expect(
      ok({
        images: [{ ...image, mediaType: 'x'.repeat(L.maxMediaTypeLength + 1) }],
      }),
    ).toBe(false);
    expect(ok({ images: [{ ...image, extra: 1 }] })).toBe(false);
    // Only the media types the chat path sends to the model, with the same
    // normalization (case, parameters, the jpg alias).
    for (const mediaType of [
      'image/jpeg',
      'image/png',
      'image/gif',
      'image/webp',
      'image/jpg',
      'IMAGE/PNG; charset=binary',
    ]) {
      expect(ok({ images: [{ ...image, mediaType }] })).toBe(true);
    }
    for (const mediaType of [
      'image/svg+xml',
      'image/bmp',
      'application/pdf',
      'text/plain',
      'png',
    ]) {
      expect(ok({ images: [{ ...image, mediaType }] })).toBe(false);
    }
    expect(ok({ voice: false })).toBe(false);
    // The channel is set by the host, never by the caller.
    expect(ok({ channel: 'tab' })).toBe(false);
  });

  it('reuses the queued chat turn bounds for bot attachments', () => {
    expect(CHAT_TURN_ATTACHMENT_LIMITS).toEqual({
      maxFiles: 64,
      maxFilePathLength: 4096,
      maxImages: 16,
      maxImageDataLength: 20 * 1024 * 1024,
      maxMediaTypeLength: 128,
    });
  });

  it('carries an optional, nullable run channel from the closed set', () => {
    for (const channel of ['tab', 'voice', 'remote', 'cli', 'lane', null]) {
      expect(BotRunSchema.safeParse({ ...activeRun, channel }).success).toBe(
        true,
      );
    }
    expect(BotRunSchema.safeParse(activeRun).success).toBe(true);
    expect(
      BotRunSchema.safeParse({ ...activeRun, channel: 'phone' }).success,
    ).toBe(false);
  });

  it('enforces limit <= 100 on bots:runs and validates result envelopes', () => {
    expect(BotsStartParamsSchema.parse({ botId, workspaceRoot })).toEqual({
      botId,
      workspaceRoot,
    });
    expect(BotsRunsParamsSchema.parse({ botId, workspaceRoot })).toEqual({
      botId,
      workspaceRoot,
    });
    expect(
      BotsRunsParamsSchema.parse({
        botId,
        workspaceRoot,
        cursor: 'seq:50',
        limit: BOT_RUNS_MAX_LIMIT,
      }),
    ).toEqual({
      botId,
      workspaceRoot,
      cursor: 'seq:50',
      limit: BOT_RUNS_MAX_LIMIT,
    });
    for (const limit of [0, -1, 1.5, BOT_RUNS_MAX_LIMIT + 1]) {
      expect(
        BotsRunsParamsSchema.safeParse({ botId, workspaceRoot, limit }).success,
      ).toBe(false);
    }
    expect(
      BotsRunsResultSchema.parse({
        runs: [activeRun],
        links: [activeLink],
        nextCursor: null,
      }).nextCursor,
    ).toBeNull();
    expect(
      BotsStopResultSchema.parse({
        stoppedRunId: runId,
        cancelled: [],
        conversation,
      }).stoppedRunId,
    ).toBe(runId);
    expect(
      BotsStatusResultSchema.parse({ conversation: null }).conversation,
    ).toBeNull();
    expect(
      BotsRolloverResultSchema.parse({
        conversation,
        outcome: 'kept',
        reason: 'Context is still within threshold',
      }).outcome,
    ).toBe('kept');
  });

  it('validates bots:transcript params, bounded entry text, and strict result envelopes', () => {
    expect(BotsTranscriptParamsSchema.parse({ botId, workspaceRoot })).toEqual({
      botId,
      workspaceRoot,
    });
    expect(
      BotsTranscriptParamsSchema.parse({
        botId,
        workspaceRoot,
        runId,
        linkId,
        cursor: '25',
        limit: BOT_TRANSCRIPT_MAX_LIMIT,
      }),
    ).toEqual({
      botId,
      workspaceRoot,
      runId,
      linkId,
      cursor: '25',
      limit: BOT_TRANSCRIPT_MAX_LIMIT,
    });
    for (const limit of [0, -1, 1.5, BOT_TRANSCRIPT_MAX_LIMIT + 1]) {
      expect(
        BotsTranscriptParamsSchema.safeParse({ botId, workspaceRoot, limit })
          .success,
      ).toBe(false);
    }
    expect(
      BotsTranscriptParamsSchema.safeParse({
        botId,
        workspaceRoot,
        runId: 'not-a-uuid',
      }).success,
    ).toBe(false);

    const validEntry = {
      runId,
      role: 'assistant' as const,
      text: 'x'.repeat(BOT_TRANSCRIPT_TEXT_MAX_LENGTH),
      timestamp: 1_700_000_000_000,
      truncated: true,
    };
    expect(BotTranscriptEntrySchema.parse(validEntry).role).toBe('assistant');
    expect(
      BotTranscriptEntrySchema.safeParse({
        ...validEntry,
        text: 'x'.repeat(BOT_TRANSCRIPT_TEXT_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      BotTranscriptEntrySchema.safeParse({
        ...validEntry,
        role: 'tool',
      }).success,
    ).toBe(false);
    expect(
      BotTranscriptEntrySchema.safeParse({
        ...validEntry,
        timestamp: 1_700_000_000_000.5,
      }).success,
    ).toBe(false);
    expect(
      BotsTranscriptResultSchema.parse({
        entries: [validEntry],
        nextCursor: null,
      }).entries,
    ).toHaveLength(1);
  });

  it('validates bots:open scope and requires a non-blank tab id in the result', () => {
    expect(BotsOpenParamsSchema.parse({ botId, workspaceRoot })).toEqual({
      botId,
      workspaceRoot,
    });
    expect(
      BotsOpenParamsSchema.safeParse({ botId, workspaceRoot: '  ' }).success,
    ).toBe(false);
    expect(
      BotsOpenParamsSchema.safeParse({ botId, workspaceRoot, tabId: 't' })
        .success,
    ).toBe(false);
    expect(
      BotsOpenResultSchema.parse({ conversation, tabId: 'tab-1' }).tabId,
    ).toBe('tab-1');
    expect(
      BotsOpenResultSchema.safeParse({ conversation, tabId: ' ' }).success,
    ).toBe(false);
    expect(BotsOpenResultSchema.safeParse({ conversation }).success).toBe(
      false,
    );
  });

  it.each([
    ['withdraw', BotsWithdrawParamsSchema],
    ['promote', BotsPromoteToSteerParamsSchema],
  ] as const)('requires a uuid run id on %s params', (_name, schema) => {
    expect(schema.parse({ botId, workspaceRoot, runId })).toEqual({
      botId,
      workspaceRoot,
      runId,
    });
    expect(schema.safeParse({ botId, workspaceRoot }).success).toBe(false);
    expect(
      schema.safeParse({ botId, workspaceRoot, runId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ botId, workspaceRoot, runId, extra: 1 }).success,
    ).toBe(false);
  });

  it('validates withdraw and promote result envelopes', () => {
    expect(
      BotsWithdrawResultSchema.parse({ withdrawn: true, conversation })
        .withdrawn,
    ).toBe(true);
    expect(
      BotsWithdrawResultSchema.safeParse({ withdrawn: 'yes', conversation })
        .success,
    ).toBe(false);
    expect(
      BotsPromoteToSteerResultSchema.parse({ promoted: false, conversation })
        .promoted,
    ).toBe(false);
    expect(
      BotsPromoteToSteerResultSchema.safeParse({ promoted: true }).success,
    ).toBe(false);
  });

  it('names the conversation-changed push event and validates its payload', () => {
    expect(BOTS_CONVERSATION_CHANGED_EVENT).toBe('bots:conversation-changed');
    expect(
      BotsConversationChangedEventSchema.parse({ conversation }).conversation
        .id,
    ).toBe(conversationId);
    expect(
      BotsConversationChangedEventSchema.safeParse({
        conversation,
        extra: true,
      }).success,
    ).toBe(false);
    expect(BotsConversationChangedEventSchema.safeParse({}).success).toBe(
      false,
    );
  });

  it('accepts a conversation with and without the bot state', () => {
    expect(BotConversationSchema.parse(conversation).botState).toBeUndefined();
    for (const botState of ['enabled', 'disabled', 'archived']) {
      expect(
        BotConversationSchema.parse({ ...conversation, botState }).botState,
      ).toBe(botState);
    }
    expect(
      BotConversationSchema.safeParse({ ...conversation, botState: 'deleted' })
        .success,
    ).toBe(false);
  });

  it('names the bot-changed push event and validates its payload', () => {
    expect(BOTS_BOT_CHANGED_EVENT).toBe('bots:bot-changed');
    for (const state of ['enabled', 'disabled', 'archived', 'deleted']) {
      expect(BotsBotChangedEventSchema.parse({ botId, state })).toEqual({
        botId,
        state,
      });
    }
    for (const bad of [
      {},
      { botId },
      { botId, state: 'paused' },
      { botId: 'not-a-uuid', state: 'enabled' },
      { botId, state: 'enabled', extra: true },
    ]) {
      expect(BotsBotChangedEventSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('accepts a delegated policy snapshot with a caller cap and keeps direct snapshots valid', () => {
    const cap = {
      callerSessionId: 'caller-session-1',
      level: 'ask' as const,
      deny: ['Bash'],
      attended: true,
      callerRuntime: 'claude-sdk' as const,
    };
    expect(BotCallerCapSchema.safeParse(cap).success).toBe(true);
    expect(
      BotRunPolicySnapshotSchema.safeParse({
        ...policy,
        delegated: true,
        callerCap: cap,
        available: ['Read'],
      }).success,
    ).toBe(true);
    expect(BotRunPolicySnapshotSchema.safeParse(policy).success).toBe(true);
    expect(
      BotRunPolicySnapshotSchema.safeParse({ ...policy, available: null })
        .success,
    ).toBe(true);
  });

  it('refuses a caller cap with an unknown level, a blank session id or extra keys', () => {
    const cap = {
      callerSessionId: 'caller-session-1',
      level: 'ask' as const,
      deny: [],
      attended: false,
    };
    for (const bad of [
      { ...cap, level: 'bypass' },
      { ...cap, callerSessionId: '  ' },
      { ...cap, callerRuntime: 'codex-app-server' },
      { ...cap, extra: true },
    ]) {
      expect(BotCallerCapSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('carries optional nullable run usage with a closed cost source', () => {
    const usage = {
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.02,
      costSource: 'reported' as const,
    };
    expect(BotRunUsageSchema.safeParse(usage).success).toBe(true);
    expect(
      BotRunUsageSchema.safeParse({
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
        costSource: null,
      }).success,
    ).toBe(true);
    expect(
      BotRunUsageSchema.safeParse({ ...usage, costSource: 'guessed' }).success,
    ).toBe(false);
    expect(BotRunUsageSchema.safeParse({ ...usage, costUsd: -1 }).success).toBe(
      false,
    );
    expect(BotRunSchema.safeParse({ ...activeRun, usage }).success).toBe(true);
    expect(BotRunSchema.safeParse({ ...activeRun, usage: null }).success).toBe(
      true,
    );
    expect(BotRunSchema.safeParse(activeRun).success).toBe(true);
  });
});
