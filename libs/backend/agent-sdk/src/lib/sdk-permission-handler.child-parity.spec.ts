/**
 * Parity of a limited child session with a top-level session at the same level.
 *
 * Both callbacks come from the same handler. The child has a registered
 * limited policy (parent routing id set, deny window 0), the top-level session
 * has none. The SDK applies user `permissions.allow` rules before `canUseTool`
 * for both, so those rules are not part of this comparison: only the decision
 * of `canUseTool` for a call that no user rule covers is compared.
 *
 * Each row is the outcome of one call: allow (no prompt), prompt, or deny.
 * "MORE" means the child is allowed where the top-level session is prompted or
 * denied, or prompted where the top-level session is denied. The expected
 * lists below pin the differences that exist today.
 */
import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import { MESSAGE_TYPES, type PermissionLevel } from '@ptah-extension/shared';

import { SdkPermissionHandler } from './sdk-permission-handler';
import { UnattendedSessionPolicyRegistry } from './permission/unattended-session-policy.registry';
import { resolveSdkPermissionMode } from './permission/sdk-permission-mode';
import type {
  CanUseTool,
  PermissionResult,
} from './types/sdk-types/claude-sdk.types';

const CHILD_TAB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const TOP_TAB = '11111111-2222-4333-8444-555555555555';
const PARENT_TAB = '99999999-8888-4777-8666-555555555555';

type Outcome = 'allow' | 'prompt' | 'deny';
const RANK: Record<Outcome, number> = { allow: 0, prompt: 1, deny: 2 };

type SessionIdParam = Parameters<SdkPermissionHandler['createCallback']>[0];
type TabIdParam = Parameters<SdkPermissionHandler['createCallback']>[2];
type CallbackOptions = Parameters<CanUseTool>[2];

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'child-parity-'));
});
afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
afterEach(() => {
  container.clearInstances();
});

function makeHarness() {
  const logger: MockLogger = createMockLogger();
  const sent: { type: string }[] = [];
  const webviewManager = {
    sendMessage: jest.fn(async (_view: string, type: string) => {
      sent.push({ type });
      return true;
    }),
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
  );
  registry.register(CHILD_TAB, {
    bashAllowlist: ['git status', 'npm test'],
    writableRoot: root,
    denyWindowMs: 0,
    ownerLabel: 'the parent tab',
    childLabel: 'child (branch)',
    parentRoutingId: PARENT_TAB,
  });
  const callbackFor = (tab: string, level: PermissionLevel): CanUseTool =>
    handler.createCallback(
      tab as SessionIdParam,
      undefined,
      tab as TabIdParam,
      () => level,
      tab,
    );
  const prompts = () =>
    sent.filter((m) => m.type === MESSAGE_TYPES.PERMISSION_REQUEST).length;
  return { callbackFor, prompts };
}

async function outcomeOf(
  h: ReturnType<typeof makeHarness>,
  callback: CanUseTool,
  toolName: string,
  input: Record<string, unknown>,
): Promise<Outcome> {
  const ac = new AbortController();
  const before = h.prompts();
  const pending = callback(toolName, input, {
    signal: ac.signal,
    toolUseID: `tool-${toolName}`,
    requestId: `tool-${toolName}`,
  } as unknown as CallbackOptions) as Promise<PermissionResult>;
  for (let i = 0; i < 8; i++) await Promise.resolve();
  if (h.prompts() > before) {
    ac.abort();
    await pending;
    return 'prompt';
  }
  const result = await pending;
  return result.behavior === 'allow' ? 'allow' : 'deny';
}

const CALLS: ReadonlyArray<readonly [string, string, Record<string, unknown>]> =
  [
    ['Read', 'Read', { file_path: '/x/y.ts' }],
    // The input of this entry is replaced with a path under `root` at run time.
    ['Write inside root', 'Write', {}],
    ['Bash git status', 'Bash', { command: 'git status' }],
    ['Bash node -v', 'Bash', { command: 'node -v' }],
    ['WebFetch', 'WebFetch', { url: 'https://example.com' }],
    ['Ptah ptah_read_symbol', 'mcp__ptah__ptah_read_symbol', {}],
    ['Ptah ptah_agent_spawn', 'mcp__ptah__ptah_agent_spawn', {}],
    ['Ptah ptah_task_update', 'mcp__ptah__ptah_task_update', {}],
    ['Ptah execute_code', 'mcp__ptah__execute_code', {}],
    ['third-party MCP tool', 'mcp__other__tool', {}],
  ];

async function compare(level: PermissionLevel) {
  const h = makeHarness();
  const child = h.callbackFor(CHILD_TAB, level);
  const top = h.callbackFor(TOP_TAB, level);
  const rows: { call: string; child: Outcome; top: Outcome }[] = [];
  for (const [label, tool, input] of CALLS) {
    const resolved =
      label === 'Write inside root'
        ? { file_path: path.join(root, 'a.ts') }
        : label === 'Ptah ptah_agent_spawn' || label === 'Ptah ptah_task_update'
          ? { workingDirectory: root, worktreePath: root }
          : input;
    rows.push({
      call: label,
      child: await outcomeOf(h, child, tool, resolved),
      top: await outcomeOf(h, top, tool, resolved),
    });
  }
  return rows;
}

const more = (rows: Awaited<ReturnType<typeof compare>>) =>
  rows.filter((r) => RANK[r.child] < RANK[r.top]).map((r) => r.call);

describe('limited child vs top-level session at the same level', () => {
  it('ask: lists the calls where the child is looser than the top-level session', async () => {
    const rows = await compare('ask');
    console.log('ask', JSON.stringify(rows));
    expect(more(rows)).toEqual([
      'Write inside root',
      'Bash git status',
      'Ptah ptah_read_symbol',
      'Ptah ptah_agent_spawn',
      'Ptah ptah_task_update',
    ]);
  });

  it('auto-edit: lists the calls where the child is looser than the top-level session', async () => {
    const rows = await compare('auto-edit');
    console.log('auto-edit', JSON.stringify(rows));
    expect(more(rows)).toEqual([
      'Bash git status',
      'Ptah ptah_read_symbol',
      'Ptah ptah_agent_spawn',
      'Ptah ptah_task_update',
    ]);
  });

  it('plan: lists the calls where the child is looser than the top-level session', async () => {
    const rows = await compare('plan');
    console.log('plan', JSON.stringify(rows));
    expect(more(rows)).toEqual(['Ptah ptah_read_symbol']);
  });

  it('the SDK permission mode of a limited child is never wider than the top-level one', () => {
    for (const level of ['ask', 'auto-edit', 'plan', 'yolo']) {
      const top = resolveSdkPermissionMode(level);
      const child = resolveSdkPermissionMode(level, { limited: true });
      expect(
        child === top || (top === 'acceptEdits' && child === 'default'),
      ).toBe(true);
      expect(child).not.toBe('bypassPermissions');
    }
  });
});
