/**
 * SdkPermissionHandler — unattended session policy (TASK_2026_584).
 *
 * A session registered in `UnattendedSessionPolicyRegistry` (an agent child
 * nobody is watching) gets the policy table and never an unbounded wait. An
 * unregistered session keeps the existing behaviour, pinned here alongside
 * the untouched `sdk-permission-handler.spec.ts`.
 */
import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import { MESSAGE_TYPES, type PermissionLevel } from '@ptah-extension/shared';

import { SdkPermissionHandler } from './sdk-permission-handler';
import { LIMITED_CHILD_FREE_PTAH_TOOLS } from './permission/limited-child-ptah-tools';
import { ASK_USER_QUESTION_IDLE_TIMEOUT_MS } from './permission/ask-user-question.service';
import {
  UnattendedSessionPolicyRegistry,
  type UnattendedSessionPolicy,
} from './permission/unattended-session-policy.registry';
import { PAGE_QUESTION_DENY_MESSAGE } from './permission/page-question-policy';
import { SDK_TOKENS } from './di/tokens';
import type {
  CanUseTool,
  PermissionResult,
} from './types/sdk-types/claude-sdk.types';

const CHILD_TAB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER_TAB = '11111111-2222-4333-8444-555555555555';
// A directory that does not exist: nothing there can be a link.
const WRITABLE_ROOT = path.join(os.tmpdir(), 'no-such-child-worktree', 'child');

interface SentMessage {
  type: string;
  payload: Record<string, unknown>;
}

type SessionIdParam = Parameters<SdkPermissionHandler['createCallback']>[0];
type TabIdParam = Parameters<SdkPermissionHandler['createCallback']>[2];
type CallbackOptions = Parameters<CanUseTool>[2];

function makePolicy(
  overrides: Partial<UnattendedSessionPolicy> = {},
): UnattendedSessionPolicy {
  return {
    bashAllowlist: ['git status', 'npm test'],
    writableRoot: WRITABLE_ROOT,
    denyWindowMs: 30_000,
    ownerLabel: 'the parent tab',
    childLabel: 'child (branch)',
    ...overrides,
  };
}

function makeHarness(
  options: {
    delivered?: boolean;
    isGatewayTool?: (toolName: string) => boolean;
    liveSessions?: ReadonlySet<string>;
  } = {},
) {
  const logger: MockLogger = createMockLogger();
  const sent: SentMessage[] = [];
  const webviewManager = {
    sendMessage: jest.fn(
      async (
        _viewType: string,
        type: string,
        payload: Record<string, unknown>,
      ) => {
        sent.push({ type, payload });
        return options.delivered ?? true;
      },
    ),
  };
  const subagentRegistry = {
    getToolCallIdByAgentId: jest.fn().mockReturnValue(null),
    get: jest.fn().mockReturnValue(undefined),
  };
  const registry = new UnattendedSessionPolicyRegistry();
  const handler = new SdkPermissionHandler(
    logger as unknown as Logger,
    subagentRegistry as unknown as ConstructorParameters<
      typeof SdkPermissionHandler
    >[1],
    webviewManager as unknown as ConstructorParameters<
      typeof SdkPermissionHandler
    >[2],
    registry,
    undefined,
    undefined,
    undefined,
    undefined,
    options.isGatewayTool
      ? { isGatewayTool: options.isGatewayTool }
      : undefined,
    options.liveSessions
      ? { isSessionLive: (id: string) => options.liveSessions!.has(id) }
      : undefined,
  );

  const callbackFor = (
    tabId: string,
    level: PermissionLevel = 'ask',
  ): CanUseTool =>
    handler.createCallback(
      tabId as SessionIdParam,
      undefined,
      tabId as TabIdParam,
      () => level,
      tabId,
    );

  const permissionRequests = () =>
    sent.filter((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST);

  return {
    handler,
    registry,
    sent,
    webviewManager,
    callbackFor,
    permissionRequests,
  };
}

async function invoke(
  callback: CanUseTool,
  toolName: string,
  input: Record<string, unknown>,
  signal: AbortSignal = new AbortController().signal,
): Promise<PermissionResult> {
  const result = await callback(toolName, input, {
    signal,
    toolUseID: `tool-${toolName}`,
    requestId: `tool-${toolName}`,
  } as unknown as CallbackOptions);
  if (result === null) {
    throw new Error(`canUseTool returned null for ${toolName}`);
  }
  return result;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
}

function denyMessage(result: PermissionResult): string {
  expect(result.behavior).toBe('deny');
  return (result as { message: string }).message;
}

describe('SdkPermissionHandler — unattended session policy', () => {
  afterEach(() => {
    jest.useRealTimers();
    container.clearInstances();
  });

  describe('child session permission levels', () => {
    const childPolicy = (denyWindowMs = 100) =>
      makePolicy({ parentRoutingId: OTHER_TAB, denyWindowMs });
    const promptTools = [
      'mcp__ptah__execute_code',
      'mcp__ptah__ptah_future_tool',
      'mcp__ptah__ptah_agent_message',
      'mcp__ptah__ptah_agent_stop',
      'mcp__ptah__ptah_agent_message_control',
    ];

    it('allows unrestricted tools at yolo and denies cron writes without prompting', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, childPolicy());
      const callback = h.callbackFor(CHILD_TAB, 'yolo');
      for (const tool of [
        'execute_code',
        'ptah_browser_navigate',
        'ptah_browser_click',
        'ptah_harness_install_mcp_server',
        'ptah_harness_create_skill',
        'ptah_git_worktree_add',
        'ptah_git_worktree_remove',
        'ptah_web_search',
        'ptah_session_send',
        'ptah_task_cleanup_completed',
        'ptah_json_validate',
        'ptah_future_tool',
      ]) {
        expect((await invoke(callback, 'mcp__ptah__' + tool, {})).behavior).toBe('allow');
      }
      expect((await invoke(callback, 'Write', { file_path: path.resolve(WRITABLE_ROOT, '../outside') })).behavior).toBe('allow');
      expect((await invoke(callback, 'Bash', { command: 'node --version' })).behavior).toBe('allow');
      for (const action of ['create', 'update', 'delete', 'toggle', 'run_now']) {
        expect((await invoke(callback, 'mcp__ptah__ptah_cron_' + action, {})).behavior).toBe('deny');
      }
      expect(h.webviewManager.sendMessage).not.toHaveBeenCalled();
    });

    describe.each(['ask', 'auto-edit'] as const)('%s', (level) => {
      it('allows every free tool without a prompt', async () => {
        const h = makeHarness();
        h.registry.register(CHILD_TAB, { ...childPolicy(0), writableRoot: os.tmpdir() });
        const callback = h.callbackFor(CHILD_TAB, level);
        for (const tool of LIMITED_CHILD_FREE_PTAH_TOOLS) {
          expect((await invoke(callback, tool, { workingDirectory: os.tmpdir(), worktreePath: os.tmpdir() })).behavior).toBe('allow');
        }
        expect(h.webviewManager.sendMessage).not.toHaveBeenCalled();
      });

      it.each(promptTools)('bounds approval for %s', async (tool) => {
        jest.useFakeTimers();
        const h = makeHarness();
        const callback = h.callbackFor(CHILD_TAB, level);
        for (const windowMs of [0, 100]) {
          h.registry.register(CHILD_TAB, childPolicy(windowMs));
          const pending = invoke(callback, tool, {});
          await flushMicrotasks();
          if (windowMs) {
            expect(h.permissionRequests()).toHaveLength(1);
            expect(h.permissionRequests()[0].payload['tabId']).toBe(CHILD_TAB);
            jest.advanceTimersByTime(windowMs);
          } else {
            expect(h.webviewManager.sendMessage).not.toHaveBeenCalled();
          }
          const message = denyMessage(await pending);
          expect(message).toContain(tool);
          expect(message).toContain(`needs approval because the child session runs at level ${level} under its parent`);
          expect(message).toContain('ptah_agent_report');
          expect(message).toContain('start a new lane or ask for approval');
        }
      });

      it('honors human approval', async () => {
        const h = makeHarness();
        h.registry.register(CHILD_TAB, childPolicy());
        const pending = invoke(h.callbackFor(CHILD_TAB, level), promptTools[0], {});
        await flushMicrotasks();
        const id = h.permissionRequests()[0].payload['id'] as string;
        h.handler.handleResponse(id, { id, decision: 'allow' });
        expect((await pending).behavior).toBe('allow');
      });
    });

    it('enforces plan mode even when the parent tab is live', async () => {
      const h = makeHarness({ liveSessions: new Set([OTHER_TAB]) });
      h.registry.register(CHILD_TAB, childPolicy());
      const callback = h.callbackFor(CHILD_TAB, 'plan');
      for (const tool of ['Read', 'Task', 'mcp__ptah__ptah_read_symbol', 'mcp__ptah__ptah_agent_report']) {
        expect((await invoke(callback, tool, {})).behavior).toBe('allow');
      }
      const input = { command: 'git status', file_path: path.join(WRITABLE_ROOT, 'file') };
      for (const tool of ['Write', 'Bash', 'ExitPlanMode', 'mcp__ptah__execute_code', 'mcp__ptah__ptah_agent_spawn']) {
        const message = denyMessage(await invoke(callback, tool, input));
        expect(message).toContain(tool);
        expect(message).toContain('parent session is in plan mode');
        expect(message).toContain('read-only');
        expect(message).toContain('ptah_agent_report');
      }
      expect(h.webviewManager.sendMessage).not.toHaveBeenCalled();
    });

    it('keeps the handoff tools for a plan child and refuses the rest', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, childPolicy());
      const callback = h.callbackFor(CHILD_TAB, 'plan');
      for (const tool of ['ptah_session_handoff', 'ptah_session_handoff_ack']) {
        expect((await invoke(callback, `mcp__ptah__${tool}`, {})).behavior).toBe('allow');
      }
      expect((await invoke(callback, 'mcp__ptah__ptah_session_start', {})).behavior).toBe('deny');
    });

    describe('path arguments of free tools', () => {
      let base: string;
      let root: string;
      let outside: string;

      beforeEach(() => {
        base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'child-path-')));
        root = path.join(base, 'child');
        outside = path.join(base, 'main');
        fs.mkdirSync(root);
        fs.mkdirSync(outside);
        fs.symlinkSync(outside, path.join(root, 'link'));
        fs.mkdirSync(path.join(root, 'a', 'b', 'c'), { recursive: true });
        fs.symlinkSync(path.join(root, 'a', 'b', 'c'), path.join(root, 'lnkin'));
        fs.symlinkSync(path.join(base, 'nowhere'), path.join(root, 'dangling'));
      });

      afterEach(() => {
        jest.useRealTimers();
        fs.rmSync(base, { recursive: true, force: true });
      });

      const insideCalls: Array<[string, Record<string, unknown>]> = [
        ['ptah_agent_spawn', { workingDirectory: '$ROOT' }],
        ['ptah_agent_spawn', { workingDirectory: '$ROOT/sub/dir', taskFolder: 'specs/x' }],
        ['ptah_task_create', { worktreePath: '$ROOT' }],
        ['ptah_task_update', { worktreePath: '$ROOT/not-yet', taskId: 'T' }],
      ];
      const outsideCalls: Array<[string, Record<string, unknown>]> = [
        // A `..` segment is refused even when the result stays inside the root.
        ['ptah_agent_spawn', { workingDirectory: '$ROOT/sub', taskFolder: '../x' }],
        ['ptah_agent_spawn', { workingDirectory: '$ROOT/a/../b' }],
        // An omitted path defaults to the main checkout, so it needs approval.
        ['ptah_agent_spawn', {}],
        ['ptah_task_create', { title: 'T' }],
        ['ptah_task_update', { taskId: 'T' }],
        ['ptah_task_update', { taskId: 'T', worktreePath: null }],
        ['ptah_task_create', { worktreePath: '$ROOT/missing/../link/x' }],
        ['ptah_agent_spawn', { workingDirectory: '$ROOT/missing/../link' }],
        ['ptah_agent_spawn', { workingDirectory: '$OUT' }],
        ['ptah_agent_spawn', { workingDirectory: '../main' }],
        ['ptah_agent_spawn', { workingDirectory: 'link' }],
        ['ptah_agent_spawn', { workingDirectory: 'link/new-dir' }],
        ['ptah_agent_spawn', { taskFolder: '$OUT/specs' }],
        ['ptah_task_create', { worktreePath: '$OUT' }],
        ['ptah_task_update', { worktreePath: '$OUT', taskId: 'T' }],
        ['ptah_task_update', { worktreePath: 42 }],
        ['ptah_task_create', { worktreePath: '' }],
        ['ptah_task_create', { worktreePath: ' $OUT' }],
        ['ptah_agent_spawn', { workingDirectory: '$ROOT/link/../x' }],
        ['ptah_agent_spawn', { workingDirectory: '$ROOT/link/..' }],
        ['ptah_agent_spawn', { workingDirectory: '.' }],
        ['ptah_agent_spawn', { workingDirectory: 'sub' }],
        ['ptah_agent_spawn', { workingDirectory: '$ROOT/../main' }],
        ['ptah_agent_spawn', { workingDirectory: '$ROOT', taskFolder: '../main/specs' }],
        ['ptah_agent_spawn', { workingDirectory: ['$OUT'] }],
        ['ptah_task_create', { worktreePath: '$ROOT/lnkin/../../..' }],
        ['ptah_agent_spawn', { workingDirectory: '$ROOT', taskFolder: '$ROOT/dangling/x' }],
      ];
      const fill = (input: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(input).map(([key, value]) => [
            key,
            typeof value === 'string'
              ? value.replace('$ROOT', root).replace('$OUT', outside)
              : value,
          ]),
        );

      describe.each(['ask', 'auto-edit'] as const)('%s', (level) => {
        it.each(insideCalls)('allows %s inside the worktree', async (tool, input) => {
          const h = makeHarness();
          h.registry.register(CHILD_TAB, makePolicy({ parentRoutingId: OTHER_TAB, denyWindowMs: 0, writableRoot: root }));
          const result = await invoke(h.callbackFor(CHILD_TAB, level), `mcp__ptah__${tool}`, fill(input));
          expect(result.behavior).toBe('allow');
          expect(h.webviewManager.sendMessage).not.toHaveBeenCalled();
        });

        it.each(outsideCalls)('bounds approval for %s outside the worktree', async (tool, input) => {
          const h = makeHarness();
          h.registry.register(CHILD_TAB, makePolicy({ parentRoutingId: OTHER_TAB, denyWindowMs: 0, writableRoot: root }));
          const message = denyMessage(await invoke(h.callbackFor(CHILD_TAB, level), `mcp__ptah__${tool}`, fill(input)));
          expect(message).toContain(tool);
          expect(message).toContain('needs approval because the');
          expect(message).toContain('ptah_agent_report');
        });

        it('sends a bounded prompt in the child tab for an outside path', async () => {
          const h = makeHarness();
          h.registry.register(CHILD_TAB, makePolicy({ parentRoutingId: OTHER_TAB, denyWindowMs: 100, writableRoot: root }));
          const pending = invoke(h.callbackFor(CHILD_TAB, level), 'mcp__ptah__ptah_agent_spawn', { workingDirectory: outside });
          await flushMicrotasks();
          expect(h.permissionRequests()).toHaveLength(1);
          const id = h.permissionRequests()[0].payload['id'] as string;
          h.handler.handleResponse(id, { id, decision: 'allow' });
          expect((await pending).behavior).toBe('allow');
        });
      });

      it('leaves yolo children without a new limit', async () => {
        const h = makeHarness();
        h.registry.register(CHILD_TAB, makePolicy({ parentRoutingId: OTHER_TAB, denyWindowMs: 0, writableRoot: root }));
        const callback = h.callbackFor(CHILD_TAB, 'yolo');
        expect((await invoke(callback, 'mcp__ptah__ptah_agent_spawn', { workingDirectory: outside })).behavior).toBe('allow');
        expect((await invoke(callback, 'mcp__ptah__ptah_task_create', { worktreePath: outside })).behavior).toBe('allow');
      });

      it('leaves a lane policy without a parent routing id unchanged', async () => {
        const h = makeHarness();
        h.registry.register(CHILD_TAB, makePolicy({ denyWindowMs: 0, writableRoot: root }));
        const result = await invoke(h.callbackFor(CHILD_TAB), 'mcp__ptah__ptah_agent_spawn', { workingDirectory: outside });
        expect(result.behavior).toBe('allow');
      });
    });

    describe('lane started by a limited child', () => {
      const lanePolicy = (denyWindowMs = 0) => makePolicy({ limitedByChild: true, denyWindowMs });

      it.each(['ask', 'auto-edit'] as const)('follows the child table at %s', async (level) => {
        const h = makeHarness();
        h.registry.register(CHILD_TAB, { ...lanePolicy(), writableRoot: os.tmpdir() });
        const callback = h.callbackFor(CHILD_TAB, level);
        for (const tool of LIMITED_CHILD_FREE_PTAH_TOOLS) {
          expect((await invoke(callback, tool, { workingDirectory: os.tmpdir(), worktreePath: os.tmpdir() })).behavior).toBe('allow');
        }
        for (const tool of promptTools) {
          const message = denyMessage(await invoke(callback, tool, {}));
          expect(message).toContain(tool);
          expect(message).toContain(`this lane runs for a child session at level ${level}`);
        }
        const outside = await invoke(callback, 'mcp__ptah__ptah_agent_spawn', { workingDirectory: path.resolve(os.tmpdir(), '..') });
        expect(outside.behavior).toBe('deny');
        expect(h.webviewManager.sendMessage).not.toHaveBeenCalled();
      });

      it('keeps worktree writes and allowlisted Bash free', async () => {
        const h = makeHarness();
        h.registry.register(CHILD_TAB, lanePolicy());
        const callback = h.callbackFor(CHILD_TAB, 'ask');
        expect((await invoke(callback, 'Write', { file_path: path.join(WRITABLE_ROOT, 'a.ts') })).behavior).toBe('allow');
        expect((await invoke(callback, 'Bash', { command: 'git status' })).behavior).toBe('allow');
      });

      it('leaves a yolo lane without a new limit', async () => {
        const h = makeHarness();
        h.registry.register(CHILD_TAB, lanePolicy());
        const callback = h.callbackFor(CHILD_TAB, 'yolo');
        expect((await invoke(callback, 'mcp__ptah__execute_code', {})).behavior).toBe('allow');
      });
    });

    it('treats a child whose level cannot be read as ask', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, childPolicy(0));
      const callback = h.handler.createCallback(
        CHILD_TAB as SessionIdParam,
        undefined,
        CHILD_TAB as TabIdParam,
        () => undefined as unknown as PermissionLevel,
        CHILD_TAB,
      );
      expect((await invoke(callback, 'mcp__ptah__ptah_agent_report', {})).behavior).toBe('allow');
      const message = denyMessage(await invoke(callback, 'mcp__ptah__execute_code', {}));
      expect(message).toContain('runs at level ask');
    });

    it('allows host tools for an ask lane policy without a parent routing id', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy({ denyWindowMs: 0 }));
      for (const tool of promptTools) {
        expect((await invoke(h.callbackFor(CHILD_TAB), tool, {})).behavior).toBe('allow');
      }
      expect(h.webviewManager.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('allowed without a prompt', () => {
    it.each([
      ['a safe tool', 'Read', { file_path: '/anywhere/x.ts' }],
      ['another safe tool', 'Grep', { pattern: 'x' }],
      ['ExitPlanMode', 'ExitPlanMode', { plan: 'p' }],
      ['Task', 'Task', { prompt: 'p' }],
      ['a Ptah MCP tool', 'mcp__ptah__ptah_agent_report', {}],
      [
        'Write inside the writable root',
        'Write',
        { file_path: path.join(WRITABLE_ROOT, 'src', 'a.ts'), content: 'x' },
      ],
      [
        'Edit with a relative path inside the root',
        'Edit',
        { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' },
      ],
      [
        'NotebookEdit inside the root',
        'NotebookEdit',
        { notebook_path: path.join(WRITABLE_ROOT, 'n.ipynb') },
      ],
      [
        'an allowlisted Bash command',
        'Bash',
        { command: 'git status --short' },
      ],
    ])('%s', async (_label, toolName, input) => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());

      const result = await invoke(h.callbackFor(CHILD_TAB), toolName, input);

      expect(result).toEqual({ behavior: 'allow', updatedInput: input });
      expect(h.permissionRequests()).toHaveLength(0);
    });
  });

  describe('write targets reached through a link', () => {
    let base: string;
    let root: string;
    beforeAll(() => {
      base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unattended-link-')));
      root = path.join(base, 'worktree');
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.mkdirSync(path.join(base, 'elsewhere'));
      fs.symlinkSync(path.join(base, 'elsewhere'), path.join(root, 'linked'));
    });
    afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

    it.each([
      ['a real file in the worktree', ['src', 'a.ts'], 'allow'],
      ['a file below a link that leaves the worktree', ['linked', 'a.ts'], 'deny'],
    ] as const)('%s', async (_label, segments, behavior) => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy({ writableRoot: root, denyWindowMs: 0 }));
      const result = await invoke(h.callbackFor(CHILD_TAB), 'Write', {
        file_path: path.join(root, ...segments),
        content: 'x',
      });
      expect(result.behavior).toBe(behavior);
    });
  });

  describe('gateway tools served through the ptah server (TASK_2026_979)', () => {
    const HOST_TOOLS = new Set(['ptah_cron_list', 'ptah_agent_report']);
    const isGatewayTool = (name: string): boolean =>
      !HOST_TOOLS.has(name.replace(/^mcp__ptah__/, ''));

    it.each([
      ['a gateway tool', 'mcp__ptah__zernio__create_post'],
      ['an unknown ptah name', 'mcp__ptah__x__y'],
    ])('%s takes the out-of-policy branch', async (_label, toolName) => {
      const h = makeHarness({ isGatewayTool });
      h.registry.register(CHILD_TAB, makePolicy({ denyWindowMs: 0 }));

      const result = await invoke(h.callbackFor(CHILD_TAB), toolName, {});

      expect(denyMessage(result)).toContain(
        `the tool "${toolName}" is not covered by the unattended policy`,
      );
    });

    it('a gateway tool gets the bounded prompt, not the Ptah MCP allow', async () => {
      jest.useFakeTimers();
      const h = makeHarness({ isGatewayTool });
      h.registry.register(CHILD_TAB, makePolicy({ denyWindowMs: 30_000 }));

      const pending = invoke(
        h.callbackFor(CHILD_TAB),
        'mcp__ptah__zernio__create_post',
        {},
      );
      await flushMicrotasks();
      expect(h.permissionRequests()).toHaveLength(1);

      jest.advanceTimersByTime(30_000);
      expect((await pending).behavior).toBe('deny');
    });

    it.each([['mcp__ptah__ptah_cron_list'], ['mcp__ptah__ptah_agent_report']])(
      'host tool %s stays allowed',
      async (toolName) => {
        const h = makeHarness({ isGatewayTool });
        h.registry.register(CHILD_TAB, makePolicy());

        const result = await invoke(h.callbackFor(CHILD_TAB), toolName, {});

        expect(result).toEqual({ behavior: 'allow', updatedInput: {} });
        expect(h.permissionRequests()).toHaveLength(0);
      },
    );

    it('a predicate that throws counts as a gateway tool', async () => {
      const h = makeHarness({
        isGatewayTool: () => {
          throw new Error('registry broken');
        },
      });
      h.registry.register(CHILD_TAB, makePolicy({ denyWindowMs: 0 }));

      const result = await invoke(
        h.callbackFor(CHILD_TAB),
        'mcp__ptah__ptah_cron_list',
        {},
      );

      expect(result.behavior).toBe('deny');
    });
  });

  describe('Plan-mode CLI lane routed through an unattended parent', () => {
    it('refuses an in-root write instead of applying the unattended policy', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());
      const laneCallback = h.handler.createCallback(
        CHILD_TAB as SessionIdParam,
        () => 'plan-lane',
        undefined,
        () => 'plan',
        CHILD_TAB,
      );

      const result = await invoke(laneCallback, 'Write', {
        file_path: path.join(WRITABLE_ROOT, 'notes.md'),
        content: 'x',
      });

      expect(result).toMatchObject({
        behavior: 'deny',
        message: expect.stringContaining('BLOCKED: plan mode'),
      });
      expect(h.permissionRequests()).toHaveLength(0);
    });
  });

  describe('YOLO level', () => {
    it('allows an out-of-policy call without a prompt', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());
      const input = { command: 'find libs -type f | wc -l' };

      const result = await invoke(
        h.callbackFor(CHILD_TAB, 'yolo'),
        'Bash',
        input,
      );

      expect(result).toEqual({ behavior: 'allow', updatedInput: input });
      expect(h.permissionRequests()).toHaveLength(0);
    });

    it('AskUserQuestion still goes through the policy (no live parent)', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());

      const result = await invoke(
        h.callbackFor(CHILD_TAB, 'yolo'),
        'AskUserQuestion',
        { questions: [] },
      );

      expect(result.behavior).toBe('deny');
    });

    it('EnterPlanMode is allowed even in YOLO (it is always allowed for a child)', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());

      const result = await invoke(
        h.callbackFor(CHILD_TAB, 'yolo'),
        'EnterPlanMode',
        {},
      );

      expect(result).toEqual({ behavior: 'allow', updatedInput: {} });
    });

    it('ExitPlanMode still routes to the live parent, instead of auto-approving', async () => {
      const h = makeHarness({ liveSessions: new Set([OTHER_TAB]) });
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: OTHER_TAB, childLabel: 'fix (branch)' }),
      );

      const pending = invoke(
        h.callbackFor(CHILD_TAB, 'yolo'),
        'ExitPlanMode',
        { plan: 'do the thing' },
      );
      await flushMicrotasks();

      const requests = h.permissionRequests();
      expect(requests).toHaveLength(1);
      expect(requests[0].payload).toMatchObject({
        toolName: 'ExitPlanMode',
        tabId: OTHER_TAB,
        childLabel: 'fix (branch)',
      });

      const id = requests[0].payload['id'] as string;
      h.handler.handleResponse(id, { id, decision: 'allow' });

      await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
    });

    it('ExitPlanMode with no live parent falls back to allow, not a silent YOLO auto-approve', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());

      const result = await invoke(
        h.callbackFor(CHILD_TAB, 'yolo'),
        'ExitPlanMode',
        { plan: 'do the thing' },
      );

      expect(result).toEqual({
        behavior: 'allow',
        updatedInput: { plan: 'do the thing' },
      });
      expect(h.permissionRequests()).toHaveLength(0);
    });
  });

  describe('denied at once', () => {
    it('EnterPlanMode is always allowed, with no plan-mode broadcast', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());

      const result = await invoke(
        h.callbackFor(CHILD_TAB),
        'EnterPlanMode',
        {},
      );

      expect(result).toEqual({ behavior: 'allow', updatedInput: {} });
      // The single-session PLAN_MODE_CHANGED broadcast would mislabel
      // whatever tab the user has open; a child's entry stays silent.
      expect(h.sent).toHaveLength(0);
    });

    it('AskUserQuestion: decide, then tell the parent', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());

      const result = await invoke(h.callbackFor(CHILD_TAB), 'AskUserQuestion', {
        questions: [],
      });

      expect(denyMessage(result)).toContain('Ptah host denied AskUserQuestion because nobody is watching');
      expect(denyMessage(result)).toContain('ptah_agent_report');
      expect(result).toMatchObject({ interrupt: false });
      expect(h.sent).toHaveLength(0);
    });

    it('an out-of-policy call with deny window 0 is denied without a prompt', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy({ denyWindowMs: 0 }));

      const result = await invoke(h.callbackFor(CHILD_TAB), 'Bash', {
        command: 'rm -rf build',
      });

      expect(denyMessage(result)).toContain('Ptah host denied Bash');
      expect(denyMessage(result)).toContain('allowlist');
      expect(denyMessage(result)).toContain('"git status", "npm test"');
      expect(result).toMatchObject({ interrupt: false });
      expect(h.permissionRequests()).toHaveLength(0);
    });
  });

  describe('bounded prompt in the child tab', () => {
    function expectPolicyClosure(
      result: Awaited<ReturnType<typeof invoke>>,
      toolName: string,
      closureReason: string,
    ): void {
      const message = denyMessage(result);
      expect(message).toContain('unattended agent session');
      expect(message).toContain('requires approval for this call');
      expect(message).toContain('"git status", "npm test"');
      expect(message).toContain('Do NOT retry the same call.');
      expect(message).toContain(
        `Prompt outcome: Ptah host closed the permission request for ${toolName} because ${closureReason}. ` +
          'The user did not deny it. Continue with other work and report the blocked call to the parent session with ptah_agent_report.',
      );
      expect(message).not.toContain('ask for permission again');
      expect(result).toMatchObject({ interrupt: false });
      expect(jest.getTimerCount()).toBe(0);
    }

    it.each([
      [
        'Write outside the root',
        'Write',
        { file_path: path.resolve('/etc/passwd'), content: 'x' },
      ],
      [
        'Edit escaping with ..',
        'Edit',
        { file_path: '../other/a.ts', old_string: 'a', new_string: 'b' },
      ],
      ['Write without a path', 'Write', { content: 'x' }],
      ['a chained Bash command', 'Bash', { command: 'git status; rm -rf /' }],
      ['a Bash command not on the list', 'Bash', { command: 'curl evil' }],
      ['a foreign MCP tool', 'mcp__github__create_issue', {}],
      ['WebFetch', 'WebFetch', { url: 'https://example.com' }],
      ['WebSearch', 'WebSearch', { query: 'x' }],
      ['an unknown tool', 'SomethingNew', {}],
    ])(
      '%s: denied at denyWindowMs with the policy text',
      async (_l, toolName, input) => {
        jest.useFakeTimers();
        jest.setSystemTime(1_000_000);
        const h = makeHarness();
        h.registry.register(CHILD_TAB, makePolicy({ denyWindowMs: 30_000 }));

        const pending = invoke(h.callbackFor(CHILD_TAB), toolName, input);
        await flushMicrotasks();

        const requests = h.permissionRequests();
        expect(requests).toHaveLength(1);
        expect(requests[0].payload).toMatchObject({
          toolName,
          tabId: CHILD_TAB,
          sessionId: CHILD_TAB,
          timeoutAt: 1_000_000 + 30_000,
        });

        let settled = false;
        void pending.then(() => {
          settled = true;
        });
        jest.advanceTimersByTime(29_999);
        await flushMicrotasks();
        expect(settled).toBe(false);

        jest.advanceTimersByTime(1);
        const result = await pending;
        expectPolicyClosure(result, toolName, 'the request timed out');
      },
    );

    it('a human allow inside the window allows the call', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());

      const input = { command: 'curl https://example.com' };
      const pending = invoke(h.callbackFor(CHILD_TAB), 'Bash', input);
      await flushMicrotasks();
      const id = h.permissionRequests()[0].payload['id'] as string;

      h.handler.handleResponse(id, { id, decision: 'allow' });

      await expect(pending).resolves.toEqual({
        behavior: 'allow',
        updatedInput: input,
      });
    });

    it('a human deny keeps the turn alive and points at the parent', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());

      const pending = invoke(h.callbackFor(CHILD_TAB), 'WebFetch', {
        url: 'https://example.com',
      });
      await flushMicrotasks();
      const id = h.permissionRequests()[0].payload['id'] as string;
      h.handler.handleResponse(id, { id, decision: 'deny', reason: 'no' });

      const result = await pending;
      expect(denyMessage(result)).toContain('ptah_agent_report');
      expect(result).toMatchObject({ interrupt: false });
    });

    it('no webview: denied immediately, before the window', async () => {
      jest.useFakeTimers();
      const h = makeHarness({ delivered: false });
      h.registry.register(CHILD_TAB, makePolicy({ denyWindowMs: 600_000 }));

      const pending = invoke(h.callbackFor(CHILD_TAB), 'Bash', {
        command: 'curl evil',
      });
      await flushMicrotasks();

      const result = await pending;
      expectPolicyClosure(result, 'Bash', 'the prompt could not be shown');
    });

    it('an abort reports interruption without continuation guidance', async () => {
      jest.useFakeTimers();
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());
      const ac = new AbortController();

      const pending = invoke(
        h.callbackFor(CHILD_TAB),
        'Bash',
        { command: 'curl evil' },
        ac.signal,
      );
      await flushMicrotasks();
      ac.abort();

      await expect(pending).resolves.toMatchObject({
        behavior: 'deny',
        message: 'Ptah closed the permission request because the tool call was interrupted.',
        interrupt: false,
      });
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('routed to a live parent tab', () => {
    const PARENT_TAB = OTHER_TAB;

    it.each(['ask', 'plan'] as const)('routes AskUserQuestion to the live parent at %s', async (level) => {
      const h = makeHarness({ liveSessions: new Set([PARENT_TAB]) });
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: PARENT_TAB, childLabel: 'fix (branch)' }),
      );

      const pending = invoke(h.callbackFor(CHILD_TAB, level), 'AskUserQuestion', {
        questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }],
      });
      await flushMicrotasks();

      const broadcast = h.sent.find(
        (m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
      );
      expect(broadcast).toBeDefined();
      expect(broadcast!.payload).toMatchObject({
        tabId: PARENT_TAB,
        childLabel: 'fix (branch)',
      });

      const id = broadcast!.payload['id'] as string;
      h.handler.handleQuestionResponse({ id, answers: { 'Continue?': 'Yes' } });

      await expect(pending).resolves.toMatchObject({
        behavior: 'allow',
        updatedInput: { answers: { 'Continue?': 'Yes' } },
      });
    });

    it('denies the child question before broadcasting to a page-mode parent', async () => {
      jest.useFakeTimers();
      const h = makeHarness({ liveSessions: new Set([PARENT_TAB]) });
      h.handler.holdPageQuestions(PARENT_TAB);
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: PARENT_TAB }),
      );

      const pending = invoke(h.callbackFor(CHILD_TAB), 'AskUserQuestion', {
        questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }],
      });
      await flushMicrotasks();
      expect(h.sent.map((message) => message.type)).not.toContain(
        MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
      );
      await expect(pending).resolves.toEqual({
        behavior: 'deny',
        message: PAGE_QUESTION_DENY_MESSAGE,
        interrupt: false,
      });
    });

    it('ExitPlanMode: routed to the live parent, named with childLabel and bounded by the question idle timeout', async () => {
      const h = makeHarness({ liveSessions: new Set([PARENT_TAB]) });
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: PARENT_TAB, childLabel: 'fix (branch)' }),
      );

      const before = Date.now();
      const pending = invoke(h.callbackFor(CHILD_TAB), 'ExitPlanMode', {
        plan: 'do the thing',
      });
      await flushMicrotasks();

      const requests = h.permissionRequests();
      expect(requests).toHaveLength(1);
      expect(requests[0].payload).toMatchObject({
        toolName: 'ExitPlanMode',
        tabId: PARENT_TAB,
        childLabel: 'fix (branch)',
      });
      const timeoutAt = requests[0].payload['timeoutAt'] as number;
      expect(timeoutAt).toBeGreaterThanOrEqual(
        before + ASK_USER_QUESTION_IDLE_TIMEOUT_MS,
      );

      const id = requests[0].payload['id'] as string;
      h.handler.handleResponse(id, { id, decision: 'allow' });

      await expect(pending).resolves.toMatchObject({ behavior: 'allow' });
      expect(
        h.sent.some((m) => m.type === MESSAGE_TYPES.PLAN_MODE_CHANGED),
      ).toBe(false);
    });

    it('ExitPlanMode routed to the parent denies on timeout instead of waiting forever', async () => {
      jest.useFakeTimers();
      const h = makeHarness({ liveSessions: new Set([PARENT_TAB]) });
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: PARENT_TAB }),
      );

      const pending = invoke(h.callbackFor(CHILD_TAB), 'ExitPlanMode', {
        plan: 'do the thing',
      });
      await flushMicrotasks();
      jest.advanceTimersByTime(ASK_USER_QUESTION_IDLE_TIMEOUT_MS + 1);

      await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    });

    it('ExitPlanMode routed to the parent aborts cleanly on child stop', async () => {
      const h = makeHarness({ liveSessions: new Set([PARENT_TAB]) });
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: PARENT_TAB }),
      );
      const ac = new AbortController();

      const pending = invoke(
        h.callbackFor(CHILD_TAB),
        'ExitPlanMode',
        { plan: 'do the thing' },
        ac.signal,
      );
      await flushMicrotasks();
      ac.abort();

      await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    });

    it('AskUserQuestion: parentRoutingId set but not live falls back to the original deny', async () => {
      const h = makeHarness({ liveSessions: new Set() });
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: PARENT_TAB }),
      );

      const result = await invoke(h.callbackFor(CHILD_TAB), 'AskUserQuestion', {
        questions: [],
      });

      expect(denyMessage(result)).toContain('nobody is watching');
      expect(h.sent).toHaveLength(0);
    });

    it('ExitPlanMode: parentRoutingId set but not live falls back to allow', async () => {
      const h = makeHarness({ liveSessions: new Set() });
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: PARENT_TAB }),
      );

      const result = await invoke(h.callbackFor(CHILD_TAB), 'ExitPlanMode', {
        plan: 'p',
      });

      expect(result).toEqual({ behavior: 'allow', updatedInput: { plan: 'p' } });
      expect(h.permissionRequests()).toHaveLength(0);
    });

    it('a liveness check that throws is treated as not live (fail closed)', async () => {
      const h = makeHarness();
      Reflect.set(h.handler, 'sessionLiveness', {
        isSessionLive: () => {
          throw new Error('boom');
        },
      });
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: PARENT_TAB }),
      );

      const result = await invoke(h.callbackFor(CHILD_TAB), 'AskUserQuestion', {
        questions: [],
      });

      expect(denyMessage(result)).toContain('nobody is watching');
    });

    it('AskUserQuestion routed to the parent still aborts cleanly on child stop', async () => {
      const h = makeHarness({ liveSessions: new Set([PARENT_TAB]) });
      h.registry.register(
        CHILD_TAB,
        makePolicy({ parentRoutingId: PARENT_TAB }),
      );
      const ac = new AbortController();

      const pending = invoke(
        h.callbackFor(CHILD_TAB),
        'AskUserQuestion',
        { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }] },
        ac.signal,
      );
      await flushMicrotasks();
      ac.abort();

      await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    });
  });

  describe('"Always Allow" rules', () => {
    it('are not consulted for a policy session', async () => {
      const h = makeHarness();
      // A normal session creates an "Always Allow" rule for Bash.
      const normal = invoke(h.callbackFor(OTHER_TAB), 'Bash', {
        command: 'ls',
      });
      await flushMicrotasks();
      const normalId = h.permissionRequests()[0].payload['id'] as string;
      h.handler.handleResponse(normalId, {
        id: normalId,
        decision: 'always_allow',
      });
      await normal;
      expect(h.handler.getPermissionRules()).toHaveLength(1);

      h.registry.register(CHILD_TAB, makePolicy({ denyWindowMs: 0 }));
      const result = await invoke(h.callbackFor(CHILD_TAB), 'Bash', {
        command: 'curl evil',
      });

      expect(result.behavior).toBe('deny');
    });

    it('do not auto-resolve a pending policy prompt as a sibling', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());

      let childSettled = false;
      const child = invoke(h.callbackFor(CHILD_TAB), 'Bash', {
        command: 'curl evil',
      }).then((r) => {
        childSettled = true;
        return r;
      });
      await flushMicrotasks();
      const normal = invoke(h.callbackFor(OTHER_TAB), 'Bash', {
        command: 'ls',
      });
      await flushMicrotasks();

      const [childReq, normalReq] = h.permissionRequests();
      const normalId = normalReq.payload['id'] as string;
      h.handler.handleResponse(normalId, {
        id: normalId,
        decision: 'always_allow',
      });
      await normal;
      await flushMicrotasks();

      expect(childSettled).toBe(false);
      const childId = childReq.payload['id'] as string;
      h.handler.handleResponse(childId, { id: childId, decision: 'deny' });
      await expect(child).resolves.toMatchObject({ behavior: 'deny' });
    });
  });

  describe('unregistered sessions are unchanged', () => {
    it('a Bash call waits on an unbounded webview prompt (timeoutAt 0)', async () => {
      const h = makeHarness();
      h.registry.register(CHILD_TAB, makePolicy());
      const ac = new AbortController();

      const pending = invoke(
        h.callbackFor(OTHER_TAB),
        'Bash',
        { command: 'git status' },
        ac.signal,
      );
      await flushMicrotasks();

      expect(h.permissionRequests()[0].payload).toMatchObject({
        tabId: OTHER_TAB,
        timeoutAt: 0,
      });
      ac.abort();
      await pending;
    });

    it('EnterPlanMode is allowed and announced as before', async () => {
      const h = makeHarness();

      const result = await invoke(
        h.callbackFor(OTHER_TAB),
        'EnterPlanMode',
        {},
      );
      await flushMicrotasks();

      expect(result.behavior).toBe('allow');
      expect(h.sent.map((m) => m.type)).toContain(
        MESSAGE_TYPES.PLAN_MODE_CHANGED,
      );
    });

    it('a released policy no longer applies on the next call', async () => {
      const h = makeHarness();
      const release = h.registry.register(
        CHILD_TAB,
        makePolicy({ denyWindowMs: 0 }),
      );
      release();

      const result = await invoke(
        h.callbackFor(CHILD_TAB),
        'EnterPlanMode',
        {},
      );
      expect(result.behavior).toBe('allow');
    });
  });

  describe('container wiring (A7)', () => {
    function registerHandlerDeps(child: typeof container): void {
      child.registerInstance(TOKENS.LOGGER, createMockLogger());
      child.registerInstance(TOKENS.SUBAGENT_REGISTRY_SERVICE, {
        getToolCallIdByAgentId: jest.fn().mockReturnValue(null),
        get: jest.fn(),
      });
      child.registerInstance(TOKENS.WEBVIEW_MANAGER, {
        sendMessage: jest.fn().mockResolvedValue(true),
      });
    }

    it('a handler resolved from the container uses the registered registry', async () => {
      const child = container.createChildContainer();
      registerHandlerDeps(child);
      child.registerSingleton(
        SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
        UnattendedSessionPolicyRegistry,
      );
      child.registerSingleton(
        SDK_TOKENS.SDK_PERMISSION_HANDLER,
        SdkPermissionHandler,
      );

      const handler = child.resolve<SdkPermissionHandler>(
        SDK_TOKENS.SDK_PERMISSION_HANDLER,
      );
      child
        .resolve<UnattendedSessionPolicyRegistry>(
          SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
        )
        .register(CHILD_TAB, makePolicy());

      const result = await invoke(
        handler.createCallback(
          CHILD_TAB as SessionIdParam,
          undefined,
          CHILD_TAB as TabIdParam,
          () => 'ask',
          CHILD_TAB,
        ),
        'AskUserQuestion',
        { questions: [] },
      );
      expect(result.behavior).toBe('deny');
    });

    it('a handler resolves without the registry registered', () => {
      const child = container.createChildContainer();
      registerHandlerDeps(child);
      child.registerSingleton(
        SDK_TOKENS.SDK_PERMISSION_HANDLER,
        SdkPermissionHandler,
      );

      expect(() =>
        child.resolve(SDK_TOKENS.SDK_PERMISSION_HANDLER),
      ).not.toThrow();
    });

    it('keeps ordinary non-UUID pageQuestionHint isolated from unattended-policy lookup', async () => {
      const NON_UUID_TAB = 'ordinary-non-uuid-tab';
      const h = makeHarness();
      h.registry.register(NON_UUID_TAB, makePolicy());

      const ordinary = h.handler.createCallback(
        OTHER_TAB as SessionIdParam,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        NON_UUID_TAB,
      );
      const ac = new AbortController();
      const pendingCard = invoke(
        ordinary,
        'AskUserQuestion',
        { questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }] }] },
        ac.signal,
      );
      await flushMicrotasks();
      expect(
        h.sent.filter((m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST),
      ).toHaveLength(1);
      ac.abort();
      await pendingCard;

      const release = h.handler.holdPageQuestions(NON_UUID_TAB);
      await expect(
        invoke(ordinary, 'AskUserQuestion', {
          questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }] }],
        }),
      ).resolves.toEqual({
        behavior: 'deny',
        message: PAGE_QUESTION_DENY_MESSAGE,
        interrupt: false,
      });
      release();

      // Unattended routingHint still hits the registry as before.
      const unattended = h.handler.createCallback(
        OTHER_TAB as SessionIdParam,
        undefined,
        undefined,
        undefined,
        NON_UUID_TAB,
      );
      const unattendedResult = await invoke(unattended, 'AskUserQuestion', {
        questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }] }],
      });
      expect(denyMessage(unattendedResult)).toContain(
        'nobody is watching this unattended agent session',
      );
    });
  });
});
