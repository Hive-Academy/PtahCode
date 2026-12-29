import 'reflect-metadata';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  UnattendedSessionPolicyRegistry,
  type UnattendedSessionPolicy,
} from '@ptah-extension/agent-sdk';
import type { ProviderSessionPermission } from '@ptah-extension/provider-session-contracts';
import { SessionId } from '@ptah-extension/shared';
import {
  leavePiPlanMode,
  piCallLimit,
  type PiChatModePorts,
} from './pi-child-policy';

let root: string;
let policy: UnattendedSessionPolicy;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-policy-')));
  mkdirSync(join(root, 'src'));
  policy = {
    bashAllowlist: ['git status'],
    writableRoot: root,
    denyWindowMs: 5_000,
    ownerLabel: 'child session test',
    parentRoutingId: 'parent',
    childLabel: 'test',
    limitedByChild: true,
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('piCallLimit', () => {
  const limit = (
    mode: ProviderSessionPermission,
    tool: string,
    input: Record<string, unknown> = {},
    card: Record<string, unknown> = {},
    userMcp = false,
  ) => piCallLimit(policy, mode, { tool, input, card, userMcp });

  it.each(['ask', 'auto-edit'] as const)(
    'lets only an allowlisted single command pass at %s',
    (mode) => {
      expect(limit(mode, 'bash', { command: 'git status' })).toBeUndefined();
      for (const command of ['npm test', 'git status; id', 'git status > x'])
        expect(limit(mode, 'bash', { command })?.windowMs).toBe(5_000);
    },
  );

  it('checks the written path and the resolved target of a file change', () => {
    const inside = join(root, 'src', 'a.ts');
    expect(
      limit('auto-edit', 'write', { path: 'src/a.ts' }, { target: inside }),
    ).toBeUndefined();
    for (const [path, target] of [
      ['../b.ts', join(root, '..', 'b.ts')],
      // The name looks safe but the host resolved it to another place.
      ['src/a.ts', join(root, '..', 'b.ts')],
      ['../b.ts', inside],
      ['.claude/settings.json', join(root, '.claude', 'settings.json')],
    ])
      for (const tool of ['write', 'edit'])
        expect(limit('auto-edit', tool, { path }, { target })).toBeDefined();
    expect(limit('auto-edit', 'write', { path: 'src/a.ts' })).toBeDefined();
  });

  it('limits host, network and user MCP tools like the Claude path', () => {
    expect(limit('ask', 'read', { path: 'a' })).toBeUndefined();
    expect(limit('ask', 'Agent')).toBeUndefined();
    expect(limit('ask', 'ptah_grep', { pattern: 'a' })).toBeUndefined();
    expect(limit('ask', 'ptah_inspect')).toBeUndefined();
    expect(
      limit('ask', 'ptah_agent_spawn', { workingDirectory: '/' }),
    ).toBeDefined();
    expect(limit('ask', 'execute_code')).toBeDefined();
    expect(limit('ask', 'WebFetch')).toBeDefined();
    // The name of a user tool can never borrow a rule of a built-in tool.
    expect(limit('ask', 'Read', {}, {}, true)).toBeDefined();
    expect(limit('ask', 'ptah_grep', {}, {}, true)).toBeDefined();
  });

  it('refuses at once in plan mode, also the exit from it', () => {
    for (const tool of ['ExitPlanMode', 'write', 'bash'])
      expect(limit('plan', tool)?.windowMs).toBe(0);
    expect(limit('plan', 'read')).toBeUndefined();
  });

  it('does not limit yolo or a chat without a policy', () => {
    const call = { tool: 'bash', input: {}, card: {}, userMcp: false };
    expect(piCallLimit(policy, 'yolo', call)).toBeUndefined();
    expect(piCallLimit(undefined, 'ask', call)).toBeUndefined();
  });
});

describe('leavePiPlanMode', () => {
  function chat(options: {
    level?: 'unlimited' | 'ask' | 'plan';
    userLevel?: ProviderSessionPermission;
    parent?: ProviderSessionPermission;
    record?: unknown;
  }) {
    const id = SessionId.create();
    const registry = new UnattendedSessionPolicyRegistry();
    const state = {
      parent: options.parent,
      mode: 'plan' as ProviderSessionPermission,
    };
    registry.setParentLevelResolver(() => state.parent);
    const record =
      'record' in options
        ? options.record
        : {
            version: 1,
            level: options.level ?? 'ask',
            userLevel: options.userLevel,
            parentRoutingId: 'parent',
            writableRoot: root,
            childLabel: 'test',
            bashAllowlist: [],
            denyWindowMs: 0,
          };
    const set = jest.fn(
      async (...args: [SessionId, ProviderSessionPermission, string]) => {
        state.mode = args[1];
      },
    );
    const ports: PiChatModePorts = {
      adapter: {
        getPermissionLevel: () => state.mode,
        findLiveChatSessions: () => [{ tabId: 'tab' }],
        setSessionPermissionLevel: set,
      },
      store: { get: jest.fn(async () => ({ childLimit: record })) },
      registry,
    };
    return { id, registry, state, set, ports };
  }

  it.each([
    ['a chat that is no child', { record: undefined }],
    ['a child of a yolo parent', { parent: 'yolo' }],
    ['a child of an ask parent', { parent: 'ask' }],
    ['a child with an unreadable parent', { level: 'unlimited' }],
    ['a child with a damaged record', { record: { version: 9 } }],
  ] as const)('returns %s to ask without a user level', async (_name, o) => {
    const h = chat(o);
    await leavePiPlanMode(h.ports, h.id, 'ask');
    expect(h.set.mock.calls).toEqual([[h.id, 'ask', 'live-only']]);
  });

  it.each([
    ['the parent is in plan mode', { parent: 'plan' }],
    ['the user set plan', { parent: 'yolo', userLevel: 'plan' }],
    ['the stored level is plan and no parent is readable', { level: 'plan' }],
  ] as const)('stays in plan mode when %s', async (_name, o) => {
    const h = chat(o);
    await expect(leavePiPlanMode(h.ports, h.id, 'ask')).rejects.toThrow(
      'must stay in plan mode',
    );
    expect(h.set).not.toHaveBeenCalled();
  });

  it('finds a limit with no stored record under the tab id', async () => {
    const h = chat({ record: undefined, parent: 'plan' });
    h.registry.register('tab', policy);
    await expect(leavePiPlanMode(h.ports, h.id, 'ask')).rejects.toThrow();
    expect(h.set).not.toHaveBeenCalled();
  });

  it('goes back to plan when the parent is lowered during the change', async () => {
    const h = chat({ parent: 'ask' });
    h.set.mockImplementationOnce(async () => {
      h.state.parent = 'plan';
      h.state.mode = 'ask';
    });
    await expect(leavePiPlanMode(h.ports, h.id, 'ask')).rejects.toThrow();
    expect(h.state.mode).toBe('plan');
  });

  it('keeps the plan when the record cannot be read', async () => {
    const h = chat({ parent: 'ask' });
    jest.mocked(h.ports.store.get).mockRejectedValue(new Error('offline'));
    await expect(leavePiPlanMode(h.ports, h.id, 'ask')).rejects.toThrow();
    expect(h.set).not.toHaveBeenCalled();
  });
});
