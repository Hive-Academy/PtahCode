// session-tool-args.schema reads MAX_AGENT_MESSAGE_LENGTH from
// tool-description.builder, whose workspace-intelligence import needs the
// reflect polyfill.
import 'reflect-metadata';
import { SESSION_CHILD_OUTCOME_UNKNOWN_REASON } from '@ptah-extension/shared';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  SESSION_READ_DEFAULT_TAIL_KIB,
  SESSION_READ_MAX_TAIL_KIB,
  type SessionChildCompletionEnvelope,
  type SessionChildSnapshot,
} from '@ptah-extension/cli-agent-runtime';
import {
  SESSION_HANDOFF_UNAVAILABLE_MESSAGE,
  type SessionNamespace,
} from '../namespace-builders/session-namespace.builder';
import { MAX_AGENT_MESSAGE_LENGTH } from './tool-description.builder';
import {
  SessionClearFinishedArgsSchema,
  SessionCloseArgsSchema,
  SessionHandoffArgsSchema,
  SessionReadArgsSchema,
  SessionSendArgsSchema,
  SessionStartArgsSchema,
  SessionStatusArgsSchema,
  SessionStopArgsSchema,
} from './session-tool-args.schema';
import {
  SESSION_TOOL_NAMES,
  buildSessionClearFinishedTool,
  buildSessionCloseTool,
  buildSessionHandoffTool,
  buildSessionReadTool,
  buildSessionSendTool,
  buildSessionStartTool,
  buildSessionStatusTool,
  buildSessionStopTool,
  type SessionToolName,
} from './session-tools';
import {
  HELD_COMPLETIONS_HEADING,
  handleSessionToolCall,
  sessionStartReply,
  sessionStatusReply,
  sessionStopReply,
} from './session-tool-handlers';
import {
  DEFAULT_TOOL_RESULT_BUDGET_CHARS,
  applyToolResultBudget,
  getToolResultBudget,
} from './tool-result-budget';
const PARITY = [
  [buildSessionStartTool, SessionStartArgsSchema, ['branch', 'task']],
  [buildSessionSendTool, SessionSendArgsSchema, ['message', 'sessionId']],
  [buildSessionStatusTool, SessionStatusArgsSchema, []],
  [buildSessionReadTool, SessionReadArgsSchema, ['sessionId']],
  [buildSessionStopTool, SessionStopArgsSchema, ['sessionId']],
  [buildSessionCloseTool, SessionCloseArgsSchema, ['sessionId']],
  [buildSessionClearFinishedTool, SessionClearFinishedArgsSchema, []],
  [
    buildSessionHandoffTool,
    SessionHandoffArgsSchema,
    ['handoffPath', 'prompt'],
  ],
] as const;
describe('session tool definitions', () => {
  it('requests a scoped fix brief on both start and send', () => {
    const tools = [buildSessionStartTool(), buildSessionSendTool()];
    for (const tool of tools) {
      expect(tool.description).toContain(
        'write paths, read ranges and a verify command',
      );
    }
    // Combined character count before adding the brief.
    expect(
      tools.map((tool) => tool.description).join('').length,
    ).toBeLessThanOrEqual(1747);
  });
  it('describes child succession and its status', () => {
    expect(buildSessionHandoffTool().description).toContain(
      'same worktree and branch',
    );
    expect(buildSessionStatusTool().description).toContain('succeededBy');
    expect(buildSessionStartTool().description).toContain('handed-off');
  });
  it('tells a parent whose start timed out to check status before starting again', () => {
    expect(buildSessionStartTool().description).toContain(
      'On a timeout, call ptah_session_status first: a queued or starting child on ' +
        'your branch is your start; do not start again.',
    );
  });
  it.each(PARITY)(
    '%p advertises exactly the keys its schema accepts, closed, with the right required set',
    (build, schema, required) => {
      const tool = build();
      expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(
        Object.keys(schema.shape).sort(),
      );
      expect([...(tool.inputSchema.required ?? [])].sort()).toEqual([
        ...required,
      ]);
      expect(
        (tool.inputSchema as Record<string, unknown>)['additionalProperties'],
      ).toBe(false);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema).not.toHaveProperty('$schema');
    },
  );
  it('lists the eight names in order', () => {
    expect(PARITY.map(([build]) => build().name)).toEqual([
      ...SESSION_TOOL_NAMES,
    ]);
  });
  it('points ptah_session_stop callers to ptah_session_close and explains what stop retains', () => {
    const desc = buildSessionStopTool().description;
    expect(desc).toContain('End the running child');
    expect(desc).toContain('Keeps the finished record and tab');
    expect(desc).toContain('ptah_session_close');
  });
  it('marks status and read read-only only', () => {
    expect(buildSessionStatusTool().annotations?.readOnlyHint).toBe(true);
    expect(buildSessionReadTool().annotations?.readOnlyHint).toBe(true);
    expect(buildSessionStartTool().annotations).toBeUndefined();
    expect(buildSessionStopTool().annotations).toBeUndefined();
    expect(buildSessionCloseTool().annotations).toBeUndefined();
    expect(buildSessionClearFinishedTool().annotations).toBeUndefined();
    expect(buildSessionHandoffTool().annotations).toBeUndefined();
  });
  it('is deterministic: two builds serialise byte-identically', () => {
    for (const [build] of PARITY) {
      expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
    }
  });
});
describe('session tool schemas', () => {
  it.each(['coordination', 'code', 'investigation', 'design', 'security'])(
    'advertises and accepts workKind %s',
    (workKind) => {
      expect(
        SessionStartArgsSchema.parse({ task: 't', branch: 'b', workKind })
          .workKind,
      ).toBe(workKind);
      expect(
        buildSessionStartTool().inputSchema.properties['workKind'],
      ).toEqual({
        type: 'string',
        enum: ['coordination', 'code', 'investigation', 'design', 'security'],
      });
    },
  );
  it.each(['git-only', 'unknown', '', null, 1])(
    'rejects invalid workKind %p',
    (workKind) => {
      expect(
        SessionStartArgsSchema.safeParse({ task: 't', branch: 'b', workKind })
          .success,
      ).toBe(false);
    },
  );
  it('describes the phase and work kind floors and explicit coordination opt-in', () => {
    expect(buildSessionStartTool().description).toContain(
      "Without model or effort the host ranks by phase.kind or workKind: code work gets a balanced model at high effort, investigation, security and design get the most capable model; set workKind 'coordination' for Git, CI or status work only.",
    );
  });
  it('accepts chat effort values and rejects unsupported effort', () => {
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
      expect(
        SessionStartArgsSchema.safeParse({ task: 't', branch: 'b', effort })
          .success,
      ).toBe(true);
    }
    for (const effort of ['minimal', 'turbo']) {
      expect(
        SessionStartArgsSchema.safeParse({ task: 't', branch: 'b', effort })
          .success,
      ).toBe(false);
    }
  });
  it('rejects every caller, parent or permission key', () => {
    for (const key of [
      'callerSessionId',
      'parentSessionId',
      'permissionLevel',
      'worktreePath',
    ]) {
      expect(
        SessionStartArgsSchema.safeParse({ task: 't', branch: 'b', [key]: 'x' })
          .success,
      ).toBe(false);
    }
  });
  it('advertises and validates attach and resolved phase skills', () => {
    const input = {
      task: 't',
      branch: 'feat/shared',
      taskId: 'TASK_2026_584',
      attachToSessionId: 'child-1',
      skills: [{ name: 'review', text: 'Check the diff.' }],
    };
    expect(SessionStartArgsSchema.safeParse(input).success).toBe(true);
    expect(
      SessionStartArgsSchema.safeParse({
        ...input,
        skills: [{ name: 'empty' }],
      }).success,
    ).toBe(false);
    expect(
      SessionStartArgsSchema.safeParse({
        ...input,
        phase: { version: 1, kind: 'implement' },
      }).success,
    ).toBe(false);
    expect(buildSessionStartTool().description).toContain('attachToSessionId');
    expect(buildSessionStartTool().description).toContain('skills');
  });
  it('bounds the task and the label', () => {
    expect(
      SessionStartArgsSchema.safeParse({
        task: 'x'.repeat(MAX_AGENT_MESSAGE_LENGTH + 1),
        branch: 'b',
      }).success,
    ).toBe(false);
    expect(
      SessionStartArgsSchema.safeParse({
        task: 't',
        branch: 'b',
        label: 'l'.repeat(61),
      }).success,
    ).toBe(false);
  });
  it.each([
    ['TASK_2026_584', true],
    ['TASK_2026_584_5e7a', true],
    ['TASK_2026_58', false],
    ['task_2026_584', false],
    ['TASK_2026_584_XYZW', false],
    // One grammar with the host auto-link rules (TASK_2026_854 RR1-8).
    ['TASK_2026_1234', true],
    ['TASK_2026_1234_ab12', true],
    ['TASK_2026_123_AB12', false],
    [`TASK_2026_${'1'.repeat(64)}`, false],
  ])('taskId %s -> %p', (taskId, ok) => {
    expect(
      SessionStartArgsSchema.safeParse({ task: 't', branch: 'b', taskId })
        .success,
    ).toBe(ok);
  });
  it.each([
    ['.ptah/specs/TASK_2026_584', true],
    ['../outside', false],
    ['a/../../b', false],
    ['/abs/path', false],
    ['C:\\abs', false],
    ['\\\\server\\share', false],
  ])('taskFolder %s -> %p', (taskFolder, ok) => {
    expect(
      SessionStartArgsSchema.safeParse({ task: 't', branch: 'b', taskFolder })
        .success,
    ).toBe(ok);
  });
  it('caps deliverables at 20', () => {
    const base = { task: 't', branch: 'b' };
    expect(
      SessionStartArgsSchema.safeParse({
        ...base,
        deliverables: Array.from({ length: 20 }, (_, i) => `d${i}`),
      }).success,
    ).toBe(true);
    expect(
      SessionStartArgsSchema.safeParse({
        ...base,
        deliverables: Array.from({ length: 21 }, (_, i) => `d${i}`),
      }).success,
    ).toBe(false);
  });
  it('accepts the three send modes only', () => {
    for (const mode of ['queue', 'steer', 'if-idle']) {
      expect(
        SessionSendArgsSchema.safeParse({ sessionId: 's', message: 'm', mode })
          .success,
      ).toBe(true);
    }
    expect(
      SessionSendArgsSchema.safeParse({
        sessionId: 's',
        message: 'm',
        mode: 'now',
      }).success,
    ).toBe(false);
  });
  describe('ptah_session_handoff (TASK_2026_655)', () => {
    const ok = { handoffPath: '/repo/HANDOFF.md', prompt: 'Continue' };
    it.each([
      ['/repo/HANDOFF.md', true],
      ['D:\\repo\\HANDOFF.md', true],
      ['D:/repo/HANDOFF.md', true],
      ['\\\\server\\share\\HANDOFF.md', true],
      ['HANDOFF.md', false],
      ['./HANDOFF.md', false],
      ['repo/HANDOFF.md', false],
      ['', false],
    ] as const)('handoffPath %p accepted: %p', (handoffPath, accepted) => {
      const result = SessionHandoffArgsSchema.safeParse({ ...ok, handoffPath });
      expect(result.success).toBe(accepted);
    });
    it('names the absolute-path rule in the failure', () => {
      const result = SessionHandoffArgsSchema.safeParse({
        ...ok,
        handoffPath: 'HANDOFF.md',
      });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe('must be an absolute path');
    });
    it('requires a non-empty prompt, bounded like every agent message', () => {
      const { prompt: _omitted, ...withoutPrompt } = ok;
      expect(SessionHandoffArgsSchema.safeParse(withoutPrompt).success).toBe(
        false,
      );
      expect(
        SessionHandoffArgsSchema.safeParse({ ...ok, prompt: '' }).success,
      ).toBe(false);
      expect(
        SessionHandoffArgsSchema.safeParse({
          ...ok,
          prompt: 'x'.repeat(MAX_AGENT_MESSAGE_LENGTH),
        }).success,
      ).toBe(true);
      expect(
        SessionHandoffArgsSchema.safeParse({
          ...ok,
          prompt: 'x'.repeat(MAX_AGENT_MESSAGE_LENGTH + 1),
        }).success,
      ).toBe(false);
    });
    it('bounds the label to 1..60 and keeps it optional', () => {
      expect(SessionHandoffArgsSchema.safeParse(ok).success).toBe(true);
      for (const [label, accepted] of [
        ['', false],
        ['x'.repeat(60), true],
        ['x'.repeat(61), false],
      ] as const) {
        expect(
          SessionHandoffArgsSchema.safeParse({ ...ok, label }).success,
        ).toBe(accepted);
      }
    });
    it('rejects every caller, cwd or permission key', () => {
      for (const key of [
        'callerSessionId',
        'cwd',
        'workspaceRoot',
        'permissionLevel',
      ]) {
        expect(
          SessionHandoffArgsSchema.safeParse({ ...ok, [key]: 'x' }).success,
        ).toBe(false);
      }
    });
  });
  it('bounds tailKiB to an integer 1..256', () => {
    for (const [tailKiB, ok] of [
      [1, true],
      [256, true],
      [0, false],
      [257, false],
      [1.5, false],
    ] as const) {
      expect(
        SessionReadArgsSchema.safeParse({ sessionId: 's', tailKiB }).success,
      ).toBe(ok);
    }
  });
  it('validates followHandoff on stop, includeFinished on status, and sessionIds on clear_finished strictly', () => {
    expect(SessionStopArgsSchema.safeParse({ sessionId: 's' }).success).toBe(
      true,
    );
    expect(
      SessionStopArgsSchema.safeParse({ sessionId: 's', followHandoff: true })
        .success,
    ).toBe(true);
    expect(
      SessionStopArgsSchema.safeParse({
        sessionId: 's',
        followHandoff: 'yes',
      }).success,
    ).toBe(false);
    expect(
      SessionStopArgsSchema.safeParse({
        sessionId: 's',
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      SessionStatusArgsSchema.safeParse({ includeFinished: true }).success,
    ).toBe(true);
    expect(
      SessionStatusArgsSchema.safeParse({ includeFinished: 'yes' }).success,
    ).toBe(false);
    expect(SessionStatusArgsSchema.safeParse({ extra: true }).success).toBe(
      false,
    );
    expect(
      SessionClearFinishedArgsSchema.safeParse({ closeTabs: true }).success,
    ).toBe(true);
    expect(
      SessionClearFinishedArgsSchema.safeParse({ closeTabs: false }).success,
    ).toBe(true);
    expect(
      SessionClearFinishedArgsSchema.safeParse({ closeTabs: 'true' }).success,
    ).toBe(false);
    expect(SessionClearFinishedArgsSchema.safeParse({}).success).toBe(true);
    expect(
      SessionClearFinishedArgsSchema.safeParse({ sessionIds: ['c-1', 'c-2'] })
        .success,
    ).toBe(true);
    expect(
      SessionClearFinishedArgsSchema.safeParse({ sessionIds: [] }).success,
    ).toBe(false);
    expect(
      SessionClearFinishedArgsSchema.safeParse({
        sessionIds: Array.from({ length: 51 }, (_, i) => `c-${i}`),
      }).success,
    ).toBe(false);
    expect(
      SessionClearFinishedArgsSchema.safeParse({
        sessionIds: ['c-1'],
        callerSessionId: 'p-1',
      }).success,
    ).toBe(false);
  });
});
/* ------------------------------------------------------------------------- */
const CHILD: SessionChildSnapshot = {
  childSessionId: 'c-1',
  parentSessionId: 'p-1',
  label: 'parser fix',
  modelSource: 'default',
  effortSource: 'default',
  branch: 'feat/x',
  baseRef: 'a'.repeat(40),
  workspaceRoot: '/repo',
  worktreePath: '/repo/.worktrees/feat-x',
  deliverables: [],
  status: 'working',
  subagentPtahTools: 'available',
  startedAt: '2026-10-01T12:00:00.000Z',
  turnsSettled: 0,
  reportsDelivered: 0,
  reportsRefused: 0,
};
describe('queued child replies', () => {
  const queued: SessionChildSnapshot = {
    ...CHILD,
    status: 'queued',
    waitingForMemory: true,
  };
  it('reports admission without claiming a tab or worktree exists', () => {
    expect(sessionStartReply({ ok: true, child: queued }).text).toContain(
      'Queued child session',
    );
    expect(sessionStatusReply({ ok: true, children: [queued] }).text).toContain(
      'queued for memory',
    );
    expect(sessionStartReply({ ok: true, child: queued }).text).toContain(
      'no worktree or tab yet',
    );
  });
  it('reports queued cancellation and repeated stop', () => {
    const child: SessionChildSnapshot = {
      ...queued,
      status: 'stopped',
      endReason: 'cancelled before start',
    };
    const result = {
      ok: true as const,
      child,
      requestedSessionId: child.childSessionId,
      followed: false,
    };
    expect(sessionStopReply({ ...result, alreadyEnded: false }).text).toContain(
      'No worktree or tab was created',
    );
    expect(sessionStopReply({ ...result, alreadyEnded: true }).text).toContain(
      'already cancelled',
    );
  });
  it('reports slot and provisioning detail with the relevant next action', () => {
    const slot: SessionChildSnapshot = {
      ...queued,
      startup: {
        kind: 'queued',
        reason: 'slot',
        detail: 'Waiting for the repository checkout lease.',
      },
    };
    expect(sessionStartReply({ ok: true, child: slot }).text).toContain(
      'queued for slot',
    );
    const slotStatus = sessionStatusReply({ ok: true, children: [slot] }).text;
    expect(slotStatus).toContain('checkout lease');
    expect(slotStatus).toContain('ptah_session_stop');
    const provisioning: SessionChildSnapshot = {
      ...CHILD,
      status: 'starting',
      startup: { kind: 'provisioning', stage: 'provider' },
    };
    const provisionStatus = sessionStatusReply({
      ok: true,
      children: [provisioning],
    }).text;
    expect(provisionStatus).toContain('provisioning (provider)');
    expect(provisionStatus).toContain('ptah_session_status');
  });
  it('shows retained failure and reconciliation details in targeted status', () => {
    const rollback = [
      {
        step: 'remove-worktree',
        ok: false,
        phase: 'index-lock',
        status: 'failed',
        resource: '/repo/index.lock',
      },
    ] as const;
    const failed: SessionChildSnapshot = {
      ...CHILD,
      status: 'failed',
      endedAt: CHILD.startedAt,
      startup: {
        kind: 'failed',
        detail: 'Disk full',
        refusal: 'worktree-failed',
        rollback,
      },
    };
    const fault = sessionStatusReply(
      { ok: true, children: [failed] },
      { sessionId: CHILD.childSessionId },
    ).text;
    expect(fault).toContain('Disk full');
    expect(fault).toContain('| index-lock | FAILED | /repo/index.lock |');
    const unresolved: SessionChildSnapshot = {
      ...CHILD,
      status: 'reconciliation-required',
      startup: {
        kind: 'reconciliation-required',
        detail: 'Checkout timed out',
        worktree: {
          branch: CHILD.branch,
          worktreePath: CHILD.worktreePath,
          baseSha: CHILD.baseRef,
        },
      },
    };
    const reconciliation = sessionStatusReply({
      ok: true,
      children: [unresolved],
    }).text;
    expect(reconciliation).toContain('Checkout timed out');
    expect(reconciliation).toContain(
      'Verify the worktree and branch before retrying',
    );
  });
});
const HELD: SessionChildCompletionEnvelope = {
  childSessionId: 'c-1',
  turn: 2,
  verdict: 'unverified',
  text: '<agent-lane-completed cli="ptah-session" turn="2"/>',
};
const HANDED_OFF = {
  ok: true,
  tabId: 'tab-new',
  label: 'Continued: parser fix',
  workspaceRoot: '/repo',
  cwd: '/repo/packages/core',
  tabOpened: true,
  adoptedLanes: [],
  adoptedChildSessions: [],
} as const;
function logger(): Logger & { warn: jest.Mock } {
  return { warn: jest.fn() } as unknown as Logger & { warn: jest.Mock };
}
function fakeSession(
  overrides: Partial<SessionNamespace> = {},
  held: readonly SessionChildCompletionEnvelope[] = [],
): SessionNamespace & { takeHeldCompletions: jest.Mock } {
  return {
    start: jest.fn().mockResolvedValue({ ok: true, child: CHILD }),
    send: jest
      .fn()
      .mockResolvedValue({ delivered: true, effect: 'started-turn' }),
    status: jest.fn().mockResolvedValue({ ok: true, children: [CHILD] }),
    read: jest.fn().mockResolvedValue({
      ok: true,
      result: {
        child: CHILD,
        transcript: 'TRANSCRIPT',
        truncated: false,
        available: true,
      },
    }),
    stop: jest.fn().mockResolvedValue({
      ok: true,
      child: { ...CHILD, status: 'stopped' },
      requestedSessionId: 'c-1',
      followed: false,
      alreadyEnded: false,
    }),
    close: jest.fn().mockResolvedValue({
      ok: true,
      childSessionId: 'c-1',
      label: CHILD.label,
      alreadyFinished: false,
      cleared: true,
      tab: { outcome: 'closed' },
    }),
    clearFinished: jest
      .fn()
      .mockResolvedValue({ ok: true, cleared: ['c-1'], skipped: [] }),
    handoff: jest.fn().mockResolvedValue(HANDED_OFF),
    ...overrides,
    takeHeldCompletions: jest.fn(() => held),
  } as SessionNamespace & { takeHeldCompletions: jest.Mock };
}
const call = (
  name: SessionToolName,
  args: unknown,
  session: SessionNamespace,
  log = logger(),
) => handleSessionToolCall(name, args, session, log);
describe('handleSessionToolCall', () => {
  it.each(['coordination', 'code', 'investigation', 'design', 'security'])(
    'forwards workKind %s to the session namespace',
    async (workKind) => {
      const session = fakeSession();
      const input = { task: 't', branch: 'b', workKind };
      const reply = await call('ptah_session_start', input, session);
      expect(reply.isError).toBe(false);
      expect(session.start).toHaveBeenCalledWith(input);
    },
  );
  it('rejects unsupported workKind before starting a session', async () => {
    const session = fakeSession();
    const reply = await call(
      'ptah_session_start',
      { task: 't', branch: 'b', workKind: 'git-only' },
      session,
    );
    expect(reply.isError).toBe(true);
    expect(session.start).not.toHaveBeenCalled();
  });
  it('prints the rule and input in start and status replies', () => {
    const child: SessionChildSnapshot = {
      ...CHILD,
      model: 'claude-sonnet-5-5',
      effort: 'high',
      modelSource: 'ranking',
      effortSource: 'ranking',
      settingReason: { rule: 'code-work-kind', input: 'phase.kind implement' },
    };
    for (const reply of [
      sessionStartReply({ ok: true, child }),
      sessionStatusReply({ ok: true, children: [child] }),
    ]) {
      expect(reply.text).toContain(
        'model claude-sonnet-5-5 (ranking); effort high (ranking); code-work-kind: phase.kind implement',
      );
    }
  });
  it('names the predecessor, not the child itself, for held messages lost in a handoff', () => {
    const child: SessionChildSnapshot = {
      ...CHILD,
      succeeds: 'c-0',
      undeliveredHeldMessages: [{ index: 2, preview: 'fix the lint' }],
    };
    expect(sessionStatusReply({ ok: true, children: [child] }).text).toContain(
      'not delivered: continued from c-0, but 1 held message(s) could not be sent to this session: #2 "fix the lint". Send them again.',
    );
  });
  it('labels legacy records with reason unavailable in start and status', () => {
    for (const reply of [
      sessionStartReply({ ok: true, child: CHILD }),
      sessionStatusReply({ ok: true, children: [CHILD] }),
    ]) {
      expect(reply.text).toContain(
        'model default (default); effort default (default); reason unavailable',
      );
    }
  });
  it('start result text shows model and effort with both sources', async () => {
    const child = {
      ...CHILD,
      model: 'claude-opus-4',
      effort: 'high' as const,
      modelSource: 'model' as const,
      effortSource: 'ranking' as const,
    };
    const session = fakeSession({
      start: jest.fn().mockResolvedValue({ ok: true, child }),
    });
    const reply = await call(
      'ptah_session_start',
      { task: 't', branch: 'b' },
      session,
    );
    expect(reply.text).toContain(
      'model claude-opus-4 (model); effort high (ranking)',
    );
  });
  it('says an existing child was returned when the start already exists', async () => {
    const session = fakeSession({
      start: jest
        .fn()
        .mockResolvedValue({ ok: true, child: CHILD, alreadyExists: true }),
    });
    const reply = await call(
      'ptah_session_start',
      { task: 't', branch: CHILD.branch },
      session,
    );
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain('Not started again');
    expect(reply.text).toContain(CHILD.childSessionId);
    expect(reply.text).not.toContain('Started child session');
  });
  it.each(['minimal', 'turbo'])(
    'refuses unsupported effort %s with the accepted list',
    async (effort) => {
      const session = fakeSession();
      const reply = await call(
        'ptah_session_start',
        { task: 't', branch: 'b', effort },
        session,
      );
      expect(reply.text).toContain('refused (invalid-effort)');
      expect(reply.text).toContain('low, medium, high, xhigh, max');
      expect(session.start).not.toHaveBeenCalled();
    },
  );
  it('a zod failure is isError naming the field, and the namespace is not called', async () => {
    const session = fakeSession();
    const reply = await call('ptah_session_start', { task: 't' }, session);
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/invalid ptah_session_start arguments: branch/);
    expect(reply.text).toMatch(/Required: "task" and "branch"/);
    expect(session.start).not.toHaveBeenCalled();
  });
  it('forwards no caller from the arguments (a caller key is rejected)', async () => {
    const session = fakeSession();
    const reply = await call(
      'ptah_session_status',
      { callerSessionId: 'someone-else' },
      session,
    );
    expect(reply.isError).toBe(true);
    expect(session.status).not.toHaveBeenCalled();
  });
  it('renders a started child with its handle, branch and worktree', async () => {
    const session = fakeSession();
    const reply = await call(
      'ptah_session_start',
      { task: 'fix', branch: 'feat/x' },
      session,
    );
    expect(session.start).toHaveBeenCalledWith({
      task: 'fix',
      branch: 'feat/x',
    });
    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(/sessionId c-1/);
    expect(reply.text).toMatch(/feat\/x/);
    expect(reply.text).toMatch(/\/repo\/\.worktrees\/feat-x/);
    expect(reply.text).toContain(
      'model default (default); effort default (default)',
    );
  });
  it('a plain refusal is a plain-text answer with code and detail', async () => {
    const session = fakeSession({
      start: jest.fn().mockResolvedValue({
        ok: false,
        refusal: 'cap-reached',
        detail: '3 child sessions are already live',
      }),
    });
    const reply = await call(
      'ptah_session_start',
      { task: 't', branch: 'b' },
      session,
    );
    expect(reply).toEqual({
      isError: false,
      text: 'ptah_session_start refused (cap-reached): 3 child sessions are already live',
    });
  });
  it.each(['session-start-failed', 'worktree-failed'])(
    '%s is isError with the rollback table',
    async (refusal) => {
      const session = fakeSession({
        start: jest.fn().mockResolvedValue({
          ok: false,
          refusal,
          detail: 'host refused',
          rollback: [
            { step: 'remove-worktree', ok: true },
            { step: 'delete-branch', ok: false, detail: 'locked' },
          ],
        }),
      });
      const reply = await call(
        'ptah_session_start',
        { task: 't', branch: 'b' },
        session,
      );
      expect(reply.isError).toBe(true);
      expect(reply.text).toMatch(new RegExp(`refused \\(${refusal}\\)`));
      expect(reply.text).toMatch(/\| remove-worktree \| done \|/);
      expect(reply.text).toMatch(/\| delete-branch \| FAILED \| locked \|/);
    },
  );
  it('defaults nothing itself: send passes mode through (namespace defaults it)', async () => {
    const session = fakeSession();
    await call(
      'ptah_session_send',
      { sessionId: 'c-1', message: 'go' },
      session,
    );
    expect(session.send).toHaveBeenCalledWith({
      childSessionId: 'c-1',
      message: 'go',
      mode: undefined,
    });
  });
  it('a send refusal states the reason verbatim', async () => {
    const session = fakeSession({
      send: jest.fn().mockResolvedValue({
        delivered: false,
        reason: 'busy',
        detail: 'the child is mid-turn',
      }),
    });
    const reply = await call(
      'ptah_session_send',
      { sessionId: 'c-1', message: 'go', mode: 'if-idle' },
      session,
    );
    expect(reply).toEqual({
      isError: false,
      text: 'Message NOT delivered to c-1 (busy): the child is mid-turn',
    });
  });
  it('status with no children says so; a lookup refusal is plain text', async () => {
    const empty = fakeSession({
      status: jest.fn().mockResolvedValue({ ok: true, children: [] }),
    });
    expect((await call('ptah_session_status', {}, empty)).text).toBe(
      'This session has no child sessions.',
    );
    const refused = fakeSession({
      status: jest.fn().mockResolvedValue({
        ok: false,
        reason: 'not-a-child-of-caller',
        detail: 'c-9 belongs to another session',
      }),
    });
    expect(
      await call('ptah_session_status', { sessionId: 'c-9' }, refused),
    ).toEqual({
      isError: false,
      text: 'ptah_session_status refused (not-a-child-of-caller): c-9 belongs to another session',
    });
  });
  it('names the successor of a handed-off child', async () => {
    const session = fakeSession({
      status: jest.fn().mockResolvedValue({
        ok: true,
        children: [
          { ...CHILD, status: 'handed-off', succeededBy: 'successor-1' },
        ],
      }),
    });
    const reply = await call('ptah_session_status', {}, session);
    expect(reply.text).toContain(
      '- parser fix (c-1): Handed off (handed-off) — no reason recorded; successor successor-1',
    );
    const full = await call(
      'ptah_session_status',
      { includeFinished: true },
      session,
    );
    expect(full.text).toContain('handed-off; succeededBy successor-1');
  });
  it('renders an ended record without an end cause as unknown, never a guessed kind', async () => {
    const legacy: SessionChildSnapshot = {
      ...CHILD,
      status: 'ended',
      endedAt: '2026-10-01T12:40:00.000Z',
    };
    const recorded: SessionChildSnapshot = {
      ...CHILD,
      childSessionId: 'c-2',
      status: 'ended',
      endedAt: '2026-10-01T12:41:00.000Z',
      outcome: {
        kind: 'unknown',
        reason: 'some guessed text',
        endedAt: '2026-10-01T12:41:00.000Z',
      },
    };
    const session = fakeSession({
      status: jest
        .fn()
        .mockResolvedValue({ ok: true, children: [legacy, recorded] }),
    });
    const reply = await call('ptah_session_status', {}, session);
    expect(reply.text).toContain('Finished: 2 (Unknown 2)');
    expect(reply.text).toContain(
      `- parser fix (c-1): Unknown (unknown) — ${SESSION_CHILD_OUTCOME_UNKNOWN_REASON}; ended 2026-10-01T12:40:00.000Z`,
    );
    expect(reply.text).toContain(
      `- parser fix (c-2): Unknown (unknown) — ${SESSION_CHILD_OUTCOME_UNKNOWN_REASON}; ended 2026-10-01T12:41:00.000Z`,
    );
    expect(reply.text).not.toContain('some guessed text');
    expect(reply.text).not.toContain('interrupted');
  });
  it('counts every outcome kind, unknown included, and shows the cause when recorded', async () => {
    const kinds = [
      'completed',
      'handed-off',
      'stopped',
      'interrupted',
      'failed',
      'timed-out',
      'unknown',
    ] as const;
    const children: SessionChildSnapshot[] = kinds.map(
      (kind, index): SessionChildSnapshot => ({
        ...CHILD,
        childSessionId: `c-${index}`,
        status: kind === 'handed-off' ? 'handed-off' : 'ended',
        endedAt: '2026-10-01T13:00:00.000Z',
        outcome: {
          kind,
          reason:
            kind === 'stopped'
              ? 'stopped by the parent session p-1 (ptah_session_stop)'
              : `${kind} reason`,
          ...(kind === 'stopped' ? { cause: 'parent-stop' } : {}),
          endedAt: '2026-10-01T13:00:00.000Z',
        },
      }),
    );
    const session = fakeSession({
      status: jest.fn().mockResolvedValue({ ok: true, children }),
    });
    const reply = await call('ptah_session_status', {}, session);
    expect(reply.text).toContain(
      'Finished: 7 (Completed 1, Handed off 1, Stopped 1, Interrupted 1, ' +
        'Failed 1, Timed out 1, Unknown 1)',
    );
    expect(reply.text).toContain(
      '- parser fix (c-2): Stopped (stopped) — stopped by the parent session ' +
        'p-1 (ptah_session_stop) [cause parent-stop]; ended 2026-10-01T13:00:00.000Z',
    );
  });
  it('shows an idle child with no settled turn as starting, not idle', async () => {
    const session = fakeSession({
      status: jest.fn().mockResolvedValue({
        ok: true,
        children: [{ ...CHILD, status: 'idle', turnsSettled: 0 }],
      }),
      read: jest.fn().mockResolvedValue({
        ok: true,
        result: {
          child: { ...CHILD, status: 'idle', turnsSettled: 0 },
          transcript: '',
          truncated: false,
          available: false,
        },
      }),
    });
    const reply = await call('ptah_session_status', {}, session);
    expect(reply.text).toContain(
      '- parser fix (c-1): starting (first turn not started)',
    );
    expect(reply.text).not.toMatch(/\(c-1\): idle/);
    const read = await call('ptah_session_read', { sessionId: 'c-1' }, session);
    expect(read.text).toContain('starting (first turn not started)');
    const settled = fakeSession({
      status: jest.fn().mockResolvedValue({
        ok: true,
        children: [{ ...CHILD, status: 'idle', turnsSettled: 1 }],
      }),
    });
    expect((await call('ptah_session_status', {}, settled)).text).toContain(
      '- parser fix (c-1): idle',
    );
  });
  it('lists a pending start with its id, branch and start time', async () => {
    const pending: SessionChildSnapshot = {
      ...CHILD,
      childSessionId: 'c-pending',
      status: 'starting',
      baseRef: '',
      worktreePath: '',
    };
    const session = fakeSession({
      status: jest.fn().mockResolvedValue({ ok: true, children: [pending] }),
    });
    const reply = await call('ptah_session_status', {}, session);
    expect(reply.text).toContain(
      '- parser fix (c-pending): starting\n  branch feat/x; started 2026-10-01T12:00:00.000Z',
    );
    expect(reply.text).not.toContain('worktree ');
    expect(reply.text).not.toContain('Finished:');
  });
  it('shows model and effort in status', async () => {
    const session = fakeSession({
      status: jest.fn().mockResolvedValue({
        ok: true,
        children: [{ ...CHILD, model: 'opus', effort: 'low' }, CHILD],
      }),
    });
    const reply = await call('ptah_session_status', {}, session);
    expect(reply.text).toContain('model opus (default); effort low (default)');
    expect(reply.text).toContain(
      'model default (default); effort default (default)',
    );
  });
  it('shows quiet lastCompletion delivery without altering normal delivered text', async () => {
    const session = fakeSession({
      status: jest.fn().mockResolvedValue({
        ok: true,
        children: [
          {
            ...CHILD,
            childSessionId: 'c-quiet',
            lastCompletion: {
              turn: 2,
              verdict: 'delivered',
              delivered: true,
              quiet: true,
            },
          },
          {
            ...CHILD,
            childSessionId: 'c-normal',
            lastCompletion: {
              turn: 1,
              verdict: 'delivered',
              delivered: true,
            },
          },
        ],
      }),
    });
    const reply = await call('ptah_session_status', {}, session);
    expect(reply.text).toContain(
      'last completion: turn 2, delivered, delivered quietly (no parent turn started)',
    );
    expect(reply.text).toContain(
      'last completion: turn 1, delivered, delivered\n',
    );
  });
  it('stop states that tab, transcript, worktree and branch remain', async () => {
    const reply = await call(
      'ptah_session_stop',
      { sessionId: 'c-1' },
      fakeSession(),
    );
    expect(reply.text).toContain('Stopped "parser fix" (c-1): stopped');
    expect(reply.text).toMatch(/tab, its transcript, the worktree/);
    expect(reply.text).toMatch(/branch feat\/x remain/);
  });
  it('stop with followHandoff appends the followed handoff note', async () => {
    const session = fakeSession({
      stop: jest.fn().mockResolvedValue({
        ok: true,
        child: { ...CHILD, childSessionId: 'c-2', status: 'stopped' },
        requestedSessionId: 'c-1',
        followed: true,
        alreadyEnded: false,
      }),
    });
    const reply = await call(
      'ptah_session_stop',
      { sessionId: 'c-1', followHandoff: true },
      session,
    );
    expect(session.stop).toHaveBeenCalledWith('c-1', { followHandoff: true });
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain(
      'Stopped "parser fix" (c-2): stopped (followed the handoff from c-1).',
    );
  });
  it('stop when alreadyEnded states nothing was stopped with the outcome kind', async () => {
    const session = fakeSession({
      stop: jest.fn().mockResolvedValue({
        ok: true,
        child: {
          ...CHILD,
          status: 'ended',
          outcome: {
            kind: 'completed',
            reason: 'stopped by the user (stop button or tab closed)',
            cause: 'user-stop',
            endedAt: '2026-10-01T12:30:00.000Z',
          },
        },
        requestedSessionId: 'c-1',
        followed: false,
        alreadyEnded: true,
      }),
    });
    const reply = await call(
      'ptah_session_stop',
      { sessionId: 'c-1' },
      session,
    );
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain(
      'Session "parser fix" (c-1) had already ended (completed): nothing was stopped.',
    );
    expect(reply.text).toContain(
      'Outcome: Completed (completed) — stopped by the user (stop button or ' +
        'tab closed) [cause user-stop]; ended 2026-10-01T12:30:00.000Z.',
    );
  });
  it('stop on a handed-off child without followHandoff refuses in plain text naming the successor id', async () => {
    const session = fakeSession({
      stop: jest.fn().mockResolvedValue({
        ok: false,
        reason: 'handed-off',
        detail:
          'Session c-1 already handed off to successor c-2 (working). Pass followHandoff: true to stop the successor.',
        requestedSessionId: 'c-1',
        successorId: 'c-2',
        successorStatus: 'working',
      }),
    });
    const reply = await call(
      'ptah_session_stop',
      { sessionId: 'c-1' },
      session,
    );
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain(
      'ptah_session_stop refused (handed-off): nothing was stopped.',
    );
    expect(reply.text).toContain('c-2');
  });
  it('stop of a live child names the stopped session and its outcome', async () => {
    const session = fakeSession({
      stop: jest.fn().mockResolvedValue({
        ok: true,
        child: {
          ...CHILD,
          status: 'stopped',
          endedAt: '2026-10-01T12:31:00.000Z',
          outcome: {
            kind: 'stopped',
            reason: 'stopped by the parent session p-1 (ptah_session_stop)',
            cause: 'parent-stop',
            endedAt: '2026-10-01T12:31:00.000Z',
          },
        },
        requestedSessionId: 'c-1',
        followed: false,
        alreadyEnded: false,
      }),
    });
    const reply = await call(
      'ptah_session_stop',
      { sessionId: 'c-1' },
      session,
    );
    expect(reply.text).toContain('Stopped "parser fix" (c-1): stopped.');
    expect(reply.text).toContain(
      'Outcome: Stopped (stopped) — stopped by the parent session p-1 ' +
        '(ptah_session_stop) [cause parent-stop]; ended 2026-10-01T12:31:00.000Z.',
    );
  });
  it('status default list mode renders live children in full, finished counts, one short line per finished child, and the hint', async () => {
    const finishedCompleted: SessionChildSnapshot = {
      ...CHILD,
      childSessionId: 'c-2',
      label: 'done lane',
      status: 'ended',
      endedAt: '2026-10-01T12:20:00.000Z',
      endReason: 'user-stop',
      outcome: {
        kind: 'completed',
        reason: 'user-stop',
        endedAt: '2026-10-01T12:20:00.000Z',
      },
    };
    const finishedHandedOff: SessionChildSnapshot = {
      ...CHILD,
      childSessionId: 'c-3',
      label: 'handed lane',
      status: 'handed-off',
      succeededBy: 'c-4',
      endedAt: '2026-10-01T12:25:00.000Z',
      endReason: 'runtime-cap',
      outcome: {
        kind: 'handed-off',
        reason: 'runtime-cap',
        endedAt: '2026-10-01T12:25:00.000Z',
        successorId: 'c-4',
      },
    };
    const finishedInterrupted: SessionChildSnapshot = {
      ...CHILD,
      childSessionId: 'c-5',
      label: 'crashed lane',
      status: 'ended',
      endedAt: '2026-10-01T12:28:00.000Z',
      endReason: 'stream-exit',
      outcome: {
        kind: 'interrupted',
        reason: 'stream-exit',
        endedAt: '2026-10-01T12:28:00.000Z',
      },
    };
    const session = fakeSession({
      status: jest.fn().mockResolvedValue({
        ok: true,
        children: [
          CHILD,
          finishedCompleted,
          finishedHandedOff,
          finishedInterrupted,
        ],
      }),
    });
    const reply = await call('ptah_session_status', {}, session);
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain('- parser fix (c-1): working');
    expect(reply.text).toContain('  branch feat/x from');
    expect(reply.text).toContain(
      'Finished: 3 (Completed 1, Handed off 1, Interrupted 1)',
    );
    expect(reply.text).toContain(
      '- done lane (c-2): Completed (completed) — user-stop; ended 2026-10-01T12:20:00.000Z',
    );
    expect(reply.text).toContain(
      '- handed lane (c-3): Handed off (handed-off) — runtime-cap; ended 2026-10-01T12:25:00.000Z; successor c-4',
    );
    expect(reply.text).toContain(
      '- crashed lane (c-5): Interrupted (interrupted) — stream-exit; ended 2026-10-01T12:28:00.000Z',
    );
    expect(reply.text).toContain(
      'Use includeFinished: true for full records, ptah_session_clear_finished to remove them.',
    );
  });
  it('status with includeFinished: true renders full records and outcome details for terminal children', async () => {
    const finishedHandedOff: SessionChildSnapshot = {
      ...CHILD,
      childSessionId: 'c-3',
      label: 'handed lane',
      status: 'handed-off',
      succeededBy: 'c-4',
      endedAt: '2026-10-01T12:25:00.000Z',
      endReason: 'runtime-cap',
      outcome: {
        kind: 'handed-off',
        reason: 'runtime-cap',
        endedAt: '2026-10-01T12:25:00.000Z',
        successorId: 'c-4',
      },
    };
    const session = fakeSession({
      status: jest.fn().mockResolvedValue({
        ok: true,
        children: [finishedHandedOff],
      }),
    });
    const reply = await call(
      'ptah_session_status',
      { includeFinished: true },
      session,
    );
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain('  branch feat/x from');
    expect(reply.text).toContain(
      '  outcome: Handed off (handed-off) — runtime-cap; ended 2026-10-01T12:25:00.000Z; successor c-4',
    );
    expect(reply.text).not.toContain(
      'Use includeFinished: true for full records',
    );
  });
  it('forwards closeTabs and reports each tab outcome', async () => {
    const session = fakeSession({
      clearFinished: jest.fn().mockResolvedValue({
        ok: true,
        cleared: ['a', 'b', 'c', 'd'],
        skipped: [],
        tabs: [
          { childSessionId: 'a', outcome: 'closed' },
          { childSessionId: 'b', outcome: 'skipped', reason: 'unsent-input' },
          { childSessionId: 'c', outcome: 'not-open' },
          { childSessionId: 'd', outcome: 'unavailable' },
        ],
      }),
    });
    const reply = await call(
      'ptah_session_clear_finished',
      { closeTabs: true },
      session,
    );
    expect(session.clearFinished).toHaveBeenCalledWith(undefined, {
      closeTabs: true,
    });
    expect(reply.text).toContain('Closed 1 tab(s): a.');
    expect(reply.text).toContain(
      'Kept 1 tab(s) open: b (unsent-input: unsent input in the tab).',
    );
    expect(reply.text).toContain('1 tab(s) were not open: c.');
    expect(reply.text).toContain(
      'Could not confirm 1 tab(s) (they may still be open): d.',
    );
  });

  it('clear_finished reports cleared and skipped ids with reasons, and returns isError on unattributed-caller', async () => {
    const session = fakeSession({
      clearFinished: jest.fn().mockResolvedValue({
        ok: true,
        cleared: ['c-1', 'c-2'],
        skipped: [
          { childSessionId: 'c-3', reason: 'live' },
          { childSessionId: 'c-4', reason: 'unknown-child' },
          { childSessionId: 'c-5', reason: 'held-completion' },
        ],
      }),
    });
    const reply = await call(
      'ptah_session_clear_finished',
      { sessionIds: ['c-1', 'c-2', 'c-3', 'c-4'] },
      session,
    );
    expect(session.clearFinished).toHaveBeenCalledWith([
      'c-1',
      'c-2',
      'c-3',
      'c-4',
    ]);
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain('Cleared 2 finished session(s): c-1, c-2');
    expect(reply.text).toContain(
      'c-3 (live: still live; live sessions are never cleared)',
    );
    expect(reply.text).toContain('c-4 (unknown-child: no such session)');
    expect(reply.text).toContain(
      'c-5 (held-completion: its completion was not delivered yet',
    );
    const unattributed = fakeSession({
      clearFinished: jest.fn().mockResolvedValue({
        ok: false,
        reason: 'unattributed-caller',
        detail: 'Caller session id is required.',
      }),
    });
    const errReply = await call(
      'ptah_session_clear_finished',
      {},
      unattributed,
    );
    expect(errReply.isError).toBe(true);
    expect(errReply.text).toContain(
      'ptah_session_clear_finished refused (unattributed-caller): Caller session id is required.',
    );
  });

  describe('ptah_session_close', () => {
    it('closes a child and formats closed, deferred, and skipped tab outcomes', async () => {
      const closed = await call(
        'ptah_session_close',
        { sessionId: 'c-1' },
        fakeSession(),
      );
      expect(closed.isError).toBe(false);
      expect(closed.text).toContain(
        `Closed "${CHILD.label}" (c-1): ended and cleared from the session list.`,
      );
      expect(closed.text).toContain('Tab closed.');
      expect(closed.text).toContain('Transcript, worktree and branch remain.');

      const deferred = await call(
        'ptah_session_close',
        { sessionId: 'c-1' },
        fakeSession({
          close: jest.fn().mockResolvedValue({
            ok: true,
            childSessionId: 'c-1',
            label: CHILD.label,
            alreadyFinished: true,
            cleared: true,
            tab: { outcome: 'deferred' },
          }),
        }),
      );
      expect(deferred.isError).toBe(false);
      expect(deferred.text).toContain(
        'was already finished; cleared from the session list.',
      );
      expect(deferred.text).toContain(
        'Tab close scheduled for when the ending turn finishes.',
      );
    });

    it('formats refusals as plain text with their code and detail', async () => {
      const refused = await call(
        'ptah_session_close',
        { sessionId: 'c-1' },
        fakeSession({
          close: jest.fn().mockResolvedValue({
            ok: false,
            reason: 'unsent-input',
            detail:
              'session c-1 tab cannot close (unsent-input); nothing was closed.',
          }),
        }),
      );
      expect(refused.isError).toBe(false);
      expect(refused.text).toBe(
        'ptah_session_close refused (unsent-input): session c-1 tab cannot close (unsent-input); nothing was closed.',
      );
    });
  });

  describe('held completions', () => {
    it('names an uncollected quiet note as such in the status', async () => {
      const heldCompletion = {
        turn: 2,
        verdict: 'delivered' as const,
        heldSince: '2026-10-01T12:00:00.000Z',
      };
      const statusOf = async (child: SessionChildSnapshot) =>
        (
          await call(
            'ptah_session_status',
            {},
            fakeSession({
              status: jest
                .fn()
                .mockResolvedValue({ ok: true, children: [child] }),
            }),
          )
        ).text;
      expect(await statusOf({ ...CHILD, heldCompletion })).toContain(
        '  held completion: turn 2',
      );
      expect(
        await statusOf({
          ...CHILD,
          heldCompletion: { ...heldCompletion, quiet: true },
        }),
      ).toContain('  quiet completion note: turn 2');
    });
    it('appends the held block to every tool, once', async () => {
      const args: Record<SessionToolName, unknown> = {
        ptah_session_start: { task: 't', branch: 'b' },
        ptah_session_send: { sessionId: 'c-1', message: 'm' },
        ptah_session_status: {},
        ptah_session_read: { sessionId: 'c-1' },
        ptah_session_stop: { sessionId: 'c-1' },
        ptah_session_close: { sessionId: 'c-1' },
        ptah_session_clear_finished: {},
        ptah_session_handoff: { handoffPath: '/repo/HANDOFF.md', prompt: 'p' },
      };
      for (const name of SESSION_TOOL_NAMES) {
        const session = fakeSession({}, [HELD]);
        const reply = await call(name, args[name], session);
        expect(session.takeHeldCompletions).toHaveBeenCalledTimes(1);
        expect(reply.text).toContain(HELD_COMPLETIONS_HEADING);
        expect(reply.text).toContain(HELD.text);
      }
    });
    it('appends nothing when nothing is held', async () => {
      const reply = await call('ptah_session_status', {}, fakeSession());
      expect(reply.text).not.toContain(HELD_COMPLETIONS_HEADING);
    });
    it('also appends to an error result', async () => {
      const reply = await call(
        'ptah_session_start',
        {},
        fakeSession({}, [HELD]),
      );
      expect(reply.isError).toBe(true);
      expect(reply.text).toContain(HELD.text);
    });
    it('read puts the held block BEFORE the transcript so a prefix cut keeps it', async () => {
      const reply = await call(
        'ptah_session_read',
        { sessionId: 'c-1' },
        fakeSession({}, [HELD]),
      );
      expect(reply.text.indexOf(HELD.text)).toBeLessThan(
        reply.text.indexOf('TRANSCRIPT'),
      );
    });
    it('a failing take is logged by kind only and the reply still goes out', async () => {
      const session = fakeSession();
      session.takeHeldCompletions.mockImplementation(() => {
        throw new Error('registry gone SECRET-CONTINUATION');
      });
      const log = logger();
      const reply = await call('ptah_session_status', {}, session, log);
      expect(reply.isError).toBe(false);
      expect(reply.text).toMatch(/c-1/);
      expect(log.warn).toHaveBeenCalledWith(
        '[MCP] could not collect held session completions: Error',
      );
      expect(reply.text).not.toContain('SECRET-CONTINUATION');
    });
  });
  it('a thrown namespace error (no spawner) is isError naming the cause', async () => {
    const session = fakeSession({
      start: jest
        .fn()
        .mockRejectedValue(new Error('Agent sessions are unavailable')),
    });
    const reply = await call(
      'ptah_session_start',
      { task: 't', branch: 'b' },
      session,
    );
    expect(reply).toEqual({
      isError: true,
      text: 'ptah_session_start failed: Agent sessions are unavailable',
    });
  });
});
/* ------------------------------------------------------------------------- */
describe('handleSessionToolCall › ptah_session_handoff (TASK_2026_655)', () => {
  const PROMPT = 'SECRET-CONTINUATION Continue from /repo/HANDOFF.md';
  const ARGS = { handoffPath: '/repo/HANDOFF.md', prompt: PROMPT };
  it('passes the parsed arguments to the namespace (no caller key)', async () => {
    const session = fakeSession();
    await call('ptah_session_handoff', { ...ARGS, label: 'next' }, session);
    expect(session.handoff).toHaveBeenCalledWith({ ...ARGS, label: 'next' });
  });
  it('an opened tab names label, tab and cwd, and states tabOpened: true', async () => {
    const reply = await call('ptah_session_handoff', ARGS, fakeSession());
    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(
      /^Opened a new session "Continued: parser fix" \(tab tab-new\) in \/repo\/packages\/core\./,
    );
    expect(reply.text).toMatch(/tabOpened: true\./);
    expect(reply.text).toMatch(/stopped/);
    expect(reply.text).toMatch(/history/);
    expect(reply.text).not.toMatch(/close this session/);
    expect(reply.text).not.toMatch(/Handed off/);
    expect(reply.text).toMatch(/Do no further work here\./);
    expect(reply.text).not.toContain(PROMPT);
  });
  it('a tab no window took states tabOpened: false and where to find it', async () => {
    const session = fakeSession({
      handoff: jest.fn().mockResolvedValue({ ...HANDED_OFF, tabOpened: false }),
    });
    const reply = await call('ptah_session_handoff', ARGS, session);
    expect(reply.isError).toBe(false);
    expect(reply.text).toMatch(
      /^Started a new session "Continued: parser fix"/,
    );
    expect(reply.text).toMatch(/tabOpened: false\./);
    expect(reply.text).toMatch(/no tab appeared/);
    expect(reply.text).toMatch(/session list/);
    expect(reply.text).toMatch(/stopped/);
    expect(reply.text).toMatch(/history/);
    expect(reply.text).not.toMatch(/close this session/);
    expect(reply.text).not.toMatch(/Handed off/);
    expect(reply.text).not.toMatch(/tabOpened: true/);
  });
  it('lists the lanes and child sessions the new session adopted', async () => {
    const session = fakeSession({
      handoff: jest.fn().mockResolvedValue({
        ...HANDED_OFF,
        adoptedLanes: ['lane-a', 'lane-b'],
        adoptedChildSessions: ['child-c'],
      }),
    });
    const reply = await call('ptah_session_handoff', ARGS, session);
    expect(reply.text).toContain(
      'Adopted by the new session: lanes lane-a, lane-b; child sessions child-c.',
    );
  });
  it('names only the kind of work that was adopted, and nothing when none was', async () => {
    const lanesOnly = await call(
      'ptah_session_handoff',
      ARGS,
      fakeSession({
        handoff: jest
          .fn()
          .mockResolvedValue({ ...HANDED_OFF, adoptedLanes: ['lane-a'] }),
      }),
    );
    expect(lanesOnly.text).toContain(
      'Adopted by the new session: lanes lane-a.',
    );
    expect(lanesOnly.text).not.toContain('child sessions');
    const none = await call('ptah_session_handoff', ARGS, fakeSession());
    expect(none.text).not.toContain('Adopted');
  });
  it.each([
    'unattributed-caller',
    'child-session',
    'already-handed-off',
    'chat-runtime-unavailable',
    'mcp-unavailable',
    'no-workspace',
    'handoff-file-missing',
  ] as const)(
    'refusal %s is a plain-text answer with code and detail',
    async (refusal) => {
      const session = fakeSession({
        handoff: jest
          .fn()
          .mockResolvedValue({ ok: false, refusal, detail: 'the detail' }),
      });
      const reply = await call('ptah_session_handoff', ARGS, session);
      expect(reply).toEqual({
        isError: false,
        text: `ptah_session_handoff refused (${refusal}): the detail`,
      });
    },
  );
  it('session-start-failed is isError and keeps the late-open detail verbatim', async () => {
    const detail =
      'The new session did not confirm its start in time; it may still open ' +
      'late. Look for it in the sessions panel.';
    const session = fakeSession({
      handoff: jest.fn().mockResolvedValue({
        ok: false,
        refusal: 'session-start-failed',
        detail,
      }),
    });
    const reply = await call('ptah_session_handoff', ARGS, session);
    expect(reply).toEqual({
      isError: true,
      text: `ptah_session_handoff refused (session-start-failed): ${detail}`,
    });
  });
  it.each([
    ['a missing prompt', { handoffPath: '/repo/HANDOFF.md' }, /prompt/],
    ['an empty prompt', { ...ARGS, prompt: '' }, /prompt/],
    ['a relative path', { ...ARGS, handoffPath: 'HANDOFF.md' }, /absolute/],
  ])(
    '%s is isError naming the rule, and the namespace is not called',
    async (_case, args, field) => {
      const session = fakeSession();
      const reply = await call('ptah_session_handoff', args, session);
      expect(reply.isError).toBe(true);
      expect(reply.text).toMatch(/invalid ptah_session_handoff arguments/);
      expect(reply.text).toMatch(field);
      expect(reply.text).toMatch(
        /Required: "handoffPath" \(absolute\) and a non-empty "prompt"/,
      );
      expect(reply.text).not.toContain('SECRET-CONTINUATION');
      expect(session.handoff).not.toHaveBeenCalled();
    },
  );
  it('an oversized prompt is rejected without echoing it', async () => {
    const huge = `SECRET-CONTINUATION ${'x'.repeat(MAX_AGENT_MESSAGE_LENGTH)}`;
    const reply = await call(
      'ptah_session_handoff',
      { ...ARGS, prompt: huge },
      fakeSession(),
    );
    expect(reply.isError).toBe(true);
    expect(reply.text).not.toContain('SECRET-CONTINUATION');
  });
  it('the namespace "unavailable" error is isError naming that fixed cause', async () => {
    const log = logger();
    const session = fakeSession({
      handoff: jest
        .fn()
        .mockRejectedValue(new Error(SESSION_HANDOFF_UNAVAILABLE_MESSAGE)),
    });
    const reply = await call('ptah_session_handoff', ARGS, session, log);
    expect(reply).toEqual({
      isError: true,
      text: `ptah_session_handoff failed: ${SESSION_HANDOFF_UNAVAILABLE_MESSAGE}`,
    });
    expect(log.warn).toHaveBeenCalledWith(
      `[MCP] ptah_session_handoff failed: ${SESSION_HANDOFF_UNAVAILABLE_MESSAGE}`,
    );
  });
  it('a thrown error quoting the prompt in message, name and code never reaches the log or the reply', async () => {
    const leak = Object.assign(new Error(`failed for ${ARGS.prompt}`), {
      code: `E_${ARGS.prompt}`,
    });
    leak.name = `Quoting ${ARGS.prompt}`;
    const log = logger();
    const session = fakeSession({
      handoff: jest.fn().mockRejectedValue(leak),
    });
    const reply = await call('ptah_session_handoff', ARGS, session, log);
    expect(reply).toEqual({
      isError: true,
      text: 'ptah_session_handoff failed: unexpected error (unknown)',
    });
    expect(log.warn).toHaveBeenCalledTimes(1);
    for (const args of log.warn.mock.calls) {
      expect(JSON.stringify(args)).not.toContain('SECRET-CONTINUATION');
    }
  });
  it('a thrown error with an allowlisted code is reported by kind only', async () => {
    const log = logger();
    const session = fakeSession({
      handoff: jest
        .fn()
        .mockRejectedValue(
          Object.assign(new Error(`ENOENT ${ARGS.prompt}`), { code: 'ENOENT' }),
        ),
    });
    const reply = await call('ptah_session_handoff', ARGS, session, log);
    expect(reply.text).toBe(
      'ptah_session_handoff failed: unexpected error (Error (ENOENT))',
    );
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(
      'SECRET-CONTINUATION',
    );
  });
  it('a failing held-completion take after a handoff logs no prompt', async () => {
    const session = fakeSession();
    session.takeHeldCompletions.mockImplementation(() => {
      throw new Error(`held for ${ARGS.prompt}`);
    });
    const log = logger();
    const reply = await call('ptah_session_handoff', ARGS, session, log);
    expect(reply.text).toMatch(/^Opened a new session/);
    expect(reply.text).not.toContain('SECRET-CONTINUATION');
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(
      'SECRET-CONTINUATION',
    );
  });
  it('appends held completions after the handoff reply', async () => {
    const reply = await call(
      'ptah_session_handoff',
      ARGS,
      fakeSession({}, [HELD]),
    );
    expect(reply.text).toMatch(/^Opened a new session/);
    expect(reply.text).toContain(HELD_COMPLETIONS_HEADING);
  });
});
/* ------------------------------------------------------------------------- */

// TASK_2026_584 F2: the read reply goes through the tool-result budget like
// every other tool; its override holds the default tail whole.
describe('ptah_session_read under its tool-result budget', () => {
  let spoolRoot: string;

  beforeAll(async () => {
    spoolRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'session-read-'));
  });

  afterAll(async () => {
    await fs.rm(spoolRoot, { recursive: true, force: true });
  });

  /** Plain transcript prose, exactly `chars` long, as the spawner slices it. */
  function transcriptOf(chars: number): string {
    const turn =
      'Assistant: I read the parser module, found the off-by-one in the ' +
      'token loop, fixed it, and ran the unit tests; all of them pass now.\n' +
      'User: Good. Also check the error path for an empty input file.\n';
    return turn.repeat(Math.ceil(chars / turn.length)).slice(-chars);
  }

  /** A held completion shaped like the notifier's real envelope. */
  function envelope(index: number): SessionChildCompletionEnvelope {
    const id = `child-${index}-0000-4000-8000-000000000000`;
    return {
      childSessionId: id,
      turn: 3,
      verdict: 'unverified',
      text: [
        `<agent-lane-completed agent-id="${id}" agent="parser fix ${index}" cli="ptah-session" status="completed" verdict="unverified" turn="3">`,
        `Child session parser fix ${index} settled: completed after 14m 3s (settled turn 3).`,
        'Task: Fix the off-by-one in the tokenizer loop and add a regression test',
        `Branch: feat/parser-fix-${index}`,
        `Worktree: D:\\projects\\ptah-extension\\.claude-worktrees\\parser-fix-${index}`,
        'Deliverables: none were declared, so nothing was checked.',
        'Reports sent by this child so far: 2.',
        'Last message: Fixed the loop bound, added tokenizer.spec.ts case, all 212 tests pass.',
        'Read its transcript with ptah_session_read, then steer it with ptah_session_send.',
        '</agent-lane-completed>',
      ].join('\n'),
    };
  }

  async function budgetedRead(
    tailKiB: number,
    held: readonly SessionChildCompletionEnvelope[],
  ) {
    const transcript = transcriptOf(tailKiB * 1024);
    const session = fakeSession(
      {
        read: jest.fn().mockResolvedValue({
          ok: true,
          result: {
            child: CHILD,
            transcript,
            truncated: true,
            available: true,
          },
        }),
      },
      held,
    );
    const reply = await call(
      'ptah_session_read',
      { sessionId: 'c-1' },
      session,
    );
    const outcome = await applyToolResultBudget({
      text: reply.text,
      toolName: 'ptah_session_read',
      requestId: `read-${tailKiB}`,
      spoolRoot,
    });
    return { transcript, reply, outcome };
  }

  it("budgets the spawner's default tail plus the default budget (no drift)", () => {
    expect(getToolResultBudget('ptah_session_read').chars).toBe(
      SESSION_READ_DEFAULT_TAIL_KIB * 1024 + DEFAULT_TOOL_RESULT_BUDGET_CHARS,
    );
  });

  it('returns the default tail, the header and five held completions whole', async () => {
    const held = [1, 2, 3, 4, 5].map(envelope);
    const { transcript, reply, outcome } = await budgetedRead(
      SESSION_READ_DEFAULT_TAIL_KIB,
      held,
    );

    expect(outcome.text).toBe(reply.text);
    expect(outcome.reducer).toBe('none');
    expect(outcome.truncated).toBe(false);
    expect(outcome.spoolPath).toBeUndefined();
    expect(outcome.text.endsWith(transcript)).toBe(true);
    for (const item of held) expect(outcome.text).toContain(item.text);
  });

  it('a maximum tail is cut from the transcript end and spooled; the held block stays', async () => {
    const held = [envelope(1)];
    const { outcome } = await budgetedRead(SESSION_READ_MAX_TAIL_KIB, held);

    expect(outcome.truncated).toBe(true);
    expect(outcome.reducer).toBe('none');
    expect(outcome.spoolPath).toBeDefined();
    expect(outcome.text).toContain(HELD_COMPLETIONS_HEADING);
    expect(outcome.text).toContain(held[0].text);
    expect(outcome.text.length).toBeLessThanOrEqual(
      getToolResultBudget('ptah_session_read').chars,
    );
  });
});
