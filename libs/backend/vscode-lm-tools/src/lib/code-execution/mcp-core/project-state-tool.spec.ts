import 'reflect-metadata';
import { randomUUID } from 'crypto';
import * as fsSync from 'fs';
import * as os from 'os';
import * as path from 'path';

import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import type { MockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import { Logger } from '@ptah-extension/vscode-core';
import {
  PROJECT_STATE_ARRAY_KEYS,
  PROJECT_STATE_CHANGED_MESSAGE,
  PROJECT_STATE_LIMITS,
  PROJECT_STATE_OPTIONAL_LIST_KEYS,
  normalizeProjectRoot,
} from '@ptah-extension/shared';
import type {
  ProjectState,
  ProjectStateChangedNotification,
} from '@ptah-extension/shared';
import {
  ProjectStateChangedNotificationSchema,
  buildProjectStateDigest,
  buildSeedProjectState,
  parseProjectStateUpdate,
} from '@ptah-extension/shared/schemas';

import type { MCPRequest, PtahAPI } from '../types';
import { isToolPermitted, toolClass } from './mcp-caller-policy';
import { handleMCPRequest } from './protocol-dispatcher';
import type { ProtocolHandlerDependencies } from './protocol-dispatcher';
import {
  PROJECT_STATE_TOOL_NAME,
  buildProjectStateUpdateTool,
} from './project-state-tool';
import {
  handleProjectStateUpdate,
  resolveProjectStateScope,
} from './project-state-tool-handlers';
import type {
  ProjectStateNotification,
  ProjectStateScope,
} from './project-state-tool-handlers';
import {
  applyToolResultBudget,
  getToolResultBudget,
} from './tool-result-budget';
import { projectStateFilePath } from '../../project-state/project-state-io';

const ROOT = '/work/shop';
const FILE = projectStateFilePath(ROOT);
const NOW = '2026-05-06T07:08:09.000Z';
const SCOPE: ProjectStateScope = {
  workspaceRoot: ROOT,
  sessionId: 'tab-1',
  tabId: 'tab-1',
};

const logger = {
  warn: jest.fn(),
  error: jest.fn(),
};

function seed(): ProjectState {
  const result = buildSeedProjectState(
    { what: 'A shop for woodworkers' },
    '2026-01-01T00:00:00.000Z',
    randomUUID,
  );
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result.issues));
  return result.state;
}

function store(fs: MockFileSystemProvider, state: unknown): void {
  fs.__state.files.set(
    FILE,
    new TextEncoder().encode(
      typeof state === 'string' ? state : JSON.stringify(state),
    ),
  );
}

function stored(fs: MockFileSystemProvider): ProjectState {
  return JSON.parse(
    new TextDecoder().decode(fs.__state.files.get(FILE)),
  ) as ProjectState;
}

const fact = (id: string, value = 'v') => ({
  id,
  label: id,
  value,
  source: 'agent',
});

describe('ptah_project_state_update handler', () => {
  let fs: MockFileSystemProvider;
  let notify: jest.MockedFunction<ProjectStateNotification>;

  beforeEach(() => {
    fs = createMockFileSystemProvider();
    notify = jest.fn<
      ReturnType<ProjectStateNotification>,
      Parameters<ProjectStateNotification>
    >(async () => undefined);
    logger.warn.mockClear();
    logger.error.mockClear();
  });

  const call = (args: unknown, scope: ProjectStateScope = SCOPE) =>
    handleProjectStateUpdate(args, scope, fs, notify, logger, {
      now: () => NOW,
      sleep: async () => undefined,
    });

  it('replies to a write with a short reply and pushes the new state', async () => {
    store(fs, seed());
    const reply = await call({ upsert: { facts: [fact('goal')] } });
    expect(reply.isError).toBe(false);
    expect(JSON.parse(reply.text)).toEqual({
      revision: 2,
      status: 'working',
      openDecisions: [],
    });
    expect(reply.text.length).toBeLessThan(400);
    expect(notify).toHaveBeenCalledTimes(1);
    const [type, payload] = notify.mock.calls[0] as [
      string,
      ProjectStateChangedNotification,
    ];
    expect(type).toBe(PROJECT_STATE_CHANGED_MESSAGE);
    expect(
      ProjectStateChangedNotificationSchema.safeParse(payload).success,
    ).toBe(true);
    expect(payload).toMatchObject({
      rootKey: normalizeProjectRoot(ROOT),
      tabId: 'tab-1',
      outcome: { kind: 'ok', state: { revision: 2 } },
    });
  });

  it('reads the digest by default and sends no notification', async () => {
    const state = seed();
    store(fs, state);
    const reply = await call({});
    expect(reply.isError).toBe(false);
    expect(JSON.parse(reply.text)).toEqual(buildProjectStateDigest(state));
    expect(notify).not.toHaveBeenCalled();
  });

  it('reads the full state and one section', async () => {
    const state = seed();
    store(fs, state);
    expect(JSON.parse((await call({ read: 'full' })).text)).toEqual(state);
    expect(JSON.parse((await call({ read: 'facts' })).text)).toEqual({
      facts: state.facts,
    });
  });

  it('answers a stale baseRevision with the current digest and a rejected push', async () => {
    const state = seed();
    store(fs, state);
    const reply = await call({
      baseRevision: 7,
      upsert: { facts: [fact('goal')] },
    });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('stale: current revision is 1');
    expect(reply.text).toContain(
      JSON.stringify(buildProjectStateDigest(state)),
    );
    expect(stored(fs)).toEqual(state);
    const payload = notify.mock.calls[0]?.[1];
    expect(payload?.outcome).toMatchObject({ kind: 'rejected', at: NOW });
    expect(
      ProjectStateChangedNotificationSchema.safeParse(payload).success,
    ).toBe(true);
  });

  it('merges a patch without baseRevision', async () => {
    store(fs, seed());
    expect((await call({ upsert: { facts: [fact('a')] } })).isError).toBe(
      false,
    );
    expect((await call({ upsert: { facts: [fact('b')] } })).isError).toBe(
      false,
    );
    expect(stored(fs).facts.map((item) => item.id)).toEqual(
      expect.arrayContaining(['a', 'b']),
    );
  });

  it('lists invalid arguments as path lines and writes nothing', async () => {
    store(fs, seed());
    const reply = await call({ upsert: { facts: [{ id: 'Bad Id' }] } });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('upsert.facts[0]');
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    { path: '/etc/passwd' },
    { workspaceRoot: '/elsewhere' },
    { filePath: 'x.json' },
    { set: { stateId: randomUUID() } },
    { set: { gate: { briefConfirmed: true } } },
  ])('accepts no path or host-owned argument: %j', async (args) => {
    const state = seed();
    store(fs, state);
    const reply = await call(args);
    expect(reply.isError).toBe(true);
    expect(stored(fs)).toEqual(state);
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('refuses a call without a trusted workspace or session', async () => {
    store(fs, seed());
    for (const scope of [
      {},
      { workspaceRoot: ROOT },
      { sessionId: 's' },
      { workspaceRoot: ' ', sessionId: 's' },
    ]) {
      const reply = await call({}, scope);
      expect(reply).toEqual({
        isError: true,
        text: 'Project state updates require a trusted workspace and session.',
      });
    }
    expect(fs.readFile).not.toHaveBeenCalled();
  });

  it('refuses a corrupt file and does not overwrite it', async () => {
    store(fs, '{broken');
    const reply = await call({ upsert: { facts: [fact('goal')] } });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('corrupt');
    expect(reply.text).not.toContain('{broken');
    expect(new TextDecoder().decode(fs.__state.files.get(FILE))).toBe(
      '{broken',
    );
    expect(notify.mock.calls[0]?.[1].outcome.kind).toBe('rejected');
  });

  it('recovers with baseRevision 0 and mints a new stateId', async () => {
    store(fs, '{broken');
    const reply = await call({
      baseRevision: 0,
      set: {
        stage: { index: 1, total: 4, label: 'Start' },
        status: 'working',
      },
    });
    expect(reply.isError).toBe(false);
    expect(stored(fs).stateId).toMatch(/^[0-9a-f-]{36}$/);
    expect(notify.mock.calls[0]?.[1].outcome.kind).toBe('ok');
  });

  it('tells the agent about a file from a newer Ptah', async () => {
    store(fs, { schemaVersion: 2 });
    const reply = await call({});
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('This file is from a newer Ptah');
  });

  it('answers a file over the size limit without reading it', async () => {
    store(fs, ' '.repeat(PROJECT_STATE_LIMITS.maxFileBytes + 1));
    const reply = await call({});
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('larger than');
  });

  it('does not fail the tool when the notification fails', async () => {
    store(fs, seed());
    notify.mockRejectedValueOnce(new Error('renderer gone'));
    const reply = await call({ upsert: { facts: [fact('goal')] } });
    expect(reply.isError).toBe(false);
    expect(stored(fs).revision).toBe(2);
    expect(logger.warn).toHaveBeenCalledWith(
      'Project state notification failed',
    );
  });

  it('works without a notification callback', async () => {
    store(fs, seed());
    const reply = await handleProjectStateUpdate(
      { upsert: { facts: [fact('goal')] } },
      SCOPE,
      fs,
      undefined,
      logger,
    );
    expect(reply.isError).toBe(false);
  });

  it('reports a host failure without file content', async () => {
    store(fs, seed());
    fs.writeFileExclusive.mockRejectedValueOnce(
      Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
    );
    const reply = await call({ upsert: { facts: [fact('goal')] } });
    expect(reply).toEqual({
      isError: true,
      text: 'Project state could not be saved on the host; nothing was confirmed saved.',
    });
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it('answers when the host has no file system', async () => {
    const reply = await handleProjectStateUpdate(
      {},
      SCOPE,
      undefined,
      notify,
      logger,
    );
    expect(reply.isError).toBe(true);
  });

  describe('a state of about 40,000 characters', () => {
    function bigState(): ProjectState {
      const state = seed();
      const sentence =
        'Members pay each month for tutorials and live critiques. ';
      for (let index = 0; index < 28; index += 1) {
        state.facts.push({
          id: `note-${index}`,
          label: `Note ${index}`,
          value: sentence.repeat(24).slice(0, 1_400),
          source: 'agent',
        });
      }
      expect(JSON.stringify(state).length).toBeGreaterThan(39_000);
      expect(JSON.stringify(state).length).toBeLessThanOrEqual(
        PROJECT_STATE_LIMITS.maxStateChars,
      );
      return state;
    }

    it('passes read:"full" through the real budget untouched, and the digest stays small', async () => {
      const state = bigState();
      store(fs, state);
      const full = await call({ read: 'full' });
      expect(full.isError).toBe(false);
      const spoolRoot = fsSync.mkdtempSync(
        path.join(os.tmpdir(), 'ps-budget-'),
      );
      try {
        const outcome = await applyToolResultBudget({
          text: full.text,
          toolName: PROJECT_STATE_TOOL_NAME,
          requestId: 1,
          spoolRoot,
        });
        expect(outcome.truncated).toBe(false);
        expect(outcome.reduced).toBe(false);
        expect(outcome.text).toBe(full.text);
        expect(JSON.parse(outcome.text)).toEqual(state);
      } finally {
        fsSync.rmSync(spoolRoot, { recursive: true, force: true });
      }
      const digest = await call({});
      expect(digest.text.length).toBeLessThan(
        PROJECT_STATE_LIMITS.maxDigestChars,
      );
    });

    it('has the documented budget ceiling', () => {
      expect(getToolResultBudget(PROJECT_STATE_TOOL_NAME)).toEqual({
        chars: 98_000,
        tokens: 41_000,
      });
    });
  });
});

describe('resolveProjectStateScope', () => {
  it('uses the live session workspace and tab, never the arguments', () => {
    const scope = resolveProjectStateScope('sdk', {
      liveChatSessions: {
        resolve: () => ({
          kind: 'resolved',
          session: {
            runtime: 'claude-sdk',
            sessionId: 'sdk',
            tabId: 'tab-9',
            workspaceRoot: '/other',
            cwd: '/trusted',
          },
        }),
      },
    });
    expect(scope).toEqual({
      workspaceRoot: '/trusted',
      sessionId: 'tab-9',
      tabId: 'tab-9',
    });
  });

  it('falls back to the session lookups only when no live resolver exists', () => {
    const sources = {
      getSessionWorkspace: (id: string) =>
        id === 'known' ? '/trusted' : undefined,
      getSessionTabId: (id: string) => (id === 'known' ? 'tab-3' : undefined),
    };
    expect(resolveProjectStateScope('known', sources)).toEqual({
      workspaceRoot: '/trusted',
      sessionId: 'tab-3',
      tabId: 'tab-3',
    });
    expect(resolveProjectStateScope('unknown', sources).workspaceRoot).toBe(
      undefined,
    );
    expect(
      resolveProjectStateScope('known', {
        ...sources,
        liveChatSessions: { resolve: () => ({ kind: 'unresolved' }) },
      }),
    ).toEqual({});
    expect(resolveProjectStateScope(undefined, sources)).toEqual({});
  });
});

describe('ptah_project_state_update listing and policy', () => {
  const policyLogger = Object.assign(
    Object.create(Logger.prototype) as Logger,
    {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    },
  );
  const deps: ProtocolHandlerDependencies = {
    ptahAPI: {} as PtahAPI,
    permissionPromptService:
      {} as ProtocolHandlerDependencies['permissionPromptService'],
    logger: policyLogger,
    hasIDECapabilities: true,
  };

  async function listed(): Promise<
    { name: string; _meta?: Record<string, unknown> }[]
  > {
    const request = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      _callerBinding: {
        kind: 'session',
        sessionId: 'session-1',
        capability: 'privileged',
        disallowedTools: [],
      },
      _callerSessionId: 'session-1',
    } as unknown as MCPRequest;
    const response = await handleMCPRequest(request, deps);
    return (
      response.result as {
        tools: { name: string; _meta?: Record<string, unknown> }[];
      }
    ).tools;
  }

  it('is listed once, marked eager, and its description fits 700 characters', async () => {
    const tools = (await listed()).filter(
      (tool) => tool.name === PROJECT_STATE_TOOL_NAME,
    );
    expect(tools).toHaveLength(1);
    expect(tools[0]?._meta?.['anthropic/alwaysLoad']).toBe(true);
    expect(
      buildProjectStateUpdateTool().description.length,
    ).toBeLessThanOrEqual(700);
  });

  it('declares no path or workspace argument', () => {
    const properties = Object.keys(
      (buildProjectStateUpdateTool().inputSchema as { properties: object })
        .properties,
    );
    expect(properties.sort()).toEqual(
      ['baseRevision', 'read', 'remove', 'set', 'upsert'].sort(),
    );
    expect(
      (
        buildProjectStateUpdateTool().inputSchema as {
          additionalProperties: boolean;
        }
      ).additionalProperties,
    ).toBe(false);
  });

  it('lets read name every list the shared update schema accepts', () => {
    const read = (
      buildProjectStateUpdateTool().inputSchema as unknown as {
        properties: { read: { enum: string[] } };
      }
    ).properties.read.enum;
    expect([...read].sort()).toEqual(
      [
        'digest',
        'full',
        ...PROJECT_STATE_ARRAY_KEYS,
        ...PROJECT_STATE_OPTIONAL_LIST_KEYS,
      ].sort(),
    );
    for (const key of ['terms', 'risks', 'journeys', 'entities', 'features']) {
      expect(read).toContain(key);
    }
    for (const value of read) {
      expect(parseProjectStateUpdate({ read: value }).ok).toBe(true);
    }
  });

  it('is denied to read-only and lane-report callers and allowed to privileged ones', () => {
    expect(toolClass(PROJECT_STATE_TOOL_NAME)).toBe('file-mutation');
    expect(isToolPermitted(PROJECT_STATE_TOOL_NAME, 'read-only')).toBe(false);
    expect(isToolPermitted(PROJECT_STATE_TOOL_NAME, 'lane-report')).toBe(false);
    expect(isToolPermitted(PROJECT_STATE_TOOL_NAME, 'privileged')).toBe(true);
  });
});
