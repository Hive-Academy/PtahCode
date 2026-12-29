/**
 * session-metadata-store — unit specs.
 *
 * Covers `SessionMetadataStore`, the per-workspace UI-metadata layer for
 * sessions. This store is intentionally minimal — messages and conversation
 * history live in `~/.claude/projects/*.jsonl`, not here — but it carries
 * invariants that several features (sidebar filtering, cost dashboard,
 * CLI-agent resume, child-session hiding) depend on:
 *
 *   - `create` is idempotent: if metadata already exists for a session id,
 *     the existing `name` is preserved (user-rename wins over auto-name).
 *   - `createChild` marks sessions as hidden from the sidebar
 *     (`isChildSession: true`).
 *   - `save` round-trips through `IStateStorage.update` and preserves
 *     `isChildSession` / `cliSessions` when a later save omits them (merge
 *     contract, not replace).
 *   - `getForWorkspace` filters by workspaceId (path-separator insensitive)
 *     and excludes child sessions unless `includeChildren` is true.
 *   - `addCliSession` upserts by `cliSessionId` (resume replaces, not
 *     duplicates).
 *   - Concurrent `addCliSession` calls serialize through the internal write
 *     queue (no lost updates).
 */

import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SessionChildLimit } from './permission/child-limit-record';
import {
  AgentOutputCursorStaleError,
  CodexSessionMetadataError,
  SessionMetadataStore,
  toSessionRecordInput,
  type SessionMetadata,
  SESSION_METADATA_MIGRATION,
  flushSessionMetadataStores,
  type PersistedAgentOutput,
  type TaggedAgentOutputItem,
} from './session-metadata-store';
import {
  StateStorageCursorStaleError,
  StateStorageValueTooLargeError,
  jsonUtf8Bytes,
  omitJsonPaths,
  type HostRunLeaseRecord,
  type IAsyncStateStorage,
  type IHostRunLeaseRepository,
  type ISessionRecordRepository,
  type StateStorageGetOptions,
  type StateStorageSequenceReadOptions,
} from '@ptah-extension/platform-core';
import {
  createMockSessionBlobStore,
  createMockSessionRecordRepository,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import { createCodexThreadIdentityStore } from './wiring/codex-thread-identity-store';
import * as hostRunIdModule from './host-run-id';
import * as hostProcessProbe from './host-process-probe';
import {
  repositoryLeaseStore,
  stateStorageLeaseStore,
} from './host-run-lease-stores';
import {
  HOST_RUN_HEARTBEAT_INTERVAL_MS,
  HOST_RUN_LEASE_RETENTION_MS,
  HOST_RUN_STALE_AFTER_MS,
  HostRunLease,
  hostRunLeaseKey,
} from './host-run-lease';
import { currentHostRunId } from './host-run-id';
import { resolveSessionRuntimeIdentity } from './codex-app-server/session-runtime-identity';
import { initializeSessionRuntimeIdentityLookup } from './wiring/session-runtime-identity-cache';
import type {
  AgentId,
  CliAdapterManifest,
  CliOutputSegment,
  CliSessionReference,
  FlatStreamEventUnion,
  QuotaOwnerRef,
  SubagentRecord,
} from '@ptah-extension/shared';
import {
  SessionId,
  type SessionRuntimeIdentity,
  ownerRelation,
} from '@ptah-extension/shared';
import { LaneSpendLedgerService, type Logger } from '@ptah-extension/vscode-core';
import { SdkError } from './errors';
import { CodexSessionUsageOwner } from './codex-app-server/codex-session-usage-owner';

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}

const WORKSPACE = '/workspace/project';
const METADATA_KEY = 'ptah.sessionMetadata';

function segments(count: number): readonly CliOutputSegment[] {
  return Array.from({ length: count }, (_, i) => ({
    type: 'text' as const,
    content: `segment-${i}`,
  }));
}

function streamEvents(count: number): readonly FlatStreamEventUnion[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `evt-${i}`,
    eventType: 'text_delta',
    timestamp: i,
    sessionId: 'sess-1',
    messageId: 'msg-1',
    source: 'stream',
    text: 'x',
  })) as unknown as readonly FlatStreamEventUnion[];
}

const RESTORE_MANIFEST: CliAdapterManifest = {
  messaging: {
    steer: { state: 'unsupported', reason: 'No steer transport.' },
    interrupt: { state: 'unsupported', reason: 'No interrupt transport.' },
    continuation: { state: 'supported' },
    resume: { state: 'supported' },
  },
  roleChannel: 'task-prompt',
  permissionModes: {},
  networkModes: {
    allow: { state: 'supported' },
    deny: { state: 'unsupported', reason: 'No deny mode.' },
  },
  limitReader: { state: 'no-reliable-source', reason: 'No limit reader.' },
  mcp: { state: 'unsupported', reason: 'No MCP transport.' },
};

/**
 * Faithful copies of current `capabilities()` output (cli-agent-runtime):
 * the Claude lane (yolo), the Codex app-server lane, and the two ACP lanes
 * whose `turnInput`, `usage` and `prompts` come from `acpLaneManifestSections`.
 */
function acpSections(
  blocked: string[],
  usage: NonNullable<CliAdapterManifest['usage']>,
  reason: string,
): Required<Pick<CliAdapterManifest, 'turnInput' | 'usage' | 'prompts'>> {
  return {
    turnInput: {
      model: { state: 'supported', appliesAt: 'next-turn' },
      effort: { state: 'supported', appliesAt: 'next-turn' },
      images: { state: 'supported', onSteer: false },
      files: { state: 'supported', delivery: 'reference' },
      commands: { state: 'supported', blocked },
      skills: { state: 'supported' },
    },
    usage,
    prompts: {
      approvals: { state: 'unsupported', reason },
      questions: { state: 'unsupported', reason },
    },
  };
}
const CURRENT_MANIFESTS: ReadonlyArray<[string, CliAdapterManifest]> = [
  ['claude', {
    messaging: {
      steer: { state: 'supported' }, interrupt: { state: 'supported' },
      continuation: { state: 'supported' }, resume: { state: 'supported' },
    },
    roleChannel: 'system-prompt',
    permissionModes: {
      plan: { state: 'supported', nativeMode: 'plan', networkModes: ['allow'] },
      ask: { state: 'supported', nativeMode: 'default', networkModes: ['allow'] },
      'auto-edit': { state: 'supported', nativeMode: 'acceptEdits', networkModes: ['allow'] },
      yolo: { state: 'supported', nativeMode: 'bypassPermissions', networkModes: ['allow'] },
    },
    networkModes: {
      allow: { state: 'supported' },
      deny: { state: 'unsupported', reason: 'The Claude SDK has no verified general network sandbox.' },
    },
    limitReader: { state: 'available', source: 'anthropic' },
    mcp: { state: 'supported' },
    turnInput: {
      model: { state: 'supported', appliesAt: 'next-turn' },
      effort: { state: 'supported', appliesAt: 'next-turn' },
      images: { state: 'supported', onSteer: false, onResume: true },
      files: { state: 'supported', delivery: 'path-text' },
      commands: { state: 'supported', blocked: [] },
      skills: { state: 'supported' },
    },
    usage: { timing: 'live' },
    prompts: {
      approvals: { state: 'unsupported', reason: 'This lane runs in yolo mode: every tool runs without an approval prompt.' },
      questions: { state: 'supported' },
    },
  }],
  ['codex', {
    messaging: {
      steer: { state: 'supported' }, interrupt: { state: 'supported' },
      continuation: { state: 'supported' }, resume: { state: 'supported' },
    },
    roleChannel: 'developer-instructions',
    permissionModes: {
      plan: { state: 'supported', nativeMode: 'read-only', networkModes: ['deny'] },
      ask: { state: 'unsupported', reason: 'Codex lanes force approvalPolicy never; no Ptah approval route exists.', networkModes: [] },
      'auto-edit': { state: 'supported', nativeMode: 'workspace-write', networkModes: ['allow', 'deny'] },
      yolo: { state: 'supported', nativeMode: 'danger-full-access', networkModes: ['allow'] },
    },
    networkModes: { allow: { state: 'supported' }, deny: { state: 'supported' } },
    limitReader: { state: 'available', source: 'openai-codex' },
    mcp: { state: 'supported' },
    turnInput: {
      model: { state: 'supported', appliesAt: 'next-turn' },
      effort: { state: 'supported', appliesAt: 'next-turn' },
      images: { state: 'supported', onSteer: true },
      files: { state: 'supported', delivery: 'reference' },
      commands: { state: 'unsupported', reason: 'No slash commands in Codex lanes.' },
      skills: { state: 'unsupported', reason: 'Codex lanes do not expose skills to the composer.' },
    },
    usage: { timing: 'live' },
    prompts: {
      approvals: { state: 'unsupported', reason: 'Codex lanes force approvalPolicy never; no Ptah approval route exists.' },
      questions: { state: 'unsupported', reason: 'Codex lane questions do not reach Ptah.' },
    },
  }],
  ['grok', {
    messaging: {
      steer: { state: 'unsupported', reason: 'ACP messages begin the next turn.' },
      interrupt: { state: 'supported' }, continuation: { state: 'supported' }, resume: { state: 'supported' },
    },
    roleChannel: 'task-prompt',
    permissionModes: {
      plan: { state: 'unsupported', reason: 'Grok exposes no native read-only plan flag.', networkModes: [] },
      ask: { state: 'unsupported', reason: 'Grok exposes no native per-lane ask flag.', networkModes: [] },
      'auto-edit': { state: 'unsupported', reason: 'Grok exposes no native scoped edit flag.', networkModes: [] },
      yolo: { state: 'supported', nativeMode: '--always-approve', networkModes: ['allow'] },
    },
    networkModes: {
      allow: { state: 'supported' },
      deny: { state: 'unsupported', reason: 'No verified ACP network sandbox exists.' },
    },
    limitReader: { state: 'available', source: 'grok' },
    mcp: { state: 'supported' },
    ...acpSections(['always-approve'], { timing: 'live' }, 'Grok exposes no native per-lane ask flag.'),
  }],
  ['antigravity', {
    messaging: {
      steer: { state: 'unsupported', reason: 'ACP messages begin the next turn.' },
      interrupt: { state: 'supported' }, continuation: { state: 'supported' }, resume: { state: 'supported' },
    },
    roleChannel: 'task-prompt',
    permissionModes: {
      plan: { state: 'supported', nativeMode: 'ACP mode plan', networkModes: ['allow'] },
      ask: { state: 'unsupported', reason: 'A lane has no approval route; tool approvals are decided headlessly.', networkModes: [] },
      'auto-edit': { state: 'supported', nativeMode: 'ACP mode accept-edits', networkModes: ['allow'] },
      yolo: { state: 'supported', nativeMode: '--dangerously-skip-permissions, ACP mode auto', networkModes: ['allow'] },
    },
    networkModes: {
      allow: { state: 'supported' },
      deny: { state: 'unsupported', reason: 'No verified general network sandbox exists.' },
    },
    limitReader: { state: 'available', source: 'antigravity' },
    mcp: { state: 'supported' },
    ...acpSections([], { timing: 'turn-end', reason: 'Antigravity reports token usage when the turn ends.' },
      'A lane has no approval route; tool approvals are decided headlessly.'),
  }],
];

function cliRef(
  overrides: Partial<CliSessionReference> = {},
): CliSessionReference {
  return {
    cliSessionId: 'cli-1',
    cli: 'codex',
    agentId: 'agent-codex-1' as AgentId,
    task: 'do a thing',
    startedAt: '2026-01-01T00:00:00.000Z',
    status: 'completed',
    ...overrides,
  };
}

describe('SessionMetadataStore', () => {
  let storage: ReturnType<typeof createMockStateStorage>;
  let logger: MockLogger;
  let store: SessionMetadataStore;

  beforeEach(() => {
    storage = createMockStateStorage();
    logger = createMockLogger();
    store = new SessionMetadataStore(storage, asLogger(logger));
  });

  // A running reference arms the host-run heartbeat; stop it after each test.
  afterEach(async () => {
    await flushSessionMetadataStores();
  });

  // -------------------------------------------------------------------------
  // create / createChild — idempotence + child flag
  // -------------------------------------------------------------------------

  describe('Gemini restore', () => {
    const sessionId = SessionId.from('22222222-3333-4444-8555-666666666666');
    const workspaceId = resolve(WORKSPACE);
    const binding = Object.freeze({
      sessionId,
      version: 1,
      providerId: 'antigravity-cli',
      runtime: 'provider-session',
      workspaceId,
      providerSession: Object.freeze({ profile: 'antigravity' }),
    } as const);
    const seed = Object.freeze({
      providerId: binding.providerId,
      profile: 'antigravity',
      billingBasis: 'api-key',
    } as const);
    const original: SessionMetadata = Object.freeze({
      sessionId, workspaceId, name: 'saved', createdAt: 1, lastActiveAt: 1,
      totalCost: 1, totalTokens: { input: 2, output: 3 },
      providerId: binding.providerId,
      providerSessionExecution: binding,
      providerSessionSeed: seed,
      providerSessionThread: { nativeSessionId: 'native', processGeneration: 1 },
    });

    it.each([
      ['antigravity-cli', 'cli-sign-in'],
      ['gemini-api', 'api-key'],
    ])('persists only the kind beside a new %s binding', async (providerId, credentialKind) => {
      await store.updateProviderSessionExecution(sessionId, () => ({ ...binding, providerId }));
      const reopened = new SessionMetadataStore(storage, asLogger(logger));
      const saved = await reopened.get(sessionId);
      expect(saved).toMatchObject({ providerId, credentialKind });
      expect(saved?.providerSessionExecution).not.toHaveProperty('credentialKind');
      expect(saved).not.toHaveProperty('providerSessionSeed');
      await expect(reopened.updateProviderSessionExecution(sessionId, () => ({
        ...binding, providerId: providerId === 'gemini-api' ? 'antigravity-cli' : 'gemini-api',
      }))).rejects.toMatchObject({ code: 'binding-change' });
    });

    it('projects original API evidence for host and gateway while writes retain the original row', async () => {
      const records = createMockSessionRecordRepository();
      await records.upsert(toSessionRecordInput(original));
      const writes = jest.spyOn(records, 'upsert').mockClear();
      const unit = new SessionMetadataStore(storage, asLogger(logger), records);
      const projected = { ...binding, providerId: 'gemini-api' };
      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await unit.get(sessionId))?.providerSessionExecution).toEqual(projected);
        expect((await unit.getForWorkspace(workspaceId))[0].providerId).toBe('gemini-api');
        const cache = await initializeSessionRuntimeIdentityLookup(unit, asLogger(logger));
        expect(cache.lookup(sessionId)?.persisted).toEqual(projected);
        cache.dispose();
      }
      expect(writes).not.toHaveBeenCalled();
      expect(storage.update).not.toHaveBeenCalled();
      await unit.updateProviderSessionExecution(sessionId, () => projected, () => ({
        nativeSessionId: 'native', processGeneration: 2,
      }));
      await unit.rename(sessionId, 'renamed');
      const raw = (await records.get(sessionId))?.detail;
      expect(raw).toMatchObject({
        providerId: binding.providerId, providerSessionExecution: binding,
        providerSessionSeed: seed, providerSessionThread: { processGeneration: 2 },
      });
      expect(raw).not.toHaveProperty('credentialKind');
      expect((await unit.get(sessionId))?.providerId).toBe('gemini-api');
      for (const change of [
        { providerId: binding.providerId },
        { workspaceId: resolve('/other') },
        { providerSession: { profile: 'antigravity' as const, normalizedHome: '/other' } },
      ]) {
        await expect(unit.updateProviderSessionExecution(sessionId, () => ({
          ...projected, ...change,
        }))).rejects.toThrow();
      }
    });

    it('keeps totals-only sessions on sign-in without backfill', async () => {
      await storage.update(METADATA_KEY, [{ ...original, providerSessionSeed: undefined }]);
      storage.update.mockClear();
      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await store.get(sessionId))?.providerSessionExecution).toEqual(binding);
      }
      expect(storage.update).not.toHaveBeenCalled();
    });

    it('keeps malformed evidence out of errors and logs and permits explicit deletion', async () => {
      const sentinel = 'SENTINEL_ONLY';
      await storage.update(METADATA_KEY, [{ ...original, credentialKind: sentinel }]);
      const cache = await initializeSessionRuntimeIdentityLookup(store, asLogger(logger));
      expect(() => cache.lookup(sessionId)).toThrow('Invalid session credential evidence');
      await expect(store.get(sessionId)).rejects.not.toThrow(sentinel);
      await store.delete(sessionId);
      expect(cache.lookup(sessionId)).toBeUndefined();
      expect(JSON.stringify([
        logger.debug.mock.calls, logger.info.mock.calls,
        logger.warn.mock.calls, logger.error.mock.calls,
      ])).not.toContain(sentinel);
      cache.dispose();
    });

    it('uses recorded billing without a creation seed and rejects evidence edits', async () => {
      await storage.update(METADATA_KEY, [{
        ...original, providerSessionSeed: undefined, recordedBillingModes: ['api-key'],
      }]);
      const row = await store.get(sessionId);
      expect(row?.providerId).toBe('gemini-api');
      if (!row) throw new Error('missing row');
      await expect(store.save({ ...row, credentialKind: 'cli-sign-in' }))
        .rejects.toMatchObject({ code: 'direct-runtime-write' });
      await expect(store.save({ ...row, recordedBillingModes: ['subscription'] }))
        .rejects.toMatchObject({ code: 'direct-runtime-write' });
    });

    it('blocks conflicting evidence and never stages another row’s projection', async () => {
      await storage.update(METADATA_KEY, [original]);
      await store.create('other', workspaceId, 'other');
      expect(storage.get<SessionMetadata[]>(METADATA_KEY)).toContainEqual(original);
      await storage.update(METADATA_KEY, [{ ...original, recordedBillingModes: ['subscription'] }]);
      storage.update.mockClear();
      await expect(store.get(sessionId)).rejects.toMatchObject({ code: 'invalid-identity' });
      await expect(store.updateProviderSessionExecution(sessionId, () => binding))
        .rejects.toMatchObject({ code: 'invalid-identity' });
      expect(storage.update).not.toHaveBeenCalled();
    });
  });

  describe('create / createChild', () => {
    it('persists the latest known provider without losing it on unrelated writes', async () => {
      const created = await store.create(
        'provider-session',
        WORKSPACE,
        'Provider',
        'created',
        undefined,
        'anthropic',
      );
      expect(created.providerId).toBe('anthropic');
      await store.updateProvider('provider-session', 'openrouter');
      await store.updateProvider('provider-session', null);
      await store.save({ ...created, providerId: undefined, totalCost: 1 });
      await store.save({ ...created, totalCost: 2 });
      await store.create('provider-session', WORKSPACE, 'Duplicate');
      expect((await store.get('provider-session'))?.providerId).toBe(
        'openrouter',
      );
      expect((await store.getForWorkspace(WORKSPACE))[0]?.providerId).toBe(
        'openrouter',
      );
      expect(SESSION_METADATA_MIGRATION.summaryFields).toContainEqual({
        sourcePath: ['providerId'],
      });
    });

    it('updates a pre-created record only for a non-empty provider', async () => {
      await store.create(
        'existing-provider',
        WORKSPACE,
        'Original',
        'created',
        undefined,
        'anthropic',
      );
      await store.create(
        'existing-provider',
        WORKSPACE,
        'Ignored',
        'created',
        undefined,
        'openrouter',
      );
      expect((await store.get('existing-provider'))?.providerId).toBe(
        'openrouter',
      );
      await store.create(
        'existing-provider',
        WORKSPACE,
        'Ignored',
        'created',
        undefined,
        '  ',
      );
      expect((await store.get('existing-provider'))?.providerId).toBe(
        'openrouter',
      );
    });

    it('does not save or emit when the provider is unchanged', async () => {
      await store.create(
        'unchanged-provider',
        WORKSPACE,
        'Original',
        'created',
        undefined,
        'anthropic',
      );
      const changed = jest.fn();
      const unsubscribe = store.onMetadataChanged(changed);
      storage.update.mockClear();
      await store.updateProvider('unchanged-provider', 'anthropic');
      expect(storage.update).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      unsubscribe();
    });

    it('preserves both changes when save and updateProvider run concurrently', async () => {
      await store.create(
        'concurrent-provider',
        WORKSPACE,
        'Original',
        'created',
        undefined,
        'anthropic',
      );
      const current = await store.get('concurrent-provider');
      if (!current) throw new Error('Missing metadata');
      await Promise.all([
        store.save({ ...current, totalCost: 7 }),
        store.updateProvider('concurrent-provider', 'openrouter'),
      ]);
      expect(await store.get('concurrent-provider')).toMatchObject({
        totalCost: 7,
        providerId: 'openrouter',
      });
    });

    it('creates new metadata with zeroed stats', async () => {
      const md = await store.create('sess-1', WORKSPACE, 'First session');
      expect(md).toMatchObject({
        sessionId: 'sess-1',
        name: 'First session',
        workspaceId: WORKSPACE,
        totalCost: 0,
        totalTokens: { input: 0, output: 0 },
      });
      expect(md.isChildSession).toBeUndefined();
    });

    it('preserves a user-renamed name on repeat create() for the same id', async () => {
      await store.create('sess-1', WORKSPACE, 'Auto name');
      await store.rename('sess-1', 'User renamed');

      const md = await store.create('sess-1', WORKSPACE, 'Auto name AGAIN');
      expect(md.name).toBe('User renamed');
    });

    // TASK_2026_295: SdkAgentAdapter passes the raw `realSessionId` straight
    // from the SDK init message. SessionRegistry.bindRealSessionId rejects a
    // blank one three lines away; this store took it and wrote a record keyed
    // by '' that nothing can address.
    it.each([
      ['empty', ''],
      ['whitespace-only', '   '],
    ])('refuses to create metadata for an %s sessionId', async (_label, id) => {
      await expect(store.create(id, WORKSPACE, 'Poisoned')).rejects.toThrow(
        SdkError,
      );
      await expect(store.get(id)).resolves.toBeNull();
    });

    // TASK_2026_584: an agent child session runs in a worktree but is listed
    // under its parent's workspace.
    it('records workingDirectory = workspaceId when no working directory is given', async () => {
      const md = await store.create('sess-1', WORKSPACE, 'Plain');
      expect(md.workingDirectory).toBe(WORKSPACE);
    });

    it('records an explicit workingDirectory and keeps the workspaceId', async () => {
      const md = await store.create(
        'sess-child',
        '/root',
        'Child',
        'created',
        '/root/.claude-worktrees/x',
      );
      expect(md).toMatchObject({
        workspaceId: '/root',
        workingDirectory: '/root/.claude-worktrees/x',
      });
      await expect(store.get('sess-child')).resolves.toMatchObject({
        workspaceId: '/root',
        workingDirectory: '/root/.claude-worktrees/x',
      });
    });

    it('falls back to workspaceId for a blank workingDirectory', async () => {
      const md = await store.create(
        'sess-1',
        WORKSPACE,
        'Plain',
        'created',
        '  ',
      );
      expect(md.workingDirectory).toBe(WORKSPACE);
    });

    it('marks child sessions with isChildSession=true', async () => {
      const md = await store.createChild(
        'sess-child',
        WORKSPACE,
        'Child session',
      );
      expect(md.isChildSession).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // markChildSession — non-destructive child flagging
  // -------------------------------------------------------------------------

  describe('markChildSession', () => {
    it('creates a minimal hidden child record when none exists', async () => {
      await store.markChildSession('child-x', WORKSPACE);
      const md = await store.get('child-x');
      expect(md?.isChildSession).toBe(true);
      expect(md?.totalCost).toBe(0);
      const visible = await store.getForWorkspace(WORKSPACE);
      expect(visible.map((m) => m.sessionId)).not.toContain('child-x');
    });

    it('flags an already-imported top-level session WITHOUT clobbering name/cost', async () => {
      await store.create('leaked-1', WORKSPACE, 'Real name');
      const created = await store.get('leaked-1');
      if (!created) throw new Error('create did not persist leaked-1');
      await store.save({ ...created, totalCost: 4.2 });

      await store.markChildSession('leaked-1', WORKSPACE);

      const md = await store.get('leaked-1');
      expect(md?.isChildSession).toBe(true);
      expect(md?.name).toBe('Real name');
      expect(md?.totalCost).toBe(4.2);
      const visible = await store.getForWorkspace(WORKSPACE);
      expect(visible.map((m) => m.sessionId)).not.toContain('leaked-1');
    });

    it('is idempotent (no throw, stays hidden) on repeat calls', async () => {
      await store.markChildSession('child-x', WORKSPACE);
      await store.markChildSession('child-x', WORKSPACE);
      const md = await store.get('child-x');
      expect(md?.isChildSession).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // getForWorkspace — filtering
  // -------------------------------------------------------------------------

  describe('getForWorkspace', () => {
    // A Codex lane identity needs an absolute workspace on every platform.
    const LANE_WORKSPACE = resolve(WORKSPACE);

    it('keeps lane thread rows out of chat listings and chat resume', async () => {
      const identity = {
        threadId: SessionId.from('11111111-1111-4111-8111-111111111111'),
        contextId: 'lane-context',
        processGeneration: 1,
        normalizedHome: '/codex-home',
        workspaceId: LANE_WORKSPACE,
        providerId: 'openai-codex',
        profileFingerprint: 'lane-fingerprint',
      };
      const laneStore = createCodexThreadIdentityStore(store, store, 'lane');
      await laneStore.persist(identity);

      expect((await store.get(identity.threadId))?.codexThread?.consumer).toBe('lane');
      expect(await laneStore.read(identity.contextId)).toEqual(identity);
      expect(await createCodexThreadIdentityStore(store, store).read(identity.contextId))
        .toBeUndefined();
      expect(await store.getForWorkspace(LANE_WORKSPACE)).toEqual([]);
      expect(await store.getForWorkspace(LANE_WORKSPACE, true)).toEqual([]);

      const chatLookup = await initializeSessionRuntimeIdentityLookup(store, asLogger(logger));
      try {
        expect(chatLookup.lookup(identity.threadId)).toBeUndefined();
      } finally {
        chatLookup.dispose();
      }
    });

    it('keeps lane thread rows out of records-backed chat listings and chat resume', async () => {
      const records = createMockSessionRecordRepository();
      const recordsStore = new SessionMetadataStore(storage, asLogger(logger), records);
      const identity = {
        threadId: SessionId.from('22222222-2222-4222-8222-222222222222'),
        contextId: 'records-lane-context',
        processGeneration: 1,
        normalizedHome: '/codex-home',
        workspaceId: LANE_WORKSPACE,
        providerId: 'codex-api',
        profileFingerprint: 'records-lane-fingerprint',
      };
      const laneStore = createCodexThreadIdentityStore(recordsStore, recordsStore, 'lane');
      await laneStore.persist(identity);

      expect(records.__records.get(identity.threadId)?.isChild).toBe(true);
      expect((await recordsStore.get(identity.threadId))?.codexThread?.consumer).toBe('lane');
      expect(await laneStore.read(identity.contextId)).toEqual(identity);
      expect(await createCodexThreadIdentityStore(recordsStore, recordsStore)
        .read(identity.contextId)).toBeUndefined();
      expect(await recordsStore.getForWorkspace(LANE_WORKSPACE)).toEqual([]);
      expect(await recordsStore.getForWorkspace(LANE_WORKSPACE, true)).toEqual([]);
      expect(records.listForWorkspace).toHaveBeenCalled();

      const chatLookup = await initializeSessionRuntimeIdentityLookup(
        recordsStore, asLogger(logger),
      );
      try {
        expect(chatLookup.lookup(identity.threadId)).toBeUndefined();
      } finally {
        chatLookup.dispose();
      }
    });

    it('excludes child sessions by default and includes them when asked', async () => {
      await store.create('parent-1', WORKSPACE, 'Parent');
      await store.createChild('child-1', WORKSPACE, 'Child');

      const visible = await store.getForWorkspace(WORKSPACE);
      expect(visible.map((m) => m.sessionId)).toEqual(['parent-1']);

      const all = await store.getForWorkspace(WORKSPACE, true);
      expect(all.map((m) => m.sessionId).sort()).toEqual([
        'child-1',
        'parent-1',
      ]);
    });

    it('lists a session created in a worktree under the parent workspace (session:list source)', async () => {
      await store.create('parent-1', '/root', 'Parent');
      await store.create(
        'child-wt',
        '/root',
        'Child',
        'created',
        '/root/.claude-worktrees/x',
      );

      const listed = await store.getForWorkspace('/root');
      expect(listed.map((m) => m.sessionId).sort()).toEqual([
        'child-wt',
        'parent-1',
      ]);
      await expect(
        store.getForWorkspace('/root/.claude-worktrees/x'),
      ).resolves.toEqual([]);
    });

    it('matches workspaceId across path-separator differences (Windows/POSIX)', async () => {
      const winWorkspace = 'C:\\Users\\alice\\project';
      const posixQuery = 'C:/Users/alice/project';

      await store.create('sess-1', winWorkspace, 'win');
      const out = await store.getForWorkspace(posixQuery);
      expect(out).toHaveLength(1);
      expect(out[0].sessionId).toBe('sess-1');
    });

    it('sorts by lastActiveAt descending', async () => {
      // Seed storage directly so we control timestamps exactly.
      storage.__state.seed('ptah.sessionMetadata', [
        {
          sessionId: 'older',
          name: 'a',
          workspaceId: WORKSPACE,
          createdAt: 1,
          lastActiveAt: 1,
          totalCost: 0,
          totalTokens: { input: 0, output: 0 },
        },
        {
          sessionId: 'newer',
          name: 'b',
          workspaceId: WORKSPACE,
          createdAt: 10,
          lastActiveAt: 10,
          totalCost: 0,
          totalTokens: { input: 0, output: 0 },
        },
      ]);
      const out = await store.getForWorkspace(WORKSPACE);
      expect(out.map((m) => m.sessionId)).toEqual(['newer', 'older']);
    });
  });

  // -------------------------------------------------------------------------
  // save — merge of unrelated fields
  // -------------------------------------------------------------------------

  describe('save (merge semantics)', () => {
    it('preserves existing isChildSession when an update omits it', async () => {
      await store.createChild('child-1', WORKSPACE, 'child');
      // Simulate a later save that "forgets" the child flag.
      const current = (await store.get('child-1')) as NonNullable<
        Awaited<ReturnType<typeof store.get>>
      >;
      await store.save({
        ...current,
        isChildSession: undefined, // explicitly dropped
      });
      const after = await store.get('child-1');
      expect(after?.isChildSession).toBe(true);
    });

    it('preserves existing cliSessions when an update omits them', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession('sess-1', cliRef({ cliSessionId: 'keep-me' }));

      const current = (await store.get('sess-1')) as NonNullable<
        Awaited<ReturnType<typeof store.get>>
      >;
      await store.save({
        ...current,
        cliSessions: undefined,
        name: 'renamed inline',
      });
      const after = await store.get('sess-1');
      expect(after?.name).toBe('renamed inline');
      expect(after?.cliSessions?.map((c) => c.cliSessionId)).toEqual([
        'keep-me',
      ]);
    });

    it('preserves resume state when a later save omits it', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      const interrupted: SubagentRecord = {
        toolCallId: 'tool-1',
        agentType: 'backend',
        status: 'interrupted',
        startedAt: Date.now(),
        interruptedAt: Date.now(),
        parentSessionId: 'sess-1',
        agentId: 'agent-1',
      };
      await store.saveResumeState('sess-1', {
        workingDirectory: `${WORKSPACE}/.claude/worktrees/fix`,
        resumableSdkSubagents: [interrupted],
      });

      const current = (await store.get('sess-1')) as NonNullable<
        Awaited<ReturnType<typeof store.get>>
      >;
      await store.save({
        ...current,
        workingDirectory: undefined,
        resumableSdkSubagents: undefined,
        name: 'renamed',
      });

      const after = await store.get('sess-1');
      expect(after?.workingDirectory).toBe(
        `${WORKSPACE}/.claude/worktrees/fix`,
      );
      expect(after?.resumableSdkSubagents).toEqual([interrupted]);
    });
  });

  describe('saveResumeState', () => {
    it('stores only interrupted foreground SDK records for the canonical session', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      const base: SubagentRecord = {
        toolCallId: 'kept',
        agentType: 'backend',
        status: 'interrupted',
        startedAt: Date.now(),
        interruptedAt: Date.now(),
        parentSessionId: 'sess-1',
        agentId: 'agent-kept',
      };

      await store.saveResumeState('sess-1', {
        resumableSdkSubagents: [
          base,
          { ...base, toolCallId: 'running', status: 'running' },
          { ...base, toolCallId: 'background', isBackground: true },
          { ...base, toolCallId: 'cli', isCliAgent: true },
          { ...base, toolCallId: 'other', parentSessionId: 'sess-2' },
        ],
      });

      const after = await store.get('sess-1');
      expect(after?.resumableSdkSubagents).toEqual([base]);
    });

    it('never writes a retired record back into the snapshot', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      const record: SubagentRecord = {
        toolCallId: 'retired',
        agentType: 'backend',
        status: 'interrupted',
        startedAt: Date.now(),
        parentSessionId: 'sess-1',
        agentId: 'agent-r',
      };
      await store.saveResumeState('sess-1', {
        resumableSdkSubagents: [record],
      });
      await store.retireResumableSubagents('sess-1', ['retired']);

      // A stale registry snapshot must not resurrect it.
      await store.saveResumeState('sess-1', {
        resumableSdkSubagents: [record],
      });

      const after = await store.get('sess-1');
      expect(after?.resumableSdkSubagents).toEqual([]);
      expect(after?.retiredSubagentToolCallIds).toEqual(['retired']);
    });
  });

  describe('dismissResumableSubagents / retireResumableSubagents', () => {
    const record = (toolCallId: string): SubagentRecord => ({
      toolCallId,
      agentType: 'backend',
      status: 'interrupted',
      startedAt: 1,
      parentSessionId: 'sess-1',
      agentId: `agent-${toolCallId}`,
    });

    it('upserts dismissed records without dropping the rest of the snapshot', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.saveResumeState('sess-1', {
        resumableSdkSubagents: [record('a'), record('b')],
      });

      await store.dismissResumableSubagents('sess-1', [
        record('b'),
        record('history-only'),
        { ...record('foreign'), parentSessionId: 'sess-2' },
      ]);

      const after = await store.get('sess-1');
      expect(after?.resumableSdkSubagents).toEqual([
        record('a'),
        { ...record('b'), dismissed: true },
        { ...record('history-only'), dismissed: true },
      ]);
    });

    it('retires ids durably and keeps them when a later save omits them', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.saveResumeState('sess-1', {
        resumableSdkSubagents: [record('a'), record('b')],
      });

      await store.retireResumableSubagents('sess-1', ['a']);
      await store.retireResumableSubagents('sess-1', ['a', 'c']);
      const current = (await store.get('sess-1')) as NonNullable<
        Awaited<ReturnType<typeof store.get>>
      >;
      await store.save({
        ...current,
        retiredSubagentToolCallIds: undefined,
        name: 'renamed',
      });

      const after = await store.get('sess-1');
      expect(after?.resumableSdkSubagents).toEqual([record('b')]);
      expect(after?.retiredSubagentToolCallIds).toEqual(['a', 'c']);
    });

    it('does not write for a missing session', async () => {
      await expect(
        store.retireResumableSubagents('missing', ['a']),
      ).resolves.toBeUndefined();
      await expect(
        store.dismissResumableSubagents('missing', [record('a')]),
      ).resolves.toBeUndefined();
      expect(await store.get('missing')).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // addCliSession — upsert by cliSessionId
  // -------------------------------------------------------------------------

  describe('addCliSession', () => {
    it('throws SdkError when the parent session does not exist', async () => {
      await expect(store.addCliSession('missing', cliRef())).rejects.toThrow(
        SdkError,
      );
    });

    it('appends a new CLI session reference', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession('sess-1', cliRef({ cliSessionId: 'cli-a' }));
      await store.addCliSession('sess-1', cliRef({ cliSessionId: 'cli-b' }));

      const md = await store.get('sess-1');
      expect(md?.cliSessions?.map((c) => c.cliSessionId)).toEqual([
        'cli-a',
        'cli-b',
      ]);
    });

    it('replaces (not duplicates) an existing reference by cliSessionId', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession(
        'sess-1',
        cliRef({ cliSessionId: 'cli-a', status: 'running' }),
      );
      await store.addCliSession(
        'sess-1',
        cliRef({ cliSessionId: 'cli-a', status: 'completed' }),
      );

      const md = await store.get('sess-1');
      expect(md?.cliSessions).toHaveLength(1);
      expect(md?.cliSessions?.[0].status).toBe('completed');
    });

    it('replaces abandoned CLI IDs in place and removes other abandoned entries', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession('sess-1', cliRef({ cliSessionId: 'unrelated' }));
      await store.addCliSession('sess-1', cliRef({ cliSessionId: 'old' }));
      await store.addCliSession('sess-1', cliRef({ cliSessionId: 'other-old' }));
      await store.addCliSession('sess-1', cliRef({
        cliSessionId: 'new', replacesCliSessionIds: ['old', 'other-old'],
      }));

      const refs = (await store.get('sess-1'))?.cliSessions;
      expect(refs?.map((ref) => ref.cliSessionId)).toEqual(['unrelated', 'new']);
      expect(refs?.[1].replacesCliSessionIds).toEqual(['old', 'other-old']);
    });

    it('ignores a delayed abandoned-ID write after replacement', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession('sess-1', cliRef({
        cliSessionId: 'new', replacesCliSessionIds: ['old'],
      }));
      await store.addCliSession('sess-1', cliRef({ cliSessionId: 'old' }));

      expect((await store.get('sess-1'))?.cliSessions?.map((ref) => ref.cliSessionId))
        .toEqual(['new']);
    });

    it('serializes concurrent calls so no reference is lost', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await Promise.all([
        store.addCliSession('sess-1', cliRef({ cliSessionId: 'a' })),
        store.addCliSession('sess-1', cliRef({ cliSessionId: 'b' })),
        store.addCliSession('sess-1', cliRef({ cliSessionId: 'c' })),
      ]);

      const md = await store.get('sess-1');
      const ids = md?.cliSessions?.map((c) => c.cliSessionId).sort();
      expect(ids).toEqual(['a', 'b', 'c']);
    });
  });

  // -------------------------------------------------------------------------
  // Write coalescing + bulk-output split (TASK_2026_323 blocker B5)
  //
  // Every write rewrote the whole all-sessions blob, and every CLI session
  // reference inside it carried up to 50 000 stream events. N agents spawning
  // and exiting therefore cost O(N² × events) bytes of main-thread JSON.
  // -------------------------------------------------------------------------

  describe('write coalescing', () => {
    function metadataWrites(): number {
      return storage.update.mock.calls.filter(([key]) => key === METADATA_KEY)
        .length;
    }

    it('serializes the blob ONCE for a burst of ten agent lifecycle writes', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      const before = metadataWrites();

      await Promise.all(
        Array.from({ length: 10 }, (_unused, i) =>
          store.addCliSession(
            'sess-1',
            cliRef({
              cliSessionId: `cli-${i}`,
              agentId: `agent-${i}` as AgentId,
            }),
          ),
        ),
      );

      expect(metadataWrites() - before).toBe(1);

      const md = await store.get('sess-1');
      expect(md?.cliSessions).toHaveLength(10);
    });

    it('has reached storage by the time an awaited write resolves', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      const persisted = storage.__state.entries.get(METADATA_KEY) as
        Array<{ sessionId: string }> | undefined;
      expect(persisted?.map((m) => m.sessionId)).toEqual(['sess-1']);
    });

    it('serves a staged mutation to readers before its flush completes', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      const first = store.addCliSession(
        'sess-1',
        cliRef({ cliSessionId: 'a' }),
      );
      const second = store.addCliSession(
        'sess-1',
        cliRef({ cliSessionId: 'b' }),
      );
      await Promise.all([first, second]);

      // Both survive: the second read-modify-write saw the first even though
      // the first never reached storage on its own.
      const md = await store.get('sess-1');
      expect(md?.cliSessions?.map((c) => c.cliSessionId)).toEqual(['a', 'b']);
    });
  });

  // -------------------------------------------------------------------------
  // TASK_2026_324 finding 3 — the host shutdown flush.
  //
  // `flush()` had no external caller. A failed flush keeps its snapshot staged
  // — visible to readers, durable nowhere — and waits for a later write that,
  // at shutdown, never comes. `flushSessionMetadataStores()` is what the three
  // host teardown paths call; it reaches every live store without needing a
  // container, because the CLI installs its signal handlers before one exists.
  // -------------------------------------------------------------------------

  describe('flushSessionMetadataStores (host shutdown path)', () => {
    /** Fail the next all-sessions write only; everything else behaves. */
    function failNextMetadataWrite(): void {
      let armed = true;
      storage.update.mockImplementation(async (key: string, value: unknown) => {
        if (armed && key === METADATA_KEY) {
          armed = false;
          throw new Error('storage busy');
        }
        if (value === undefined) storage.__state.entries.delete(key);
        else storage.__state.entries.set(key, value);
      });
    }

    function persistedNames(): string[] {
      const blob = storage.__state.entries.get(METADATA_KEY) as
        Array<{ name: string }> | undefined;
      return (blob ?? []).map((m) => m.name);
    }

    it('writes a staged snapshot that no later write would have carried', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      failNextMetadataWrite();

      await expect(store.rename('sess-1', 'Renamed')).rejects.toThrow(
        'storage busy',
      );
      // Staged, not stored: the reader sees it, the disk does not.
      expect(persistedNames()).toEqual(['parent']);
      expect((await store.get('sess-1'))?.name).toBe('Renamed');

      await flushSessionMetadataStores();

      expect(persistedNames()).toEqual(['Renamed']);
    });

    it('never throws out of a teardown, even when storage is already gone', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      failNextMetadataWrite();
      await expect(store.rename('sess-1', 'Renamed')).rejects.toThrow(
        'storage busy',
      );

      storage.update.mockRejectedValue(new Error('storage closed'));

      await expect(flushSessionMetadataStores()).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Shutdown flush failed'),
        expect.anything(),
      );
    });
  });

  describe('bulk agent output', () => {
    const FAT_AGENT = 'agent-fat' as AgentId;
    const ENVELOPE_BYTES = Buffer.byteLength(
      JSON.stringify({
        success: true,
        data: { items: [], nextCursor: '0'.repeat(32), done: false },
        correlationId: '0'.repeat(64),
      }),
      'utf8',
    );

    function rpcBytes(page: unknown): number {
      return Buffer.byteLength(
        JSON.stringify({
          success: true,
          data: page,
          correlationId: '0'.repeat(64),
        }),
        'utf8',
      );
    }

    function createAsyncFake() {
      const getAsync = jest.fn(
        async (
          key: string,
          defaultValue?: unknown,
          options?: StateStorageGetOptions,
        ) => {
          const value = storage.get(key, defaultValue);
          return options?.projection && value !== undefined
            ? omitJsonPaths(value, options.projection.omit)
            : value;
        },
      );
      const readJsonSequence = jest.fn(async function* (
        key: string,
        options?: StateStorageSequenceReadOptions,
      ) {
        const items = storage.get<unknown[]>(key) ?? [];
        const maxJsonBytes = options?.maxJsonBytes ?? Number.POSITIVE_INFINITY;
        let used = options?.jsonEnvelopeBytes ?? 2;
        let index = options?.cursor ? Number(options.cursor) : 0;
        const page: unknown[] = [];
        while (index < items.length) {
          const cost = jsonUtf8Bytes(items[index]) + (page.length > 0 ? 1 : 0);
          if (used + cost > maxJsonBytes) break;
          page.push(items[index]);
          used += cost;
          index++;
        }
        if (page.length === 0 && index < items.length) {
          throw new Error('fake item exceeds budget');
        }
        const done = index >= items.length;
        yield {
          items: page,
          nextCursor: done ? null : String(index),
          done,
          approximateBytes: used,
        };
      });
      const replaceJsonSequence = jest.fn(
        async (
          key: string,
          chunks: AsyncIterable<{ items: readonly unknown[] }>,
        ) => {
          const items: unknown[] = [];
          for await (const chunk of chunks) items.push(...chunk.items);
          await storage.update(key, items);
        },
      );
      const asyncStorage = {
        ...storage,
        getAsync,
        readJsonSequence,
        replaceJsonSequence,
      } as unknown as IAsyncStateStorage;
      return {
        asyncStore: new SessionMetadataStore(asyncStorage, asLogger(logger)),
        getAsync,
        readJsonSequence,
        replaceJsonSequence,
      };
    }

    function storeOverSequence(
      readJsonSequence: (...args: never[]) => unknown,
    ): SessionMetadataStore {
      const asyncStorage = {
        ...storage,
        getAsync: jest.fn(async (key: string, defaultValue?: unknown) =>
          storage.get(key, defaultValue),
        ),
        readJsonSequence,
        replaceJsonSequence: jest.fn(async () => undefined),
      } as unknown as IAsyncStateStorage;
      return new SessionMetadataStore(asyncStorage, asLogger(logger));
    }

    function fatDetail(refs: readonly CliSessionReference[]) {
      return {
        sessionId: 'sess-1',
        name: 'parent',
        workspaceId: WORKSPACE,
        createdAt: 1,
        lastActiveAt: 1,
        totalCost: 0,
        totalTokens: { input: 0, output: 0 },
        cliSessions: refs,
      };
    }

    function fatRef(agentId: string, cliSessionId: string) {
      return cliRef({
        cliSessionId,
        agentId: agentId as AgentId,
        stdout: 'raw tail',
        segments: segments(500),
        streamEvents: streamEvents(400),
      });
    }

    async function seedFatReference(): Promise<void> {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession(
        'sess-1',
        cliRef({
          cliSessionId: 'cli-fat',
          agentId: FAT_AGENT,
          stdout: 'raw tail',
          segments: segments(500),
          streamEvents: streamEvents(5000),
        }),
      );
    }

    function strippedLogCalls(): unknown[][] {
      return logger.info.mock.calls.filter(
        ([message]) =>
          typeof message === 'string' &&
          message.includes('Stripped bulk output'),
      );
    }

    it('strips stdout, segments and streamEvents from the stored reference on write', async () => {
      await seedFatReference();

      const blob = JSON.stringify(storage.__state.entries.get(METADATA_KEY));
      expect(blob).not.toContain('streamEvents');
      expect(blob).not.toContain('"segments"');
      expect(blob).not.toContain('raw tail');
      expect(strippedLogCalls()).toEqual([
        [expect.any(String), { sessionId: 'sess-1', strippedBulkRefCount: 1 }],
      ]);
    });

    it('counts stripped bulk once per reference handed to a save', async () => {
      await store.save(
        fatDetail([
          fatRef('agent-a', 'cli-a'),
          fatRef('agent-b', 'cli-b'),
          cliRef({ cliSessionId: 'cli-lean', agentId: 'agent-c' as AgentId }),
        ]),
      );

      expect(strippedLogCalls()).toEqual([
        [expect.any(String), { sessionId: 'sess-1', strippedBulkRefCount: 2 }],
      ]);
      const blob = JSON.stringify(storage.__state.entries.get(METADATA_KEY));
      expect(blob).not.toContain('streamEvents');
      expect(blob).not.toContain('raw tail');
      expect(
        [...storage.__state.entries.keys()].filter((key) =>
          key.startsWith('ptah.agentOutput:'),
        ),
      ).toEqual([]);
    });

    it('leaves no stored bulk after an unrelated write to an unmigrated fat record', async () => {
      storage.__state.seed(METADATA_KEY, [
        fatDetail([fatRef('agent-a', 'cli-a'), fatRef('agent-b', 'cli-b')]),
      ]);

      await store.touch('sess-1');

      const blob = JSON.stringify(storage.__state.entries.get(METADATA_KEY));
      expect(blob).not.toContain('streamEvents');
      expect(blob).not.toContain('raw tail');
      expect((await store.get('sess-1'))?.cliSessions).toHaveLength(2);
    });

    it('strips bulk from a reference with no agentId as well', async () => {
      storage.__state.seed(METADATA_KEY, [
        fatDetail([fatRef('', 'cli-no-id')]),
      ]);

      await store.rename('sess-1', 'Renamed');

      const blob = JSON.stringify(storage.__state.entries.get(METADATA_KEY));
      expect(blob).not.toContain('streamEvents');
      expect(blob).not.toContain('raw tail');
      expect((await store.get('sess-1'))?.name).toBe('Renamed');
    });

    it('does not log a strip when every reference is already lean', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession('sess-1', cliRef());
      await store.rename('sess-1', 'Renamed');

      expect(strippedLogCalls()).toEqual([]);
    });

    it('counts only non-empty bulk and skips references carrying empty fields', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession(
        'sess-1',
        cliRef({ cliSessionId: 'cli-empty', stdout: '', segments: [] }),
      );
      expect(strippedLogCalls()).toEqual([]);

      await store.save(
        fatDetail([
          cliRef({ cliSessionId: 'cli-empty', stdout: '', streamEvents: [] }),
          cliRef({
            cliSessionId: 'cli-full',
            agentId: 'agent-full' as AgentId,
            segments: segments(1),
          }),
        ]),
      );
      expect(strippedLogCalls()).toEqual([
        [expect.any(String), { sessionId: 'sess-1', strippedBulkRefCount: 1 }],
      ]);
    });

    it('returns projected details from sync and async storage alike', async () => {
      const refs = [fatRef('agent-a', 'cli-a'), fatRef('agent-b', 'cli-b')];
      storage.__state.seed(METADATA_KEY, [fatDetail(refs)]);
      const syncDetail = await store.get('sess-1');

      storage.__state.entries.delete(METADATA_KEY);
      storage.__state.seed('ptah.session:sess-1', fatDetail(refs));
      const { asyncStore, getAsync } = createAsyncFake();
      const asyncDetail = await asyncStore.get('sess-1');

      expect(getAsync).toHaveBeenCalledWith('ptah.session:sess-1', undefined, {
        projection: {
          omit: [
            ['cliSessions', '*', 'stdout'],
            ['cliSessions', '*', 'segments'],
            ['cliSessions', '*', 'streamEvents'],
          ],
        },
      });
      expect(asyncDetail).toEqual(syncDetail);
      expect(syncDetail?.cliSessions).toHaveLength(2);
      for (const ref of syncDetail?.cliSessions ?? []) {
        expect(ref).not.toHaveProperty('stdout');
        expect(ref).not.toHaveProperty('segments');
        expect(ref).not.toHaveProperty('streamEvents');
      }
    });

    it('never reads a session detail without the projection', () => {
      const source = readFileSync(
        join(__dirname, 'session-metadata-store.ts'),
        'utf8',
      );
      const detailReads = [...source.matchAll(/sessionDetailKey\(/g)]
        .map((match) => match.index ?? 0)
        .filter(
          (index) =>
            !source.slice(index - 9, index).startsWith('function') &&
            !/update\(\s*$/.test(source.slice(index - 40, index)),
        );
      expect(detailReads.length).toBeGreaterThan(0);
      for (const index of detailReads) {
        expect(source.slice(index - 60, index)).toMatch(
          /getAsync<[^>]+>\(\s*$/,
        );
        expect(source.slice(index, index + 120)).toContain(
          'DETAIL_READ_OPTIONS',
        );
      }
      const getBody = source.slice(
        source.indexOf('async get(sessionId: string)'),
        source.indexOf('async saveResumeState('),
      );
      expect(getBody).toContain(
        'omitJsonPaths(summary, DETAIL_PROJECTION.omit)',
      );
    });

    it('stores bulk output under a per-agent key, not the blob', async () => {
      await store.saveAgentOutput(FAT_AGENT, {
        segments: segments(500),
        streamEvents: streamEvents(5000),
      });

      const stored = storage.__state.entries.get(
        `ptah.agentOutput:${FAT_AGENT}`,
      ) as PersistedAgentOutput;
      expect(stored.agentId).toBe(FAT_AGENT);
      expect(stored.segments).toHaveLength(500);
      expect(stored.streamEvents).toHaveLength(5000);
      expect(storage.__state.entries.has(METADATA_KEY)).toBe(false);
    });

    it('writes stdout as the single text segment only when there is no other output', async () => {
      await store.saveAgentOutput(FAT_AGENT, { stdout: 'only raw text' });

      const stored = storage.__state.entries.get(
        `ptah.agentOutput:${FAT_AGENT}`,
      ) as PersistedAgentOutput;
      expect(stored.segments).toEqual([
        { type: 'text', content: 'only raw text' },
      ]);
      expect(stored.streamEvents).toBeUndefined();
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Stored agent output'),
        {
          segments: 1,
          streamEvents: 0,
          stdoutDropped: false,
          stdoutFallback: true,
        },
      );
    });

    it('drops stdout when segments or stream events exist, and logs the drop', async () => {
      await store.saveAgentOutput(FAT_AGENT, {
        stdout: 'duplicate tail',
        streamEvents: streamEvents(3),
      });

      const stored = storage.__state.entries.get(
        `ptah.agentOutput:${FAT_AGENT}`,
      ) as PersistedAgentOutput;
      expect(stored.segments).toBeUndefined();
      expect(stored.streamEvents).toHaveLength(3);
      expect(JSON.stringify(stored)).not.toContain('duplicate tail');
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Stored agent output'),
        {
          segments: 0,
          streamEvents: 3,
          stdoutDropped: true,
          stdoutFallback: false,
        },
      );
    });

    it('logs a stdout-free save at debug only', async () => {
      await store.saveAgentOutput(FAT_AGENT, { segments: segments(2) });

      expect(logger.info).not.toHaveBeenCalledWith(
        expect.stringContaining('Stored agent output'),
        expect.anything(),
      );
      expect(logger.debug).toHaveBeenCalledWith(
        expect.stringContaining('Stored agent output'),
        {
          segments: 2,
          streamEvents: 0,
          stdoutDropped: false,
          stdoutFallback: false,
        },
      );
    });

    it('writes the stdout fallback as one tagged item on async storage', async () => {
      const { asyncStore, replaceJsonSequence } = createAsyncFake();

      await asyncStore.saveAgentOutput(FAT_AGENT, {
        stdout: 'raw only',
        segments: [],
        streamEvents: [],
      });

      expect(replaceJsonSequence).toHaveBeenCalledTimes(1);
      expect(
        storage.__state.entries.get(`ptah.agentOutput:${FAT_AGENT}`),
      ).toEqual([
        { tag: 'segment', value: { type: 'text', content: 'raw only' } },
      ]);
    });

    it('stores and pages optional blob header metadata while still loading legacy blobs without it', async () => {
      const summary = {
        totalCalls: 3,
        ptahCalls: 2,
        nativeCalls: 1,
        otherMcpCalls: 0,
        discoveryCalls: 0,
        ptahErrors: 0,
        nativeErrors: 0,
        unknownOutcomes: 0,
        callsBeforeFirstPtahSuccess: 1,
        substitutableNative: {
          textSearch: 0,
          fileRead: 1,
          pathListing: 0,
          gitRead: 0,
        },
        byTool: {
          Read: { calls: 1, errors: 0 },
          ptah_grep: { calls: 2, errors: 0 },
        },
        byToolOverflow: 0,
      };
      await store.saveAgentOutput(FAT_AGENT, {
        segments: segments(2),
        cli: 'codex',
        model: 'gpt-5-codex',
        startedAt: '2026-11-27T00:00:00.000Z',
        segmentsTruncated: true,
        toolCallSummary: summary,
      });

      const stored = storage.__state.entries.get(
        `ptah.agentOutput:${FAT_AGENT}`,
      ) as PersistedAgentOutput;
      expect(stored.cli).toBe('codex');
      expect(stored.model).toBe('gpt-5-codex');
      expect(stored.startedAt).toBe('2026-11-27T00:00:00.000Z');
      expect(stored.segmentsTruncated).toBe(true);
      expect(stored.toolCallSummary).toEqual(summary);

      const paged = await store.getAgentOutputPage(FAT_AGENT, undefined, 4096);
      expect(paged.done).toBe(true);
      expect(paged.items).toHaveLength(2);

      // Legacy blob shape without optional header fields still pages cleanly.
      await storage.update(`ptah.agentOutput:${FAT_AGENT}`, {
        agentId: FAT_AGENT,
        savedAt: 1700000000000,
        segments: segments(1),
      });
      const legacyPage = await store.getAgentOutputPage(
        FAT_AGENT,
        undefined,
        4096,
      );
      expect(legacyPage.done).toBe(true);
      expect(legacyPage.items).toHaveLength(1);
    });

    it('persists and reads header metadata across sync, async-sequence, and session-blob branches for structured and summary-only outputs', async () => {
      const summary = {
        totalCalls: 4,
        ptahCalls: 3,
        nativeCalls: 1,
        otherMcpCalls: 0,
        discoveryCalls: 1,
        ptahErrors: 0,
        nativeErrors: 0,
        unknownOutcomes: 0,
        callsBeforeFirstPtahSuccess: 1,
        substitutableNative: {
          textSearch: 0,
          fileRead: 0,
          pathListing: 0,
          gitRead: 0,
        },
        byTool: {
          ToolSearch: { calls: 1, errors: 0 },
          ptah_grep: { calls: 3, errors: 0 },
        },
        byToolOverflow: 0,
      };
      const meta = {
        cli: 'codex' as const,
        model: 'gpt-5-codex',
        startedAt: '2026-11-27T01:00:00.000Z',
        segmentsTruncated: true,
        toolCallSummary: summary,
      };

      // 1. Sync IStateStorage branch: structured output and summary-only save
      await store.saveAgentOutput(FAT_AGENT, { segments: segments(1), ...meta });
      expect(await store.getAgentOutputHeader(FAT_AGENT)).toMatchObject({
        agentId: FAT_AGENT,
        ...meta,
      });
      await store.saveAgentOutput('agent-sync-summary', { ...meta });
      expect(
        await store.getAgentOutputHeader('agent-sync-summary'),
      ).toMatchObject({ agentId: 'agent-sync-summary', ...meta });
      expect(
        await store.getAgentOutputPage('agent-sync-summary', undefined, 4096),
      ).toEqual({ items: [], nextCursor: null, done: true });

      // 2. Async sequence IAsyncStateStorage branch: structured output, summary-only, and delete
      const { asyncStore } = createAsyncFake();
      await asyncStore.saveAgentOutput('agent-async-full', {
        segments: segments(2),
        ...meta,
      });
      expect(
        await asyncStore.getAgentOutputHeader('agent-async-full'),
      ).toMatchObject({ agentId: 'agent-async-full', ...meta });
      expect(
        (await asyncStore.getAgentOutputPage('agent-async-full', undefined, 4096))
          .items,
      ).toHaveLength(2);

      await asyncStore.saveAgentOutput('agent-async-summary', { ...meta });
      expect(
        await asyncStore.getAgentOutputHeader('agent-async-summary'),
      ).toMatchObject({ agentId: 'agent-async-summary', ...meta });
      expect(
        await asyncStore.getAgentOutputPage(
          'agent-async-summary',
          undefined,
          4096,
        ),
      ).toEqual({ items: [], nextCursor: null, done: true });
      await asyncStore.deleteAgentOutput('agent-async-summary');
      expect(
        await asyncStore.getAgentOutputHeader('agent-async-summary'),
      ).toBeUndefined();

      // 3. Session blob store branch: structured output and summary-only save
      const records = createMockSessionRecordRepository();
      const blobs = createMockSessionBlobStore();
      const blobStore = new SessionMetadataStore(
        createMockStateStorage(),
        asLogger(logger),
        records,
        blobs,
      );
      await blobStore.saveAgentOutput(
        'agent-blob-full',
        { segments: segments(1), ...meta },
        'sess-blob',
      );
      expect(
        await blobStore.getAgentOutputHeader('agent-blob-full', 'sess-blob'),
      ).toMatchObject({ agentId: 'agent-blob-full', ...meta });
      await blobStore.saveAgentOutput(
        'agent-blob-summary',
        { ...meta },
        'sess-blob',
      );
      expect(
        await blobStore.getAgentOutputHeader('agent-blob-summary', 'sess-blob'),
      ).toMatchObject({ agentId: 'agent-blob-summary', ...meta });
      expect(
        await blobStore.getAgentOutputPage(
          'agent-blob-summary',
          undefined,
          4096,
          'sess-blob',
        ),
      ).toEqual({ items: [], nextCursor: null, done: true });
    });

    it('writes nothing when there is no output to store', async () => {
      await store.saveAgentOutput(FAT_AGENT, {
        stdout: '',
        segments: [],
        streamEvents: [],
      });
      expect(storage.update).not.toHaveBeenCalledWith(
        `ptah.agentOutput:${FAT_AGENT}`,
        expect.anything(),
      );
      expect(storage.__state.entries.has(`ptah.agentOutput:${FAT_AGENT}`)).toBe(
        false,
      );
    });

    it('pages synchronous output in segment-then-event order without duplication', async () => {
      await store.saveAgentOutput(FAT_AGENT, {
        segments: segments(40),
        streamEvents: streamEvents(40),
      });
      const { savedAt } = storage.__state.entries.get(
        `ptah.agentOutput:${FAT_AGENT}`,
      ) as PersistedAgentOutput;

      const received: string[] = [];
      let cursor: string | undefined;
      let pageCount = 0;
      do {
        const page = await store.getAgentOutputPage(FAT_AGENT, cursor, 1024);
        expect(rpcBytes(page)).toBeLessThanOrEqual(1024);
        received.push(
          ...page.items.map((item) =>
            item.tag === 'segment' ? item.value.content : item.value.id,
          ),
        );
        if (page.nextCursor !== null) {
          expect(page.nextCursor).toMatch(new RegExp(`^s${savedAt}\\.\\d+$`));
        }
        cursor = page.nextCursor ?? undefined;
        pageCount++;
      } while (cursor);

      expect(pageCount).toBeGreaterThan(1);
      expect(received).toEqual([
        ...segments(40).map((item) => item.content),
        ...streamEvents(40).map((item) => item.id),
      ]);
      expect(new Set(received).size).toBe(received.length);
    });

    it('bounds the complete UTF-8 RPC envelope and honors continuation cursors', async () => {
      const multibyteSegments = Array.from({ length: 40 }, (_, index) => ({
        type: 'text' as const,
        content: `${index}:${'界'.repeat(3_000)}`,
      }));
      await store.saveAgentOutput(FAT_AGENT, {
        segments: multibyteSegments,
        streamEvents: [],
      });

      const first = await store.getAgentOutputPage(
        FAT_AGENT,
        undefined,
        256 * 1024,
      );
      expect(first.done).toBe(false);
      expect(first.nextCursor).not.toBeNull();
      expect(rpcBytes(first)).toBeLessThanOrEqual(256 * 1024);

      const second = await store.getAgentOutputPage(
        FAT_AGENT,
        first.nextCursor ?? undefined,
        256 * 1024,
      );
      expect(second.items[0]).toEqual({
        tag: 'segment',
        value: multibyteSegments[first.items.length],
      });
    });

    it('rejects a malformed synchronous cursor', async () => {
      await store.saveAgentOutput(FAT_AGENT, { segments: segments(2) });

      await expect(
        store.getAgentOutputPage(FAT_AGENT, 'not-a-cursor', 1024),
      ).rejects.toThrow('Invalid agent output cursor');
      await expect(
        store.getAgentOutputPage(FAT_AGENT, '5', 1024),
      ).rejects.toThrow('Invalid agent output cursor');
    });

    it('reports a synchronous cursor from an older save as stale', async () => {
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
      try {
        await store.saveAgentOutput(FAT_AGENT, { segments: segments(80) });
        const first = await store.getAgentOutputPage(
          FAT_AGENT,
          undefined,
          1024,
        );
        expect(first.nextCursor).toMatch(/^s1000\.\d+$/);

        now.mockReturnValue(2_000);
        await store.saveAgentOutput(FAT_AGENT, { segments: segments(80) });

        await expect(
          store.getAgentOutputPage(
            FAT_AGENT,
            first.nextCursor ?? undefined,
            1024,
          ),
        ).rejects.toBeInstanceOf(AgentOutputCursorStaleError);
        await store.deleteAgentOutput(FAT_AGENT);
        await expect(
          store.getAgentOutputPage(FAT_AGENT, 's2000.1', 1024),
        ).rejects.toBeInstanceOf(AgentOutputCursorStaleError);
      } finally {
        now.mockRestore();
      }
    });

    it('shrinks a synchronous item that exceeds the page budget instead of failing the page', async () => {
      const heavy = `${String.fromCharCode(1)}界${String.fromCodePoint(0x1f600)}`;
      await store.saveAgentOutput(FAT_AGENT, {
        segments: [
          { type: 'text', content: heavy.repeat(1_000) },
          { type: 'text', content: 'next' },
        ],
      });

      const first = await store.getAgentOutputPage(FAT_AGENT, undefined, 1024);
      expect(first.items).toHaveLength(1);
      expect(rpcBytes(first)).toBeLessThanOrEqual(1024);
      const content =
        first.items[0].tag === 'segment' ? first.items[0].value.content : '';
      expect(content).toMatch(/\[truncated \d+ bytes\]$/);
      expect(content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      const truncationLogs = logger.info.mock.calls.filter(
        ([message]) =>
          typeof message === 'string' &&
          message.includes('Truncated oversized agent output items'),
      );
      expect(truncationLogs).toEqual([
        [
          expect.stringContaining(FAT_AGENT),
          {
            truncatedItems: [
              {
                pageIndex: 0,
                originalJsonBytes: Buffer.byteLength(
                  JSON.stringify({
                    tag: 'segment',
                    value: { type: 'text', content: heavy.repeat(1_000) },
                  }),
                  'utf8',
                ),
              },
            ],
          },
        ],
      ]);
      expect(JSON.stringify(truncationLogs)).not.toContain(heavy);

      const second = await store.getAgentOutputPage(
        FAT_AGENT,
        first.nextCursor ?? undefined,
        1024,
      );
      expect(second).toEqual({
        items: [{ tag: 'segment', value: { type: 'text', content: 'next' } }],
        nextCursor: null,
        done: true,
      });
    });

    it('fails a synchronous item that cannot be shrunk with StateStorageValueTooLargeError', async () => {
      await store.saveAgentOutput(FAT_AGENT, {
        segments: [
          {
            type: 'tool-call',
            content: '',
            toolInput: { values: Array.from({ length: 400 }, (_, i) => i) },
          },
        ],
      });

      await expect(
        store.getAgentOutputPage(FAT_AGENT, undefined, 1024),
      ).rejects.toBeInstanceOf(StateStorageValueTooLargeError);
    });

    it('reads one async page with exactly one dual-budget readJsonSequence call', async () => {
      const page = {
        items: [
          {
            tag: 'segment' as const,
            value: { type: 'text' as const, content: '界'.repeat(40_000) },
          },
        ],
        nextCursor: 'g3.1',
        done: false,
        approximateBytes: 1,
      };
      const readJsonSequence = jest.fn(async function* (): AsyncIterable<
        typeof page
      > {
        yield page;
      });
      const asyncStore = storeOverSequence(readJsonSequence);

      const result = await asyncStore.getAgentOutputPage(
        FAT_AGENT,
        'g3.0',
        512 * 1024,
      );

      expect(readJsonSequence).toHaveBeenCalledTimes(1);
      expect(readJsonSequence).toHaveBeenCalledWith(
        `ptah.agentOutput:${FAT_AGENT}`,
        {
          cursor: 'g3.0',
          maxBytes: 256 * 1024,
          maxJsonBytes: 256 * 1024,
          jsonEnvelopeBytes: ENVELOPE_BYTES,
          maxItemBytes: 256 * 1024 - ENVELOPE_BYTES,
        },
      );
      expect(result).toEqual({
        items: page.items,
        nextCursor: 'g3.1',
        done: false,
      });
      expect(rpcBytes(result)).toBeLessThanOrEqual(256 * 1024);
    });

    it('drains async output with one readJsonSequence call per page', async () => {
      const { asyncStore, readJsonSequence } = createAsyncFake();
      await asyncStore.saveAgentOutput(FAT_AGENT, {
        segments: Array.from({ length: 12 }, (_, i) => ({
          type: 'text' as const,
          content: `${i}${'界'.repeat(150)}`,
        })),
      });

      let cursor: string | undefined;
      let pages = 0;
      let items = 0;
      do {
        const page = await asyncStore.getAgentOutputPage(
          FAT_AGENT,
          cursor,
          1024,
        );
        expect(rpcBytes(page)).toBeLessThanOrEqual(1024);
        items += page.items.length;
        cursor = page.nextCursor ?? undefined;
        pages++;
      } while (cursor);

      expect(items).toBe(12);
      expect(pages).toBeGreaterThan(1);
      expect(readJsonSequence).toHaveBeenCalledTimes(pages);
    });

    it('maps a stale storage cursor to AgentOutputCursorStaleError without retrying', async () => {
      const readJsonSequence = jest.fn(async function* () {
        yield* [];
        throw new StateStorageCursorStaleError(`ptah.agentOutput:${FAT_AGENT}`);
      });
      const asyncStore = storeOverSequence(readJsonSequence);

      const error = await asyncStore
        .getAgentOutputPage(FAT_AGENT, 'g1.4', 256 * 1024)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(AgentOutputCursorStaleError);
      expect(error).toBeInstanceOf(SdkError);
      expect((error as AgentOutputCursorStaleError).agentId).toBe(FAT_AGENT);
      expect(readJsonSequence).toHaveBeenCalledTimes(1);
    });

    it('passes value-too-large through unchanged', async () => {
      const tooLarge = new StateStorageValueTooLargeError('k', 9_999_999);
      const readJsonSequence = jest.fn(async function* () {
        yield* [];
        throw tooLarge;
      });

      await expect(
        storeOverSequence(readJsonSequence).getAgentOutputPage(
          FAT_AGENT,
          undefined,
          256 * 1024,
        ),
      ).rejects.toBe(tooLarge);
    });

    it('logs worker-truncated items with page-relative indexes', async () => {
      const readJsonSequence = jest.fn(async function* () {
        yield {
          items: [{ tag: 'segment', value: { type: 'text', content: 'x' } }],
          nextCursor: 'g2.9',
          done: false,
          approximateBytes: 1,
          truncatedItems: [{ index: 0, originalJsonBytes: 1_112_231 }],
        };
      });

      await storeOverSequence(readJsonSequence).getAgentOutputPage(
        FAT_AGENT,
        'g2.8',
        256 * 1024,
      );

      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Truncated oversized agent output items'),
        { truncatedItems: [{ pageIndex: 0, originalJsonBytes: 1_112_231 }] },
      );
    });

    it('closes the page iterator rather than abandoning it', async () => {
      let closed = false;
      const readJsonSequence = jest.fn(async function* () {
        try {
          yield {
            items: [],
            nextCursor: null,
            done: true,
            approximateBytes: 1,
          };
          yield {
            items: [],
            nextCursor: null,
            done: true,
            approximateBytes: 1,
          };
        } finally {
          closed = true;
        }
      });

      await expect(
        storeOverSequence(readJsonSequence).getAgentOutputPage(
          FAT_AGENT,
          undefined,
          256 * 1024,
        ),
      ).resolves.toEqual({ items: [], nextCursor: null, done: true });
      expect(closed).toBe(true);
    });

    it('answers an absent async sequence with an empty final page', async () => {
      const { asyncStore } = createAsyncFake();

      await expect(
        asyncStore.getAgentOutputPage(FAT_AGENT, undefined, 256 * 1024),
      ).resolves.toEqual({ items: [], nextCursor: null, done: true });
    });

    it('rejects a worker page that violates the final RPC budget', async () => {
      const page = {
        items: [
          {
            tag: 'segment' as const,
            value: { type: 'text' as const, content: '界'.repeat(90_000) },
          },
        ],
        nextCursor: '1',
        done: false,
        approximateBytes: 1,
      };
      const readJsonSequence = jest.fn(async function* (): AsyncIterable<
        typeof page
      > {
        yield page;
      });

      await expect(
        storeOverSequence(readJsonSequence).getAgentOutputPage(
          FAT_AGENT,
          undefined,
          256 * 1024,
        ),
      ).rejects.toThrow('Agent output page exceeds RPC budget');
      expect(readJsonSequence).toHaveBeenCalledTimes(1);
    });

    it('keeps restore lean and exposes complete history only through pages', async () => {
      await seedFatReference();
      await store.saveAgentOutput(FAT_AGENT, {
        segments: segments(500),
        streamEvents: streamEvents(5000),
      });

      const refs = await store.getCliSessionsForRestore('sess-1');
      expect(refs).toHaveLength(1);
      expect(refs[0]).not.toHaveProperty('stdout');
      expect(refs[0]).not.toHaveProperty('segments');
      expect(refs[0]).not.toHaveProperty('streamEvents');
      expect(refs[0].cliSessionId).toBe('cli-fat');

      const received: TaggedAgentOutputItem[] = [];
      let cursor: string | undefined;
      do {
        const page = await store.getAgentOutputPage(
          FAT_AGENT,
          cursor,
          32 * 1024,
        );
        received.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);

      expect(received.filter((item) => item.tag === 'segment')).toHaveLength(
        500,
      );
      expect(
        received.filter((item) => item.tag === 'streamEvent'),
      ).toHaveLength(5000);
    });

    it('returns projected references for restore from an unmigrated fat record', async () => {
      storage.__state.seed(METADATA_KEY, [
        fatDetail([fatRef('agent-a', 'cli-a')]),
      ]);

      const refs = await store.getCliSessionsForRestore('sess-1');

      expect(refs).toEqual([
        cliRef({ cliSessionId: 'cli-a', agentId: 'agent-a' as AgentId }),
      ]);
    });

    it('leaves a running reference written by this host run live', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession(
        'sess-1',
        cliRef({ status: 'running', completedAt: undefined }),
      );

      const [read] = await store.getCliSessionsForRestore('sess-1');
      expect(read.status).toBe('running');
      expect(read.stopReason).toBeUndefined();
      expect(read.completedAt).toBeUndefined();
      expect(read).not.toHaveProperty('hostRunId');

      const reloaded = new SessionMetadataStore(storage, asLogger(logger));
      const [again] = await reloaded.getCliSessionsForRestore('sess-1');
      const stored = await reloaded.get('sess-1');
      expect(again.status).toBe('running');
      expect(stored?.cliSessions?.[0]).toMatchObject({
        status: 'running',
        hostRunId: currentHostRunId(),
      });
    });

    describe('across host runs sharing one store', () => {
      const T0 = Date.parse('2026-10-17T12:00:00.000Z');
      let hostRun: jest.SpyInstance<string, []>;

      beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(T0);
        hostRun = jest.spyOn(hostRunIdModule, 'currentHostRunId');
      });

      afterEach(async () => {
        await flushSessionMetadataStores();
        hostRun.mockRestore();
        jest.useRealTimers();
      });

      /** Host A persists a running lane, then host B opens the same store. */
      async function runningLaneOfHostA(
        overrides: Partial<CliSessionReference> = {},
      ): Promise<{
        hostA: SessionMetadataStore;
        hostB: SessionMetadataStore;
      }> {
        hostRun.mockReturnValue('host-run-a');
        const hostA = new SessionMetadataStore(storage, asLogger(logger));
        await hostA.create('sess-1', WORKSPACE, 'parent');
        await hostA.addCliSession(
          'sess-1',
          cliRef({ status: 'running', completedAt: undefined, ...overrides }),
        );
        await hostA.flush();
        hostRun.mockReturnValue('host-run-b');
        const hostB = new SessionMetadataStore(storage, asLogger(logger));
        return { hostA, hostB };
      }

      async function storedRef(
        reader: SessionMetadataStore,
        sessionId = 'sess-1',
      ): Promise<CliSessionReference | undefined> {
        return (await reader.get(sessionId))?.cliSessions?.[0];
      }

      it('keeps a lane of another live host running and unchanged on disk', async () => {
        const { hostB } = await runningLaneOfHostA();
        // Host A keeps beating: its interval fires inside this window.
        await jest.advanceTimersByTimeAsync(120_000);

        const [read] = await hostB.getCliSessionsForRestore('sess-1');

        expect(read.status).toBe('running');
        expect(read.stopReason).toBeUndefined();
        expect(await storedRef(hostB)).toMatchObject({
          status: 'running',
          hostRunId: 'host-run-a',
        });
        expect(
          storage.__state.entries.get(hostRunLeaseKey('host-run-a')),
        ).toBe(T0 + 120_000);
      });

      it('interrupts a lane once after its host stops beating', async () => {
        const { hostA, hostB } = await runningLaneOfHostA();
        // A crash: the heartbeat timer dies with the process, the entry stays.
        await hostA.flushForShutdown();
        await storage.update(hostRunLeaseKey('host-run-a'), T0);
        await jest.advanceTimersByTimeAsync(HOST_RUN_STALE_AFTER_MS + 1_000);
        const firstRestoreAt = Date.now();

        const [first] = await hostB.getCliSessionsForRestore('sess-1');
        expect(first).toMatchObject({
          status: 'stopped',
          stopReason: 'host-restart',
          completedAt: new Date(firstRestoreAt).toISOString(),
          lastActivityAt: new Date(firstRestoreAt).toISOString(),
        });
        expect(first).not.toHaveProperty('hostRunId');
        expect(await storedRef(hostB)).not.toHaveProperty('hostRunId');

        jest.setSystemTime(firstRestoreAt + 601_000);
        hostRun.mockReturnValue('host-run-c');
        const laterHost = new SessionMetadataStore(storage, asLogger(logger));
        const [second] = await laterHost.getCliSessionsForRestore('sess-1');

        expect(second).toEqual(first);
        expect(second.lastActivityAt).toBe(first.lastActivityAt);
      });

      it('keeps valid identity fields during dead-host normalization', async () => {
        const { hostA, hostB } = await runningLaneOfHostA({
          ptahCliId: 'ptah-config',
          workspaceKey: '/workspace/root',
          potentialCapabilities: RESTORE_MANIFEST,
        });
        await hostA.flushForShutdown();

        const [read] = await hostB.getCliSessionsForRestore('sess-1');
        expect(read).toMatchObject({
          status: 'stopped',
          stopReason: 'host-restart',
          ptahCliId: 'ptah-config',
          workspaceKey: '/workspace/root',
          potentialCapabilities: RESTORE_MANIFEST,
        });
      });

      it('keeps a valid Ptah CLI agent name on restore (TASK_2026_905)', async () => {
        const { hostA, hostB } = await runningLaneOfHostA({
          ptahCliId: 'glm-id',
          ptahCliName: 'Glm',
        });
        await hostA.flushForShutdown();

        const [read] = await hostB.getCliSessionsForRestore('sess-1');
        expect(read).toMatchObject({ ptahCliId: 'glm-id', ptahCliName: 'Glm' });
      });

      it('drops a blank or over-long Ptah CLI agent name on restore (TASK_2026_905)', async () => {
        const { hostA, hostB } = await runningLaneOfHostA({
          ptahCliId: 'glm-id',
          ptahCliName: 'x'.repeat(201),
        });
        await hostA.flushForShutdown();

        const [read] = await hostB.getCliSessionsForRestore('sess-1');
        expect(read).toMatchObject({ ptahCliId: 'glm-id' });
        expect(read).not.toHaveProperty('ptahCliName');
      });

      it('interrupts a lane at once after its host exited cleanly', async () => {
        const { hostA, hostB } = await runningLaneOfHostA();
        await hostA.flushForShutdown();

        const [read] = await hostB.getCliSessionsForRestore('sess-1');

        expect(read).toMatchObject({
          status: 'stopped',
          stopReason: 'host-restart',
        });
        expect(
          storage.__state.entries.has(hostRunLeaseKey('host-run-a')),
        ).toBe(false);
      });

      it('disposes the heartbeat timer on shutdown', async () => {
        const { hostA } = await runningLaneOfHostA();
        expect(jest.getTimerCount()).toBe(1);

        await hostA.flushForShutdown();

        expect(jest.getTimerCount()).toBe(0);
        await jest.advanceTimersByTimeAsync(HOST_RUN_HEARTBEAT_INTERVAL_MS * 3);
        expect(
          storage.__state.entries.has(hostRunLeaseKey('host-run-a')),
        ).toBe(false);
      });

      it('keeps host A live when hosts A and B interleave heartbeat writes', async () => {
        hostRun.mockReturnValue('host-run-a');
        const hostA = new SessionMetadataStore(storage, asLogger(logger));
        await hostA.create('sess-1', WORKSPACE, 'parent');
        const metadata = await hostA.get('sess-1');
        if (!metadata) throw new Error('Expected seeded session metadata');
        await hostA.save({
          ...metadata,
          cliSessions: [
            cliRef({
              status: 'running',
              completedAt: undefined,
              hostRunId: 'host-run-a',
            }),
          ],
        });
        hostRun.mockReturnValue('host-run-b');
        const hostB = new SessionMetadataStore(storage, asLogger(logger));
        const leaseStorage = {
          read: async (key: string) => storage.get(key),
          write: (key: string, value: number | undefined) =>
            storage.update(key, value),
          keys: () => storage.keys(),
        };

        hostRun.mockReturnValue('host-run-a');
        const leaseA = new HostRunLease(
          stateStorageLeaseStore(leaseStorage),
          asLogger(logger),
        );
        const writeA = leaseA.start();
        hostRun.mockReturnValue('host-run-b');
        const leaseB = new HostRunLease(
          stateStorageLeaseStore(leaseStorage),
          asLogger(logger),
        );
        const writeB = leaseB.start();
        await Promise.all([writeA, writeB]);

        // B restores A before A's next beat. B's write cannot erase A's key.
        const [read] = await hostB.getCliSessionsForRestore('sess-1');
        expect(read.status).toBe('running');
        expect(read.stopReason).toBeUndefined();
        expect(await storedRef(hostA)).toMatchObject({
          status: 'running',
          hostRunId: 'host-run-a',
        });
        expect(storage.__state.entries.get(hostRunLeaseKey('host-run-a'))).toBe(
          T0,
        );
        expect(storage.__state.entries.get(hostRunLeaseKey('host-run-b'))).toBe(
          T0,
        );
        await Promise.all([leaseA.dispose(), leaseB.dispose()]);
      });

      it('rejects a running write when the first heartbeat fails, then retries', async () => {
        hostRun.mockReturnValue('host-run-a');
        const hostA = new SessionMetadataStore(storage, asLogger(logger));
        await hostA.create('sess-1', WORKSPACE, 'parent');
        storage.update.mockRejectedValueOnce(new Error('lease unavailable'));

        await expect(
          hostA.addCliSession(
            'sess-1',
            cliRef({ status: 'running', completedAt: undefined }),
          ),
        ).rejects.toThrow('lease unavailable');
        expect(jest.getTimerCount()).toBe(0);
        expect((await hostA.get('sess-1'))?.cliSessions ?? []).toEqual([]);
        expect(storage.__state.entries.has(hostRunLeaseKey('host-run-a'))).toBe(
          false,
        );

        await expect(
          hostA.addCliSession(
            'sess-1',
            cliRef({ status: 'running', completedAt: undefined }),
          ),
        ).resolves.toBeUndefined();
        expect(storage.__state.entries.get(hostRunLeaseKey('host-run-a'))).toBe(
          T0,
        );
        expect(jest.getTimerCount()).toBe(1);
      });

      it('prunes expired, future and malformed lease keys on heartbeat', async () => {
        await storage.update(
          hostRunLeaseKey('host-run-old'),
          T0 - HOST_RUN_LEASE_RETENTION_MS - 1,
        );
        await storage.update(hostRunLeaseKey('host-run-recent'), T0 - 60_000);
        await storage.update(hostRunLeaseKey('host-run-future'), T0 + 3_600_000);
        await runningLaneOfHostA();

        expect(storage.__state.entries.get(hostRunLeaseKey('host-run-a'))).toBe(
          T0,
        );
        expect(
          storage.__state.entries.get(hostRunLeaseKey('host-run-recent')),
        ).toBe(T0 - 60_000);
        expect(storage.__state.entries.has(hostRunLeaseKey('host-run-old'))).toBe(
          false,
        );
        expect(
          storage.__state.entries.has(hostRunLeaseKey('host-run-future')),
        ).toBe(false);

        await storage.update(hostRunLeaseKey('host-run-x'), 'yesterday');
        await jest.advanceTimersByTimeAsync(HOST_RUN_HEARTBEAT_INTERVAL_MS);
        expect(storage.__state.entries.get(hostRunLeaseKey('host-run-a'))).toBe(
          T0 + HOST_RUN_HEARTBEAT_INTERVAL_MS,
        );
        expect(storage.__state.entries.has(hostRunLeaseKey('host-run-x'))).toBe(
          false,
        );
      });
    });

    describe('host-run leases', () => {
      const T0 = Date.parse('2026-10-17T12:00:00.000Z');
      const OTHER_PID = 4242;
      let hostRun: jest.SpyInstance<string, []>;
      let probe: jest.SpyInstance<boolean, [number]>;

      beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(T0);
        hostRun = jest.spyOn(hostRunIdModule, 'currentHostRunId');
        probe = jest.spyOn(hostProcessProbe, 'isProcessAlive');
      });

      afterEach(async () => {
        await flushSessionMetadataStores();
        hostRun.mockRestore();
        probe.mockRestore();
        jest.useRealTimers();
      });

      /** The shared `sessions.sqlite` lease table, as both hosts see it. */
      function createLeaseRepository(): {
        rows: Map<string, HostRunLeaseRecord>;
        repository: IHostRunLeaseRepository;
      } {
        const rows = new Map<string, HostRunLeaseRecord>();
        const repository: IHostRunLeaseRepository = {
          beat: async (hostRunId, pid, heartbeatAt) => {
            rows.set(hostRunId, { hostRunId, pid, heartbeatAt });
          },
          withdraw: async (hostRunId) => {
            rows.delete(hostRunId);
          },
          get: async (hostRunId) => rows.get(hostRunId) ?? null,
          listStale: async (olderThan) =>
            [...rows.values()].filter((row) => row.heartbeatAt < olderThan),
          withdrawIfUnchanged: async (observed) => {
            const row = rows.get(observed.hostRunId);
            if (
              row?.pid !== observed.pid ||
              row.heartbeatAt !== observed.heartbeatAt
            ) {
              return false;
            }
            rows.delete(observed.hostRunId);
            return true;
          },
        };
        return { rows, repository };
      }

      function storeWithLeases(
        repository: IHostRunLeaseRepository,
      ): SessionMetadataStore {
        return new SessionMetadataStore(
          storage,
          asLogger(logger),
          undefined,
          undefined,
          undefined,
          undefined,
          repository,
        );
      }

      /** Host A persists a running lane. */
      async function laneOfHostA(
        repository: IHostRunLeaseRepository,
      ): Promise<SessionMetadataStore> {
        hostRun.mockReturnValue('host-run-a');
        const hostA = storeWithLeases(repository);
        await hostA.create('sess-1', WORKSPACE, 'parent');
        await hostA.addCliSession(
          'sess-1',
          cliRef({ status: 'running', completedAt: undefined }),
        );
        await hostA.flush();
        return hostA;
      }

      /** Host A, in another process, stops beating; its row stays behind. */
      async function silenceHostA(
        hostA: SessionMetadataStore,
        rows: Map<string, HostRunLeaseRecord>,
        pid: number = OTHER_PID,
      ): Promise<void> {
        await hostA.flushForShutdown();
        rows.set('host-run-a', { hostRunId: 'host-run-a', pid, heartbeatAt: T0 });
        await jest.advanceTimersByTimeAsync(HOST_RUN_STALE_AFTER_MS + 1_000);
      }

      it('shares the lease through the repository, not workspace state', async () => {
        const { rows, repository } = createLeaseRepository();
        await laneOfHostA(repository);
        hostRun.mockReturnValue('host-run-b');
        const hostB = storeWithLeases(repository);

        const [read] = await hostB.getCliSessionsForRestore('sess-1');

        expect(read.status).toBe('running');
        expect(rows.get('host-run-a')).toEqual({
          hostRunId: 'host-run-a',
          pid: process.pid,
          heartbeatAt: T0,
        });
        expect(
          storage.__state.entries.has(hostRunLeaseKey('host-run-a')),
        ).toBe(false);
      });

      it('normalizes once when the stale owner pid is dead', async () => {
        const { rows, repository } = createLeaseRepository();
        const hostA = await laneOfHostA(repository);
        await silenceHostA(hostA, rows);
        probe.mockReturnValue(false);
        hostRun.mockReturnValue('host-run-b');
        const hostB = storeWithLeases(repository);

        const [first] = await hostB.getCliSessionsForRestore('sess-1');
        expect(first).toMatchObject({
          status: 'stopped',
          stopReason: 'host-restart',
        });
        expect(probe).toHaveBeenCalledWith(OTHER_PID);

        jest.setSystemTime(Date.now() + 601_000);
        hostRun.mockReturnValue('host-run-c');
        const laterHost = storeWithLeases(repository);
        const [second] = await laterHost.getCliSessionsForRestore('sess-1');
        expect(second).toEqual(first);
      });

      it('keeps a paused host running: stale heartbeat, live pid', async () => {
        const { rows, repository } = createLeaseRepository();
        const hostA = await laneOfHostA(repository);
        await silenceHostA(hostA, rows);
        probe.mockReturnValue(true);
        hostRun.mockReturnValue('host-run-b');
        const hostB = storeWithLeases(repository);

        const [read] = await hostB.getCliSessionsForRestore('sess-1');

        expect(read.status).toBe('running');
        expect(read.stopReason).toBeUndefined();
        expect((await hostB.get('sess-1'))?.cliSessions?.[0]).toMatchObject({
          status: 'running',
          hostRunId: 'host-run-a',
        });
      });

      /** Host B beats once, which prunes the leases it can prove dead. */
      async function beatAsHostB(
        repository: IHostRunLeaseRepository,
      ): Promise<void> {
        hostRun.mockReturnValue('host-run-b');
        const lease = new HostRunLease(
          repositoryLeaseStore(repository),
          asLogger(logger),
        );
        await lease.start();
        await lease.dispose();
      }

      const HOUR_MS = 60 * 60 * 1000;

      it('keeps a host paused 23 h with a live pid: live and not pruned', async () => {
        const { rows, repository } = createLeaseRepository();
        const hostA = await laneOfHostA(repository);
        await silenceHostA(hostA, rows);
        jest.setSystemTime(T0 + 23 * HOUR_MS);
        probe.mockReturnValue(true);

        await beatAsHostB(repository);
        expect(rows.has('host-run-a')).toBe(true);

        const hostB = storeWithLeases(repository);
        const [read] = await hostB.getCliSessionsForRestore('sess-1');
        expect(read.status).toBe('running');
      });

      it('treats a host silent 25 h as dead whatever its pid: pruned, normalized once', async () => {
        const { rows, repository } = createLeaseRepository();
        const hostA = await laneOfHostA(repository);
        await silenceHostA(hostA, rows);
        jest.setSystemTime(T0 + 25 * HOUR_MS);
        probe.mockReturnValue(true);

        await beatAsHostB(repository);
        expect(rows.has('host-run-a')).toBe(false);
        expect(probe).not.toHaveBeenCalled();

        const hostB = storeWithLeases(repository);
        const [first] = await hostB.getCliSessionsForRestore('sess-1');
        expect(first).toMatchObject({
          status: 'stopped',
          stopReason: 'host-restart',
        });
        jest.setSystemTime(Date.now() + 601_000);
        hostRun.mockReturnValue('host-run-c');
        const laterHost = storeWithLeases(repository);
        const [second] = await laterHost.getCliSessionsForRestore('sess-1');
        expect(second).toEqual(first);
      });

      it('prunes a stale lease whose pid is dead', async () => {
        const { rows, repository } = createLeaseRepository();
        const hostA = await laneOfHostA(repository);
        await silenceHostA(hostA, rows);
        probe.mockReturnValue(false);

        await beatAsHostB(repository);

        expect(rows.has('host-run-a')).toBe(false);
        expect(probe).toHaveBeenCalledWith(OTHER_PID);
      });

      it('keeps a lease its owner renewed between the stale read and the delete', async () => {
        const { rows, repository } = createLeaseRepository();
        const hostA = await laneOfHostA(repository);
        await silenceHostA(hostA, rows);
        probe.mockReturnValue(false);
        const renewedAt = Date.now();
        const racing: IHostRunLeaseRepository = {
          ...repository,
          listStale: async (olderThan) => {
            const stale = await repository.listStale(olderThan);
            // A resumes and beats after B's snapshot, before B's delete.
            rows.set('host-run-a', {
              hostRunId: 'host-run-a',
              pid: OTHER_PID,
              heartbeatAt: renewedAt,
            });
            return stale;
          },
        };

        await beatAsHostB(racing);

        expect(probe).toHaveBeenCalledWith(OTHER_PID);
        expect(rows.get('host-run-a')?.heartbeatAt).toBe(renewedAt);
        const hostB = storeWithLeases(repository);
        const [read] = await hostB.getCliSessionsForRestore('sess-1');
        expect(read.status).toBe('running');
      });

      it('fallback removes a per-run key only while it holds the listed value', async () => {
        const fallback = stateStorageLeaseStore({
          read: async (key: string) => storage.get(key),
          write: (key: string, value: number | undefined) =>
            storage.update(key, value),
          keys: () => storage.keys(),
        });
        const key = hostRunLeaseKey('host-run-a');
        await storage.update(key, T0 + 1);
        const listed = { hostRunId: 'host-run-a', pid: undefined };

        expect(
          await fallback.withdrawIfUnchanged({ ...listed, heartbeatAt: T0 }),
        ).toBe(false);
        expect(storage.__state.entries.get(key)).toBe(T0 + 1);
        expect(
          await fallback.withdrawIfUnchanged({ ...listed, heartbeatAt: T0 + 1 }),
        ).toBe(true);
        expect(storage.__state.entries.has(key)).toBe(false);
      });

      it('never lets this process pid vouch for a foreign stale run', async () => {
        const { rows, repository } = createLeaseRepository();
        const hostA = await laneOfHostA(repository);
        await silenceHostA(hostA, rows, process.pid);
        hostRun.mockReturnValue('host-run-b');
        const hostB = storeWithLeases(repository);

        const [read] = await hostB.getCliSessionsForRestore('sess-1');

        expect(read.status).toBe('stopped');
        expect(probe).not.toHaveBeenCalled();
      });

      it('keeps lanes running and warns when a lease read fails', async () => {
        const { repository } = createLeaseRepository();
        await laneOfHostA(repository);
        hostRun.mockReturnValue('host-run-b');
        const failure = new Error('lease table locked');
        const hostB = storeWithLeases({
          ...repository,
          get: () => Promise.reject(failure),
        });

        const [read] = await hostB.getCliSessionsForRestore('sess-1');

        expect(read.status).toBe('running');
        expect((await hostB.get('sess-1'))?.cliSessions?.[0]).toMatchObject({
          status: 'running',
          hostRunId: 'host-run-a',
        });
        expect(logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('Could not read a host run lease'),
          failure,
        );
      });

      it('does not arm the heartbeat when dispose runs during the first beat', async () => {
        const writes: number[] = [];
        let releaseFirstBeat: () => void = () => undefined;
        const firstBeatGate = new Promise<void>((resolve) => {
          releaseFirstBeat = resolve;
        });
        const lease = new HostRunLease(
          {
            beat: (_hostRunId, at) => {
              writes.push(at);
              return writes.length === 1 ? firstBeatGate : Promise.resolve();
            },
            withdraw: async () => {
              writes.push(-1);
            },
            read: async () => undefined,
            listStale: async () => [],
            withdrawIfUnchanged: async () => false,
          },
          asLogger(logger),
        );

        const started = lease.start();
        const disposed = lease.dispose();
        releaseFirstBeat();
        await Promise.all([started, disposed]);
        await jest.advanceTimersByTimeAsync(HOST_RUN_HEARTBEAT_INTERVAL_MS * 3);

        expect(writes).toEqual([T0, -1]);
        expect(lease.isRunning).toBe(false);
        expect(jest.getTimerCount()).toBe(0);

        // A later start still leases again.
        await lease.start();
        expect(lease.isRunning).toBe(true);
        await lease.dispose();
      });
    });

    it('interrupts a legacy running reference that has no host-run stamp', async () => {
      storage.__state.seed(METADATA_KEY, [
        fatDetail([
          {
            ...fatRef('agent-a', 'cli-a'),
            status: 'running',
            completedAt: undefined,
          },
        ]),
      ]);

      const [read] = await store.getCliSessionsForRestore('sess-1');

      expect(read).toMatchObject({
        status: 'stopped',
        stopReason: 'host-restart',
      });
    });

    it('interrupts a legacy starting reference that has no process', async () => {
      storage.__state.seed(METADATA_KEY, [
        fatDetail([
          {
            ...fatRef('agent-a', 'cli-a'),
            status: 'starting',
            completedAt: undefined,
          },
        ]),
      ]);
      const [read] = await store.getCliSessionsForRestore('sess-1');
      expect(read).toMatchObject({
        status: 'stopped',
        stopReason: 'host-restart',
      });
    });

    it('returns an empty list for a session with no CLI agents', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await expect(store.getCliSessionsForRestore('sess-1')).resolves.toEqual(
        [],
      );
      await expect(store.getCliSessionsForRestore('missing')).resolves.toEqual(
        [],
      );
    });

    // -----------------------------------------------------------------------
    // TASK_2026_324 finding 4 — re-association must not orphan a key.
    // -----------------------------------------------------------------------

    it('deletes the displaced agent output key when a cliSessionId is re-associated', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.saveAgentOutput('agent-first' as AgentId, {
        streamEvents: streamEvents(10),
      });
      await store.addCliSession(
        'sess-1',
        cliRef({ cliSessionId: 'cli-a', agentId: 'agent-first' as AgentId }),
      );

      // Same CLI session resumed under a NEW agent: the slot is the only route
      // to `ptah.agentOutput:agent-first`, so replacing it strands that key.
      await store.saveAgentOutput('agent-second' as AgentId, {
        streamEvents: streamEvents(4),
      });
      await store.addCliSession(
        'sess-1',
        cliRef({ cliSessionId: 'cli-a', agentId: 'agent-second' as AgentId }),
      );

      expect(storage.__state.entries.has('ptah.agentOutput:agent-first')).toBe(
        false,
      );
      expect(storage.__state.entries.has('ptah.agentOutput:agent-second')).toBe(
        true,
      );
    });

    it('keeps the displaced output key when the replacement reference never reaches storage', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.saveAgentOutput('agent-first' as AgentId, {
        streamEvents: streamEvents(10),
      });
      await store.addCliSession(
        'sess-1',
        cliRef({ cliSessionId: 'cli-a', agentId: 'agent-first' as AgentId }),
      );
      await store.saveAgentOutput('agent-second' as AgentId, {
        streamEvents: streamEvents(4),
      });

      // The blob write fails on the re-association. Deleting the displaced key
      // first would leave `cli-a` pointing at `agent-first` in STORED metadata
      // — the reference readers still see — with its output already gone.
      storage.update.mockImplementation(async (key: string, value: unknown) => {
        if (key === METADATA_KEY) throw new Error('storage full');
        if (value === undefined) storage.__state.entries.delete(key);
        else storage.__state.entries.set(key, value);
      });

      await expect(
        store.addCliSession(
          'sess-1',
          cliRef({ cliSessionId: 'cli-a', agentId: 'agent-second' as AgentId }),
        ),
      ).rejects.toThrow('storage full');

      expect(storage.__state.entries.has('ptah.agentOutput:agent-first')).toBe(
        true,
      );
    });

    it('keeps the output key when the same agent re-reports the same cliSessionId', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.saveAgentOutput('agent-same' as AgentId, {
        streamEvents: streamEvents(10),
      });
      const ref = cliRef({
        cliSessionId: 'cli-a',
        agentId: 'agent-same' as AgentId,
      });
      await store.addCliSession('sess-1', { ...ref, status: 'running' });
      await store.addCliSession('sess-1', { ...ref, status: 'completed' });

      expect(storage.__state.entries.has('ptah.agentOutput:agent-same')).toBe(
        true,
      );
    });

    it('drops the per-agent output keys when the session is deleted', async () => {
      await seedFatReference();
      await store.saveAgentOutput(FAT_AGENT, {
        streamEvents: streamEvents(10),
      });
      expect(storage.__state.entries.has(`ptah.agentOutput:${FAT_AGENT}`)).toBe(
        true,
      );

      await store.delete('sess-1');

      expect(storage.__state.entries.has(`ptah.agentOutput:${FAT_AGENT}`)).toBe(
        false,
      );
    });

    it('keeps the per-agent output keys when the session list deletion flush fails', async () => {
      await seedFatReference();
      await store.saveAgentOutput(FAT_AGENT, {
        streamEvents: streamEvents(10),
      });

      // Fail the metadata blob flush so the session record survives in storage.
      // Deleting output keys before this flush would strand the surviving
      // session with references pointing to output keys that no longer exist.
      storage.update.mockImplementation(async (key: string, value: unknown) => {
        if (key === METADATA_KEY) throw new Error('storage busy');
        if (value === undefined) storage.__state.entries.delete(key);
        else storage.__state.entries.set(key, value);
      });

      await expect(store.delete('sess-1')).rejects.toThrow('storage busy');

      // The per-agent output key survives in storage and was never written to undefined
      expect(storage.__state.entries.has(`ptah.agentOutput:${FAT_AGENT}`)).toBe(
        true,
      );
      const undefinedOutputCalls = storage.update.mock.calls.filter(
        ([key, value]) =>
          key === `ptah.agentOutput:${FAT_AGENT}` && value === undefined,
      );
      expect(undefinedOutputCalls).toHaveLength(0);
    });

    it('makes session list durable before deleting per-agent output keys', async () => {
      await seedFatReference();
      await store.saveAgentOutput(FAT_AGENT, {
        streamEvents: streamEvents(10),
      });

      const updateOrder: string[] = [];
      storage.update.mockImplementation(async (key: string, value: unknown) => {
        updateOrder.push(key);
        if (value === undefined) storage.__state.entries.delete(key);
        else storage.__state.entries.set(key, value);
      });

      await store.delete('sess-1');

      const metadataIdx = updateOrder.indexOf(METADATA_KEY);
      const agentOutputIdx = updateOrder.indexOf(
        `ptah.agentOutput:${FAT_AGENT}`,
      );

      expect(metadataIdx).toBeGreaterThanOrEqual(0);
      expect(agentOutputIdx).toBeGreaterThanOrEqual(0);
      expect(metadataIdx).toBeLessThan(agentOutputIdx);

      expect(storage.__state.entries.has(`ptah.agentOutput:${FAT_AGENT}`)).toBe(
        false,
      );
      expect(await store.get('sess-1')).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // TASK_2026_596 G3 — the persisted run owner is validated on restore
  // -------------------------------------------------------------------------

  describe('getCliSessionsForRestore quotaOwner validation', () => {
    const OWNER_A: QuotaOwnerRef = {
      providerId: 'anthropic',
      identityKind: 'account',
      key: 'anthropic#account:aaaaaaaaaaaaaaaa',
      label: 'Claude account',
    };
    const OWNER_B: QuotaOwnerRef = {
      ...OWNER_A,
      key: 'anthropic#account:bbbbbbbbbbbbbbbb',
    };

    async function seedRun(quotaOwner: unknown, extra = {}): Promise<void> {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession('sess-1', {
        ...cliRef(),
        quotaOwner,
        ...extra,
      } as unknown as CliSessionReference);
    }

    it('G3 restart: run A recorded on account A, no ledger evidence, session now on B -> still "Different owner"', async () => {
      await seedRun(OWNER_A);
      await store.flush();

      // A reload: a fresh store over the same storage, as on host restart.
      const reloaded = new SessionMetadataStore(storage, asLogger(logger));
      const [run] = await reloaded.getCliSessionsForRestore('sess-1');

      expect(run.quotaOwner).toEqual(OWNER_A);
      expect(ownerRelation(run.quotaOwner, OWNER_B)).toBe('different');
    });

    it.each<[string, unknown]>([
      ['a legacy key string', 'anthropic#account:aaaaaaaaaaaaaaaa'],
      ['an unknown identityKind', { ...OWNER_A, identityKind: 'email' }],
      ['an extra secret-looking field', { ...OWNER_A, apiKey: 'sk-secret' }],
      ['a malformed key', { ...OWNER_A, key: 'anthropic#account:me@x.test' }],
      ['a wrong type', 17],
    ])(
      'drops %s to no owner, never the current owner',
      async (_name, value) => {
        await seedRun(value);

        const [run] = await store.getCliSessionsForRestore('sess-1');

        expect(run).not.toHaveProperty('quotaOwner');
        expect(ownerRelation(run.quotaOwner, OWNER_B)).toBe('unknown');
        expect(run.cliSessionId).toBe('cli-1');
      },
    );

    it('drops a stray legacy quotaOwnerKey field and restores no owner', async () => {
      await seedRun(undefined, {
        quotaOwnerKey: 'anthropic#account:aaaaaaaaaaaaaaaa',
      });

      const [run] = await store.getCliSessionsForRestore('sess-1');

      expect(run).not.toHaveProperty('quotaOwnerKey');
      expect(run).not.toHaveProperty('quotaOwner');
    });

    it('keeps a valid owner while dropping a stray quotaOwnerKey beside it', async () => {
      await seedRun(OWNER_A, { quotaOwnerKey: 'legacy' });

      const [run] = await store.getCliSessionsForRestore('sess-1');

      expect(run).not.toHaveProperty('quotaOwnerKey');
      expect(run.quotaOwner).toEqual(OWNER_A);
    });

    it('leaves a reference without owner fields untouched', async () => {
      await store.create('sess-1', WORKSPACE, 'parent');
      await store.addCliSession('sess-1', cliRef());

      await expect(store.getCliSessionsForRestore('sess-1')).resolves.toEqual([
        cliRef(),
      ]);
    });

    it('round-trips valid lane policies', async () => {
      const effectivePolicy = { permission: 'ask' as const, permissionSource: 'spawn' as const, network: 'deny' as const };
      const requestedPolicy = { permission: 'ask' as const, network: 'deny' as const };
      await seedRun(undefined, { effectivePolicy, requestedPolicy });

      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run.effectivePolicy).toEqual(effectivePolicy);
      expect(run.requestedPolicy).toEqual(requestedPolicy);
    });

    it.each(['codex', 'codex-api'] as const)('fails closed for malformed %s policies', async (cli) => {
      await seedRun(undefined, {
        cli,
        effectivePolicy: { permission: 'yolo', unexpected: true },
        requestedPolicy: { network: 'wide-open' },
      });

      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run.effectivePolicy).toEqual({ permission: 'plan', network: 'deny' });
      expect(run).not.toHaveProperty('requestedPolicy');
    });

    it('fails closed to plan without a network field for a malformed Claude policy', async () => {
      await seedRun(undefined, {
        cli: 'claude',
        effectivePolicy: 'not-an-object',
      });

      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run.effectivePolicy).toEqual({ permission: 'plan' });
    });

    it('leaves a legacy reference without an effective policy unset', async () => {
      await seedRun(undefined, { requestedPolicy: { permission: 'ask' } });
      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run).not.toHaveProperty('effectivePolicy');
    });

    it('restores a valid manifest and workspace key', async () => {
      await seedRun(undefined, {
        potentialCapabilities: RESTORE_MANIFEST,
        workspaceKey: '/workspace/root',
      });

      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run.potentialCapabilities).toEqual(RESTORE_MANIFEST);
      expect(run.workspaceKey).toBe('/workspace/root');
    });

    it.each(CURRENT_MANIFESTS)('round-trips a current %s manifest with turnInput, usage and prompts', async (_cli, manifest) => {
      await seedRun(undefined, { potentialCapabilities: manifest });
      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run.potentialCapabilities).toEqual(manifest);
      expect(logger.warn).not.toHaveBeenCalledWith(
        '[SessionMetadataStore] Dropped an invalid persisted lane manifest', expect.anything(),
      );
    });

    it('still restores a manifest persisted before the optional sections existed', async () => {
      const { turnInput: _turnInput, usage: _usage, prompts: _prompts, ...legacy } = CURRENT_MANIFESTS[0][1];
      await seedRun(undefined, { potentialCapabilities: legacy });
      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run.potentialCapabilities).toEqual(legacy);
    });

    it.each<[string, (manifest: CliAdapterManifest) => unknown]>([
      ['an unknown turn input key', (m) => ({ ...m, turnInput: { ...m.turnInput, extra: { state: 'supported' } } })],
      ['an unknown image flag', (m) => ({ ...m, turnInput: { ...m.turnInput, images: { state: 'supported', secret: true } } })],
      ['a bad usage timing', (m) => ({ ...m, usage: { timing: 'sometimes' } })],
      ['a prompts section without questions', (m) => ({ ...m, prompts: { approvals: { state: 'supported' } } })],
      ['an unknown top-level key', (m) => ({ ...m, commands: [] })],
    ])('drops a manifest with %s and warns with its issue paths', async (_name, mutate) => {
      await seedRun(undefined, { potentialCapabilities: mutate(CURRENT_MANIFESTS[0][1]) });
      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run).not.toHaveProperty('potentialCapabilities');
      expect(logger.warn).toHaveBeenCalledWith(
        '[SessionMetadataStore] Dropped an invalid persisted lane manifest',
        { agentId: expect.any(String), issuePaths: expect.arrayContaining([expect.any(String)]) },
      );
    });

    it('logs no persisted value when it drops a manifest', async () => {
      await seedRun(undefined, {
        potentialCapabilities: {
          ...RESTORE_MANIFEST,
          messaging: { ...RESTORE_MANIFEST.messaging, secret: 'do-not-restore' },
        },
      });
      await store.getCliSessionsForRestore('sess-1');
      const warned = logger.warn.mock.calls.filter(
        ([message]) => message === '[SessionMetadataStore] Dropped an invalid persisted lane manifest',
      );
      expect(warned).toHaveLength(1);
      expect(warned[0][1]).toEqual({ agentId: expect.any(String), issuePaths: ['messaging'] });
      expect(JSON.stringify(warned)).not.toContain('do-not-restore');
    });

    it('drops only a malformed manifest and keeps a valid workspace key', async () => {
      await seedRun(undefined, {
        potentialCapabilities: {
          ...RESTORE_MANIFEST,
          messaging: { ...RESTORE_MANIFEST.messaging, secret: 'do-not-restore' },
        },
        workspaceKey: '/workspace/root',
      });

      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run).not.toHaveProperty('potentialCapabilities');
      expect(run.workspaceKey).toBe('/workspace/root');
    });

    it('drops only a malformed workspace key and keeps a valid manifest', async () => {
      await seedRun(undefined, {
        potentialCapabilities: RESTORE_MANIFEST,
        workspaceKey: '',
      });

      const [run] = await store.getCliSessionsForRestore('sess-1');
      expect(run.potentialCapabilities).toEqual(RESTORE_MANIFEST);
      expect(run).not.toHaveProperty('workspaceKey');
    });

    it.each<[string, unknown]>([
      ['null', null],
      ['a string', 'cli-orphan'],
      ['a number', 42],
    ])(
      'does not throw on a persisted %s entry and still restores valid siblings with their owners',
      async (_name, junk) => {
        await store.create('sess-1', WORKSPACE, 'parent');
        await store.addCliSession('sess-1', {
          ...cliRef(),
          quotaOwner: OWNER_A,
        });
        await store.addCliSession('sess-1', {
          ...cliRef({ cliSessionId: 'cli-2' }),
          quotaOwner: OWNER_B,
        });
        await store.flush();

        // Corrupt the persisted blob directly, as an older or damaged file would.
        const blob = storage.__state.entries.get(METADATA_KEY) as Array<{
          sessionId: string;
          cliSessions: unknown[];
        }>;
        const session = blob.find((m) => m.sessionId === 'sess-1');
        if (!session) throw new Error('seeded session missing');
        session.cliSessions = [
          session.cliSessions[0],
          junk,
          session.cliSessions[1],
        ];
        storage.__state.seed(METADATA_KEY, blob);

        const reloaded = new SessionMetadataStore(storage, asLogger(logger));
        const refs = await reloaded.getCliSessionsForRestore('sess-1');

        expect(refs).toHaveLength(3);
        expect(refs[1]).toBe(junk);
        expect(refs[0].cliSessionId).toBe('cli-1');
        expect(refs[0].quotaOwner).toEqual(OWNER_A);
        expect(refs[2].cliSessionId).toBe('cli-2');
        expect(refs[2].quotaOwner).toEqual(OWNER_B);
      },
    );
  });

  // -------------------------------------------------------------------------
  // isReferencedAsChildSession
  // -------------------------------------------------------------------------

  describe('isReferencedAsChildSession', () => {
    it('returns true when a parent cliSessions entry points at the given sdkSessionId', async () => {
      await store.create('parent-1', WORKSPACE, 'parent');
      await store.addCliSession(
        'parent-1',
        cliRef({ sdkSessionId: 'maybe-child' }),
      );
      await expect(
        store.isReferencedAsChildSession('maybe-child'),
      ).resolves.toBe(true);
    });

    it('returns false when no parent references the id', async () => {
      await expect(store.isReferencedAsChildSession('nope')).resolves.toBe(
        false,
      );
    });
  });

  // -------------------------------------------------------------------------
  // delete / rename / touch
  // -------------------------------------------------------------------------

  describe('delete / rename / touch', () => {
    it('delete removes only the targeted session', async () => {
      await store.create('a', WORKSPACE, 'A');
      await store.create('b', WORKSPACE, 'B');

      await store.delete('a');

      expect(await store.get('a')).toBeNull();
      expect(await store.get('b')).not.toBeNull();
    });

    it('rename changes the name while preserving other fields', async () => {
      await store.create('a', WORKSPACE, 'Original');
      await store.rename('a', 'Renamed');
      const md = await store.get('a');
      expect(md?.name).toBe('Renamed');
      expect(md?.workspaceId).toBe(WORKSPACE);
    });

    it('touch bumps lastActiveAt', async () => {
      const md = await store.create('a', WORKSPACE, 'A');
      const original = md.lastActiveAt;
      // Ensure a measurable clock tick.
      await new Promise((r) => setTimeout(r, 5));
      await store.touch('a');
      const after = await store.get('a');
      expect(after?.lastActiveAt ?? 0).toBeGreaterThan(original);
    });

    it('touch racing a rename keeps the new name', async () => {
      await store.create('a', WORKSPACE, 'Original');

      await Promise.all([store.touch('a'), store.rename('a', 'Renamed')]);

      expect((await store.get('a'))?.name).toBe('Renamed');
    });
  });

  describe('setChildLimit', () => {
    const limit = {
      version: 1,
      level: 'ask',
      writableRoot: '/work/tree',
      parentRoutingId: 'tab-parent',
      childLabel: 'child',
      bashAllowlist: ['git status'],
      denyWindowMs: 0,
    } as const;

    it('writes the limit on an existing record', async () => {
      await store.createChild('c', WORKSPACE, 'child');

      expect(await store.setChildLimit('c', limit)).toBe('written');
      expect((await store.get('c'))?.childLimit).toEqual(limit);
    });

    describe('setChildUserLevel', () => {
      it('stores the level of the user beside the limit and keeps the limit', async () => {
        await store.createChild('c', WORKSPACE, 'child');
        await store.setChildLimit('c', limit);

        expect(await store.setChildUserLevel('c', 'yolo')).toBe('written');
        expect((await store.get('c'))?.childLimit).toEqual({ ...limit, userLevel: 'yolo' });
        expect(await store.setChildUserLevel('c', 'plan')).toBe('written');
        expect((await store.get('c'))?.childLimit).toEqual({ ...limit, userLevel: 'plan' });
      });

      it('stores nothing for a session that is not a child or has no record', async () => {
        await store.create('plain', WORKSPACE, 'plain');
        expect(await store.setChildUserLevel('plain', 'plan')).toBe('not-a-child');
        expect((await store.get('plain'))?.childLimit).toBeUndefined();
        expect(await store.setChildUserLevel('none', 'plan')).toBe('missing');
      });

      it('clears the level of the user and keeps the limit', async () => {
        await store.createChild('c', WORKSPACE, 'child');
        await store.setChildLimit('c', limit);
        await store.setChildUserLevel('c', 'yolo');

        expect(await store.setChildUserLevel('c', undefined)).toBe('written');
        const stored = (await store.get('c'))?.childLimit;
        expect(stored).toEqual(limit);
        expect(stored).not.toHaveProperty('userLevel');
      });
    });

    describe('narrowChildLevel', () => {
      const stored = async () => (await store.get('c'))?.childLimit;
      const child = async (level: SessionChildLimit['level']) => {
        await store.createChild('c', WORKSPACE, 'child');
        await store.setChildLimit('c', { ...limit, level });
      };

      it.each([
        ['unlimited', 'ask', 'written', 'ask'],
        ['auto-edit', 'plan', 'written', 'plan'],
        ['unlimited', 'yolo', 'kept', 'unlimited'],
        ['ask', 'yolo', 'kept', 'ask'],
        ['ask', 'auto-edit', 'kept', 'ask'],
        ['plan', 'plan', 'kept', 'plan'],
      ] as const)('from %s to %s is %s', async (from, to, outcome, level) => {
        await child(from);
        expect(await store.narrowChildLevel('c', to)).toBe(outcome);
        expect(await stored()).toEqual({ ...limit, level });
      });

      it('keeps the level of the user, and the user level keeps it', async () => {
        await child('unlimited');
        await store.setChildUserLevel('c', 'yolo');
        await store.narrowChildLevel('c', 'plan');
        expect(await stored()).toEqual({ ...limit, level: 'plan', userLevel: 'yolo' });
        await store.setChildUserLevel('c', undefined);
        expect(await stored()).toEqual({ ...limit, level: 'plan' });
      });

      it('changes only a session with a usable limit', async () => {
        await store.create('plain', WORKSPACE, 'plain');
        expect(await store.narrowChildLevel('plain', 'plan')).toBe('not-a-child');
        expect((await store.get('plain'))?.childLimit).toBeUndefined();
        expect(await store.narrowChildLevel('none', 'plan')).toBe('missing');

        const damaged = { ...limit, denyWindowMs: -1 };
        await store.createChild('c', WORKSPACE, 'child');
        await store.setChildLimit('c', damaged);
        expect(await store.narrowChildLevel('c', 'plan')).toBe('kept');
        expect(await stored()).toEqual(damaged);
      });

      it('is the only way to change the stored level', async () => {
        await child('auto-edit');
        const row = await store.get('c');
        if (!row) throw new Error('no record');
        for (const level of ['unlimited', 'plan'] as const) {
          await store.save({ ...row, childLimit: { ...limit, level } });
          expect(await store.setChildLimit('c', { ...limit, level })).toBe('kept');
          await store.createChild('c', WORKSPACE, 'child');
        }
        await store.rename('c', 'renamed');
        await store.touch('c');
        await store.setChildUserLevel('c', 'yolo');
        expect(await stored()).toEqual({
          ...limit, level: 'auto-edit', userLevel: 'yolo',
        });
      });

      it('runs in the write queue, so two quick changes keep the narrowest', async () => {
        await child('unlimited');
        await Promise.all([
          store.narrowChildLevel('c', 'plan'),
          store.narrowChildLevel('c', 'ask'),
          store.setChildUserLevel('c', 'auto-edit'),
        ]);
        expect(await stored()).toEqual({
          ...limit, level: 'plan', userLevel: 'auto-edit',
        });
      });
    });

    describe('getChildUserLevel', () => {
      it('reads the level of the user, and nothing for a child without one', async () => {
        await store.createChild('c', WORKSPACE, 'child');
        await store.setChildLimit('c', limit);
        expect(await store.getChildUserLevel('c')).toBeUndefined();
        await store.setChildUserLevel('c', 'plan');
        expect(await store.getChildUserLevel('c')).toBe('plan');
      });

      it('reads nothing for an ordinary or unknown session', async () => {
        await store.create('plain', WORKSPACE, 'plain');
        expect(await store.getChildUserLevel('plain')).toBeUndefined();
        expect(await store.getChildUserLevel('none')).toBeUndefined();
      });

      it('reads ask for a damaged record, the level it resumes at', async () => {
        await store.createChild('c', WORKSPACE, 'child');
        await store.setChildLimit('c', {
          ...limit,
          userLevel: 'other',
        } as unknown as typeof limit);
        expect(await store.getChildUserLevel('c')).toBe('ask');
      });
    });

    describe('when a queued write shares its flush', () => {
      it.each([
        ['setChildLimit', () => store.setChildLimit('new-c', limit, { workspaceId: WORKSPACE, name: 'child' })],
        ['setChildUserLevel', () => store.setChildUserLevel('c', 'plan')],
        ['narrowChildLevel', () => store.narrowChildLevel('c', 'plan')],
      ] as const)('%s rejects when the level did not reach storage', async (_name, write) => {
        await store.createChild('c', WORKSPACE, 'child');
        await store.setChildLimit('c', limit);
        storage.update.mockRejectedValue(new Error('storage busy'));

        const [first, second] = await Promise.allSettled([
          write(),
          store.rename('c', 'renamed'),
        ]);

        expect(first).toMatchObject({ status: 'rejected', reason: { message: 'storage busy' } });
        expect(second.status).toBe('rejected');
      });

      it('resolves both writes and stores both when the flush works', async () => {
        await store.createChild('c', WORKSPACE, 'child');
        await store.setChildLimit('c', limit);

        const [outcome] = await Promise.all([
          store.setChildUserLevel('c', 'plan'),
          store.rename('c', 'renamed'),
        ]);

        expect(outcome).toBe('written');
        expect(storage.__state.entries.get(METADATA_KEY)).toEqual([
          expect.objectContaining({
            name: 'renamed',
            childLimit: { ...limit, userLevel: 'plan' },
          }),
        ]);
      });
    });

    it('returns missing and creates nothing without a record', async () => {
      expect(await store.setChildLimit('none', limit)).toBe('missing');
      expect(await store.get('none')).toBeNull();
    });

    it('creates the child record with the limit when it is missing and create is given', async () => {
      const outcome = await store.setChildLimit('new-c', limit, {
        workspaceId: WORKSPACE,
        name: 'child',
        workingDirectory: '/work/tree',
      });

      expect(outcome).toBe('written');
      const record = await store.get('new-c');
      expect(record).toEqual(
        expect.objectContaining({
          sessionId: 'new-c',
          workspaceId: WORKSPACE,
          name: 'child',
          workingDirectory: '/work/tree',
          childLimit: limit,
        }),
      );
      expect(record?.isChildSession).toBeUndefined();
      const listed = await store.getForWorkspace(WORKSPACE);
      expect(listed.map((m) => m.sessionId)).toEqual(['new-c']);
    });

    it('create writes the limit in the first write of a new record', async () => {
      await store.create('fresh', WORKSPACE, 'child', 'created', undefined,
        undefined, undefined, undefined, limit);
      const record = await store.get('fresh');
      expect(record?.childLimit).toEqual(limit);
    });

    it.each(['ask', 'unlimited'] as const)(
      'create with a limit (%s) keeps a new and an existing record in the default list',
      async (level) => {
        const stored = { ...limit, level };
        await store.create('known', WORKSPACE, 'chat');
        for (const id of ['fresh', 'known']) {
          await store.create(id, WORKSPACE, 'child', 'created', undefined,
            undefined, undefined, undefined, stored);
          const record = await store.get(id);
          expect(record?.childLimit).toEqual(stored);
          expect(record?.isChildSession).toBeUndefined();
        }
        const listed = await store.getForWorkspace(WORKSPACE);
        expect(listed.map((m) => m.sessionId).sort()).toEqual(['fresh', 'known']);
      },
    );

    it('create with a limit does not list a record that is marked as a child', async () => {
      await store.createChild('lane', WORKSPACE, 'lane');
      await store.create('lane', WORKSPACE, 'lane', 'created', undefined,
        undefined, undefined, undefined, limit);

      expect((await store.get('lane'))?.childLimit).toEqual(limit);
      expect(await store.getForWorkspace(WORKSPACE)).toEqual([]);
      const all = await store.getForWorkspace(WORKSPACE, true);
      expect(all.map((m) => m.sessionId)).toEqual(['lane']);
    });

    it('keeps the limit when a plain create runs at the same time as setChildLimit', async () => {
      // The create's read is slow and the limit write is queued right behind
      // it. Were the read made before the write queue, the limit write would
      // create the record in between, and the create would write a second
      // fresh record over it and announce it as created a second time.
      const realGet = store.get.bind(store);
      let slowed = false;
      jest.spyOn(store, 'get').mockImplementation(async (id: string) => {
        const record = await realGet(id);
        if (!slowed) {
          slowed = true;
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        return record;
      });
      const kinds: string[] = [];
      const stop = store.onMetadataChanged((payload) =>
        kinds.push(`${payload.kind}:${payload.sessionId}`),
      );
      const [created, outcome] = await Promise.all([
        store.create('race', WORKSPACE, 'chat'),
        store.setChildLimit('race', limit, {
          workspaceId: WORKSPACE,
          name: 'child',
        }),
      ]);
      stop();
      jest.restoreAllMocks();
      // The create ran first, so the limit write found its record and kept
      // the name; one record was created, once.
      expect(outcome).toBe('written');
      expect(kinds).toEqual(['created:race']);
      const record = await store.get('race');
      expect(record?.childLimit).toEqual(limit);
      expect(record?.name).toBe('chat');
      expect(record?.createdAt).toBe(created.createdAt);
    });

    it('create adds a given limit to a record that has none, and keeps an existing one', async () => {
      await store.create('plain', WORKSPACE, 'chat');
      await store.create('plain', WORKSPACE, 'chat', 'created', undefined,
        undefined, undefined, undefined, limit);
      expect((await store.get('plain'))?.childLimit).toEqual(limit);
      await store.create('plain', WORKSPACE, 'chat', 'created', undefined,
        undefined, undefined, undefined, { ...limit, level: 'plan' });
      expect((await store.get('plain'))?.childLimit).toEqual(limit);
    });

    it('keeps the first limit when create is given and a record has one', async () => {
      await store.setChildLimit('c', limit, {
        workspaceId: WORKSPACE,
        name: 'child',
      });
      const outcome = await store.setChildLimit(
        'c',
        { ...limit, level: 'plan' },
        { workspaceId: WORKSPACE, name: 'other' },
      );

      expect(outcome).toBe('kept');
      expect((await store.get('c'))?.childLimit).toEqual(limit);
    });

    it('keeps the limit when the chat flow later creates the same session', async () => {
      await store.setChildLimit('c', limit, {
        workspaceId: WORKSPACE,
        name: 'child',
      });

      await store.create('c', WORKSPACE, 'Chat name');

      const record = await store.get('c');
      expect(record?.childLimit).toEqual(limit);
      expect(record?.isChildSession).toBeUndefined();
      const listed = await store.getForWorkspace(WORKSPACE);
      expect(listed.map((m) => m.sessionId)).toEqual(['c']);
    });

    it('keeps the first limit and leaves the record unchanged', async () => {
      await store.createChild('c', WORKSPACE, 'child');
      await store.setChildLimit('c', limit);
      const before = await store.get('c');

      const outcome = await store.setChildLimit('c', {
        ...limit,
        level: 'plan',
        writableRoot: '/elsewhere',
      });

      expect(outcome).toBe('kept');
      expect(await store.get('c')).toEqual(before);
    });

    it('keeps the limit across save without it, rename and touch', async () => {
      await store.createChild('c', WORKSPACE, 'child');
      await store.setChildLimit('c', limit);
      const current = (await store.get('c')) as NonNullable<
        Awaited<ReturnType<typeof store.get>>
      >;

      await store.save({ ...current, childLimit: undefined, name: 'saved' });
      expect((await store.get('c'))?.childLimit).toEqual(limit);
      await store.rename('c', 'Renamed');
      expect((await store.get('c'))?.childLimit).toEqual(limit);
      await store.touch('c');
      expect((await store.get('c'))?.childLimit).toEqual(limit);
    });

    it('does not replace the limit through save with a different one', async () => {
      await store.createChild('c', WORKSPACE, 'child');
      await store.setChildLimit('c', limit);
      const current = (await store.get('c')) as NonNullable<
        Awaited<ReturnType<typeof store.get>>
      >;

      await store.save({
        ...current,
        childLimit: { ...limit, level: 'unlimited' },
      });

      expect((await store.get('c'))?.childLimit).toEqual(limit);
    });
  });
});

// ---------------------------------------------------------------------------
// Plane PTAH-32 guard: a session whose workspace is not the active one must
// not be written into the active workspace's store, where neither list shows
// it. It is kept in memory and persisted once its workspace is active again.
// ---------------------------------------------------------------------------

describe('SessionMetadataStore — sessions of an inactive workspace', () => {
  const WS_A = '/workspace/a';
  const WS_B = '/workspace/b';

  function routedStorage() {
    const stores = new Map([
      [WS_A, createMockStateStorage()],
      [WS_B, createMockStateStorage()],
    ]);
    let active = WS_A;
    const current = () =>
      stores.get(active) as ReturnType<typeof createMockStateStorage>;
    const storage = {
      get: <T>(key: string, fallback?: T) => current().get<T>(key, fallback),
      update: (key: string, value: unknown) => current().update(key, value),
      keys: () => current().keys(),
      getActiveWorkspacePath: () => active,
      getStorageForWorkspace: (path: string) => stores.get(path),
    };
    return {
      storage,
      stores,
      activate: (path: string) => {
        active = path;
      },
    };
  }

  function sessionIds(value: unknown): string[] {
    const items = Array.isArray(value)
      ? value
      : ((value as { items?: unknown[] } | undefined)?.items ?? []);
    return (items as Array<{ sessionId: string }>).map((m) => m.sessionId);
  }

  it('keeps a session created for an inactive workspace out of the active store', async () => {
    const routed = routedStorage();
    const store = new SessionMetadataStore(
      routed.storage as never,
      asLogger(createMockLogger()),
    );
    routed.activate(WS_B);

    await store.create('sess-a', WS_A, 'Started in A');

    expect(
      sessionIds(routed.stores.get(WS_B)?.__state.entries.get(METADATA_KEY)),
    ).not.toContain('sess-a');
    await expect(store.get('sess-a')).resolves.toMatchObject({
      workspaceId: WS_A,
      name: 'Started in A',
    });
  });

  it('applies later writes in memory instead of dropping them', async () => {
    const routed = routedStorage();
    const store = new SessionMetadataStore(
      routed.storage as never,
      asLogger(createMockLogger()),
    );
    routed.activate(WS_B);
    await store.create('sess-a', WS_A, 'Started in A');

    await store.saveResumeState('sess-a', {
      workingDirectory: `${WS_A}/.worktrees/fix`,
      resumableSdkSubagents: [],
    });

    await expect(store.get('sess-a')).resolves.toMatchObject({
      workingDirectory: `${WS_A}/.worktrees/fix`,
    });
  });

  it('lists and persists the session once its workspace is active again', async () => {
    const routed = routedStorage();
    const store = new SessionMetadataStore(
      routed.storage as never,
      asLogger(createMockLogger()),
    );
    routed.activate(WS_B);
    await store.create('sess-a', WS_A, 'Started in A');

    routed.activate(WS_A);
    const listed = await store.getForWorkspace(WS_A);
    expect(listed.map((m) => m.sessionId)).toEqual(['sess-a']);

    await store.flush();
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      sessionIds(routed.stores.get(WS_A)?.__state.entries.get(METADATA_KEY)),
    ).toContain('sess-a');
    expect(
      sessionIds(routed.stores.get(WS_B)?.__state.entries.get(METADATA_KEY)),
    ).not.toContain('sess-a');
  });

  it('writes normally for an unregistered workspace path, as before', async () => {
    const routed = routedStorage();
    const store = new SessionMetadataStore(
      routed.storage as never,
      asLogger(createMockLogger()),
    );

    await store.create('sess-x', '/not/registered', 'Odd path');

    expect(
      sessionIds(routed.stores.get(WS_A)?.__state.entries.get(METADATA_KEY)),
    ).toContain('sess-x');
  });

  it('forgets a deleted session that was kept in memory', async () => {
    const routed = routedStorage();
    const store = new SessionMetadataStore(
      routed.storage as never,
      asLogger(createMockLogger()),
    );
    routed.activate(WS_B);
    await store.create('sess-a', WS_A, 'Started in A');

    await store.delete('sess-a');

    await expect(store.get('sess-a')).resolves.toBeNull();
    routed.activate(WS_A);
    await expect(store.getForWorkspace(WS_A)).resolves.toEqual([]);
  });
});

describe('Codex metadata identity', () => {
  const threadId = SessionId.from('12345678-1234-4234-8234-123456789abc');
  const workspaceId =
    process.platform === 'win32' ? 'C:\\Work\\Project\\' : '/work/project/';
  const canonicalWorkspace =
    process.platform === 'win32' ? 'c:/work/project' : '/work/project';
  const execution: Extract<
    SessionRuntimeIdentity,
    { runtime: 'codex-app-server' }
  > = {
    version: 1,
    sessionId: threadId,
    runtime: 'codex-app-server',
    providerId: 'openai-codex',
    workspaceId,
    codex: { normalizedHome: '/home/codex' },
  };

  function fixture(async = false) {
    const storage = createMockStateStorage();
    const asyncStorage: IAsyncStateStorage = {
      ...storage,
      getAsync: async <T>(key: string, fallback?: T) =>
        storage.get<T>(key, fallback),
      readJsonSequence: (): AsyncIterable<never> => {
        throw new Error('Unused sequence read');
      },
      replaceJsonSequence: async () => {
        throw new Error('Unused sequence write');
      },
    };
    return {
      storage,
      store: new SessionMetadataStore(
        async ? asyncStorage : storage,
        asLogger(createMockLogger()),
      ),
    };
  }

  it.each([
    ['openai-codex', 'cli-sign-in'],
    ['codex-api', 'api-key'],
  ])('restores %s before the first turn', async (providerId, credentialKind) => {
    const { store, storage } = fixture(true);
    await store.updateCodexExecution(threadId, () => ({ ...execution, providerId }));
    await store.rename(threadId, 'before first turn');
    for (let restart = 0; restart < 2; restart++) {
      const reopened = new SessionMetadataStore(storage, asLogger(createMockLogger()));
      const row = await reopened.get(threadId);
      expect(row).toMatchObject({ providerId, credentialKind, codexExecution: { providerId } });
      expect(row?.codexUsageCheckpoint).toBeUndefined();
    }
  });

  const legacy = {
    sessionId: threadId, workspaceId, name: 'legacy', createdAt: 1, lastActiveAt: 2,
    totalCost: null, totalTokens: { input: 0, output: 0 },
    providerId: execution.providerId, codexExecution: { ...execution, workspaceId: canonicalWorkspace },
  };
  const checkpoint = new CodexSessionUsageOwner(threadId, 'native-root').serialize();

  it.each(['subscription', 'api-key'])('keeps original %s seed evidence through the cache', async billingMode => {
    const { storage, store } = fixture();
    const providerSessionSeed = { providerId: 'openai-codex', billingMode, key: 'SENTINEL_ONLY' };
    await storage.update(METADATA_KEY, [{ ...legacy, providerSessionSeed }]);
    const cache = await initializeSessionRuntimeIdentityLookup(store, asLogger(createMockLogger()));
    expect(cache.lookup(threadId)?.persisted?.providerId)
      .toBe(billingMode === 'api-key' ? 'codex-api' : 'openai-codex');
    cache.dispose();
    await store.rename(threadId, 'renamed');
    expect(JSON.stringify(await store.get(threadId))).not.toContain('SENTINEL_ONLY');
  });

  it('requires independent evidence for a legacy system thread and a connection for new threads', async () => {
    const { storage, store } = fixture();
    const codexExecution = { ...legacy.codexExecution, providerId: 'codex' };
    await expect(store.updateCodexExecution(threadId, () => codexExecution))
      .rejects.toMatchObject({ code: 'invalid-identity' });
    const row = { ...legacy, providerId: 'codex', codexExecution };
    await storage.update(METADATA_KEY, [row]);
    await expect(store.get(threadId)).rejects.toMatchObject({ code: 'invalid-identity' });
    await storage.update(METADATA_KEY, [{
      ...row, codexUsageCheckpoint: { ...checkpoint, billingMode: 'subscription' },
    }]);
    expect((await store.get(threadId))?.providerId).toBe('openai-codex');
  });

  it('projects a compatible checkpoint before live comparison and preserves the stored binding', async () => {
    const records = createMockSessionRecordRepository();
    await records.upsert(toSessionRecordInput({
      ...legacy, codexUsageCheckpoint: { ...checkpoint, billingMode: 'api-key' },
    }));
    const store = new SessionMetadataStore(createMockStateStorage(), asLogger(createMockLogger()), records);
    const live = { ...legacy.codexExecution, providerId: 'codex-api' };
    const cache = await initializeSessionRuntimeIdentityLookup(store, asLogger(createMockLogger()));
    const persisted = cache.lookup(threadId)?.persisted;
    cache.dispose();
    expect(persisted).toEqual(live);
    expect(resolveSessionRuntimeIdentity({ lookup: () => ({ live, persisted }) }, threadId)).toEqual(live);
    expect(() => resolveSessionRuntimeIdentity({
      lookup: () => ({ live: legacy.codexExecution, persisted }),
    }, threadId)).toThrow('identity-mismatch');
    await store.updateCodexExecution(threadId, current => {
      expect(current).toEqual(live);
      return live;
    });
    await store.rename(threadId, 'resumed');
    await store.incrementCodexMessageCount(threadId);
    await store.updateCodexTurnDuration(threadId, { completedMs: 1, turnMs: 0 });
    await expect(store.updateCodexUsageCheckpoint(threadId, { ...checkpoint, billingMode: 'subscription' }))
      .rejects.toMatchObject({ code: 'invalid-identity' });
    await store.updateCodexUsageCheckpoint(threadId, checkpoint);
    const raw = (await records.get(threadId))?.detail;
    expect(raw).toMatchObject({
      providerId: 'openai-codex', codexExecution: legacy.codexExecution,
      codexUsageCheckpoint: { billingMode: 'api-key' },
    });
    expect(raw).not.toHaveProperty('credentialKind');
    expect((await store.get(threadId))?.codexExecution).toEqual(live);
    await expect(store.updateCodexExecution(threadId, () => execution))
      .rejects.toMatchObject({ code: 'binding-change' });
  });

  it.each([
    {},
    { codexUsageCheckpoint: checkpoint },
    { codexUsageCheckpoint: { ...checkpoint, billingMode: 'unknown' } },
  ])('keeps legacy sign-in available beside a refused session (case %#)', async evidence => {
    const { storage, store } = fixture();
    const refused = SessionId.create();
    await storage.update(METADATA_KEY, [{
      ...legacy, sessionId: refused, providerId: 'codex-api', credentialKind: 'cli-sign-in',
      codexExecution: { ...legacy.codexExecution, sessionId: refused, providerId: 'codex-api' },
    }, { ...legacy, ...evidence }]);
    expect((await store.getForWorkspace(workspaceId)).map(row => row.sessionId)).toContain(threadId);
    await expect(store.get(refused)).rejects.toMatchObject({ code: 'invalid-identity' });
    expect((await store.get(threadId))?.codexExecution).toEqual(legacy.codexExecution);
    const cache = await initializeSessionRuntimeIdentityLookup(store, asLogger(createMockLogger()));
    try {
      expect(() => cache.lookup(refused)).toThrow('Cannot resume this session');
      expect(cache.lookup(threadId)?.persisted).toEqual(legacy.codexExecution);
    } finally {
      cache.dispose();
    }
  });

  it.each([
    { codexUsageCheckpoint: { ...checkpoint, billingMode: 'api-key', sessionId: 'other' } },
    { codexUsageCheckpoint: { ...checkpoint, billingMode: 'api-key', sessionId: 'other' },
      codexExecution: { ...legacy.codexExecution, sessionId: 'other' } },
    { codexUsageCheckpoint: { ...checkpoint, billingMode: 'api-key' }, credentialKind: 'cli-sign-in' },
    { codexUsageCheckpoint: { ...checkpoint, billingMode: 'SENTINEL_ONLY' } },
  ])('refuses invalid or conflicting legacy billing (case %#) without leaking evidence', async evidence => {
    const storage = createMockStateStorage();
    const logger = createMockLogger();
    await storage.update(METADATA_KEY, [{ ...legacy, ...evidence }]);
    const store = new SessionMetadataStore(storage, asLogger(logger));
    await expect(store.get(threadId)).rejects.toMatchObject({ code: 'invalid-identity' });
    const cache = await initializeSessionRuntimeIdentityLookup(store, asLogger(logger));
    expect(() => cache.lookup(threadId)).toThrow(/^(Invalid session credential evidence|Cannot resume this session)\./);
    cache.dispose();
    expect(JSON.stringify([logger.debug.mock.calls, logger.info.mock.calls,
      logger.warn.mock.calls, logger.error.mock.calls])).not.toContain('SENTINEL_ONLY');
  });

  describe('API-key spend attribution (issue #1583)', () => {
    const OWNER = 'codex-api#unknown:0123456789abcdef';
    const turn = (owner: CodexSessionUsageOwner) =>
      owner.accept({
        threadId: 'native-root', turnId: 'turn-1', timestamp: 1, terminalState: 'failed',
        total: { uncachedInputTokens: 5, outputTokens: 2, cacheReadTokens: 3,
          cacheCreationTokens: 0, reasoningOutputTokens: 0, totalTokens: 10 },
        last: { uncachedInputTokens: 5, outputTokens: 2, cacheReadTokens: 3,
          cacheCreationTokens: 0, reasoningOutputTokens: 0, totalTokens: 10 },
        accepted: true, resetOrStale: false, epoch: 0,
        cacheSemanticsAmbiguous: false, lastExceedsTotal: false, diagnostics: [],
      });
    async function capture(attribution?: Parameters<
      SessionMetadataStore['updateCodexUsageCheckpoint']
    >[3]) {
      const ledger = new LaneSpendLedgerService(createMockStateStorage(), createMockLogger());
      const contributions: Array<Record<string, unknown>> = [];
      const store = new SessionMetadataStore(
        createMockStateStorage(), asLogger(createMockLogger()), undefined, undefined, undefined,
        { recordUsage: (value) => {
          contributions.push(value as unknown as Record<string, unknown>);
          return ledger.recordUsage(value);
        } },
      );
      await store.updateCodexExecution(threadId, () => ({
        ...execution,
        providerId: attribution?.billingMode === 'api-key' ? 'codex-api' : 'openai-codex',
      }));
      const owner = new CodexSessionUsageOwner(threadId, 'native-root');
      turn(owner);
      await store.updateCodexUsageCheckpoint(threadId, owner.serialize(), undefined, attribution);
      await ledger.flush();
      return { contributions, spend: await ledger.readSpend(OWNER) };
    }

    it('an API-key home writes an owner-attributed ledger row', async () => {
      const { contributions, spend } = await capture({
        billingMode: 'api-key',
        ownerKey: OWNER,
        accountRef: 'profile-api',
      });

      expect(contributions).toHaveLength(1);
      expect(contributions[0]).toMatchObject({
        producer: 'codex-checkpoint', providerId: 'codex-api', billingMode: 'api-key', ownerKey: OWNER,
        accountRef: 'profile-api',
      });
      expect(spend.cumulative).toMatchObject({ inputTokens: 5, outputTokens: 2, cacheReadTokens: 3 });
    });

    it('an unpriced Codex model stays unpriced, never a zero cost', async () => {
      const { contributions, spend } = await capture({ billingMode: 'api-key', ownerKey: OWNER });

      expect(contributions[0]).toMatchObject({
        totalCostMicroUsd: null,
        totalCostAuthority: 'unpriced',
        models: [expect.objectContaining({ knownCostMicroUsd: null, costAuthority: 'unpriced' })],
      });
      expect(spend.cumulative).toMatchObject({ pricedEvents: 0, unpricedEvents: 1 });
      expect(spend.coverage).toBe('none');
    });

    it.each([
      ['subscription', 'profile-a'],
      ['subscription', 'ambient:0123456789abcdef'],
      ['subscription', 'ambient'],
      ['unknown', 'profile-b'],
    ] as const)('keeps the %s account %s without a spend owner', async (billingMode, accountRef) => {
      const { contributions } = await capture({ billingMode, accountRef });
      expect(contributions).toHaveLength(1);
      expect(contributions[0]).toMatchObject({ producer: 'codex-checkpoint', accountRef });
      expect(contributions[0]).not.toHaveProperty('ownerKey');
    });

    it('a ChatGPT-subscription home writes no ledger row and no owner', async () => {
      const { contributions, spend } = await capture({ billingMode: 'subscription', ownerKey: OWNER });

      expect(contributions[0]).toMatchObject({ billingMode: 'subscription' });
      expect(contributions[0]).not.toHaveProperty('accountRef');
      expect(contributions[0]).not.toHaveProperty('ownerKey');
      expect(spend.cumulative).toMatchObject({ pricedEvents: 0, unpricedEvents: 0, inputTokens: 0 });
    });

    it.each([
      ['an unknown billing mode', { billingMode: 'unknown' as const }],
      ['no attribution (an older caller)', undefined],
    ])('%s leaves the row unattributed, as before', async (_label, attribution) => {
      const { contributions, spend } = await capture(attribution);

      expect(contributions[0]).not.toHaveProperty('billingMode');
      expect(contributions[0]).not.toHaveProperty('ownerKey');
      expect(spend.cumulative?.unpricedEvents).toBe(0);
    });
  });

  it('stores a duration-only write beside the checkpoint without touching usage', async () => {
    const contributions: unknown[] = [];
    const { storage } = fixture();
    const store = new SessionMetadataStore(
      storage, asLogger(createMockLogger()), undefined, undefined, undefined,
      { recordUsage: (value) => { contributions.push(value); } },
    );
    await store.updateCodexExecution(threadId, () => execution);
    const owner = new CodexSessionUsageOwner(threadId, 'native-root');
    await store.updateCodexUsageCheckpoint(threadId, owner.serialize());
    const before = await store.get(threadId);
    const sunk = contributions.length;
    await store.updateCodexTurnDuration(threadId, { completedMs: 0, turnId: 'turn-1', turnMs: 7_000 });
    // A shorter replay keeps the stored time.
    await store.updateCodexTurnDuration(threadId, { completedMs: 0, turnId: 'turn-1', turnMs: 2_000 });
    const row = await store.get(threadId);
    expect(row?.codexTurnDuration).toEqual({ completedMs: 0, turnId: 'turn-1', turnMs: 7_000 });
    expect(row?.codexUsageCheckpoint).toEqual(before?.codexUsageCheckpoint);
    expect(row?.totalCost).toEqual(before?.totalCost);
    expect(row?.totalTokens).toEqual(before?.totalTokens);
    expect(contributions).toHaveLength(sunk);
    // Reopen: a new store over the same storage restores the time.
    const reloaded = new SessionMetadataStore(storage, asLogger(createMockLogger()));
    const saved = await reloaded.get(threadId);
    expect(saved?.codexTurnDuration?.turnMs).toBe(7_000);
    const restored = CodexSessionUsageOwner.restore(
      threadId, 'native-root', saved?.codexUsageCheckpoint,
    );
    restored.restoreDuration(saved?.codexTurnDuration);
    expect(restored.snapshot().durationMs).toBe(7_000);
  });

  it('accepts a duration-only write for a native session with no checkpoint yet', async () => {
    const { storage, store } = fixture();
    await store.updateCodexExecution(threadId, () => execution);
    expect((await store.get(threadId))?.codexUsageCheckpoint).toBeUndefined();
    await store.updateCodexTurnDuration(threadId, { completedMs: 0, turnId: 'turn-1', turnMs: 3_000 });
    const reloaded = new SessionMetadataStore(storage, asLogger(createMockLogger()));
    const row = await reloaded.get(threadId);
    expect(row?.codexUsageCheckpoint).toBeUndefined();
    expect(row?.codexTurnDuration).toEqual({ completedMs: 0, turnId: 'turn-1', turnMs: 3_000 });
  });

  it('refuses a duration-only write for a session that is not native Codex', async () => {
    const { store } = fixture();
    await expect(store.updateCodexTurnDuration(
      SessionId.from('77777777-7777-4777-8777-777777777777'),
      { completedMs: 0, turnMs: 1 },
    )).rejects.toThrow('non-native');
  });

  it('stores Codex turn time beside the checkpoint and never lowers it', async () => {
    const { storage, store } = fixture();
    await store.updateCodexExecution(threadId, () => execution);
    const owner = new CodexSessionUsageOwner(threadId, 'native-root');
    owner.recordTurnDuration('turn-1', 4_000);
    await store.updateCodexUsageCheckpoint(threadId, owner.serialize(), owner.serializeDuration());
    const row = await store.get(threadId);
    expect(row?.codexTurnDuration).toEqual({ completedMs: 0, turnId: 'turn-1', turnMs: 4_000 });
    expect(row?.codexUsageCheckpoint).not.toHaveProperty('duration');
    // A stale or replayed write with a shorter time keeps the stored one.
    await store.updateCodexUsageCheckpoint(threadId, owner.serialize(),
      { completedMs: 0, turnId: 'turn-1', turnMs: 1_000 });
    expect((await store.get(threadId))?.codexTurnDuration?.turnMs).toBe(4_000);
    // A write without a duration (an older caller) keeps it as well.
    await store.updateCodexUsageCheckpoint(threadId, owner.serialize());
    expect((await store.get(threadId))?.codexTurnDuration?.turnMs).toBe(4_000);
    owner.recordTurnDuration('turn-2', 500);
    await store.updateCodexUsageCheckpoint(threadId, owner.serialize(), owner.serializeDuration());
    const reloaded = new SessionMetadataStore(storage, asLogger(createMockLogger()));
    const saved = await reloaded.get(threadId);
    expect(saved?.codexTurnDuration).toEqual({ completedMs: 4_000, turnId: 'turn-2', turnMs: 500 });
    // A later unrelated metadata write keeps the turn time.
    await reloaded.updateCodexExecution(threadId, () => execution);
    expect((await reloaded.get(threadId))?.codexTurnDuration?.completedMs).toBe(4_000);
  });

  it('persists a native usage checkpoint and restores sidebar totals after reload', async () => {
    const { storage, store } = fixture();
    const apiExecution = { ...execution, providerId: 'codex-api' };
    await store.updateCodexExecution(threadId, () => apiExecution);
    expect((await store.get(threadId))?.totalCost).toBeNull();
    const owner = new CodexSessionUsageOwner(threadId, 'native-root');
    await store.updateCodexUsageCheckpoint(threadId, owner.serialize());
    expect((await store.get(threadId))?.totalCost).toBeNull();
    owner.accept({
      threadId: 'native-root', turnId: 'turn-1', timestamp: 1, terminalState: 'failed',
      total: { uncachedInputTokens: 5, outputTokens: 2, cacheReadTokens: 3,
        cacheCreationTokens: 1, reasoningOutputTokens: 0, totalTokens: 11 },
      last: { uncachedInputTokens: 5, outputTokens: 2, cacheReadTokens: 3,
        cacheCreationTokens: 1, reasoningOutputTokens: 0, totalTokens: 11 },
      accepted: true, resetOrStale: false, epoch: 0,
      cacheSemanticsAmbiguous: false, lastExceedsTotal: false, diagnostics: [],
    });
    await store.updateCodexUsageCheckpoint(threadId, owner.serialize());
    const contributions: Array<{ eventKey: string; totalCostMicroUsd: number | null; executorType?: string | null }> = [];
    const reloaded = new SessionMetadataStore(
      storage, asLogger(createMockLogger()), undefined, undefined, undefined,
      { recordUsage: (value) => { contributions.push(value); } },
    );
    const row = await reloaded.get(threadId);
    expect(row?.totalTokens).toEqual({ input: 9, output: 2 });
    expect(row?.totalCost).toBeNull();
    expect(row?.codexUsageCheckpoint).toEqual(owner.serialize());
    await reloaded.updateCodexExecution(threadId, () => apiExecution);
    expect((await reloaded.get(threadId))?.totalTokens).toEqual({ input: 9, output: 2 });
    expect((await reloaded.get(threadId))?.totalCost).toBeNull();
    owner.recordTurnPrice({ totalCost: 0.0001, costBasis: 'estimated' });
    await reloaded.updateCodexUsageCheckpoint(threadId, owner.serialize());
    expect((await reloaded.get(threadId))?.totalCost).toBe(0.0001);
    expect(contributions.at(-1)).toMatchObject({
      executorType: 'session',
      eventKey: expect.stringContaining('#price#100'),
      totalCostMicroUsd: 100,
    });
    owner.recordTurnPrice({ totalCost: 0.0001, costBasis: 'estimated' });
    await reloaded.updateCodexUsageCheckpoint(threadId, owner.serialize());
    expect(contributions.at(-1)).toMatchObject({
      eventKey: expect.stringContaining('#price#200'),
      totalCostMicroUsd: 100,
    });
    expect(contributions.at(-2)?.eventKey).not.toBe(contributions.at(-1)?.eventKey);
    const priced = owner.serialize();
    if (!priced.pricing) throw new Error('Expected priced checkpoint');
    await expect(reloaded.updateCodexUsageCheckpoint(threadId, {
      ...priced, pricing: { ...priced.pricing, knownCost: 0,
        segments: priced.pricing.segments?.map((segment) => ({ ...segment, knownCost: 0 })) },
    })).rejects.toMatchObject({ code: 'usage-regression' });
    const nextCounters = { uncachedInputTokens: 10, outputTokens: 4,
      cacheReadTokens: 3, cacheCreationTokens: 1,
      reasoningOutputTokens: 0, totalTokens: 18 };
    owner.accept({
      threadId: 'native-root', turnId: 'turn-2', timestamp: 2,
      terminalState: 'completed', total: nextCounters, last: nextCounters,
      accepted: true, resetOrStale: false, epoch: 0,
      cacheSemanticsAmbiguous: false, lastExceedsTotal: false, diagnostics: [],
    });
    owner.recordTurnPrice({ totalCost: 0.0002,
      costBasis: 'covered-by-subscription' });
    await expect(reloaded.updateCodexUsageCheckpoint(threadId, owner.serialize()))
      .rejects.toMatchObject({ code: 'invalid-identity' });
    expect((await reloaded.get(threadId))?.totalCost).toBe(0.0002);
  });

  it('stores a recoverable partial orphan checkpoint without a false regression', async () => {
    const { store } = fixture();
    await store.updateCodexExecution(threadId, () => execution);
    const owner = new CodexSessionUsageOwner(threadId, 'native-root');
    const counts = { uncachedInputTokens: 5, outputTokens: 0, cacheReadTokens: 0,
      cacheCreationTokens: 0, reasoningOutputTokens: 0, totalTokens: 5 };
    owner.accept({ threadId: 'child', parentThreadId: 'missing', turnId: 'turn',
      total: counts, last: counts, timestamp: 1, terminalState: 'completed',
      accepted: true, resetOrStale: false, epoch: 0,
      cacheSemanticsAmbiguous: false, lastExceedsTotal: false, diagnostics: [] });
    await store.updateCodexUsageCheckpoint(threadId, owner.serialize());
    expect((await store.get(threadId))?.codexUsageCheckpoint).toEqual(owner.serialize());
    expect((await store.get(threadId))?.totalCost).toBeNull();
  });

  it('rejects older checkpoints and preserves a newer checkpoint on stale ordinary save', async () => {
    const { store } = fixture();
    await store.updateCodexExecution(threadId, () => execution);
    const staleRow = await store.get(threadId);
    if (!staleRow) throw new Error('Missing Codex row');
    const owner = new CodexSessionUsageOwner(threadId, 'native-root');
    const base = { uncachedInputTokens: 5, outputTokens: 1, cacheReadTokens: 0,
      cacheCreationTokens: 0, reasoningOutputTokens: 0, totalTokens: 6 };
    owner.accept({ threadId: 'native-root', turnId: 'turn', total: base, last: base,
      timestamp: 1, terminalState: 'none', accepted: true, resetOrStale: false,
      epoch: 0, cacheSemanticsAmbiguous: false, lastExceedsTotal: false, diagnostics: [] });
    const older = owner.serialize();
    await store.updateCodexUsageCheckpoint(threadId, older);
    const higher = { ...base, uncachedInputTokens: 8, totalTokens: 9 };
    owner.accept({ threadId: 'native-root', turnId: 'turn', total: higher, last: higher,
      timestamp: 2, terminalState: 'completed', accepted: true, resetOrStale: false,
      epoch: 0, cacheSemanticsAmbiguous: false, lastExceedsTotal: false, diagnostics: [] });
    await store.updateCodexUsageCheckpoint(threadId, owner.serialize());
    await expect(store.updateCodexUsageCheckpoint(threadId, older)).rejects.toMatchObject({
      code: 'usage-regression',
    });
    await store.save({ ...staleRow, codexUsageCheckpoint: older, name: 'Renamed' });
    const saved = await store.get(threadId);
    expect(saved?.name).toBe('Renamed');
    expect(saved?.codexUsageCheckpoint).toEqual(owner.serialize());
    expect(saved?.totalTokens).toEqual({ input: 8, output: 1 });
  });

  it.each([false, true])(
    'persists normalized thread identity and preserves it on ordinary save (async=%s)',
    async (asyncStorage) => {
      const { storage, store } = fixture(asyncStorage);
      await store.updateCodexExecution(threadId, () => execution);
      const row = await store.get(threadId);
      expect(row).toMatchObject({
        sessionId: threadId,
        workspaceId,
        codexExecution: { ...execution, workspaceId: canonicalWorkspace },
      });
      expect(row).not.toHaveProperty('accountBinding');
      if (!row) throw new Error('Missing Codex row');
      const { codexExecution: omitted, ...ordinary } = row;
      expect(omitted).toBeDefined();
      await store.save({ ...ordinary, name: 'Renamed' });
      await store.rename(threadId, 'Renamed again');
      expect((await store.get(threadId))?.codexExecution).toEqual(omitted);
      expect(storage.get(METADATA_KEY)).toBeDefined();
    },
  );

  it.each([false, true])(
    'persists native start lineage through the Codex write and keeps it immutable (async=%s)',
    async (asyncStorage) => {
      const { store } = fixture(asyncStorage);
      await store.withCodexStartLineage(['/true-parent'], () =>
        store.updateCodexExecution(threadId, () => execution),
      );
      expect((await store.get(threadId))?.pluginConfigAncestorRoots).toEqual(['/true-parent']);

      await store.withCodexStartLineage(['/wrong-parent'], () =>
        store.updateCodexExecution(threadId, () => execution),
      );
      expect((await store.get(threadId))?.pluginConfigAncestorRoots).toEqual(['/true-parent']);
    },
  );

  it('does not replace native roots when a stale legacy upgrade follows resume', async () => {
    const { store } = fixture();
    await store.withCodexStartLineage(['/true-parent'], () =>
      store.updateCodexExecution(threadId, () => execution),
    );
    await expect(
      store.upgradeLegacyPluginConfigAncestorRoots(threadId, ['/derived-parent']),
    ).resolves.toEqual({ status: 'valid', roots: ['/true-parent'] });
    expect((await store.get(threadId))?.pluginConfigAncestorRoots).toEqual(['/true-parent']);
  });

  it('keeps concurrent native start lineage scoped to each thread', async () => {
    const { store } = fixture();
    const otherId = SessionId.from('87654321-4321-4321-8321-cba987654321');
    await Promise.all([
      store.withCodexStartLineage(['/parent-a'], () =>
        store.updateCodexExecution(threadId, () => execution),
      ),
      store.withCodexStartLineage(['/parent-b'], () =>
        store.updateCodexExecution(otherId, () => ({ ...execution, sessionId: otherId })),
      ),
    ]);
    expect((await store.get(threadId))?.pluginConfigAncestorRoots).toEqual(['/parent-a']);
    expect((await store.get(otherId))?.pluginConfigAncestorRoots).toEqual(['/parent-b']);
  });

  it.each([false, true])(
    'preserves child references across runtime updates (async=%s)',
    async (asyncStorage) => {
      const { store } = fixture(asyncStorage);
      await store.updateCodexExecution(threadId, () => execution);
      await store.addCliSession(threadId, cliRef());
      await store.updateCodexExecution(threadId, (current) => {
        if (!current) throw new Error('Missing runtime binding');
        return current;
      });
      expect((await store.get(threadId))?.cliSessions).toEqual([cliRef()]);
    },
  );

  it.each([false, true])(
    'uses a trimmed native title on first save and replaces an id placeholder (async=%s)',
    async (asyncStorage) => {
      const { store } = fixture(asyncStorage);
      await store.updateCodexExecution(threadId, () => execution, undefined, '  First title  ');
      expect((await store.get(threadId))?.name).toBe('First title');

      await store.rename(threadId, threadId);
      await store.updateCodexExecution(threadId, () => execution, undefined, '  New title  ');
      expect((await store.get(threadId))?.name).toBe('New title');
    },
  );

  it.each([false, true])('increments native visible messages from a legacy record without a count (async=%s)', async (asyncStorage) => {
    const { store } = fixture(asyncStorage);
    await store.updateCodexExecution(threadId, () => execution);
    expect((await store.get(threadId))?.codexMessageCount).toBeUndefined();
    await Promise.all([
      store.incrementCodexMessageCount(threadId),
      store.incrementCodexMessageCount(threadId),
    ]);
    expect((await store.get(threadId))?.codexMessageCount).toBe(4);
    expect((await store.getForWorkspace(canonicalWorkspace))[0]?.codexMessageCount).toBe(4);
  });

  it('refuses to count messages for a Claude session', async () => {
    const { store } = fixture();
    await store.create(threadId, workspaceId, 'Claude');
    await expect(store.incrementCodexMessageCount(threadId)).rejects.toBeInstanceOf(CodexSessionMetadataError);
    expect((await store.get(threadId))?.codexMessageCount).toBeUndefined();
  });

  it.each([false, true])(
    'preserves a user rename and ignores empty native titles (async=%s)',
    async (asyncStorage) => {
      const { store } = fixture(asyncStorage);
      await store.updateCodexExecution(threadId, () => execution, undefined, '   ');
      expect((await store.get(threadId))?.name).toBe(threadId);

      await store.rename(threadId, 'My renamed chat');
      await store.updateCodexExecution(threadId, () => execution, undefined, 'Later title');
      expect((await store.get(threadId))?.name).toBe('My renamed chat');
    },
  );

  it('never converts a legacy row, including malformed account rows', async () => {
    const { store, storage } = fixture();
    await store.create(threadId, WORKSPACE, 'Legacy');
    await expect(
      store.updateCodexExecution(threadId, () => execution),
    ).rejects.toThrow('legacy');
    const row = await store.get(threadId);
    storage.__state.seed(METADATA_KEY, [{ ...row, accountBinding: {} }]);
    await expect(
      store.updateCodexExecution(threadId, () => execution),
    ).rejects.toThrow('legacy');
  });

  it('keeps a malformed account row and a Codex row listed across async index rebuilds', async () => {
    const { store, storage } = fixture(true);
    storage.__state.seed(METADATA_KEY, {
      schemaVersion: 1,
      items: [
        {
          sessionId: 'legacy',
          name: 'Legacy',
          workspaceId: canonicalWorkspace,
          createdAt: 1,
          lastActiveAt: 1,
          totalCost: 0,
          totalTokens: { input: 0, output: 0 },
          accountBinding: {},
        },
      ],
    });
    await store.updateCodexExecution(threadId, () => execution);
    await store.updateCodexExecution(threadId, (current) => {
      if (!current) throw new Error('Missing binding');
      return current;
    });
    expect((await store.getAll()).map((row) => row.sessionId)).toEqual([
      'legacy',
      threadId,
    ]);
    expect(storage.get<{ items: unknown[] }>(METADATA_KEY)?.items).toHaveLength(
      2,
    );
    expect((await store.getAll())[0]).toHaveProperty('accountBinding', {});
    expect(await store.get(threadId)).not.toHaveProperty('accountBinding');
  });

  it('serializes updates and rejects rebinding without poisoning the queue', async () => {
    const { store } = fixture();
    const first = store.updateCodexExecution(threadId, () => execution);
    const second = store.updateCodexExecution(threadId, (current) => {
      expect(current?.workspaceId).toBe(canonicalWorkspace);
      if (!current) throw new Error('Missing binding');
      return current;
    });
    await Promise.all([first, second]);
    await expect(
      store.updateCodexExecution(threadId, (current) => ({
        ...current!,
        providerId: 'other',
      })),
    ).rejects.toThrow('binding');
    await store.updateCodexExecution(threadId, () => execution);
    await expect(store.updateProvider(threadId, 'other')).rejects.toThrow(
      'binding',
    );
  });

  it('rejects normal-save runtime writes, mismatched thread ids, and invalid homes', async () => {
    const { store } = fixture();
    await store.create('legacy', WORKSPACE, 'Legacy');
    const row = await store.get('legacy');
    if (!row) throw new Error('Missing legacy row');
    await expect(
      store.save({ ...row, codexExecution: execution }),
    ).rejects.toThrow('updateCodexExecution');
    await expect(
      store.updateCodexExecution(
        SessionId.from('99999999-9999-4999-8999-999999999999'),
        () => execution,
      ),
    ).rejects.toThrow('identity');
    await expect(
      store.updateCodexExecution(threadId, () => ({
        ...execution,
        transcript: [],
      })),
    ).rejects.toThrow('identity');
    await expect(
      store.updateCodexExecution(threadId, () => ({
        ...execution,
        codex: { normalizedHome: 'relative' },
      })),
    ).rejects.toThrow('identity');
  });

  it('writes the global repository under the native thread id', async () => {
    const upsert = jest.fn().mockResolvedValue(undefined);
    const records: jest.Mocked<ISessionRecordRepository> = {
      listAll: jest.fn().mockResolvedValue([]),
      get: jest.fn().mockResolvedValue(null),
      upsert,
      delete: jest.fn().mockResolvedValue(undefined),
      listForWorkspace: jest.fn().mockResolvedValue([]),
      hasMigrationSource: jest.fn().mockResolvedValue(false),
      recordMigrationSource: jest.fn().mockResolvedValue(undefined),
    };
    const store = new SessionMetadataStore(
      createMockStateStorage(),
      asLogger(createMockLogger()),
      records,
    );
    await store.updateCodexExecution(threadId, () => execution);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: threadId,
        workspacePath: workspaceId,
        detail: expect.objectContaining({
          codexExecution: { ...execution, workspaceId: canonicalWorkspace },
        }),
      }),
    );
    expect(upsert.mock.calls[0][0].detail).not.toHaveProperty('accountBinding');
  });

  it.each([false, true])(
    'preserves resume state and tokens while clearing unverified cost (async=%s)',
    async (asyncStorage) => {
      const { store } = fixture(asyncStorage);
      await store.updateCodexExecution(threadId, () => execution);
      const row = await store.get(threadId);
      if (!row) throw new Error('Missing Codex row');
      await store.save({
        ...row,
        totalCost: 7,
        totalTokens: { input: 23, output: 41 },
      });
      await store.saveResumeState(threadId, {
        workingDirectory: '/work/project/worktree',
        resumableSdkSubagents: [],
      });
      await store.updateCodexExecution(threadId, () => execution);
      expect(await store.get(threadId)).toMatchObject({
        workingDirectory: '/work/project/worktree',
        resumableSdkSubagents: [],
        totalCost: null,
        totalTokens: { input: 23, output: 41 },
      });
    },
  );

  it('emits created and updated only after durable writes', async () => {
    const { store, storage } = fixture(true);
    const writeCounts: number[] = [];
    const changed = jest.fn(() => {
      writeCounts.push(storage.update.mock.calls.length);
    });
    const unsubscribe = store.onMetadataChanged(changed);
    await store.updateCodexExecution(threadId, () => execution);
    await store.updateCodexExecution(threadId, () => execution);
    expect(changed.mock.calls).toHaveLength(2);
    expect(writeCounts[0]).toBeGreaterThan(0);
    expect(writeCounts[1]).toBeGreaterThan(writeCounts[0]);
    expect(changed).toHaveBeenNthCalledWith(1, {
      kind: 'created',
      sessionId: threadId,
      workspaceId,
    });
    expect(changed).toHaveBeenNthCalledWith(2, {
      kind: 'updated',
      sessionId: threadId,
      workspaceId,
    });
    unsubscribe();
  });

  it.each([false, true])(
    'lists Windows paths regardless of casing and separators (async=%s)',
    async (asyncStorage) => {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: 'win32' });
      try {
        const { store } = fixture(asyncStorage);
        const callerPath = 'C:/Work/Project';
        await store.updateCodexExecution(threadId, () => ({
          ...execution,
          workspaceId: callerPath,
        }));
        expect(await store.get(threadId)).toMatchObject({
          workspaceId: callerPath,
          codexExecution: { workspaceId: 'c:/work/project' },
        });
        expect((await store.getForWorkspace(callerPath))[0]?.sessionId).toBe(
          threadId,
        );
        expect(
          (await store.getForWorkspace('C:\\WORK\\Project\\')).map(
            (row) => row.sessionId,
          ),
        ).toEqual([threadId]);
        expect(
          (await store.getForWorkspace('c:/work/project')).map(
            (row) => row.sessionId,
          ),
        ).toEqual([threadId]);
      } finally {
        if (platform) Object.defineProperty(process, 'platform', platform);
      }
    },
  );

  it('lists a mixed-case Windows caller path through the records repository', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const records = createMockSessionRecordRepository();
      const store = new SessionMetadataStore(
        createMockStateStorage(),
        asLogger(createMockLogger()),
        records,
      );
      const callerPath = 'C:/Work/Project';
      await store.updateCodexExecution(threadId, () => ({
        ...execution,
        workspaceId: callerPath,
      }));
      expect(records.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          workspacePath: callerPath,
          detail: expect.objectContaining({
            workspaceId: callerPath,
            codexExecution: expect.objectContaining({
              workspaceId: 'c:/work/project',
            }),
          }),
        }),
      );
      expect((await store.getForWorkspace(callerPath))[0]?.sessionId).toBe(
        threadId,
      );
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });

  it('preserves a stored caller path and repairs a legacy normalized-key path', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const callerPath = 'C:/Work/Project';
      const { store } = fixture();
      await store.updateCodexExecution(threadId, () => ({
        ...execution,
        workspaceId: callerPath,
      }));
      await store.updateCodexExecution(threadId, () => ({
        ...execution,
        workspaceId: 'c:/work/project',
      }));
      expect((await store.get(threadId))?.workspaceId).toBe(callerPath);

      const { store: legacyStore } = fixture();
      await legacyStore.updateCodexExecution(threadId, () => ({
        ...execution,
        workspaceId: 'c:/work/project',
      }));
      await legacyStore.updateCodexExecution(threadId, () => ({
        ...execution,
        workspaceId: callerPath,
      }));
      expect((await legacyStore.get(threadId))?.workspaceId).toBe(callerPath);
      expect((await legacyStore.getForWorkspace(callerPath))[0]?.sessionId).toBe(
        threadId,
      );
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });

  it.each(['D:/Other/Project', 'relative/project'])(
    'replaces a %s stored workspace path with the caller path',
    async (storedPath) => {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: 'win32' });
      try {
        const callerPath = 'C:/Work/Project';
        const { store, storage } = fixture();
        await store.updateCodexExecution(threadId, () => ({
          ...execution,
          workspaceId: callerPath,
        }));
        const row = await store.get(threadId);
        if (!row) throw new Error('Missing Codex row');
        storage.__state.seed(METADATA_KEY, [
          { ...row, workspaceId: storedPath },
        ]);

        const reloaded = new SessionMetadataStore(
          storage,
          asLogger(createMockLogger()),
        );
        await reloaded.updateCodexExecution(threadId, () => ({
          ...execution,
          workspaceId: callerPath,
        }));
        expect((await reloaded.get(threadId))?.workspaceId).toBe(callerPath);
        expect((await reloaded.getForWorkspace(callerPath))[0]?.sessionId).toBe(
          threadId,
        );
      } finally {
        if (platform) Object.defineProperty(process, 'platform', platform);
      }
    },
  );

  it('preserves an existing POSIX caller path for the same workspace', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      const { store } = fixture();
      await store.updateCodexExecution(threadId, () => ({
        ...execution,
        workspaceId: '/Work/Project/',
      }));
      await store.updateCodexExecution(threadId, () => ({
        ...execution,
        workspaceId: '/Work/Project',
      }));
      expect((await store.get(threadId))?.workspaceId).toBe('/Work/Project/');
      expect((await store.get(threadId))?.codexExecution?.workspaceId).toBe(
        '/Work/Project',
      );
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });

  it('rejects a Codex write to inactive storage with unavailable-storage', async () => {
    const storage = createMockStateStorage();
    const routed = {
      ...storage,
      getActiveWorkspacePath: () => '/another-workspace',
      getStorageForWorkspace: () => storage,
    };
    const store = new SessionMetadataStore(
      routed,
      asLogger(createMockLogger()),
    );
    await expect(
      store.updateCodexExecution(threadId, () => execution),
    ).rejects.toMatchObject({
      name: 'CodexSessionMetadataError',
      code: 'unavailable-storage',
    });
    expect(storage.update).not.toHaveBeenCalled();
  });

  it('exposes stable error codes for identity and direct-write refusals', async () => {
    const { store } = fixture();
    await expect(
      store.updateCodexExecution(
        SessionId.from('99999999-9999-4999-8999-999999999999'),
        () => execution,
      ),
    ).rejects.toMatchObject({
      name: 'CodexSessionMetadataError',
      code: 'invalid-identity',
    });
    await store.create(threadId, WORKSPACE, 'Legacy');
    await expect(
      store.updateCodexExecution(threadId, () => execution),
    ).rejects.toBeInstanceOf(CodexSessionMetadataError);
    await expect(
      store.updateCodexExecution(threadId, () => execution),
    ).rejects.toMatchObject({ code: 'legacy-conversion' });
    const row = await store.get(threadId);
    if (!row) throw new Error('Missing legacy row');
    await expect(
      store.save({ ...row, codexExecution: execution }),
    ).rejects.toMatchObject({ code: 'direct-runtime-write' });
  });

  it('propagates durable identity write failures', async () => {
    const { storage, store } = fixture(true);
    const changed = jest.fn();
    store.onMetadataChanged(changed);
    storage.update.mockRejectedValueOnce(new Error('disk unavailable'));
    await expect(
      store.updateCodexExecution(threadId, () => execution),
    ).rejects.toThrow('disk unavailable');
    expect(changed).not.toHaveBeenCalled();
  });
});
