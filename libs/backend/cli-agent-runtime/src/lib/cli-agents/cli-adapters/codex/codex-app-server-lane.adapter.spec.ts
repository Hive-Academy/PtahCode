import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  assertCodexApiExecutableSupported,
  assertCodexSpawnAllowed,
  bindCodexSpawnGate,
  buildCodexExecutionProfile,
  CodexPreTurnConfigRejectedError,
  CodexUnsupportedMethodError,
  type ApprovalSink,
  type CodexAccountProbeResult,
  type CodexContext,
  type CodexExecutionProfile,
  type CodexExecutionProfileInput,
  type CodexModelInfo,
  type CodexRuntimeEvent,
  type CodexThreadIdentity,
  type CodexTurnInput,
  type CodexTurnReceipt,
} from '@ptah-extension/codex-runtime';
import type {
  CliOutputSegment,
  ProviderAccountBinding,
} from '@ptah-extension/shared';
import { Logger } from '@ptah-extension/vscode-core';
import type { CliCommandOptions } from '../cli-adapter.interface';
import { laneTurnInputContractViolations } from '../../testing/lane-turn-input-contract';
import {
  CodexAppServerLaneAdapter,
  CodexLaneResumeIdentityError,
  CodexLaneWriterConflictError,
  type CodexApiCredentialSource,
  type CodexLaneIdentityStore,
  type CodexLaneProfileResolver,
  type CodexLaneRuntimeProvider,
} from './codex-app-server-lane.adapter';
import type { CodexLaneBinaryProbe } from './codex-app-server-lane-binary';
import type {
  CodexLaneCredentialProbe,
  CodexLaneCredentialStatus,
} from './codex-app-server-lane-auth';
import type { CodexLaneProfileInput } from './codex-lane-profile';
import { essentialLaneSession } from './codex-app-server-lane-rejection';
import { resolveCliLanePolicy } from '../../cli-lane-policy-resolver';
import { translateLaneSpawnPolicy } from '../../lane-spawn-policy';
import {
  CodexLaneWriteDacDeniedError,
  CodexLaneWriteDacPreflight,
} from './codex-lane-write-dac-preflight';
import { CODEX_LANE_STARTUP_TIMEOUT_MS } from './codex-app-server-lane-startup';
import * as discovery from './codex-user-mcp-servers';

jest.mock('@ptah-extension/codex-runtime', () => ({
  ...jest.requireActual('@ptah-extension/codex-runtime'),
  assertCodexApiExecutableSupported: jest.fn(),
}));

const paths = {
  platform: 'posix' as const,
  baseDirectory: '/',
  entries: {
    '/home': { kind: 'missing' as const },
    '/work': { kind: 'directory' as const, realpath: '/work' },
  },
};

const MCP_TOKEN = 't'.repeat(43);

function options(
  overrides: Partial<CliCommandOptions> = {},
): CliCommandOptions {
  return {
    task: 'write report',
    workingDirectory: '/work',
    agentId: 'lane-1',
    mcpPort: 51820,
    mcpToken: MCP_TOKEN,
    ...overrides,
  };
}

function lane(): CodexLaneProfileInput {
  return {
    permissionLevel: 'ask',
    identity: {
      contextId: 'lane-context',
      normalizedHome: '/home',
      providerId: 'openai-codex',
      workspaceId: 'work',
      model: 'gpt-test',
    },
    config: {
      variant: 'first-turn',
      workingDirectory: '/work',
      autoCompactTokens: 120000,
      toolOutputTokenLimit: 2500,
      webSearch: true,
      userMcpServerNames: ['user-server'],
    },
  };
}

class FakeContext implements CodexContext {
  readonly turnPermissionLevel = 'ask' as const;
  readonly identity: CodexThreadIdentity;
  readonly inputs: CodexTurnInput[] = [];
  readonly readBillingMode = jest.fn(
    async (): Promise<'api-key' | 'subscription' | 'unknown'> =>
      this.identity.providerId === 'codex-api' ? 'api-key' : 'subscription',
  );
  readonly close = jest.fn(async () => undefined);
  readonly resolveSkillCommand = jest
    .fn<Promise<CodexTurnInput['skill']>, [string]>()
    .mockResolvedValue(undefined);
  readonly listSkillCommands = jest
    .fn<Promise<readonly string[]>, [cwd?: string, timeoutMs?: number]>()
    .mockResolvedValue([]);
  readonly reportedSettings = jest.fn(
    (): { model: string | null; effort: string | null } => ({
      model: null,
      effort: null,
    }),
  );
  models: CodexModelInfo[] = [];
  private readonly queue: CodexRuntimeEvent[] = [];
  private wake: () => void = () => undefined;
  private ended = false;
  private turnNumber = 0;

  constructor(profile: CodexExecutionProfile, resume?: CodexThreadIdentity) {
    this.identity = resume ?? {
      threadId: 'thread-1',
      contextId: profile.contextId,
      processGeneration: 1,
      normalizedHome: profile.normalizedHome,
      workspaceId: profile.workspaceId,
      providerId: profile.providerId,
      ...(profile.providerId === 'codex-api'
        ? { apiTransport: 'env-key' as const }
        : {}),
      profileFingerprint: profile.profileFingerprint,
    };
  }

  async listModels() {
    return this.models;
  }
  async *events(signal: AbortSignal): AsyncIterable<CodexRuntimeEvent> {
    while (!signal.aborted && !this.ended) {
      if (this.queue.length === 0) {
        await new Promise<void>((resolve) => {
          const onAbort = () => resolve();
          this.wake = () => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          };
          signal.addEventListener('abort', onAbort, { once: true });
        });
      }
      if (signal.aborted || this.ended) return;
      const event = this.queue.shift();
      if (event) yield event;
    }
  }
  async startTurn(input: CodexTurnInput): Promise<CodexTurnReceipt> {
    this.inputs.push(input);
    this.turnNumber += 1;
    return {
      threadId: this.identity.threadId,
      turnId: `turn-${this.turnNumber}`,
      revision: this.turnNumber,
    };
  }
  async steer(input: CodexTurnInput): Promise<CodexTurnReceipt> {
    this.inputs.push(input);
    return {
      threadId: this.identity.threadId,
      turnId: `turn-${this.turnNumber}`,
      revision: this.turnNumber,
    };
  }
  async interrupt() {
    return false;
  }
  async updateNextTurn() {
    return { timing: 'nextTurn' as const, revision: 1 };
  }
  async compact() {
    return undefined;
  }
  push(event: CodexRuntimeEvent): void {
    this.queue.push(event);
    this.wake();
  }
  endEvents(): void {
    this.ended = true;
    this.wake();
  }
  event(turnId: string, sequence: number, part: EventPart): void {
    this.push({
      ...part,
      contextId: this.identity.contextId,
      processGeneration: this.identity.processGeneration,
      threadId: this.identity.threadId,
      turnId,
      sequence,
    } as CodexRuntimeEvent);
  }
}

type EventPart = CodexRuntimeEvent extends infer Event
  ? Event extends CodexRuntimeEvent
    ? Omit<
        Event,
        'contextId' | 'processGeneration' | 'threadId' | 'turnId' | 'sequence'
      >
    : never
  : never;

describe('default Codex lane account probe', () => {
  it.each([' custom-codex-home ', undefined])(
    'resolves the default account home with CODEX_HOME set to %s',
    async (configuredHome) => {
      const previous = process.env['CODEX_HOME'];
      if (configuredHome === undefined) delete process.env['CODEX_HOME'];
      else process.env['CODEX_HOME'] = configuredHome;
      try {
        const h = harness(undefined, undefined, undefined, true);
        h.runtime.probeAccount = jest.fn(
          async (): Promise<CodexAccountProbeResult> => ({
            source: 'provider-cli',
            checkedAt: 1,
            status: 'signed-in',
            account: { type: 'chatgpt' },
          }),
        );
        await expect(h.adapter.ensureTokensFresh()).resolves.toBe(true);
        expect(h.runtime.probeAccount).toHaveBeenCalledWith(
          '/bin/codex',
          configuredHome
            ? resolve(configuredHome.trim())
            : join(homedir(), '.codex'),
          undefined,
        );
      } finally {
        if (previous === undefined) delete process.env['CODEX_HOME'];
        else process.env['CODEX_HOME'] = previous;
      }
    },
  );

  it.each([
    ['signed-in', true],
    ['signed-out', false],
    ['unavailable', false],
  ] as const)('handles %s without opening a lane', async (status, expected) => {
    const h = harness(undefined, '/account-home', undefined, true);
    h.runtime.probeAccount = jest.fn(
      async (): Promise<CodexAccountProbeResult> => {
        const metadata = { source: 'provider-cli', checkedAt: 1 } as const;
        return status === 'unavailable'
          ? { ...metadata, status, stage: 'request' }
          : { ...metadata, status, account: { type: 'chatgpt' } };
      },
    );
    await expect(h.adapter.ensureTokensFresh()).resolves.toBe(expected);
    expect(h.runtime.probeAccount).toHaveBeenCalledWith(
      '/bin/codex',
      '/account-home',
      undefined,
    );
    expect(h.runtime.open).not.toHaveBeenCalled();
  });
});

function harness(
  configure?: (context: FakeContext, attempt: number) => void,
  home?: string,
  homeResolver: () => Promise<string | undefined> = async () => home,
  useDefaultProbe = false,
) {
  let context: FakeContext | undefined;
  const contexts: FakeContext[] = [];
  let openedProfile: CodexExecutionProfile | undefined;
  let approvalSink: ApprovalSink | undefined;
  let resumeArg: CodexThreadIdentity | undefined;
  let stored: CodexThreadIdentity | undefined;
  const order: string[] = [];
  const profiles: CodexLaneProfileResolver = {
    resolve: jest.fn(async (_options, variant) => {
      const source = lane();
      return {
        lane: { ...source, config: { ...source.config, variant } },
        paths,
      };
    }),
  };
  const identities: CodexLaneIdentityStore = {
    readByThreadId: jest.fn(async () => stored),
    persist: jest.fn(async (identity) => {
      stored = identity;
      order.push('persist');
    }),
  };
  const runtime: CodexLaneRuntimeProvider = {
    probeAccount: async () => ({
      source: 'provider-cli',
      checkedAt: 1,
      status: 'signed-in',
      account: { type: 'chatgpt' },
    }),
    open: jest.fn(async (profile, resume, approvals) => {
      openedProfile = profile;
      resumeArg = resume;
      approvalSink = approvals;
      context = new FakeContext(profile, resume);
      const admit = profile.admitChatDispatch;
      if (admit)
        context.readBillingMode.mockImplementation(async () =>
          (await admit(profile.normalizedHome, profile.providerId))
            ? 'api-key'
            : 'unknown',
        );
      contexts.push(context);
      configure?.(context, contexts.length);
      order.push('open');
      return context;
    }),
    openCatalog: jest.fn(async () => {
      if (!openedProfile) throw new Error('catalog profile unavailable');
      const catalog = new FakeContext(openedProfile);
      configure?.(catalog, 0);
      return catalog;
    }),
  };
  const logger = Object.create(Logger.prototype) as Logger;
  jest.spyOn(logger, 'info').mockImplementation(() => undefined);
  jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  const binary: CodexLaneBinaryProbe = {
    resolve: jest.fn(async () => ({
      path: '/bin/codex',
      version: '0.165.0',
      source: 'installed' as const,
      reason: 'Using installed Codex 0.165.0',
    })),
  };
  const credentials: CodexLaneCredentialProbe = {
    check: jest.fn(async (): Promise<CodexLaneCredentialStatus> => 'fresh'),
  };
  const writers = CodexAppServerLaneAdapter.createWriterRegistry();
  const preflight = {
    check: jest.fn(async (_cwd: string, _mode: string): Promise<void> => {
      order.push('preflight');
    }),
  };
  const createAdapter = (
    providerId: 'openai-codex' | 'codex-api' = 'openai-codex',
    source?: CodexApiCredentialSource,
  ) =>
    new CodexAppServerLaneAdapter(
      runtime,
      profiles,
      identities,
      logger,
      binary,
      useDefaultProbe ? undefined : credentials,
      homeResolver,
      writers,
      preflight,
      providerId,
      source,
    );
  const adapter = createAdapter();
  return {
    adapter,
    createAdapter,
    runtime,
    profiles,
    identities,
    order,
    contexts,
    binary,
    credentials,
    logger,
    writers,
    preflight,
    get context() {
      if (!context) throw new Error('context not opened');
      return context;
    },
    get profile() {
      if (!openedProfile) throw new Error('profile not opened');
      return openedProfile;
    },
    get approvals() {
      if (!approvalSink) throw new Error('sink not opened');
      return approvalSink;
    },
    get resumeArg() {
      return resumeArg;
    },
    set stored(value: CodexThreadIdentity | undefined) {
      stored = value;
    },
  };
}

async function terminal(
  context: FakeContext,
  turnId = 'turn-1',
  status: 'completed' | 'failed' = 'completed',
): Promise<void> {
  context.event(turnId, 100, {
    type: 'terminal',
    status,
    usage: { inputTokens: 13, outputTokens: 5, cachedInputTokens: 3 },
  });
  await Promise.resolve();
}

/** A launch check that refuses once `grant.active` is set. */
function grantCheck() {
  const grant = { active: false };
  const refusal = new Error('desktop grant active');
  const checkLaunch = jest.fn(() => {
    if (grant.active) throw refusal;
  });
  return { grant, refusal, checkLaunch };
}

describe('explicit Codex provider binding', () => {
  const secret = 'SENTINEL_KEY_9f8a7b';
  const selected = {
    path: '/bin/codex',
    source: 'installed',
    version: '0.177.3',
    reason: 'test',
  } as const;
  const bundledFallback = {
    ...selected,
    path: '/bundle',
    source: 'bundled',
  } as const;
  const gate = jest.mocked(assertCodexApiExecutableSupported);
  const refusal =
    'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.';

  beforeEach(() => {
    gate.mockReset().mockResolvedValue(undefined);
    jest
      .spyOn(discovery, 'readCodexUserMcpServerNames')
      .mockResolvedValue({ names: [], warnings: [] });
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(
    provider: 'openai-codex' | 'codex-api' = 'codex-api',
    configure?: Parameters<typeof harness>[0],
  ) {
    const h = harness(configure);
    const credential = {
      revision: 3,
      materializeEnv: jest.fn(() => ({ PTAH_CODEX_API_KEY: secret })),
    };
    const source = {
      revision: jest.fn(() => 3),
      status: jest
        .fn<ReturnType<CodexApiCredentialSource['status']>, []>()
        .mockResolvedValue('saved'),
      launch: jest.fn(async (_revision: number) => credential),
      isCurrent: jest.fn(async () => true),
    };
    const input = lane();
    jest.mocked(h.profiles.resolve).mockResolvedValue({
      lane: { ...input, identity: { ...input.identity, providerId: provider } },
      paths,
    });
    jest.mocked(h.binary.resolve).mockResolvedValue({
      ...selected,
      selection: { selected, bundledFallback },
    });
    h.profiles.usageRefForHome = jest.fn();
    const probe = jest.spyOn(h.runtime, 'probeAccount');
    return {
      h,
      source,
      credential,
      probe,
      adapter: h.createAdapter(provider, source),
    };
  }

  it('reports only fixed failure classes and distinguishes a missing key from a failed probe', async () => {
    const { h, source, adapter } = setup();
    jest.mocked(h.binary.resolve).mockResolvedValue(selected);
    gate.mockRejectedValueOnce(new Error(secret));
    expect((await adapter.detect()).codexReason).toBeUndefined();
    expect(gate).toHaveBeenCalledWith(selected, undefined);
    source.status.mockRejectedValueOnce(new Error(secret));
    expect((await adapter.detect()).codexReason).toBeUndefined();
    source.status.mockResolvedValueOnce('missing');
    expect((await adapter.detect()).codexReason).toBe('needs-key');
    expect(jest.mocked(h.logger.warn).mock.calls).toEqual(
      ['binary-gate', 'key-status', 'needs-key'].map((reason) => [
        '[CodexAppServerLaneAdapter] Codex API detection failed',
        { reason },
      ]),
    );
    expect((await adapter.detect()).installed).toBe(true);
  });

  it('requires a saved slot and validates both executables before any store access', async () => {
    const { h, source, probe, adapter } = setup();
    gate.mockRejectedValue(new Error('unsupported'));
    expect(await adapter.detect()).toMatchObject({
      cli: 'codex-api',
      installed: false,
    });
    await expect(adapter.runSdk(options())).rejects.toThrow('unsupported');
    expect(gate).toHaveBeenCalledWith(selected, bundledFallback);
    expect(source.status).not.toHaveBeenCalled();
    expect(source.revision).not.toHaveBeenCalled();
    expect(source.launch).not.toHaveBeenCalled();
    gate.mockResolvedValue(undefined);
    source.status.mockResolvedValueOnce('missing');
    expect((await adapter.detect()).installed).toBe(false);
    expect((await adapter.detect()).installed).toBe(true);
    expect(await adapter.ensureTokensFresh()).toBe(true);
    expect(probe).not.toHaveBeenCalled();
    expect(h.credentials.check).not.toHaveBeenCalled();
    expect(adapter.capabilities().limitReader).toEqual({
      state: 'no-reliable-source',
      reason: 'API key billing has no plan-limit windows.',
    });
  });

  it('refuses legacy subscription login without consulting the Ptah slot', async () => {
    const { h, source, probe, adapter } = setup('openai-codex');
    probe.mockResolvedValue({
      source: 'provider-cli',
      checkedAt: 1,
      status: 'signed-in',
      account: { type: 'apiKey' },
    });
    await expect(adapter.runSdk(options())).rejects.toThrow(
      'Sign in to Codex with ChatGPT',
    );
    expect(h.runtime.open).not.toHaveBeenCalled();
    for (const method of Object.values(source))
      expect(method).not.toHaveBeenCalled();
  });

  it('revalidates the handle, preserves isolation on rebuild and emits one turn total', async () => {
    const { h, adapter, credential, source, probe } = setup();
    jest
      .mocked(h.runtime.open)
      .mockRejectedValueOnce(
        new CodexPreTurnConfigRejectedError(
          'thread/start',
          'tool_output_token_limit',
        ),
      );
    const handle = await adapter.runSdk(options());
    expect(handle).toMatchObject({
      providerId: 'codex-api',
      usageScope: 'turn',
      outcomeUsageIsTurnTotal: true,
    });
    expect(probe).not.toHaveBeenCalled();
    expect(h.profiles.usageRefForHome).not.toHaveBeenCalled();
    expect(source.launch).toHaveBeenCalledWith(3);
    expect(h.context.identity.apiTransport).toBe('env-key');
    expect(jest.mocked(h.runtime.open).mock.calls).toHaveLength(2);
    for (const [profile, , , , , secrets, launch] of jest.mocked(h.runtime.open)
      .mock.calls) {
      expect(launch?.apiCredential).toBe(credential);
      expect([...secrets]).toEqual([['mcp.ptah.authorization', MCP_TOKEN]]);
      expect(profile.apiProvider?.id).toBe('ptah-api');
      expect(profile.lane?.disabledUserMcpServers).toEqual(['user-server']);
      expect(JSON.stringify(profile)).not.toContain(MCP_TOKEN);
      expect(Object.isFrozen(profile)).toBe(true);
      if (!profile.admitChatDispatch) throw new Error('Missing admission');
      expect(await profile.admitChatDispatch('/other', 'codex-api')).toBe(
        false,
      );
      expect(await profile.admitChatDispatch('/home', 'openai-codex')).toBe(
        false,
      );
      expect(await profile.admitChatDispatch('/home', 'codex-api')).toBe(true);
      source.isCurrent.mockResolvedValueOnce(false);
      expect(await profile.admitChatDispatch('/home', 'codex-api')).toBe(false);
    }
    expect(source.isCurrent).toHaveBeenCalledWith(credential);
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((s) => segments.push(s));
    h.context.event('turn-1', 1, {
      type: 'usage',
      usage: { inputTokens: 2, outputTokens: 1 },
    });
    await terminal(h.context);
    await handle.done;
    expect(segments.filter((s) => s.usageScope === 'turn')).toHaveLength(1);
    expect(credential.materializeEnv).not.toHaveBeenCalled();
    expect(
      JSON.stringify([
        handle,
        h.profile,
        h.context.identity,
        segments,
        jest.mocked(h.logger.warn).mock.calls,
      ]),
    ).not.toContain(secret);
    handle.abort.abort();
  });

  it.each(['openai-codex', 'codex-api'] as const)(
    'checks full %s resume before any probe',
    async (provider) => {
      const { h, adapter, source, probe } = setup(provider);
      const first = await adapter.runSdk(options());
      await terminal(h.context);
      await first.done;
      first.abort.abort();
      const saved = h.context.identity;
      jest.mocked(h.runtime.open).mockClear();
      jest.mocked(h.binary.resolve).mockClear();
      source.launch.mockClear();
      probe.mockClear();
      gate.mockClear();
      const args = options({ resumeSessionId: saved.threadId });
      for (const mismatch of [
        { profileFingerprint: 'wrong' },
        { providerId: 'codex-api', apiTransport: undefined },
        provider === 'codex-api'
          ? { providerId: 'openai-codex', apiTransport: undefined }
          : { providerId: 'codex-api', apiTransport: 'env-key' as const },
        { providerId: 'openai-codex', apiTransport: 'env-key' as const },
      ]) {
        h.stored = { ...saved, ...mismatch };
        await expect(adapter.runSdk(args)).rejects.toThrow(refusal);
      }
      h.stored = saved;
      expect(await adapter.readCodexResumeIdentity(saved.threadId)).toEqual(
        saved,
      );
      for (const fn of [
        gate,
        h.binary.resolve,
        probe,
        source.launch,
        h.runtime.open,
      ])
        expect(fn).not.toHaveBeenCalled();
      const resumed = await adapter.runSdk(args);
      expect(h.resumeArg).toEqual(saved);
      await terminal(h.context);
      await resumed.done;
      resumed.abort.abort();
    },
  );

  it.each(['startTurn', 'steer'] as const)(
    'rechecks a Codex API grant after queued admission for %s',
    async (method) => {
      const g = grantCheck();
      Object.assign(g.refusal, { code: 'DESKTOP_GRANT_ACTIVE' });
      const { h, adapter } = setup('codex-api');
      const handle = await adapter.runSdk(
        options({ checkLaunch: g.checkLaunch }),
      );
      if (method === 'startTurn') {
        await terminal(h.context);
        await handle.done;
      } else {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      let release!: () => void;
      const admission = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered!: () => void;
      const queued = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const submit = h.context[method].bind(h.context);
      jest.spyOn(h.context, method).mockImplementationOnce(async (input) => {
        entered();
        await admission;
        expect(input.beforeSubmit).toEqual(expect.any(Function));
        input.beforeSubmit?.();
        return submit(input);
      });
      const request =
        method === 'steer'
          ? handle.steer?.('queued')
          : handle.continue?.('queued').then((turn) => turn.done);
      const refused = expect(request).rejects.toMatchObject({
        code: 'DESKTOP_GRANT_ACTIVE',
      });
      await queued;
      g.grant.active = true;
      release();
      await refused;
      expect(h.context.inputs).toHaveLength(1);
      expect(h.context.close).not.toHaveBeenCalled();
      expect(handle.supportsContinuation?.()).toBe(true);
      g.grant.active = false;
      if (method === 'steer') {
        await handle.steer?.('retry');
        await terminal(h.context);
        await handle.done;
      } else {
        const next = await handle.continue?.('retry');
        await terminal(h.context, 'turn-2');
        await expect(next?.done).resolves.toBe(0);
      }
      expect(h.context.inputs).toHaveLength(2);
      handle.abort.abort();
    },
  );

  /** Turns the grant on during the account read of the dispatch. */
  function grantOnDispatchRead(
    context: FakeContext,
    grant: { active: boolean },
  ): void {
    const mode =
      context.identity.providerId === 'codex-api' ? 'api-key' : 'subscription';
    context.readBillingMode
      .mockImplementationOnce(async () => mode)
      .mockImplementationOnce(async () => {
        grant.active = true;
        return mode;
      });
  }

  it.each(['openai-codex', 'codex-api'] as const)(
    'starts no turn when the grant starts during the account read of the first %s dispatch',
    async (provider) => {
      const g = grantCheck();
      const { h, adapter } = setup(provider, (context) =>
        grantOnDispatchRead(context, g.grant),
      );
      const handle = await adapter.runSdk(
        options({ checkLaunch: g.checkLaunch }),
      );
      const segments: CliOutputSegment[] = [];
      handle.onSegment?.((segment) => segments.push(segment));
      await expect(handle.done).rejects.toBe(g.refusal);
      expect(h.context.inputs).toHaveLength(0);
      expect(h.context.close).toHaveBeenCalled();
      expect(segments).toContainEqual({
        type: 'error',
        content: 'desktop grant active',
      });
      expect(segments).not.toContainEqual({
        type: 'error',
        content: 'Codex lane turn failed to start.',
      });
    },
  );

  it.each(['openai-codex', 'codex-api'] as const)(
    'keeps the refusal when the grant starts before the %s fallback open of the first turn',
    async (provider) => {
      const g = grantCheck();
      const { h, adapter } = setup(provider, (context, attempt) => {
        if (attempt === 1)
          jest.spyOn(context, 'startTurn').mockImplementationOnce(async () => {
            g.grant.active = true;
            throw new CodexUnsupportedMethodError(
              'turn/start',
              '0.170.0',
              'installed',
            );
          });
      });
      h.runtime.openFallback = jest.fn(
        async (profile) => new FakeContext(profile),
      );
      const handle = await adapter.runSdk(
        options({ checkLaunch: g.checkLaunch }),
      );
      const segments: CliOutputSegment[] = [];
      handle.onSegment?.((segment) => segments.push(segment));
      await expect(handle.done).rejects.toBe(g.refusal);
      expect(h.runtime.openFallback).not.toHaveBeenCalled();
      expect(segments).toContainEqual({
        type: 'error',
        content: 'desktop grant active',
      });
    },
  );

  it.each(['openai-codex', 'codex-api'] as const)(
    'keeps a launched %s lane live when the grant starts before the fallback open of a later turn',
    async (provider) => {
      const g = grantCheck();
      const { h, adapter } = setup(provider);
      h.runtime.openFallback = jest.fn(
        async (profile) => new FakeContext(profile),
      );
      const handle = await adapter.runSdk(
        options({ checkLaunch: g.checkLaunch }),
      );
      await terminal(h.context);
      await handle.done;
      jest.spyOn(h.context, 'startTurn').mockImplementationOnce(async () => {
        g.grant.active = true;
        throw new CodexUnsupportedMethodError(
          'turn/start',
          '0.170.0',
          'installed',
        );
      });
      const segments: CliOutputSegment[] = [];
      handle.onSegment?.((segment) => segments.push(segment));
      const held = await handle.continue?.('held while the agent controls');
      await expect(held?.done).rejects.toBe(g.refusal);
      // Nothing started and nothing closed: the message can wait on the lane.
      expect(h.runtime.openFallback).not.toHaveBeenCalled();
      expect(h.context.close).not.toHaveBeenCalled();
      expect(segments).not.toContainEqual(
        expect.objectContaining({ type: 'error' }),
      );

      // The same lane takes the message once the grant ends.
      g.grant.active = false;
      const retried = await handle.continue?.('held while the agent controls');
      await terminal(h.context, 'turn-2');
      await expect(retried?.done).resolves.toBe(0);
      expect(h.context.inputs).toHaveLength(2);
      expect(h.context.close).not.toHaveBeenCalled();
    },
  );

  it.each(['openai-codex', 'codex-api'] as const)(
    'starts no later %s turn when the grant starts during its account read, and keeps the lane live',
    async (provider) => {
      const g = grantCheck();
      const { h, adapter } = setup(provider);
      const handle = await adapter.runSdk(
        options({ checkLaunch: g.checkLaunch }),
      );
      await terminal(h.context);
      await handle.done;
      // The account read of this turn's dispatch is where the grant starts.
      h.context.readBillingMode.mockImplementationOnce(async () => {
        g.grant.active = true;
        return provider === 'codex-api' ? 'api-key' : 'subscription';
      });
      const segments: CliOutputSegment[] = [];
      handle.onSegment?.((segment) => segments.push(segment));
      const held = await handle.continue?.('held while the agent controls');
      await expect(held?.done).rejects.toBe(g.refusal);
      // The turn was never sent, and the live context stays open.
      expect(h.context.inputs).toHaveLength(1);
      expect(h.context.close).not.toHaveBeenCalled();
      expect(segments).not.toContainEqual(
        expect.objectContaining({ type: 'error' }),
      );
    },
  );

  it.each(['openai-codex', 'codex-api'] as const)(
    'runs no later %s compaction when the grant starts during its account read, and keeps the lane live',
    async (provider) => {
      const g = grantCheck();
      const { h, adapter } = setup(provider);
      const handle = await adapter.runSdk(
        options({ checkLaunch: g.checkLaunch }),
      );
      await terminal(h.context);
      await handle.done;
      const compact = jest.spyOn(h.context, 'compact');
      h.context.readBillingMode.mockImplementationOnce(async () => {
        g.grant.active = true;
        return provider === 'codex-api' ? 'api-key' : 'subscription';
      });
      const held = await handle.continue?.('/compact');
      await expect(held?.done).rejects.toBe(g.refusal);
      expect(compact).not.toHaveBeenCalled();
      expect(h.context.close).not.toHaveBeenCalled();
    },
  );

  describe('refusal of the host spawn gate', () => {
    const hostRefusal = () =>
      Object.assign(new Error('desktop grant active'), {
        errorCode: 'DESKTOP_GRANT_ACTIVE',
      });

    it.each(['openai-codex', 'codex-api'] as const)(
      'keeps the refusal of a %s lane open that the gate stops before beforeSpawn',
      async (provider) => {
        const { h, adapter } = setup(provider);
        const refusal = hostRefusal();
        const release = bindCodexSpawnGate(() => {
          throw refusal;
        });
        h.runtime.open = jest.fn(async () => {
          assertCodexSpawnAllowed();
          throw new Error('Codex context could not be opened');
        });
        try {
          await expect(adapter.runSdk(options())).rejects.toBe(refusal);
        } finally {
          release();
        }
      },
    );

    it.each(['openai-codex'] as const)(
      'keeps the refusal of the account probe of a %s lane that the gate stops',
      async (provider) => {
        const { h, adapter } = setup(provider);
        const refusal = hostRefusal();
        h.runtime.probeAccount = jest.fn(async () => ({
          source: 'provider-cli' as const,
          checkedAt: 1,
          status: 'unavailable' as const,
          stage: 'start' as const,
          refusal,
        }));
        await expect(adapter.runSdk(options())).rejects.toBe(refusal);
        expect(h.runtime.open).not.toHaveBeenCalled();
      },
    );

    it.each(['openai-codex', 'codex-api'] as const)(
      'keeps the refusal of a %s stopped-lane catalog read',
      async (provider) => {
        const { h, adapter } = setup(provider);
        const refusal = hostRefusal();
        const release = bindCodexSpawnGate(() => {
          throw refusal;
        });
        h.runtime.openCatalog = jest.fn(async () => {
          assertCodexSpawnAllowed();
          throw new Error('Codex context could not be opened');
        });
        try {
          await expect(adapter.stoppedLaneCatalog()).rejects.toBe(refusal);
        } finally {
          release();
        }
      },
    );

    it('shows the real open error after a held turn, and does not hold the message again', async () => {
      const g = grantCheck();
      const { h, adapter } = setup('openai-codex');
      h.runtime.openFallback = jest.fn(async () => {
        throw new Error('bundled Codex is missing');
      });
      const handle = await adapter.runSdk(
        options({ checkLaunch: g.checkLaunch }),
      );
      await terminal(h.context);
      await handle.done;
      const unsupported = () =>
        new CodexUnsupportedMethodError('turn/start', '0.170.0', 'installed');
      jest
        .spyOn(h.context, 'startTurn')
        .mockImplementationOnce(async () => {
          g.grant.active = true;
          throw unsupported();
        })
        .mockRejectedValueOnce(unsupported());
      const held = await handle.continue?.('held');
      await expect(held?.done).rejects.toBe(g.refusal);
      expect(h.runtime.openFallback).not.toHaveBeenCalled();

      // The grant ends. The open now fails for its own reason, and that reason
      // reaches the caller instead of the old refusal.
      g.grant.active = false;
      const next = await handle.continue?.('held');
      await expect(next?.done).rejects.toThrow('bundled Codex is missing');
      expect(h.runtime.openFallback).toHaveBeenCalledTimes(1);
      // A real failure is not a held turn: no reopen waits for the next turn.
      const after = await handle.continue?.('again').catch(() => undefined);
      await after?.done.catch(() => undefined);
      expect(h.runtime.openFallback).toHaveBeenCalledTimes(1);
    });

    it.each(['openai-codex', 'codex-api'] as const)(
      'keeps a launched %s lane usable when the grant starts during the reopen of a later turn',
      async (provider) => {
        const g = grantCheck();
        const { h, adapter } = setup(provider);
        let reopened: FakeContext | undefined;
        let calls = 0;
        h.runtime.openFallback = jest.fn(async (profile, identity, ...rest) => {
          calls += 1;
          const options = rest.at(-1) as { beforeSpawn?: () => void };
          // The grant starts after the check before the open and stops the spawn.
          if (calls === 1) g.grant.active = true;
          options.beforeSpawn?.();
          reopened = new FakeContext(profile, identity);
          return reopened;
        });
        const handle = await adapter.runSdk(
          options({ checkLaunch: g.checkLaunch }),
        );
        await terminal(h.context);
        await handle.done;
        jest
          .spyOn(h.context, 'startTurn')
          .mockRejectedValueOnce(
            new CodexUnsupportedMethodError(
              'turn/start',
              '0.170.0',
              'installed',
            ),
          );
        const held = await handle.continue?.('held');
        await expect(held?.done).rejects.toBe(g.refusal);
        expect(handle.supportsContinuation?.()).toBe(true);

        // The grant ends: the next turn opens the thread again and runs.
        g.grant.active = false;
        const next = await handle.continue?.('held');
        if (!reopened) throw new Error('The thread was not reopened');
        await terminal(reopened, 'turn-1');
        await expect(next?.done).resolves.toBe(0);
        expect(reopened.inputs).toHaveLength(1);
        expect(calls).toBe(2);
      },
    );

    /**
     * A launched lane whose reopen after a failed turn start a grant refused,
     * so the next operation has to open the thread again first.
     */
    async function pendingReopenLane(
      onReopen?: (context: FakeContext, beforeSpawn?: () => void) => unknown,
    ) {
      const g = grantCheck();
      const { h, adapter } = setup('openai-codex');
      let reopened: FakeContext | undefined;
      let calls = 0;
      h.runtime.openFallback = jest.fn(async (profile, identity, ...rest) => {
        calls += 1;
        const options = rest.at(-1) as { beforeSpawn?: () => void };
        if (calls === 1) g.grant.active = true;
        options.beforeSpawn?.();
        reopened = new FakeContext(profile, identity);
        await onReopen?.(reopened, options.beforeSpawn);
        return reopened;
      });
      const handle = await adapter.runSdk(
        options({ checkLaunch: g.checkLaunch }),
      );
      await terminal(h.context);
      await handle.done;
      jest
        .spyOn(h.context, 'startTurn')
        .mockRejectedValueOnce(
          new CodexUnsupportedMethodError('turn/start', '0.170.0', 'installed'),
        );
      const held = await handle.continue?.('held');
      await expect(held?.done).rejects.toBe(g.refusal);
      const reopenedContext = (): FakeContext => {
        if (!reopened) throw new Error('The thread was not reopened');
        return reopened;
      };
      return { g, h, handle, reopenedContext, opens: () => calls };
    }

    it.each([false, true])(
      'shares overlapping pending reopens and retries after refusal (%s)',
      async (refuse) => {
        let release!: () => void;
        const waiting = new Promise<void>((resolve) => {
          release = resolve;
        });
        let entered!: () => void;
        const opening = new Promise<void>((resolve) => {
          entered = resolve;
        });
        let attempts = 0;
        const { g, handle, reopenedContext, opens } = await pendingReopenLane(
          async (_context, beforeSpawn) => {
            attempts += 1;
            if (attempts !== 1) return;
            entered();
            await waiting;
            if (refuse) {
              g.grant.active = true;
              // Register the refusal through the same launch check as a spawn.
              beforeSpawn?.();
            }
          },
        );
        g.grant.active = false;
        const pumps = jest.spyOn(FakeContext.prototype, 'events');
        const before = opens();
        const catalog = handle.listTurnOptions?.();
        await opening;
        const next = await handle.continue?.('overlapping');
        // Let the continuation reach ensureOpen while the catalog is opening.
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(opens()).toBe(before + 1);
        if (refuse) {
          const catalogRefused = expect(catalog).rejects.toBe(g.refusal);
          const turnRefused = expect(next?.done).rejects.toBe(g.refusal);
          release();
          await Promise.all([catalogRefused, turnRefused]);
          expect(pumps).not.toHaveBeenCalled();
          expect(handle.supportsContinuation?.()).toBe(true);
          g.grant.active = false;
          await handle.listTurnOptions?.();
          expect(opens()).toBe(before + 2);
        } else {
          release();
          await catalog;
          await terminal(reopenedContext());
          await expect(next?.done).resolves.toBe(0);
        }
        expect(pumps).toHaveBeenCalledTimes(1);
        handle.abort.abort();
      },
    );

    it('opens a lane with a pending reopen again for /compact instead of closing it', async () => {
      const { g, handle, reopenedContext } = await pendingReopenLane();

      // The reopen is still refused: /compact keeps the lane, as a turn does.
      const refused = await handle.continue?.('/compact');
      await expect(refused?.done).rejects.toBe(g.refusal);
      expect(handle.supportsContinuation?.()).toBe(true);

      // The grant ends: /compact opens the thread again, then compacts it.
      g.grant.active = false;
      const compacted = await handle.continue?.('/compact');
      await expect(compacted?.done).resolves.toBe(0);
      expect(reopenedContext().close).not.toHaveBeenCalled();
      expect(handle.supportsContinuation?.()).toBe(true);
    });

    it('opens a lane with a pending reopen again for a skill command', async () => {
      const skill = {
        type: 'skill',
        name: 'session-handoff',
        path: '/skills/session-handoff/SKILL.md',
      } as const;
      const { g, handle, reopenedContext } = await pendingReopenLane(
        (context) => context.resolveSkillCommand.mockResolvedValue(skill),
      );
      // The lookup that needs the reopen is refused by `continue()` itself.
      await expect(handle.continue?.('/session-handoff go')).rejects.toBe(
        g.refusal,
      );
      expect(handle.supportsContinuation?.()).toBe(true);

      g.grant.active = false;
      await handle.continue?.('/session-handoff go');
      expect(reopenedContext().resolveSkillCommand).toHaveBeenCalled();
      expect(reopenedContext().inputs.at(-1)).toMatchObject({ skill });
    });

    it('opens a lane with a pending reopen again for a model or effort change', async () => {
      const { g, handle, reopenedContext } = await pendingReopenLane();
      await expect(handle.applyTurnSettings?.({ model: 'gpt-x' })).rejects.toBe(
        g.refusal,
      );
      expect(handle.supportsContinuation?.()).toBe(true);

      g.grant.active = false;
      const update = jest.spyOn(FakeContext.prototype, 'updateNextTurn');
      await expect(
        handle.applyTurnSettings?.({ model: 'gpt-x' }),
      ).resolves.toMatchObject({ model: 'gpt-x', appliesAt: 'next-turn' });
      expect(update).toHaveBeenCalledWith({ model: 'gpt-x' });
      expect(reopenedContext()).toBeDefined();
    });

    it('opens a lane with a pending reopen again for the turn options', async () => {
      const { g, handle, opens } = await pendingReopenLane();
      await expect(handle.listTurnOptions?.()).rejects.toBe(g.refusal);
      expect(handle.supportsContinuation?.()).toBe(true);
      const attempts = opens();

      g.grant.active = false;
      await expect(handle.listTurnOptions?.()).resolves.toMatchObject({
        commands: expect.any(Array),
      });
      expect(opens()).toBe(attempts + 1);
    });
  });

  it.each(['openai-codex', 'codex-api'] as const)(
    'checks the grant again right before the %s App Server spawns and keeps the refusal',
    async (provider) => {
      const g = grantCheck();
      const { h, adapter } = setup(provider);
      let spawned = false;
      h.runtime.open = jest.fn(async (...args) => {
        const beforeSpawn = args[6]?.beforeSpawn;
        expect(beforeSpawn).toEqual(expect.any(Function));
        // The runtime awaits (executable selection, admission) after the
        // check of the adapter; the grant starts in that window.
        await Promise.resolve();
        g.grant.active = true;
        try {
          beforeSpawn?.();
          spawned = true;
        } catch {
          // The runtime reports its own open error, not the refusal.
        }
        throw new Error('Codex context could not be opened');
      });
      await expect(
        adapter.runSdk(options({ checkLaunch: g.checkLaunch })),
      ).rejects.toBe(g.refusal);
      expect(spawned).toBe(false);
    },
  );

  it.each(['openai-codex', 'codex-api'] as const)(
    'checks the grant before a respawn of a %s lane that already launched',
    async (provider) => {
      const g = grantCheck();
      const { h, adapter } = setup(provider);
      const handle = await adapter.runSdk(
        options({ checkLaunch: g.checkLaunch }),
      );
      await terminal(h.context);
      await handle.done;
      const beforeSpawn = jest.mocked(h.runtime.open).mock.calls[0]?.[6]
        ?.beforeSpawn;
      expect(beforeSpawn).toEqual(expect.any(Function));

      // The lane launched with no grant: its later spawn passes.
      expect(() => beforeSpawn?.()).not.toThrow();
      g.grant.active = true;
      expect(() => beforeSpawn?.()).toThrow(g.refusal);
    },
  );

  it.each(['openai-codex', 'codex-api'] as const)(
    'closes the context when the grant starts before the first %s compaction of a resume',
    async (provider) => {
      const g = grantCheck();
      let compact: jest.SpyInstance | undefined;
      const { h, adapter } = setup(provider, (context, attempt) => {
        if (attempt !== 2) return;
        compact = jest.spyOn(context, 'compact');
        grantOnDispatchRead(context, g.grant);
      });
      const first = await adapter.runSdk(options());
      await terminal(h.context);
      await first.done;
      first.abort.abort();

      const resumed = await adapter.runSdk(
        options({
          resumeSessionId: 'thread-1',
          task: '/compact',
          checkLaunch: g.checkLaunch,
        }),
      );
      const segments: CliOutputSegment[] = [];
      resumed.onSegment?.((segment) => segments.push(segment));
      await expect(resumed.done).rejects.toBe(g.refusal);
      expect(h.contexts).toHaveLength(2);
      expect(compact).toBeDefined();
      expect(compact).not.toHaveBeenCalled();
      expect(h.context.inputs).toHaveLength(0);
      expect(h.context.close).toHaveBeenCalledTimes(1);
      expect(segments).toContainEqual({
        type: 'error',
        content: 'desktop grant active',
      });
    },
  );

  it('closes the lane on revocation before a continuation reaches the child', async () => {
    const { h, adapter, source } = setup();
    const handle = await adapter.runSdk(options());
    await terminal(h.context);
    await handle.done;
    source.isCurrent.mockRejectedValueOnce(new Error(secret));
    const next = await handle.continue?.('next');
    await expect(next?.done).rejects.toThrow('codexApiKeyUnavailable');
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.context.inputs).toHaveLength(1);
  });

  it.each(['discovery', 'profile'])(
    'refuses inherited ptah from %s despite the lane HTTP override',
    async (origin) => {
      const { h, source, adapter } = setup();
      if (origin === 'discovery') {
        jest
          .mocked(discovery.readCodexUserMcpServerNames)
          .mockResolvedValueOnce({ names: ['ptah'], warnings: [] });
      } else {
        const input = lane();
        jest.mocked(h.profiles.resolve).mockResolvedValueOnce({
          lane: {
            ...input,
            identity: { ...input.identity, providerId: 'codex-api' },
            config: { ...input.config, userMcpServerNames: ['ptah'] },
          },
          paths,
        });
      }
      await expect(adapter.runSdk(options())).rejects.toThrow(
        'codexApiConfigRejected',
      );
      expect(h.binary.resolve).not.toHaveBeenCalled();
      expect(source.launch).not.toHaveBeenCalled();
      expect(h.runtime.open).not.toHaveBeenCalled();
    },
  );

  it('refuses incomplete MCP discovery before opening the store', async () => {
    const { h, source, adapter } = setup();
    jest
      .mocked(discovery.readCodexUserMcpServerNames)
      .mockResolvedValueOnce({ names: [], warnings: [secret] });
    await expect(adapter.runSdk(options())).rejects.toThrow(
      'codexApiConfigRejected',
    );
    expect(source.launch).not.toHaveBeenCalled();
    expect(h.runtime.open).not.toHaveBeenCalled();
  });

  it('discards store causes, rejected keys and terminal excerpts', async () => {
    const { h, adapter, source } = setup();
    source.launch.mockRejectedValueOnce(new Error(secret));
    await expect(adapter.runSdk(options())).rejects.toThrow(
      'codexApiKeyUnavailable',
    );
    jest
      .mocked(h.runtime.open)
      .mockRejectedValueOnce(
        new CodexPreTurnConfigRejectedError(
          'thread/start',
          'mcp_servers.' + secret,
        ),
      );
    await expect(adapter.runSdk(options())).rejects.toThrow(
      'codexApiConfigRejected',
    );
    expect(h.runtime.open).toHaveBeenCalledTimes(1);
    const handle = await adapter.runSdk(options());
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((s) => segments.push(s));
    h.context.event('turn-1', 1, {
      type: 'terminal',
      status: 'failed',
      error: { code: 'model_not_found', message: secret, retryable: false },
    });
    await expect(handle.done).rejects.toThrow('Choose a model');
    expect(
      JSON.stringify([
        segments,
        jest.mocked(h.logger.warn).mock.calls,
        jest.mocked(h.logger.error).mock.calls,
      ]),
    ).not.toContain(secret);
  });
});

describe('CodexAppServerLaneAdapter', () => {
  it('opens no runtime when the launch check throws after the setup awaits', async () => {
    const h = harness();
    const refusal = new Error('launch refused');
    await expect(
      h.adapter.runSdk(
        options({
          checkLaunch: () => {
            throw refusal;
          },
        }),
      ),
    ).rejects.toBe(refusal);
    expect(h.binary.resolve).toHaveBeenCalledTimes(1);
    expect(h.runtime.open).not.toHaveBeenCalled();
  });

  it('starts no turn when the grant starts during the Ptah catalog wait', async () => {
    const h = harness();
    const g = grantCheck();
    const probe = {
      get: jest.fn(() => undefined),
      waitFor: jest.fn(async () => undefined),
      waitForCatalog: jest.fn(async () => {
        g.grant.active = true;
        return {
          agentId: 'lane-1',
          port: 51820,
          method: 'tools/list' as const,
          time: Date.now(),
        };
      }),
    };
    await expect(
      h.adapter.runSdk(
        options({ attachmentProbe: probe, checkLaunch: g.checkLaunch }),
      ),
    ).rejects.toBe(g.refusal);
    expect(h.runtime.open).toHaveBeenCalledTimes(1);
    expect(h.context.inputs).toHaveLength(0);
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.writers.has('thread-1')).toBe(false);
  });

  it('opens the current executable when Codex moved after its detection', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(
      options({ binaryPath: '/releases/0.164.0/codex', cliVersion: '0.164.0' }),
    );
    expect(jest.mocked(h.runtime.open).mock.calls[0][3]).toBe('/bin/codex');
    expect(h.logger.info).toHaveBeenCalledWith(
      expect.stringContaining('Codex changed after its detection'),
      { detectedVersion: '0.164.0', version: '0.165.0' },
    );
    await terminal(h.context);
    await expect(handle.done).resolves.toBe(0);
  });

  it('refuses an unavailable skill after the bounded first-turn catalog window', async () => {
    const h = harness();
    const startedAt = Date.now();
    await expect(
      h.adapter.runSdk(options({ task: '/session-handoff summarize' })),
    ).rejects.toMatchObject({
      name: 'LaneTurnInputRefusal',
      message: 'This Codex skill is no longer available or enabled.',
    });
    expect(Date.now() - startedAt).toBeLessThan(6_000);
    expect(h.context.resolveSkillCommand.mock.calls.length).toBeGreaterThan(2);
    expect(h.context.resolveSkillCommand).toHaveBeenCalledWith(
      '/session-handoff summarize',
      { forceReload: true, timeoutMs: 1_500 },
    );
    expect(h.context.inputs).toHaveLength(0);
    expect(h.context.close).toHaveBeenCalledTimes(1);
  }, 10_000);

  it('refuses a failed first-turn skill lookup with a typed error', async () => {
    const h = harness((context, attempt) => {
      if (attempt === 1)
        context.resolveSkillCommand.mockRejectedValue(
          new Error('catalog unavailable'),
        );
    });
    await expect(
      h.adapter.runSdk(options({ task: '/session-handoff' })),
    ).rejects.toMatchObject({
      name: 'LaneTurnInputRefusal',
      message: 'Codex skills are unavailable.',
    });
    expect(h.context.inputs).toHaveLength(0);
    expect(h.context.resolveSkillCommand.mock.calls.length).toBeGreaterThan(1);
    expect(h.context.close).toHaveBeenCalledTimes(1);
  }, 10_000);

  it('retries a transient first-turn skill lookup failure before starting the turn', async () => {
    const skill = {
      type: 'skill',
      name: 'session-handoff',
      path: '/skills/session-handoff/SKILL.md',
    } as const;
    const h = harness((context, attempt) => {
      if (attempt === 1)
        context.resolveSkillCommand
          .mockRejectedValueOnce(new Error('catalog request timed out'))
          .mockResolvedValueOnce(skill);
    });
    const handle = await h.adapter.runSdk(
      options({ task: '/session-handoff summarize' }),
    );
    expect(h.context.resolveSkillCommand).toHaveBeenCalledTimes(2);
    expect(h.context.inputs).toHaveLength(1);
    expect(h.context.inputs[0]).toMatchObject({ skill });
    await terminal(h.context);
    await expect(handle.done).resolves.toBe(0);
    handle.abort.abort();
  });

  it('sends a resolved first-turn slash skill as native input', async () => {
    const skill = {
      type: 'skill',
      name: 'session-handoff',
      path: '/skills/session-handoff/SKILL.md',
    } as const;
    const h = harness((context, attempt) => {
      if (attempt === 1)
        context.resolveSkillCommand.mockResolvedValueOnce(skill);
    });
    const handle = await h.adapter.runSdk(
      options({ task: '/session-handoff summarize' }),
    );
    expect(h.context.inputs).toHaveLength(1);
    expect(h.context.resolveSkillCommand).toHaveBeenCalledWith(
      '/session-handoff summarize',
      { forceReload: true, timeoutMs: 1_500 },
    );
    expect(h.context.inputs[0]).toMatchObject({ skill });
    await terminal(h.context);
    await expect(handle.done).resolves.toBe(0);
    handle.abort.abort();
  });

  it('retries an initially empty first-turn skill catalog before starting the turn', async () => {
    const skill = {
      type: 'skill',
      name: 'session-handoff',
      path: '/skills/session-handoff/SKILL.md',
    } as const;
    const h = harness((context, attempt) => {
      if (attempt === 1)
        context.resolveSkillCommand
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce(skill);
    });
    const handle = await h.adapter.runSdk(
      options({ task: '/session-handoff summarize' }),
    );
    expect(h.context.resolveSkillCommand).toHaveBeenCalledTimes(4);
    expect(h.context.inputs).toHaveLength(1);
    expect(h.context.inputs[0]).toMatchObject({ skill });
    await terminal(h.context);
    await expect(handle.done).resolves.toBe(0);
    handle.abort.abort();
  });

  it('pins the selected home usage reference to the handle', async () => {
    const h = harness();
    h.profiles.usageRefForHome = jest.fn().mockResolvedValue('profile-1');
    const handle = await h.adapter.runSdk(options());
    expect(h.profiles.usageRefForHome).toHaveBeenCalledWith(
      lane().identity.normalizedHome,
    );
    expect(handle.codexUsageRef).toBe('profile-1');
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
  });

  it('fails the launch when the usage reference cannot be resolved', async () => {
    const h = harness();
    h.profiles.usageRefForHome = jest
      .fn()
      .mockRejectedValue(new Error('usage-ref-unavailable'));
    await expect(h.adapter.runSdk(options())).rejects.toThrow(
      'usage-ref-unavailable',
    );
  });

  it('starts a plain first turn without a skill lookup', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options({ task: 'summarize' }));
    expect(h.context.resolveSkillCommand).not.toHaveBeenCalled();
    expect(h.context.inputs).toHaveLength(1);
    await terminal(h.context);
    await expect(handle.done).resolves.toBe(0);
    handle.abort.abort();
  });

  (existsSync('/tmp') ? it : it.skip)(
    'sends an existing leading path as first-turn text after the skill readiness window',
    async () => {
      const h = harness();
      const task = '/tmp contains the generated files. Summarize them.';
      const handle = await h.adapter.runSdk(options({ task }));
      expect(h.context.resolveSkillCommand.mock.calls.length).toBeGreaterThan(
        1,
      );
      expect(h.context.inputs).toHaveLength(1);
      expect(h.context.inputs[0].text).toContain(task);
      expect(h.context.inputs[0].skill).toBeUndefined();
      await terminal(h.context);
      await expect(handle.done).resolves.toBe(0);
      handle.abort.abort();
    },
    10_000,
  );

  (existsSync('/tmp') ? it : it.skip)(
    'retries a first-turn skill miss that matches an existing path',
    async () => {
      const skill = {
        type: 'skill',
        name: 'tmp',
        path: '/skills/tmp/SKILL.md',
      } as const;
      const h = harness((context, attempt) => {
        if (attempt === 1)
          context.resolveSkillCommand
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error('catalog request timed out'))
            .mockResolvedValueOnce(skill);
      });
      const handle = await h.adapter.runSdk(
        options({ task: '/tmp summarize' }),
      );
      expect(h.context.resolveSkillCommand).toHaveBeenCalledTimes(3);
      expect(h.context.inputs).toHaveLength(1);
      expect(h.context.inputs[0]).toMatchObject({ skill });
      await terminal(h.context);
      await expect(handle.done).resolves.toBe(0);
      handle.abort.abort();
    },
  );

  (existsSync('/tmp') ? it : it.skip)(
    'prefers a real slash skill over an existing absolute path',
    async () => {
      const skill = {
        type: 'skill',
        name: 'tmp',
        path: '/skills/tmp/SKILL.md',
      } as const;
      const h = harness((context, attempt) => {
        if (attempt === 1)
          context.resolveSkillCommand.mockResolvedValueOnce(skill);
      });
      const handle = await h.adapter.runSdk(
        options({ task: '/tmp summarize' }),
      );
      expect(h.context.resolveSkillCommand).toHaveBeenCalledTimes(1);
      expect(h.context.inputs[0]).toMatchObject({ skill });
      await terminal(h.context);
      await expect(handle.done).resolves.toBe(0);
      handle.abort.abort();
    },
  );

  it('waits for the Ptah catalog before starting its first turn', async () => {
    const h = harness();
    let releaseCatalog!: () => void;
    let reachedCatalogWait!: () => void;
    const catalogReady = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      reachedCatalogWait = resolve;
    });
    const probe = {
      get: jest.fn(() => undefined),
      waitFor: jest.fn(async () => undefined),
      waitForCatalog: jest.fn(async () => {
        reachedCatalogWait();
        await catalogReady;
        return {
          agentId: 'lane-1',
          port: 51820,
          method: 'tools/list' as const,
          time: Date.now(),
        };
      }),
    };
    const started = h.adapter.runSdk(options({ attachmentProbe: probe }));
    await waiting;
    expect(h.context.inputs).toHaveLength(0);
    releaseCatalog();
    const handle = await started;
    expect(probe.waitForCatalog).toHaveBeenCalledWith(
      'lane-1',
      51820,
      expect.any(Number),
      expect.any(AbortSignal),
    );
    expect(h.context.inputs).toHaveLength(1);
    await terminal(h.context);
    expect(await handle.done).toBe(0);
  });

  it('closes the lane and releases its writer when the Ptah catalog probe rejects', async () => {
    const h = harness();
    const failure = new Error('probe failed');
    const probe = {
      get: jest.fn(() => undefined),
      waitFor: jest.fn(async () => undefined),
      waitForCatalog: jest.fn(async () => {
        throw failure;
      }),
    };
    await expect(
      h.adapter.runSdk(options({ attachmentProbe: probe })),
    ).rejects.toBe(failure);
    expect(h.context.inputs).toHaveLength(0);
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.writers.has('thread-1')).toBe(false);
  });

  it('starts no turn when the manager stops the lane during the Ptah catalog wait', async () => {
    const h = harness();
    const startup = new AbortController();
    let finishWait!: () => void;
    let reachedCatalogWait!: () => void;
    const waiting = new Promise<void>((resolve) => {
      reachedCatalogWait = resolve;
    });
    let waitSignal: AbortSignal | undefined;
    const probe = {
      get: jest.fn(() => undefined),
      waitFor: jest.fn(async () => undefined),
      // Resolves like a timeout, whether or not the signal was honored.
      waitForCatalog: jest.fn(
        (
          _agentId: string,
          _port: number,
          _timeoutMs: number,
          signal?: AbortSignal,
        ) => {
          waitSignal = signal;
          reachedCatalogWait();
          return new Promise<undefined>((resolve) => {
            finishWait = () => resolve(undefined);
          });
        },
      ),
    };
    const started = h.adapter.runSdk(
      options({ attachmentProbe: probe, startupSignal: startup.signal }),
    );
    await waiting;
    startup.abort();
    expect(waitSignal?.aborted).toBe(true);
    finishWait();
    await expect(started).rejects.toThrow(
      'Codex lane aborted before its first turn',
    );
    expect(h.context.inputs).toHaveLength(0);
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.writers.has('thread-1')).toBe(false);
  });

  it('warns and continues when the Ptah catalog does not become ready', async () => {
    const h = harness();
    const probe = {
      get: jest.fn(() => undefined),
      waitFor: jest.fn(async () => undefined),
      waitForCatalog: jest.fn(async () => undefined),
    };
    const handle = await h.adapter.runSdk(options({ attachmentProbe: probe }));
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    expect(h.context.inputs).toHaveLength(1);
    expect(segments).toContainEqual(
      expect.objectContaining({
        type: 'info',
        content:
          'Ptah MCP tool catalog was not ready before the first Codex turn.',
      }),
    );
    await terminal(h.context);
    expect(await handle.done).toBe(0);
  });

  it('offers one authenticated Ptah server and each instruction on spawn and restored resume', async () => {
    const h = harness();
    expect(h.adapter.supportsMcp).toBe(true);
    const first = await h.adapter.runSdk(options());
    const assertDelivery = (openIndex: number) => {
      expect(
        h.profile.mcpServers.filter(({ name }) => name === 'ptah'),
      ).toEqual([
        expect.objectContaining({ authReference: 'mcp.ptah.authorization' }),
      ]);
      expect(jest.mocked(h.runtime.open).mock.calls[openIndex]?.[5]).toEqual(
        new Map([['mcp.ptah.authorization', MCP_TOKEN]]),
      );
      const text = h.profile.developerPrompt + '\n' + h.context.inputs[0].text;
      expect(text.match(/Lane policy id:/g)).toHaveLength(1);
      expect(text.match(/Two-way messaging:/g)).toHaveLength(1);
      expect(text.match(/## Before you exit/g)).toHaveLength(1);
      expect(text).toContain(
        'The host attaches the Ptah MCP server as `ptah`.',
      );
    };
    try {
      assertDelivery(0);
      await terminal(h.context);
      expect(await first.done).toBe(0);
      const resumed = await h
        .createAdapter()
        .runSdk(options({ resumeSessionId: 'thread-1' }));
      try {
        assertDelivery(1);
        await terminal(h.context);
        expect(await resumed.done).toBe(0);
      } finally {
        resumed.abort.abort();
      }
    } finally {
      first.abort.abort();
    }
  });

  it('keeps the Ptah token in the per-open secret map, not the profile', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options());

    expect(h.profile.mcpServers[0]).toMatchObject({
      name: 'ptah',
      authReference: 'mcp.ptah.authorization',
    });
    expect(JSON.stringify(h.profile)).not.toContain(MCP_TOKEN);
    expect(jest.mocked(h.runtime.open).mock.calls[0]?.[5]).toEqual(
      new Map([['mcp.ptah.authorization', MCP_TOKEN]]),
    );
    await terminal(h.context);
    await handle.done;
  });

  it('omits Ptah MCP when no in-memory credential was issued', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options({ mcpToken: undefined }));

    expect(h.profile.mcpServers).toEqual([]);
    expect(jest.mocked(h.runtime.open).mock.calls[0]?.[5]).toEqual(new Map());
    await terminal(h.context);
    await handle.done;
  });

  describe('account check before the lane opens', () => {
    const probed = (body: Record<string, unknown>): CodexAccountProbeResult =>
      ({
        source: 'provider-cli',
        checkedAt: 1,
        ...body,
      }) as CodexAccountProbeResult;

    it('refuses a signed-out account without opening the runtime', async () => {
      const h = harness();
      h.runtime.probeAccount = jest.fn(async () =>
        probed({ status: 'signed-out' }),
      );

      await expect(h.adapter.runSdk(options())).rejects.toThrow(
        'Codex is not signed in',
      );
      expect(h.runtime.probeAccount).toHaveBeenCalledWith(
        '/bin/codex',
        '/home',
        undefined,
      );
      expect(h.runtime.open).not.toHaveBeenCalled();
      expect(h.preflight.check).not.toHaveBeenCalled();
    });

    it('refuses an account whose usage limit is reached', async () => {
      const h = harness();
      h.runtime.probeAccount = jest.fn(async () =>
        probed({
          status: 'signed-in',
          account: { type: 'chatgpt' },
          quota: { ordinaryUsageAllowed: false },
        }),
      );

      await expect(h.adapter.runSdk(options())).rejects.toThrow(
        'Codex usage limit reached',
      );
      expect(h.runtime.open).not.toHaveBeenCalled();
    });

    it.each([['openai-codex', 'chatgpt']] as const)(
      'carries the confirmed %s identity into the lane',
      async (providerId, type) => {
        const h = harness();
        const source = lane();
        jest.mocked(h.profiles.resolve).mockResolvedValue({
          lane: { ...source, identity: { ...source.identity, providerId } },
          paths,
        });
        h.runtime.probeAccount = async () =>
          probed({
            status: 'signed-in',
            account: { type },
            quota: { ordinaryUsageAllowed: true },
          });
        const handle = await h.adapter.runSdk(options());
        expect(handle.providerId).toBe(providerId);
        expect(h.context.identity.providerId).toBe(providerId);
        await terminal(h.context);
        await handle.done;
      },
    );

    it.each([
      ['openai-codex', 'apiKey'],
      ['codex-api', 'chatgpt'],
      ['codex', 'chatgpt'],
      ['openai-codex', undefined],
    ] as const)('blocks %s with account type %s', async (providerId, type) => {
      const h = harness();
      const source = lane();
      jest.mocked(h.profiles.resolve).mockResolvedValue({
        lane: { ...source, identity: { ...source.identity, providerId } },
        paths,
      });
      h.runtime.probeAccount = async () =>
        probed({ status: 'signed-in', account: { type } });
      await expect(h.adapter.runSdk(options())).rejects.toThrow(
        'Codex lane account unavailable',
      );
      expect(h.runtime.open).not.toHaveBeenCalled();
    });

    it('refuses an unconfirmed live account before persisting the lane', async () => {
      const h = harness((context) =>
        context.readBillingMode.mockResolvedValue('unknown'),
      );
      await expect(h.adapter.runSdk(options())).rejects.toThrow(
        'Codex lane account unavailable',
      );
      expect(h.identities.persist).not.toHaveBeenCalled();
      expect(h.context.inputs).toHaveLength(0);
      expect(h.context.close).toHaveBeenCalledTimes(1);
    });

    it('closes a displaced lane without sending the follow-up or losing its saved identity', async () => {
      const h = harness();
      const handle = await h.adapter.runSdk(options());
      await terminal(h.context);
      await handle.done;
      h.context.readBillingMode.mockResolvedValue('api-key');
      const next = await handle.continue?.('second task');
      await expect(next?.done).rejects.toThrow(
        'Codex lane account unavailable',
      );
      expect(h.context.inputs).toHaveLength(1);
      expect(h.context.close).toHaveBeenCalledTimes(1);
      expect(h.identities.persist).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'unavailable',
        async () => probed({ status: 'unavailable', stage: 'start' }),
      ],
      ['timeout', async () => probed({ status: 'timeout' })],
      [
        'rejected',
        async (): Promise<CodexAccountProbeResult> => {
          throw new Error('sentinel-private-probe');
        },
      ],
    ])('blocks the lane when the probe is %s', async (_label, answer) => {
      const h = harness();
      h.runtime.probeAccount = jest.fn(answer);
      await expect(h.adapter.runSdk(options())).rejects.toThrow(
        /^Codex lane account unavailable\.$/,
      );
      expect(h.runtime.open).not.toHaveBeenCalled();
      expect(h.logger.warn).not.toHaveBeenCalled();
      expect(h.logger.error).not.toHaveBeenCalled();
    });
  });

  it('defaults a lane with no explicit or saved policy to yolo with network (danger-full-access)', () => {
    const manifest = harness().adapter.capabilities();
    const resolved = resolveCliLanePolicy({
      cli: 'codex',
      manifest,
      saved: {},
      request: {},
    });
    expect(resolved).toMatchObject({
      permission: 'yolo',
      network: 'allow',
      permissionSource: 'built-in',
      networkSource: 'built-in',
    });
    expect(translateLaneSpawnPolicy('codex', manifest, resolved)).toMatchObject(
      {
        sandboxMode: 'danger-full-access',
        networkAccess: undefined,
      },
    );
  });

  it('keeps the plan-parent cap over the yolo built-in default', () => {
    const manifest = harness().adapter.capabilities();
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: {},
        parentLevel: 'plan',
      }),
    ).toMatchObject({
      permission: 'plan',
      network: 'deny',
      permissionSource: 'parent-plan',
    });
  });

  it('advertises only denied network for the native read-only plan mode', () => {
    const manifest = harness().adapter.capabilities();
    expect(manifest.permissionModes.plan).toMatchObject({
      state: 'supported',
      nativeMode: 'read-only',
      networkModes: ['deny'],
    });
  });
  it('starts the WRITE_DAC check with the runtime and waits for it before persisting', async () => {
    const h = harness();
    let release: (() => void) | undefined;
    h.preflight.check.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          h.order.push('preflight');
          release = resolve;
        }),
    );
    const pending = h.adapter.runSdk(options());
    // Bounded by time, not by a count of loop turns: the setup before the
    // preflight and the runtime start takes more turns on a loaded CI host.
    const giveUpAt = Date.now() + 5_000;
    while (
      (h.preflight.check.mock.calls.length === 0 ||
        jest.mocked(h.runtime.open).mock.calls.length === 0) &&
      Date.now() < giveUpAt
    )
      await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.preflight.check).toHaveBeenCalledWith(
      '/work',
      'danger-full-access',
    );
    expect(h.runtime.open).toHaveBeenCalled();
    expect(h.identities.persist).not.toHaveBeenCalled();
    release?.();
    const handle = await pending;
    expect(h.order).toEqual(['preflight', 'open', 'persist']);
    await terminal(h.context);
    await handle.done;
  });

  it('closes the opened runtime on a preflight denial without persisting', async () => {
    const h = harness();
    const denied = new CodexLaneWriteDacDeniedError('/work');
    h.preflight.check.mockRejectedValueOnce(denied);
    await expect(h.adapter.runSdk(options())).rejects.toBe(denied);
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.identities.persist).not.toHaveBeenCalled();
    expect(h.context.inputs).toHaveLength(0);
  });

  it('refuses a resumed lane on a preflight denial and releases its reservation', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    await terminal(h.context);
    expect(await first.done).toBe(0);
    const denied = new CodexLaneWriteDacDeniedError('/work');
    h.preflight.check.mockRejectedValueOnce(denied);
    await expect(
      h.createAdapter().runSdk(options({ resumeSessionId: 'thread-1' })),
    ).rejects.toBe(denied);
    expect(h.preflight.check).toHaveBeenLastCalledWith(
      '/work',
      'danger-full-access',
    );
    expect(h.identities.persist).toHaveBeenCalledTimes(1);
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.writers.has('thread-1')).toBe(false);
  });

  it('opens a lane when the preflight runs on a non-Windows host', async () => {
    const h = harness();
    const runner = { run: jest.fn(async () => '5') };
    const preflight = new CodexLaneWriteDacPreflight(h.logger, runner, 'linux');
    h.preflight.check.mockImplementation((cwd, mode) =>
      preflight.check(cwd, mode),
    );
    const handle = await h.adapter.runSdk(options());
    expect(runner.run).not.toHaveBeenCalled();
    expect(h.runtime.open).toHaveBeenCalled();
    await terminal(h.context);
    await handle.done;
  });

  it('continues when the preflight reports an inconclusive probe', async () => {
    const h = harness();
    h.preflight.check.mockImplementationOnce(async () => {
      h.logger.warn('inconclusive');
    });
    const handle = await h.adapter.runSdk(options());
    expect(h.runtime.open).toHaveBeenCalled();
    await terminal(h.context);
    await handle.done;
  });
  const binding: ProviderAccountBinding = {
    version: 1,
    provider: 'openai-codex',
    profileId: 'profile-1',
    routeRevision: 1,
    routeFingerprint: 'fingerprint',
    authEpoch: 1,
    runId: 'run-1',
    identity: { kind: 'unknown' },
  };

  it('preserves line breaks while removing bare carriage returns from output', () => {
    const h = harness();
    expect(h.adapter.parseOutput('line 1\nline 2\r\n')).toBe(
      'line 1\nline 2\r\n',
    );
    expect(h.adapter.parseOutput('a\rb')).toBe('ab');
  });

  it('uses the selected account home for credential and catalog probes', async () => {
    const h = harness(undefined, '/home');
    expect(await h.adapter.ensureTokensFresh()).toBe(true);
    expect(h.credentials.check).toHaveBeenCalledWith('/home');
    const handle = await h.adapter.runSdk(options());
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
    await h.adapter.listModels();
    expect(h.runtime.openCatalog).toHaveBeenCalledWith(
      '/bin/codex',
      '/home',
      undefined,
    );
  });
  it('opens one lane context with exact settings, projects text, tool and usage once, and reports Ptah MCP URL', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options());
    expect(handle.outcomeUsageIsTurnTotal).toBe(true);
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    expect(h.profile.consumer).toBe('lane');
    expect(h.profile.lane).toMatchObject({
      agentsEnabled: false,
      pluginsEnabled: false,
      appsEnabled: false,
      includeSkillInstructions: false,
      disabledUserMcpServers: ['user-server'],
      autoCompactTokens: 120000,
      toolOutputTokenLimit: 2500,
      webSearch: 'live',
      explicitFullAccess: false,
    });
    expect(h.profile.sandboxPolicy).toEqual({
      mode: 'danger-full-access',
      networkAccess: true,
      writableRoots: [],
    });
    expect(h.profile.mcpServers[0]).toMatchObject({
      name: 'ptah',
      url: expect.stringContaining('/agent/lane-1'),
    });
    expect(handle.getSessionId?.()).toBe('thread-1');
    h.context.event('turn-1', 1, {
      type: 'textDelta',
      itemId: 'text',
      delta: 'Hello',
    });
    h.context.event('turn-1', 2, {
      type: 'toolStarted',
      toolId: 'tool-1',
      toolName: 'read_file',
      input: {},
    });
    h.context.event('turn-1', 3, {
      type: 'toolCompleted',
      toolId: 'tool-1',
      output: 'ok',
      status: 'completed',
    });
    h.context.event('turn-1', 4, { type: 'usage', usage: { inputTokens: 9 } });
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    expect(segments.map((segment) => segment.type)).toEqual([
      'text',
      'tool-call',
      'tool-result',
      'info',
    ]);
    expect(segments.filter((segment) => segment.usage)).toHaveLength(1);
    handle.abort.abort();
  });

  it('keeps file context in the prompt, strips ANSI, and replays early output', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options({ files: ['src/a.ts'] }));
    expect(h.context.inputs[0].text).toContain('src/a.ts');
    h.context.event('turn-1', 1, {
      type: 'textDelta',
      itemId: 'text',
      delta: '\u001b[31mred\u001b[0m',
    });
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    const output: string[] = [];
    handle.onOutput((line) => output.push(line));
    expect(output.join('')).toContain('red');
    expect(output.join('')).not.toContain('\u001b');
    handle.abort.abort();
  });

  it('starts a default-account lane without invoking the binding callback', async () => {
    const h = harness();
    const onAccountBinding = jest.fn(async () => undefined);
    const handle = await h.adapter.runSdk(options({ onAccountBinding }));
    expect(h.context.inputs).toHaveLength(1);
    expect(onAccountBinding).not.toHaveBeenCalled();
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    handle.abort.abort();
  });

  it('awaits account binding before the prompt and continues on the same context with role resend', async () => {
    const h = harness();
    const onAccountBinding = jest.fn(
      async (
        ..._args: Parameters<NonNullable<CliCommandOptions['onAccountBinding']>>
      ) => {
        expect(h.context.inputs).toHaveLength(0);
        h.order.push('binding');
      },
    );
    const handle = await h.adapter.runSdk(
      options({
        role: {
          name: 'Reviewer',
          body: 'Review code',
          sourcePath: '/role.md',
          bytes: 11,
        },
        accountBinding: binding,
        accountBindingId: 'binding-1',
        onAccountBinding,
      }),
    );
    expect(h.order).toEqual(['preflight', 'open', 'persist', 'binding']);
    expect(onAccountBinding).toHaveBeenCalledTimes(1);
    expect(onAccountBinding).toHaveBeenCalledWith(
      {
        accountBinding: binding,
        accountBindingId: 'binding-1',
      },
      'thread-1',
    );
    expect(h.context.inputs[0].text).toContain('write report');
    expect(h.context.inputs[0].text).not.toContain('## Role: Reviewer');
    expect(h.profile.developerPrompt).toContain('## Role: Reviewer');
    expect(h.profile.developerPrompt).toContain('ptah-lane-policy-v2');
    expect(handle.getRoleDelivery?.()).toBe('developer-instructions');
    await expect(handle.continue?.('refused while active')).rejects.toThrow(
      'Codex lane turn is already active',
    );
    expect(handle.getRoleDelivery?.()).toBe('developer-instructions');
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    const followUp = await handle.continue?.('second task');
    expect(h.context.inputs[1].text).toContain('## Role: Reviewer');
    expect(h.context.inputs[1].text).toContain('second task');
    await terminal(h.context, 'turn-2');
    expect(await followUp?.done).toBe(0);
    expect(handle.getRoleDelivery?.()).toBe('task-prompt');
    expect(h.runtime.open).toHaveBeenCalledTimes(1);
    handle.abort.abort();
  });

  it('refuses either partial account binding and closes the opened context once', async () => {
    for (const fields of [
      { accountBinding: binding },
      { accountBindingId: 'binding-1' },
    ]) {
      const h = harness();
      const onAccountBinding = jest.fn(async () => undefined);
      await expect(
        h.adapter.runSdk(options({ ...fields, onAccountBinding })),
      ).rejects.toThrow('Codex lane account binding is incomplete');
      expect(h.context.inputs).toHaveLength(0);
      expect(h.context.close).toHaveBeenCalledTimes(1);
      expect(onAccountBinding).not.toHaveBeenCalled();
    }
  });

  it('refuses either partial account binding without a callback and closes once', async () => {
    for (const fields of [
      { accountBinding: binding },
      { accountBindingId: 'binding-1' },
    ]) {
      const h = harness();
      await expect(h.adapter.runSdk(options(fields))).rejects.toThrow(
        'Codex lane account binding is incomplete',
      );
      expect(h.context.inputs).toHaveLength(0);
      expect(h.context.close).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses a full account binding without a callback and closes once', async () => {
    const h = harness();
    await expect(
      h.adapter.runSdk(
        options({ accountBinding: binding, accountBindingId: 'binding-1' }),
      ),
    ).rejects.toThrow('Codex lane account binding is incomplete');
    expect(h.context.inputs).toHaveLength(0);
    expect(h.context.close).toHaveBeenCalledTimes(1);
  });

  it('refuses resume without a full matching identity and resumes with one', async () => {
    const h = harness();
    await expect(
      h.adapter.runSdk(options({ resumeSessionId: 'thread-1' })),
    ).rejects.toBeInstanceOf(CodexLaneResumeIdentityError);
    expect(h.runtime.open).not.toHaveBeenCalled();
    const first = await h.adapter.runSdk(options());
    await terminal(h.context);
    await first.done;
    first.abort.abort();
    const saved = h.context.identity;
    h.stored = { ...saved, providerId: 'codex-api' };
    await expect(
      h.adapter.runSdk(options({ resumeSessionId: 'thread-1' })),
    ).rejects.toBeInstanceOf(CodexLaneResumeIdentityError);
    expect(h.identities.persist).toHaveBeenCalledTimes(1);
    h.stored = { ...saved, profileFingerprint: 'wrong-fingerprint' };
    await expect(
      h.adapter.runSdk(options({ resumeSessionId: 'thread-1' })),
    ).rejects.toBeInstanceOf(CodexLaneResumeIdentityError);
    h.stored = saved;
    const resumed = await h.adapter.runSdk(
      options({ resumeSessionId: 'thread-1' }),
    );
    expect(h.resumeArg?.threadId).toBe('thread-1');
    await terminal(h.context);
    expect(await resumed.done).toBe(0);
    resumed.abort.abort();
  });

  it.each(['/home/project inspect logs', 'C:/project inspect logs'])(
    'starts a fresh lane without skill discovery for %s',
    async (task) => {
      const h = harness();
      const handle = await h.adapter.runSdk(options({ task }));
      expect(h.context.resolveSkillCommand).not.toHaveBeenCalled();
      expect(h.context.listSkillCommands).not.toHaveBeenCalled();
      expect(h.context.inputs[0]?.text).toContain(task);
      await terminal(h.context);
      await expect(handle.done).resolves.toBe(0);
      handle.abort.abort();
    },
  );

  it('refuses a stale raw skill before starting the resumed turn', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    await terminal(h.context);
    await first.done;
    await expect(
      h
        .createAdapter()
        .runSdk(
          options({ resumeSessionId: 'thread-1', task: '/session-handoff' }),
        ),
    ).rejects.toMatchObject({ name: 'LaneTurnInputRefusal' });
    expect(h.context.inputs).toHaveLength(0);
    expect(h.context.close).toHaveBeenCalled();
  });

  it('keeps messaging guidance pending until the first prompt after resumed compaction', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    await terminal(h.context);
    await first.done;

    const resumed = await h
      .createAdapter()
      .runSdk(options({ resumeSessionId: 'thread-1', task: '/compact' }));
    await expect(resumed.done).resolves.toBe(0);
    expect(h.context.inputs).toHaveLength(0);
    expect(resumed.supportsContinuation?.()).toBe(true);

    const next = await resumed.continue?.('first prompt after compact');
    expect(h.context.inputs[0]?.text).toContain('ptah_agent_message_status');
    await terminal(h.context);
    await expect(next?.done).resolves.toBe(0);

    const following = await resumed.continue?.('second prompt after compact');
    expect(h.context.inputs[1]?.text).toContain('second prompt after compact');
    expect(h.context.inputs[1]?.text).not.toContain(
      'ptah_agent_message_status',
    );
    await terminal(h.context, 'turn-2');
    await expect(following?.done).resolves.toBe(0);
    resumed.abort.abort();
  });

  it('closes a completed writer once before another adapter opens its thread', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    await terminal(h.context);
    expect(await first.done).toBe(0);
    const oldContext = h.context;
    oldContext.close.mockImplementation(async () => {
      h.order.push('close');
      return undefined;
    });

    const resumed = await h
      .createAdapter()
      .runSdk(options({ resumeSessionId: 'thread-1' }));
    expect(oldContext.close).toHaveBeenCalledTimes(1);
    // The read-only WRITE_DAC preflight of the second lane runs before the
    // writer takeover closes the first context; close still precedes open.
    expect(h.order).toEqual([
      'preflight',
      'open',
      'persist',
      'preflight',
      'close',
      'open',
      'persist',
    ]);
    expect(first.supportsContinuation?.()).toBe(false);
    await terminal(h.context);
    expect(await resumed.done).toBe(0);
    resumed.abort.abort();
  });

  it('refuses resume while the prior turn is active without closing its writer', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    const oldContext = h.context;
    await expect(
      h.createAdapter().runSdk(options({ resumeSessionId: 'thread-1' })),
    ).rejects.toMatchObject({ code: 'CODEX_LANE_WRITER_ACTIVE' });
    expect(oldContext.close).not.toHaveBeenCalled();
    expect(h.runtime.open).toHaveBeenCalledTimes(1);
    expect(first.supportsContinuation?.()).toBe(true);
    await terminal(oldContext);
    expect(await first.done).toBe(0);
    first.abort.abort();
  });

  it('leaves another thread writer open during resume', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    const oldContext = h.context;
    await terminal(oldContext);
    expect(await first.done).toBe(0);
    h.stored = { ...oldContext.identity, threadId: 'thread-2' };

    const resumed = await h
      .createAdapter()
      .runSdk(options({ resumeSessionId: 'thread-2' }));
    expect(oldContext.close).not.toHaveBeenCalled();
    expect(first.supportsContinuation?.()).toBe(true);
    expect(h.resumeArg?.threadId).toBe('thread-2');
    await terminal(h.context);
    expect(await resumed.done).toBe(0);
    first.abort.abort();
    resumed.abort.abort();
  });

  it('refuses resume when the old writer cannot close', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    const oldContext = h.context;
    await terminal(oldContext);
    expect(await first.done).toBe(0);
    const failure = new Error('close failed');
    oldContext.close.mockRejectedValueOnce(failure);

    await expect(
      h.createAdapter().runSdk(options({ resumeSessionId: 'thread-1' })),
    ).rejects.toMatchObject({ code: 'CODEX_LANE_WRITER_CLOSE_FAILED' });
    expect(oldContext.close).toHaveBeenCalledTimes(1);
    expect(h.runtime.open).toHaveBeenCalledTimes(1);
    expect(h.logger.error).toHaveBeenCalledWith(
      '[CodexAppServerLaneAdapter] Context close failed',
      failure,
    );
    expect(first.supportsContinuation?.()).toBe(false);

    const resumed = await h
      .createAdapter()
      .runSdk(options({ resumeSessionId: 'thread-1' }));
    expect(oldContext.close).toHaveBeenCalledTimes(2);
    expect(h.runtime.open).toHaveBeenCalledTimes(2);
    await terminal(h.context);
    expect(await resumed.done).toBe(0);
    resumed.abort.abort();
  });

  it('reserves a thread for exactly one of two concurrent resumes', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    const oldContext = h.context;
    await terminal(oldContext);
    expect(await first.done).toBe(0);

    let releaseClose: () => void = () => undefined;
    let signalCloseStarted: () => void = () => undefined;
    const closeStarted = new Promise<void>((resolve) => {
      signalCloseStarted = resolve;
    });
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    oldContext.close.mockImplementation(async () => {
      signalCloseStarted();
      await closeGate;
    });

    const firstResume = h
      .createAdapter()
      .runSdk(options({ resumeSessionId: 'thread-1' }));
    await closeStarted;
    await expect(
      h.createAdapter().runSdk(options({ resumeSessionId: 'thread-1' })),
    ).rejects.toBeInstanceOf(CodexLaneWriterConflictError);
    expect(h.runtime.open).toHaveBeenCalledTimes(1);
    releaseClose();
    const resumed = await firstResume;
    expect(oldContext.close).toHaveBeenCalledTimes(1);
    expect(h.runtime.open).toHaveBeenCalledTimes(2);
    await terminal(h.context);
    expect(await resumed.done).toBe(0);
    resumed.abort.abort();
  });

  it('clears a reservation after the prior lane aborts and opening fails', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    const oldContext = h.context;
    await terminal(oldContext);
    expect(await first.done).toBe(0);
    jest
      .mocked(h.runtime.open)
      .mockRejectedValueOnce(new Error('resume open failed'));

    await expect(
      h.createAdapter().runSdk(options({ resumeSessionId: 'thread-1' })),
    ).rejects.toThrow('resume open failed');
    expect(first.abort.signal.aborted).toBe(true);
    expect(oldContext.close).toHaveBeenCalledTimes(1);
    expect(h.writers.has('thread-1')).toBe(false);

    const resumed = await h
      .createAdapter()
      .runSdk(options({ resumeSessionId: 'thread-1' }));
    expect(h.runtime.open).toHaveBeenCalledTimes(3);
    await terminal(h.context);
    expect(await resumed.done).toBe(0);
    resumed.abort.abort();
  });

  it('removes a writer when the lane closes during registration after persistence', async () => {
    const h = harness();
    const setWriter = h.writers.set.bind(h.writers);
    let closeDuringRegistration = true;
    jest.spyOn(h.writers, 'set').mockImplementation((threadId, writer) => {
      const result = setWriter(threadId, writer);
      if (closeDuringRegistration) {
        closeDuringRegistration = false;
        void writer.close();
      }
      return result;
    });

    await expect(h.adapter.runSdk(options())).rejects.toThrow(
      'Codex lane aborted during startup',
    );
    expect(h.identities.persist).toHaveBeenCalledTimes(1);
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.writers.has('thread-1')).toBe(false);

    const resumed = await h
      .createAdapter()
      .runSdk(options({ resumeSessionId: 'thread-1' }));
    expect(h.runtime.open).toHaveBeenCalledTimes(2);
    await terminal(h.context);
    expect(await resumed.done).toBe(0);
    resumed.abort.abort();
  });

  it.each(['command', 'fileChange', 'permissions', 'mcpElicitation'] as const)(
    'declines %s once with one safe output line and continues',
    async (kind) => {
      const h = harness();
      const handle = await h.adapter.runSdk(options());
      const lines: string[] = [];
      handle.onOutput((line) => lines.push(line));
      const result = await h.approvals.request(
        {
          kind,
          contextId: h.context.identity.contextId,
          processGeneration: 1,
          threadId: 'thread-1',
          turnId: 'turn-1',
          requestId: 'request-1',
          normalizedHome: '/home',
          workspaceId: 'work',
          providerId: 'openai-codex',
          toolName: 'safe_tool',
          message: 'secret command',
          details: { command: 'secret command', cwd: '/secret/path' },
        },
        handle.abort.signal,
      );
      expect(result).toBe('decline');
      expect(lines).toEqual([`Codex approval declined: ${kind} safe_tool\n`]);
      expect(lines.join('')).not.toContain('secret');
      await terminal(h.context);
      expect(await handle.done).toBe(0);
      handle.abort.abort();
    },
  );

  it('advertises steer and closes the context on abort', async () => {
    jest.useFakeTimers();
    try {
      const h = harness();
      expect(h.adapter.capabilities().messaging.steer.state).toBe('supported');
      const handle = await h.adapter.runSdk(options());
      handle.abort.abort();
      expect(await handle.done).toBe(1);
      await Promise.resolve();
      expect(h.context.close).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('acknowledges explicit steer only for the active turn', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options());
    for (let tick = 0; tick < 20 && h.context.inputs.length === 0; tick += 1)
      await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const steer = jest.spyOn(h.context, 'steer');
    await expect(handle.steer?.('follow up')).resolves.toBeUndefined();
    expect(steer).toHaveBeenCalledWith(
      { text: 'follow up', beforeSubmit: expect.any(Function) },
      'turn-1',
    );
    expect(h.context.inputs.at(-1)?.text).toBe('follow up');
    expect(handle.queueForNextTurn).toBeDefined();
    jest.spyOn(h.context, 'steer').mockResolvedValueOnce({
      threadId: h.context.identity.threadId,
      turnId: 'stale-turn',
      revision: 1,
    });
    await expect(handle.steer?.('stale')).rejects.toThrow(
      'Codex active turn changed',
    );
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
  });

  it('refuses a steer during a grant and sends nothing', async () => {
    const g = grantCheck();
    const h = harness();
    const handle = await h.adapter.runSdk(
      options({ checkLaunch: g.checkLaunch }),
    );
    for (let tick = 0; tick < 20 && h.context.inputs.length === 0; tick += 1)
      await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const steer = jest.spyOn(h.context, 'steer');
    g.grant.active = true;
    await expect(handle.steer?.('follow up')).rejects.toBe(g.refusal);
    expect(steer).not.toHaveBeenCalled();
    g.grant.active = false;
    await expect(handle.steer?.('follow up')).resolves.toBeUndefined();
    expect(steer).toHaveBeenCalledTimes(1);
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
  });

  it('holds an idle budget warning for the next turn without starting one', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options());
    await terminal(h.context);
    await handle.done;
    const starts = h.context.inputs.length;
    handle.queueForNextTurn?.('Budget warning: prepare a handoff.');
    expect(h.context.inputs).toHaveLength(starts);
    const next = await handle.continue?.('continue work');
    expect(h.context.inputs.at(-1)?.text).toContain(
      'Budget warning: prepare a handoff.',
    );
    expect(h.context.inputs.at(-1)?.text).toContain('continue work');
    await terminal(h.context, 'turn-2');
    await next?.done;
    handle.abort.abort();
  });

  it('keeps a budget warning for the next turn when a grant refuses the turn', async () => {
    const g = grantCheck();
    const h = harness();
    const handle = await h.adapter.runSdk(
      options({ checkLaunch: g.checkLaunch }),
    );
    await terminal(h.context);
    await handle.done;
    handle.queueForNextTurn?.('Budget warning: prepare a handoff.');
    // The grant refuses the turn at its dispatch.
    g.grant.active = true;
    const refused = await handle.continue?.('held work');
    await expect(refused?.done).rejects.toBe(g.refusal);

    g.grant.active = false;
    const next = await handle.continue?.('held work');
    expect(h.context.inputs.at(-1)?.text).toContain(
      'Budget warning: prepare a handoff.',
    );
    await terminal(h.context, 'turn-2');
    await expect(next?.done).resolves.toBe(0);
    handle.abort.abort();
  });

  it('closes the opened context once when startup aborts in the open race', async () => {
    jest.useFakeTimers();
    try {
      const h = harness();
      let signalOpenScheduled: (context: FakeContext) => void = () => undefined;
      const openScheduled = new Promise<FakeContext>((resolve) => {
        signalOpenScheduled = resolve;
      });
      jest.spyOn(h.runtime, 'open').mockImplementationOnce((profile) => {
        const context = new FakeContext(profile);
        signalOpenScheduled(context);
        return new Promise<CodexContext>((resolve) => {
          setTimeout(() => resolve(context), CODEX_LANE_STARTUP_TIMEOUT_MS);
        });
      });
      const running = h.adapter.runSdk(options());
      const opened = await openScheduled;
      jest.advanceTimersByTime(CODEX_LANE_STARTUP_TIMEOUT_MS);
      await expect(running).rejects.toThrow(
        'Codex lane aborted during startup',
      );
      expect(opened.close).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('closes an idle lane when its event stream ends after a completed turn', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options());
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    h.context.endEvents();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(segments).toContainEqual({
      type: 'error',
      content: 'Codex lane event stream failed.',
    });
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(handle.supportsContinuation?.()).toBe(false);
    await expect(handle.continue?.('later task')).rejects.toThrow(
      'Codex lane is closed',
    );
  });

  it.each(['low', 'high', 'xhigh'])(
    'passes %s reasoning effort through the lane profile',
    async (effort) => {
      const h = harness();
      const handle = await h.adapter.runSdk(
        options({ reasoningEffort: effort }),
      );
      expect(h.profile.effort).toBe(effort);
      await terminal(h.context);
      expect(await handle.done).toBe(0);
      handle.abort.abort();
    },
  );

  it('warns on invalid effort and sends no effort in the profile', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(
      options({ reasoningEffort: 'extreme' }),
    );
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    expect(h.profile.effort).toBeUndefined();
    expect(segments).toContainEqual({
      type: 'info',
      content: expect.stringContaining('invalid Codex reasoning effort'),
    });
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    handle.abort.abort();
  });

  it('keeps reasoning effort on continuation turns', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options({ reasoningEffort: 'high' }));
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    const continued = await handle.continue?.('follow up');
    expect(h.profile.effort).toBe('high');
    expect(h.runtime.open).toHaveBeenCalledTimes(1);
    await terminal(h.context, 'turn-2');
    expect(await continued?.done).toBe(0);
    handle.abort.abort();
  });

  it('retries a pre-turn config rejection once with essential settings and one notice', async () => {
    const h = harness();
    jest
      .spyOn(h.runtime, 'open')
      .mockRejectedValueOnce(
        new CodexPreTurnConfigRejectedError('thread/start'),
      );
    const handle = await h.adapter.runSdk(options());
    const notices: string[] = [];
    const segments: CliOutputSegment[] = [];
    handle.onLaneConfigRejected?.(() => notices.push('rejected'));
    handle.onSegment?.((segment) => segments.push(segment));
    expect(h.runtime.open).toHaveBeenCalledTimes(2);
    expect(h.profile.lane?.autoCompactTokens).toBeUndefined();
    expect(h.profile.lane?.toolOutputTokenLimit).toBeUndefined();
    expect(h.profile.lane?.agentsEnabled).toBeUndefined();
    expect(h.profile.lane?.pluginsEnabled).toBeUndefined();
    expect(h.profile.lane?.appsEnabled).toBeUndefined();
    expect(h.profile.lane?.includeSkillInstructions).toBeUndefined();
    expect(h.profile.lane?.disabledUserMcpServers).toEqual(['user-server']);
    expect(h.profile.mcpServers[0]?.name).toBe('ptah');
    expect(h.profile.sandboxPolicy.mode).toBe('danger-full-access');
    expect(notices).toEqual(['rejected']);
    expect(segments).toContainEqual({
      type: 'info',
      content: expect.stringContaining('Codex rejected the lane config'),
    });
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    handle.abort.abort();
  });

  it('keeps the execution fingerprint when building an essential lane profile', () => {
    const session: CodexExecutionProfileInput['session'] = {
      contextId: 'lane-context',
      consumer: 'lane',
      normalizedHome: '/home',
      providerId: 'openai-codex',
      workspaceId: 'work',
      cwd: '/work',
      model: 'gpt-test',
      permissionLevel: 'ask',
      lane: {
        suppressedTools: [],
        disabledUserMcpServers: ['user-server'],
        explicitFullAccess: false,
        autoCompactTokens: 120000,
        toolOutputTokenLimit: 2500,
        agentsEnabled: false,
      },
    };
    const full = buildCodexExecutionProfile({ session, paths });
    const essential = buildCodexExecutionProfile({
      session: essentialLaneSession(session, undefined),
      paths,
    });
    expect(essential.profileFingerprint).toBe(full.profileFingerprint);
  });

  it('retries a resumed pre-turn config rejection with the same identity and fingerprint', async () => {
    const h = harness();
    const first = await h.adapter.runSdk(options());
    await terminal(h.context);
    expect(await first.done).toBe(0);
    const firstContext = h.context;
    const saved = firstContext.identity;
    first.abort.abort();
    await Promise.resolve();
    expect(firstContext.close).toHaveBeenCalledTimes(1);
    await firstContext.close.mock.results[0].value;
    h.stored = saved;

    const open = jest.spyOn(h.runtime, 'open');
    open.mockRejectedValueOnce(
      new CodexPreTurnConfigRejectedError('thread/resume'),
    );
    const resumed = await h.adapter.runSdk(
      options({ resumeSessionId: saved.threadId }),
    );
    const notices: string[] = [];
    const segments: CliOutputSegment[] = [];
    resumed.onLaneConfigRejected?.(() => notices.push('rejected'));
    resumed.onSegment?.((segment) => segments.push(segment));

    expect(open).toHaveBeenCalledTimes(3);
    const firstResumeCall = open.mock.calls[1];
    const retryCall = open.mock.calls[2];
    expect(firstResumeCall[1]).toEqual(saved);
    expect(retryCall[1]).toEqual(saved);
    expect(retryCall[0].profileFingerprint).toBe(
      firstResumeCall[0].profileFingerprint,
    );
    expect(h.resumeArg).toEqual(saved);
    expect(notices).toEqual(['rejected']);
    expect(
      segments.filter(
        (segment) =>
          segment.type === 'info' &&
          segment.content?.includes('Codex rejected the lane config'),
      ),
    ).toHaveLength(1);
    await terminal(h.context);
    expect(await resumed.done).toBe(0);
    const resumedContext = h.context;
    resumed.abort.abort();
    await Promise.resolve();
    expect(resumedContext.close).toHaveBeenCalledTimes(1);
    await resumedContext.close.mock.results[0].value;
  });

  it('keeps reasoning effort on the essential retry profile', async () => {
    const h = harness();
    jest
      .spyOn(h.runtime, 'open')
      .mockRejectedValueOnce(
        new CodexPreTurnConfigRejectedError('thread/start'),
      );
    const handle = await h.adapter.runSdk(options({ reasoningEffort: 'high' }));
    expect(h.runtime.open).toHaveBeenCalledTimes(2);
    expect(h.profile.effort).toBe('high');
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    handle.abort.abort();
  });

  it('closes the old context once before opening the essential retry', async () => {
    const order: string[] = [];
    const h = harness((context, attempt) => {
      if (attempt === 2) order.push('open-second');
    });
    const originalOpen = jest.mocked(h.runtime.open).getMockImplementation();
    if (!originalOpen) throw new Error('Missing mock runtime implementation');
    jest.spyOn(h.runtime, 'open').mockImplementationOnce(async (...args) => {
      const first = await originalOpen(...args);
      await first.close();
      order.push('close-first');
      throw new CodexPreTurnConfigRejectedError('thread/start');
    });
    const handle = await h.adapter.runSdk(options());
    expect(order).toEqual(['close-first', 'open-second']);
    expect(h.contexts[0].close).toHaveBeenCalledTimes(1);
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
  });

  it('reports a second config rejection visibly without a third attempt', async () => {
    const h = harness();
    jest
      .spyOn(h.runtime, 'open')
      .mockRejectedValueOnce(
        new CodexPreTurnConfigRejectedError('thread/start'),
      )
      .mockRejectedValueOnce(
        new CodexPreTurnConfigRejectedError('thread/start'),
      );
    await expect(h.adapter.runSdk(options())).rejects.toThrow(
      'Codex rejected the essential lane configuration.',
    );
    expect(h.runtime.open).toHaveBeenCalledTimes(2);
    const later = await h.adapter.runSdk(options());
    expect(h.profile.lane?.autoCompactTokens).toBe(120000);
    await terminal(h.context);
    expect(await later.done).toBe(0);
    later.abort.abort();
  });

  it('does not retry a turn-start failure after an event', async () => {
    const h = harness((context) => {
      jest.spyOn(context, 'startTurn').mockImplementationOnce(async () => {
        context.event('turn-1', 1, {
          type: 'textDelta',
          itemId: 'text',
          delta: 'started',
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        throw new Error('Turn failed');
      });
    });
    const handle = await h.adapter.runSdk(options());
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    await expect(handle.done).rejects.toThrow('Turn failed');
    expect(h.runtime.open).toHaveBeenCalledTimes(1);
    expect(segments).toContainEqual({
      type: 'error',
      content: 'Codex lane turn failed to start.',
    });
  });

  it('mentions re-enabled user MCP servers when rejection identifies one', async () => {
    const rejection = new CodexPreTurnConfigRejectedError(
      'thread/start',
      'mcp_servers.user-server',
    );
    const h = harness();
    jest.spyOn(h.runtime, 'open').mockRejectedValueOnce(rejection);
    const handle = await h.adapter.runSdk(options());
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    expect(h.profile.lane?.disabledUserMcpServers).toEqual([]);
    expect(segments).toContainEqual({
      type: 'info',
      content: expect.stringContaining('your own MCP servers are enabled'),
    });
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
  });

  it('omits the user-server notice when the lane disabled no user servers', async () => {
    const h = harness();
    jest
      .mocked(h.profiles.resolve)
      .mockImplementation(async (_options, variant) => {
        const source = lane();
        return {
          lane: {
            ...source,
            config: { ...source.config, variant, userMcpServerNames: [] },
          },
          paths,
        };
      });
    jest
      .spyOn(h.runtime, 'open')
      .mockRejectedValueOnce(
        new CodexPreTurnConfigRejectedError(
          'thread/start',
          'mcp_servers.user-server',
        ),
      );
    const handle = await h.adapter.runSdk(options());
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    expect(h.profile.lane?.disabledUserMcpServers).toEqual([]);
    expect(segments).toContainEqual({
      type: 'info',
      content: expect.stringContaining('Codex rejected the lane config'),
    });
    expect(
      segments.some((segment) =>
        segment.content?.includes('your own MCP servers are enabled'),
      ),
    ).toBe(false);
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    handle.abort.abort();
  });

  it('keeps MCP tool suppressions when no user server was disabled', () => {
    const session = {
      lane: {
        suppressedTools: ['mcp:example'],
        disabledUserMcpServers: [],
        explicitFullAccess: false,
      },
    };
    const essential = essentialLaneSession(session, 'mcp_servers.example');
    expect(essential.lane?.suppressedTools).toEqual(['mcp:example']);
    expect(essential.lane?.disabledUserMcpServers).toEqual([]);
  });

  it.each([
    ['setting', 'set in `agentOrchestration.codexModel`'],
    ['request', 'named by the spawn request'],
  ] as const)(
    'gives source-aware model rejection advice for %s',
    async (source, expected) => {
      const h = harness();
      const handle = await h.adapter.runSdk(
        options({ model: 'bad-model', modelSource: source }),
      );
      const segments: CliOutputSegment[] = [];
      handle.onSegment?.((segment) => segments.push(segment));
      h.context.event('turn-1', 1, {
        type: 'terminal',
        status: 'failed',
        error: {
          code: 'model_not_found',
          message: 'The model bad-model does not exist',
          retryable: false,
        },
      });
      await expect(handle.done).rejects.toThrow(expected);
      expect(
        segments.some(
          (segment) =>
            segment.type === 'error' &&
            segment.content?.includes('Codex said:'),
        ),
      ).toBe(true);
      expect(h.runtime.open).toHaveBeenCalledTimes(1);
    },
  );

  it('does not give model advice for nonterminal wording', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options({ model: 'bad-model' }));
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    h.context.event('turn-1', 1, {
      type: 'textDelta',
      itemId: 'text',
      delta: 'model_not_found',
    });
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    expect(segments.some((segment) => segment.type === 'error')).toBe(false);
    handle.abort.abort();
  });

  it('redacts the Codex excerpt in terminal model advice', async () => {
    const previous = process.env['OPENAI_API_KEY'];
    process.env['OPENAI_API_KEY'] = 'sensitive-test-key';
    try {
      const h = harness();
      const handle = await h.adapter.runSdk(
        options({ model: 'bad-model', modelSource: 'request' }),
      );
      const segments: CliOutputSegment[] = [];
      handle.onSegment?.((segment) => segments.push(segment));
      h.context.event('turn-1', 1, {
        type: 'terminal',
        status: 'failed',
        error: {
          code: 'model_not_found',
          message: 'The model bad-model does not exist: sensitive-test-key',
          retryable: false,
        },
      });
      await expect(handle.done).rejects.toThrow('Codex said:');
      const message =
        segments.find((segment) => segment.type === 'error')?.content ?? '';
      expect(message).not.toContain('sensitive-test-key');
      expect(message).toContain('Codex said:');
    } finally {
      if (previous === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = previous;
    }
  });

  it('reports absent binary without opening a process', async () => {
    const h = harness();
    jest.mocked(h.binary.resolve).mockResolvedValue(undefined);
    await expect(h.adapter.detect()).resolves.toMatchObject({
      installed: false,
    });
    expect(h.runtime.open).not.toHaveBeenCalled();
    expect(h.credentials.check).not.toHaveBeenCalled();
  });

  it('reports a selection error as unavailable and warns without opening a process', async () => {
    const h = harness();
    jest
      .mocked(h.binary.resolve)
      .mockRejectedValue(new Error('Codex selection failed'));
    await expect(h.adapter.detect()).resolves.toMatchObject({
      installed: false,
    });
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('detection failed'),
      { errorClass: 'Error' },
    );
    expect(h.runtime.open).not.toHaveBeenCalled();
  });

  it('reports an explicitly empty Codex home as not installed even when a binary resolves', async () => {
    const h = harness(undefined, undefined, async () => {
      throw new Error('Codex home is empty');
    });

    await expect(h.adapter.detect()).resolves.toEqual({
      cli: 'codex',
      installed: false,
      messagingMode: 'steer',
    });
    expect(h.binary.resolve).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[CodexAppServerLaneAdapter] Codex home is empty',
    );
    expect(h.credentials.check).not.toHaveBeenCalled();
    expect(h.runtime.open).not.toHaveBeenCalled();
  });

  it('reports the binary actually selected and checks credentials read only', async () => {
    const h = harness();
    await expect(h.adapter.detect()).resolves.toMatchObject({
      installed: true,
      path: '/bin/codex',
      version: '0.165.0',
      codexSource: 'installed',
      codexReason: 'Using installed Codex 0.165.0',
      messagingMode: 'steer',
    });
    expect(h.credentials.check).toHaveBeenCalledTimes(1);
    jest.mocked(h.credentials.check).mockResolvedValue('stale');
    await expect(h.adapter.ensureTokensFresh()).resolves.toBe(false);
    expect(h.logger.warn).toHaveBeenCalledWith(expect.any(String), {
      status: 'stale',
    });
    jest.mocked(h.credentials.check).mockResolvedValue('unreadable');
    await expect(h.adapter.ensureTokensFresh()).resolves.toBe(false);
    expect(h.logger.warn).toHaveBeenCalledWith(expect.any(String), {
      status: 'unreadable',
    });
  });

  it('does not report credentials as unusable when the host gate refuses the check', async () => {
    const h = harness();
    const release = bindCodexSpawnGate(() => {
      throw new Error('desktop grant active');
    });
    try {
      jest.mocked(h.credentials.check).mockImplementation(async () => {
        assertCodexSpawnAllowed();
        return 'fresh';
      });
      await expect(h.adapter.ensureTokensFresh()).resolves.toBe(false);
      expect(h.logger.warn).not.toHaveBeenCalledWith(expect.any(String), {
        status: 'unreadable',
      });
    } finally {
      release();
    }
  });

  it('starts a new bundled thread and moves its writer when a fresh first turn lacks a method', async () => {
    const h = harness((context, attempt) => {
      if (attempt === 1)
        jest
          .spyOn(context, 'startTurn')
          .mockRejectedValueOnce(
            new CodexUnsupportedMethodError(
              'turn/start',
              '0.170.0',
              'installed',
            ),
          );
    });
    let bundled: FakeContext | undefined;
    h.runtime.openFallback = jest.fn(async (profile) => {
      bundled = new FakeContext(profile, {
        ...h.context.identity,
        threadId: 'thread-2',
      });
      return bundled;
    });
    const handle = await h.adapter.runSdk(
      options({ model: 'future-codex-model' }),
    );
    const resolvedIds: string[] = [];
    handle.onSessionResolved?.((id) => resolvedIds.push(id));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.runtime.openFallback).toHaveBeenCalledWith(
      h.profile,
      undefined,
      expect.any(Object),
      '/bin/codex',
      'turn/start',
      undefined,
      new Map([['mcp.ptah.authorization', MCP_TOKEN]]),
      { beforeSpawn: expect.any(Function) },
    );
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(handle.getSessionId?.()).toBe('thread-2');
    expect(resolvedIds).toEqual(['thread-1', 'thread-2']);
    expect(h.writers.has('thread-1')).toBe(false);
    expect(h.writers.has('thread-2')).toBe(true);
    expect(bundled).toBeDefined();
    if (!bundled) throw new Error('Bundled context was not opened');
    await terminal(bundled);
    expect(await handle.done).toBe(0);
    expect(h.runtime.openFallback).toHaveBeenCalledTimes(1);
  });

  it('resumes the same bundled thread when an existing lane has history', async () => {
    const h = harness((context, attempt) => {
      if (attempt === 2)
        jest
          .spyOn(context, 'startTurn')
          .mockRejectedValueOnce(
            new CodexUnsupportedMethodError(
              'turn/start',
              '0.170.0',
              'installed',
            ),
          );
    });
    const first = await h.adapter.runSdk(options());
    await terminal(h.context);
    expect(await first.done).toBe(0);
    let bundled: FakeContext | undefined;
    h.runtime.openFallback = jest.fn(async (profile, identity) => {
      bundled = new FakeContext(profile, identity);
      return bundled;
    });
    const resumed = await h
      .createAdapter()
      .runSdk(options({ resumeSessionId: 'thread-1' }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.runtime.openFallback).toHaveBeenCalledWith(
      h.profile,
      expect.objectContaining({ threadId: 'thread-1' }),
      expect.any(Object),
      '/bin/codex',
      'turn/start',
      undefined,
      new Map([['mcp.ptah.authorization', MCP_TOKEN]]),
      { beforeSpawn: expect.any(Function) },
    );
    expect(h.writers.has('thread-1')).toBe(true);
    if (!bundled) throw new Error('Bundled context was not opened');
    await terminal(bundled);
    expect(await resumed.done).toBe(0);
  });

  it('reports bundled turn/start failure after runtime model/list fallback without another retry', async () => {
    const h = harness((context, attempt) => {
      if (attempt === 1)
        jest
          .spyOn(context, 'startTurn')
          .mockRejectedValueOnce(
            new CodexUnsupportedMethodError('turn/start', '0.165.0', 'bundled'),
          );
    });
    h.runtime.openFallback = jest.fn(async () => {
      throw new Error('A second fallback must not run');
    });
    const handle = await h.adapter.runSdk(options());
    await expect(handle.done).rejects.toThrow(
      'Codex 0.165.0 does not support required method turn/start. Update Codex or Ptah.',
    );
    expect(h.runtime.openFallback).not.toHaveBeenCalled();
    expect(h.context.close).toHaveBeenCalledTimes(1);
  });

  it('rejects an unavailable binary before opening and passes the MCP token on the next launch', async () => {
    const h = harness();
    jest
      .mocked(h.binary.resolve)
      .mockRejectedValueOnce(new Error('Codex executable is unavailable'));
    await expect(
      h.adapter.runSdk(options({ binaryPath: '/custom/codex' })),
    ).rejects.toThrow('Codex executable is unavailable');
    expect(h.runtime.open).not.toHaveBeenCalled();
    const handle = await h.adapter.runSdk(
      options({ binaryPath: '/custom/codex' }),
    );
    expect(h.runtime.open).toHaveBeenCalledWith(
      expect.any(Object),
      undefined,
      expect.any(Object),
      '/bin/codex',
      undefined,
      new Map([['mcp.ptah.authorization', MCP_TOKEN]]),
      { beforeSpawn: expect.any(Function) },
    );
    await terminal(h.context);
    await handle.done;
  });

  it('keeps explicit requested and saved models in the thread and turn profile', async () => {
    const requested = harness();
    const chosen = await requested.adapter.runSdk(
      options({ model: 'gpt-6-astra', modelSource: 'request' }),
    );
    expect(requested.profile.model).toBe('gpt-6-astra');
    await terminal(requested.context);
    await chosen.done;

    const defaulted = harness();
    jest.mocked(defaulted.profiles.resolve).mockImplementation(async () => {
      const source = lane();
      return {
        lane: {
          ...source,
          identity: { ...source.identity, model: 'future-codex-model' },
        },
        paths,
      };
    });
    const standard = await defaulted.adapter.runSdk(options());
    expect(defaulted.profile.model).toBe('future-codex-model');
    await terminal(defaulted.context);
    await standard.done;
  });

  it('labels an explicit model as selected by settings or the spawn request', async () => {
    const explicit = harness();
    const explicitHandle = await explicit.adapter.runSdk(
      options({ model: 'future-codex-model' }),
    );
    explicit.context.event('turn-1', 1, {
      type: 'terminal',
      status: 'failed',
      error: {
        code: 'model_not_found',
        message: 'The model does not exist',
        retryable: false,
      },
    });
    await expect(explicitHandle.done).rejects.toThrow(
      'setting or the spawn request',
    );
  });

  it('returns an empty catalog when binary selection fails during listing', async () => {
    const h = harness();
    jest
      .mocked(h.binary.resolve)
      .mockRejectedValue(new Error('Codex executable is unavailable'));
    const models = await h.adapter.listModels();
    expect(models).toEqual([]);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('catalog failed'),
      { errorClass: 'Error' },
    );
    expect(h.runtime.openCatalog).not.toHaveBeenCalled();
  });

  it('times out a hung catalog open and closes a context that arrives late', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options());
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
    let resolveLate: (context: CodexContext) => void = () => undefined;
    const opening = new Promise<CodexContext>((resolve) => {
      resolveLate = resolve;
    });
    jest.spyOn(h.runtime, 'openCatalog').mockReturnValueOnce(opening);
    jest.useFakeTimers();
    try {
      const listing = h.adapter.listModels();
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(8_000);
      await expect(listing).resolves.toEqual([]);
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('catalog failed'),
        { errorClass: 'Error' },
      );
      const late = new FakeContext(h.profile);
      resolveLate(late);
      await Promise.resolve();
      await Promise.resolve();
      expect(late.close).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('times out a hung catalog list and closes its opened context', async () => {
    const h = harness();
    const handle = await h.adapter.runSdk(options());
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
    const catalog = new FakeContext(h.profile);
    jest
      .spyOn(catalog, 'listModels')
      .mockImplementation(() => new Promise<CodexModelInfo[]>(() => undefined));
    jest.spyOn(h.runtime, 'openCatalog').mockResolvedValueOnce(catalog);
    jest.useFakeTimers();
    try {
      const listing = h.adapter.listModels();
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(8_000);
      await expect(listing).resolves.toEqual([]);
      expect(catalog.close).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('lists the selected runtime catalog afresh and returns no static models on failure', async () => {
    const h = harness((context, attempt) => {
      if (attempt === 0)
        context.models = [
          {
            id: 'catalog-1',
            model: 'gpt-6-sol',
            displayName: 'GPT-6-Sol',
            isDefault: false,
          },
          {
            id: 'catalog-2',
            model: 'gpt-6-astra',
            displayName: 'GPT-6-Astra',
            isDefault: true,
          },
        ];
    });
    const handle = await h.adapter.runSdk(options());
    await terminal(h.context);
    await handle.done;
    const first = await h.adapter.listModels();
    expect(first).toEqual([
      { id: 'gpt-6-sol', name: 'GPT-6-Sol' },
      {
        id: 'gpt-6-astra',
        name: 'GPT-6-Astra (Codex default)',
        isDefault: true,
      },
    ]);
    await h.adapter.listModels();
    expect(h.runtime.openCatalog).toHaveBeenCalledTimes(2);
    jest
      .mocked(h.runtime.openCatalog)
      .mockRejectedValueOnce(new Error('catalog failed'));
    expect(await h.adapter.listModels()).toEqual([]);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('catalog failed'),
      expect.any(Object),
    );
    await h.adapter.listModels();
    expect(h.runtime.openCatalog).toHaveBeenCalledTimes(4);
    expect(h.binary.resolve).toHaveBeenCalledTimes(5);
  });
  it('serves a stopped lane models and the advertised efforts from one catalog read', async () => {
    const h = harness((context) => {
      context.models = [
        {
          id: 'c-1',
          model: 'gpt-6-sol',
          displayName: 'GPT-6-Sol',
          isDefault: true,
          supportedEfforts: ['low', 'high'],
        },
        {
          id: 'c-2',
          model: 'gpt-6-astra',
          displayName: 'GPT-6-Astra',
          isDefault: false,
          supportedEfforts: ['high', 'xhigh', 'bogus'],
        },
      ];
    });
    const handle = await h.adapter.runSdk(options());
    await terminal(h.context);
    await handle.done;
    const opened = jest.mocked(h.runtime.openCatalog).mock.calls.length;
    await expect(h.adapter.stoppedLaneCatalog()).resolves.toEqual({
      models: [
        {
          id: 'gpt-6-sol',
          name: 'GPT-6-Sol (Codex default)',
          isDefault: true,
          efforts: {
            provenance: 'native',
            supported: ['low', 'high'],
            default: null,
          },
        },
        {
          id: 'gpt-6-astra',
          name: 'GPT-6-Astra',
          efforts: {
            provenance: 'native',
            supported: ['high', 'xhigh', 'bogus'],
            default: null,
          },
        },
      ],
      efforts: ['low', 'high', 'xhigh', 'bogus'],
      unsendableEfforts: ['bogus'],
      commands: [
        {
          name: 'compact',
          group: 'command',
          description: 'Compact the conversation',
        },
      ],
    });
    expect(h.runtime.openCatalog).toHaveBeenCalledTimes(opened + 1);
  });

  it('adds no static efforts for a stopped lane, and rejects when the catalog fails', async () => {
    const h = harness((context) => {
      context.models = [
        {
          id: 'c-1',
          model: 'gpt-6-sol',
          displayName: 'GPT-6-Sol',
          isDefault: true,
        },
      ];
    });
    const handle = await h.adapter.runSdk(options());
    await terminal(h.context);
    await handle.done;
    await expect(h.adapter.stoppedLaneCatalog()).resolves.toEqual({
      models: [
        { id: 'gpt-6-sol', name: 'GPT-6-Sol (Codex default)', isDefault: true },
      ],
      efforts: [],
      commands: [
        {
          name: 'compact',
          group: 'command',
          description: 'Compact the conversation',
        },
      ],
    });
    jest
      .mocked(h.runtime.openCatalog)
      .mockRejectedValueOnce(new Error('catalog failed'));
    await expect(h.adapter.stoppedLaneCatalog()).rejects.toThrow(
      'catalog failed',
    );
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('catalog failed'),
      expect.any(Object),
    );
  });

  it.each(['rejects', 'times out'])(
    'keeps models and efforts when live or stopped skill discovery %s',
    async (failure) => {
      const skillTimeouts: (number | undefined)[] = [];
      const h = harness((context) => {
        context.models = [
          {
            id: 'catalog-id',
            model: 'gpt-6-sol',
            displayName: 'GPT-6-Sol',
            isDefault: true,
            supportedEfforts: ['low', 'high'],
          },
        ];
        if (failure === 'times out') {
          context.listSkillCommands.mockImplementation(
            (_cwd, timeoutMs) =>
              new Promise((_, reject) => {
                skillTimeouts.push(timeoutMs);
                setTimeout(
                  () => reject(new Error('Codex skill catalog timed out')),
                  timeoutMs,
                );
              }),
          );
        } else {
          context.listSkillCommands.mockRejectedValue(
            new Error('skills/list failed'),
          );
        }
      });
      const handle = await h.adapter.runSdk(options());
      const expected = {
        models: [expect.objectContaining({ id: 'gpt-6-sol' })],
        efforts: ['low', 'high'],
        commands: [expect.objectContaining({ name: 'compact' })],
        commandsUnavailable: true,
        unavailableReason: 'Codex skills are unavailable.',
      };
      async function expectCatalog(read: () => Promise<unknown> | undefined) {
        jest.useFakeTimers();
        try {
          const assertion = expect(read()).resolves.toMatchObject(expected);
          await jest.advanceTimersByTimeAsync(4_000);
          await assertion;
        } finally {
          jest.useRealTimers();
        }
      }
      await expectCatalog(() => handle.listTurnOptions?.());
      await terminal(h.context);
      await handle.done;
      await expectCatalog(() => h.adapter.stoppedLaneCatalog('/workspace'));
      if (failure === 'times out')
        expect(skillTimeouts).toEqual([3_000, 3_000]);
      handle.abort.abort();
    },
  );

  it('advertises skills from the stopped lane workspace', async () => {
    const h = harness((context) => {
      context.listSkillCommands.mockImplementation(async (cwd) =>
        cwd === '/workspace' ? ['session-handoff'] : [],
      );
    });
    const handle = await h.adapter.runSdk(options());
    await terminal(h.context);
    await handle.done;
    await expect(
      h.adapter.stoppedLaneCatalog('/workspace'),
    ).resolves.toMatchObject({
      commands: expect.arrayContaining([
        { name: 'session-handoff', group: 'skill' },
      ]),
    });
    handle.abort.abort();
  });
});

describe('CodexAppServerLaneAdapter lane turn input (B7)', () => {
  async function started(h: ReturnType<typeof harness>) {
    const handle = await h.adapter.runSdk(options());
    for (let tick = 0; tick < 20 && h.context.inputs.length === 0; tick += 1)
      await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    return handle;
  }

  it('declares the turn input sections and keeps each claim backed by the handle (Req 4.3)', async () => {
    const h = harness();
    const manifest = h.adapter.capabilities();
    expect(manifest.messaging.interrupt.state).toBe('supported');
    expect(manifest.turnInput).toEqual({
      model: { state: 'supported', appliesAt: 'next-turn' },
      effort: { state: 'supported', appliesAt: 'next-turn' },
      images: { state: 'supported', onSteer: true },
      files: { state: 'supported', delivery: 'reference' },
      commands: { state: 'supported' },
      skills: { state: 'supported' },
    });
    expect(manifest.usage).toEqual({ timing: 'live' });
    expect(manifest.prompts?.approvals.state).toBe('unsupported');
    const handle = await started(h);
    expect(laneTurnInputContractViolations(handle, manifest)).toEqual([]);
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
  });

  it('interrupts the active turn, resolves it 0 and continues on the same thread', async () => {
    const h = harness();
    const handle = await started(h);
    expect(handle.supportsInterrupt?.()).toBe(true);
    const interrupt = jest
      .spyOn(h.context, 'interrupt')
      .mockResolvedValue(true);
    await handle.interrupt?.();
    expect(interrupt).toHaveBeenCalledWith('turn-1');
    h.context.event('turn-1', 100, { type: 'terminal', status: 'interrupted' });
    expect(await handle.done).toBe(0);
    expect(h.context.close).not.toHaveBeenCalled();
    expect(handle.supportsInterrupt?.()).toBe(false);
    const next = await handle.continue?.('after interrupt');
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.context.inputs.at(-1)?.text).toContain('after interrupt');
    await terminal(h.context, 'turn-2');
    expect(await next?.done).toBe(0);
    handle.abort.abort();
  });

  it('compacts an idle thread without sending a turn and keeps it available for follow-ups', async () => {
    const h = harness();
    const handle = await started(h);
    const compact = jest.spyOn(h.context, 'compact');
    await expect(handle.continue?.('/compact')).rejects.toThrow(
      'Codex lane turn is already active',
    );
    expect(compact).not.toHaveBeenCalled();
    await terminal(h.context);
    await handle.done;

    compact.mockRejectedValueOnce(new Error('Compaction unavailable'));
    const failed = await handle.continue?.('/compact');
    await expect(failed?.done).rejects.toThrow('Compaction unavailable');
    const completed = await handle.continue?.(' /COMPACT');
    await expect(completed?.done).resolves.toBe(0);
    expect(compact).toHaveBeenCalledTimes(2);
    expect(h.context.inputs).toHaveLength(1);
    expect(h.context.close).not.toHaveBeenCalled();

    const next = await handle.continue?.('after compact');
    expect(h.context.inputs.at(-1)?.text).toContain('after compact');
    await terminal(h.context, 'turn-2');
    await expect(next?.done).resolves.toBe(0);
    handle.abort.abort();
  });

  it('keeps an interrupted terminal the host did not request as a failure', async () => {
    const h = harness();
    const handle = await started(h);
    h.context.event('turn-1', 100, { type: 'terminal', status: 'interrupted' });
    expect(await handle.done).toBe(1);
  });

  it('refuses a stale advertised skill before starting a turn and keeps the lane usable', async () => {
    const h = harness();
    const handle = await started(h);
    await terminal(h.context);
    await handle.done;
    h.context.listSkillCommands.mockResolvedValueOnce(['session-handoff']);
    await expect(handle.listTurnOptions?.()).resolves.toMatchObject({
      commands: expect.arrayContaining([
        { name: 'session-handoff', group: 'skill' },
      ]),
    });
    await expect(handle.continue?.('/SESSION-HANDOFF')).rejects.toMatchObject({
      name: 'LaneTurnInputRefusal',
      message: 'This Codex skill is no longer available or enabled.',
    });
    expect(h.context.inputs).toHaveLength(1);
    expect(h.context.close).not.toHaveBeenCalled();
    const next = await handle.continue?.('next message');
    await terminal(h.context, 'turn-2');
    await expect(next?.done).resolves.toBe(0);
    handle.abort.abort();
  });

  it('sends an advertised slash skill on the next lane turn', async () => {
    const h = harness();
    const handle = await started(h);
    await terminal(h.context);
    await handle.done;
    const skill = {
      type: 'skill',
      name: 'session-handoff',
      path: '/skills/session-handoff/SKILL.md',
    } as const;
    h.context.listSkillCommands.mockResolvedValueOnce([skill.name]);
    await expect(handle.listTurnOptions?.()).resolves.toMatchObject({
      commands: expect.arrayContaining([{ name: skill.name, group: 'skill' }]),
    });
    h.context.resolveSkillCommand.mockResolvedValueOnce(skill);
    const next = await handle.continue?.('/session-handoff summarize');
    expect(h.context.resolveSkillCommand).toHaveBeenLastCalledWith(
      '/session-handoff summarize',
      { forceReload: true },
    );
    expect(h.context.inputs.at(-1)).toMatchObject({
      skill,
      text: expect.stringContaining('summarize'),
    });
    await terminal(h.context, 'turn-2');
    await expect(next?.done).resolves.toBe(0);
    handle.abort.abort();
  });

  (existsSync('/tmp') ? it : it.skip)(
    'keeps an existing leading path as text on continuation',
    async () => {
      const h = harness();
      const handle = await started(h);
      await terminal(h.context);
      await handle.done;
      const next = await handle.continue?.(
        '/tmp contains generated files. Summarize them.',
      );
      expect(h.context.resolveSkillCommand).toHaveBeenCalledTimes(1);
      expect(h.context.inputs.at(-1)?.skill).toBeUndefined();
      await terminal(h.context, 'turn-2');
      await expect(next?.done).resolves.toBe(0);
      handle.abort.abort();
    },
  );

  it('rejects when Codex refuses the interrupt of a still-active turn', async () => {
    const h = harness();
    const handle = await started(h);
    await expect(handle.interrupt?.()).rejects.toThrow(
      'Codex did not accept the interrupt',
    );
    await terminal(h.context);
    expect(await handle.done).toBe(0);
    handle.abort.abort();
  });

  it('applies model and effort through updateNextTurn and refuses unknown efforts', async () => {
    const h = harness();
    const handle = await started(h);
    const update = jest.spyOn(h.context, 'updateNextTurn');
    await expect(
      handle.applyTurnSettings?.({ model: 'gpt-x', reasoningEffort: 'high' }),
    ).resolves.toEqual({
      model: 'gpt-x',
      reasoningEffort: 'high',
      appliesAt: 'next-turn',
    });
    expect(update).toHaveBeenCalledWith({ model: 'gpt-x', effort: 'high' });
    await expect(
      handle.applyTurnSettings?.({ reasoningEffort: 'turbo' }),
    ).rejects.toMatchObject({
      field: 'reasoningEffort',
      reason: 'Codex has no effort level "turbo".',
    });
    update.mockRejectedValueOnce(new Error('Invalid Codex turn settings'));
    await expect(
      handle.applyTurnSettings?.({ model: 'bad' }),
    ).rejects.toMatchObject({
      field: 'model',
      reason: 'Codex did not accept the turn settings.',
    });
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
  });

  it('passes images and file references on continue and steer', async () => {
    const h = harness();
    const handle = await started(h);
    const image = { data: 'iVBORw0KGgo=', mediaType: 'image/png' };
    await handle.steer?.('look', { images: [image] });
    expect(h.context.inputs.at(-1)).toEqual({
      text: 'look',
      beforeSubmit: expect.any(Function),
      attachments: [
        { type: 'image', data: image.data, mediaType: 'image/png' },
      ],
    });
    await terminal(h.context);
    await handle.done;
    const next = await handle.continue?.('next', {
      files: ['src/a.ts'],
      images: [image],
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.context.inputs.at(-1)?.attachments).toEqual([
      { type: 'image', data: image.data, mediaType: 'image/png' },
      { type: 'file', path: 'src/a.ts' },
    ]);
    await terminal(h.context, 'turn-2');
    await next?.done;
    handle.abort.abort();
  });

  it('lists models and their efforts from the live context', async () => {
    const h = harness();
    const handle = await started(h);
    h.context.models = [
      {
        id: 'k1',
        model: 'gpt-x',
        displayName: 'GPT X',
        isDefault: true,
        supportedEfforts: ['low', 'high', 'none'],
      },
    ];
    await expect(handle.listTurnOptions?.()).resolves.toMatchObject({
      models: [{ id: 'gpt-x', name: 'GPT X (Codex default)' }],
      efforts: ['low', 'high', 'none'],
      unsendableEfforts: ['none'],
      commands: [
        {
          name: 'compact',
          group: 'command',
          description: 'Compact the conversation',
        },
      ],
    });
    h.context.models = [
      { id: 'k2', model: 'gpt-y', displayName: 'GPT Y', isDefault: false },
    ];
    await expect(handle.listTurnOptions?.()).resolves.toMatchObject({
      efforts: ['low', 'medium', 'high', 'xhigh'],
    });
    await terminal(h.context);
    await handle.done;
    handle.abort.abort();
  });

  it('reports native settings and the reported modelâ€™s efforts without opening the composer', async () => {
    const h = harness();
    const handle = await started(h);
    expect(handle.reportedSession?.()).toEqual({
      model: null,
      effort: null,
      efforts: { provenance: 'unknown' },
    });
    h.context.models = [
      {
        id: 'default',
        model: 'gpt-default',
        displayName: 'Default',
        isDefault: true,
        supportedEfforts: ['low'],
      },
      {
        id: 'reported',
        model: 'gpt-reported',
        displayName: 'Reported',
        isDefault: false,
        supportedEfforts: ['future-effort', 'high'],
        defaultEffort: 'high',
      },
    ];
    h.context.reportedSettings.mockReturnValue({
      model: 'gpt-reported',
      effort: 'future-effort',
    });
    await terminal(h.context);
    await expect(handle.done).resolves.toBe(0);
    expect(handle.reportedSession?.()).toEqual({
      model: 'gpt-reported',
      effort: 'future-effort',
      efforts: {
        provenance: 'native',
        supported: ['future-effort', 'high'],
        default: 'high',
      },
    });
    h.context.reportedSettings.mockReturnValue({
      model: 'gpt-default',
      effort: null,
    });
    expect(handle.reportedSession?.()).toEqual({
      model: 'gpt-default',
      effort: null,
      efforts: { provenance: 'native', supported: ['low'], default: null },
    });
    handle.abort.abort();
  });
});
