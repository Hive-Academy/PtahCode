import 'reflect-metadata';
import { subagentRunId } from '@ptah-extension/lane-outcomes';
import { SkillTriggerService } from './skill-trigger.service';
import { StopCallbackRegistry, type PostToolUsePayload, type SubagentStopPayload, type UserPromptExpansionPayload } from '@ptah-extension/agent-sdk';

function harness(enabled = true) {
  const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
  const recorder = { recordSkillEvent: jest.fn() };
  const stopRegistry = new StopCallbackRegistry(logger as never);
  const extractor = { extract: jest.fn() };
  const callbacks: {
    subagent?: (payload: SubagentStopPayload) => void;
    tool?: (payload: PostToolUsePayload) => void;
    expansion?: (payload: UserPromptExpansionPayload) => void;
  } = {};
  const register = <T>(save: (callback: T) => void) => ({
    register: (callback: T) => { save(callback); return jest.fn(); },
  });
  const service = new SkillTriggerService(
    logger as never,
    { getConfiguration: (_section: string, key: string) =>
      key === 'skills.telemetry.enabled' ? enabled : undefined } as never,
    {} as never,
    register<(payload: SubagentStopPayload) => void>((cb) => { callbacks.subagent = cb; }) as never,
    register<(payload: PostToolUsePayload) => void>((cb) => { callbacks.tool = cb; }) as never,
    register<(payload: UserPromptExpansionPayload) => void>((cb) => { callbacks.expansion = cb; }) as never,
    recorder as never,
    extractor as never,
  );
  service.start();
  return { service, callbacks, recorder, stopRegistry };
}

describe('SkillTriggerService retained hooks', () => {
  // The real `Skill` payload: `{ skill, args? }`. The earlier fixture used
  // `{ command: '/review' }`, a shape no host sends, so this test passed while
  // production recorded nothing (TASK_2026_2554).
  it('records Skill tool invocation telemetry from the real payload', async () => {
    const h = harness();
    h.callbacks.tool?.({
      toolName: 'Skill', toolInput: { skill: 'orchestration', args: 'start' },
      sessionId: 'session', workspaceRoot: '/ws', success: true, timestamp: 100,
    } as never);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.recorder.recordSkillEvent).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'orchestration', source: 'tool-use', isError: false }),
    );
    h.service.stop();
  });

  it('keeps a slug that contains a plugin or directory prefix', async () => {
    const h = harness();
    h.callbacks.tool?.({
      toolName: 'Skill', toolInput: { skill: 'ui-design-review:ui-polish' },
      sessionId: 'session', workspaceRoot: '/ws', success: true, timestamp: 100,
    } as never);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.recorder.recordSkillEvent).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'ui-design-review:ui-polish' }),
    );
    h.service.stop();
  });

  it('falls back to the slash-command form and records nothing without either key', async () => {
    const h = harness();
    h.callbacks.tool?.({
      toolName: 'Skill', toolInput: { command: '/review extra' },
      sessionId: 'session', workspaceRoot: '/ws', success: true, timestamp: 100,
    } as never);
    h.callbacks.tool?.({
      toolName: 'Skill', toolInput: { args: 'no slug here' },
      sessionId: 'session', workspaceRoot: '/ws', success: true, timestamp: 101,
    } as never);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.recorder.recordSkillEvent).toHaveBeenCalledTimes(1);
    expect(h.recorder.recordSkillEvent).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'review', source: 'tool-use' }),
    );
    h.service.stop();
  });

  it('records subagent completion with run identity', async () => {
    const h = harness();
    h.callbacks.subagent?.({
      agentType: 'reviewer', subagentSessionId: 'sub', parentSessionId: 'parent',
      agentId: 'run', workspaceRoot: '/ws', timestamp: 100,
      transcriptPath: '/t/sub.jsonl',
    } as never);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.recorder.recordSkillEvent).toHaveBeenCalledWith(
      // The run id must be the shared lane form, or it never joins its lane row.
      expect.objectContaining({ slug: 'reviewer', runId: subagentRunId('run'), source: 'subagent' }),
    );
    h.service.stop();
  });

  it('skips subagent completion when stop metadata is absent', async () => {
    const h = harness();
    h.callbacks.subagent?.({
      agentType: 'reviewer', subagentSessionId: null, parentSessionId: null,
      agentId: 'run', workspaceRoot: '/ws', timestamp: 100, transcriptPath: null,
    });
    h.callbacks.subagent?.({
      agentType: 'reviewer', subagentSessionId: 'sub', parentSessionId: null,
      agentId: 'run', workspaceRoot: '/ws', timestamp: 100, transcriptPath: null,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.recorder.recordSkillEvent).not.toHaveBeenCalled();
    h.service.stop();
  });

  it('skips subagent completion when workspaceRoot is null', async () => {
    const h = harness();
    h.callbacks.subagent?.({
      agentType: 'reviewer', subagentSessionId: 'sub', parentSessionId: 'parent',
      agentId: 'run', workspaceRoot: null, timestamp: 100, transcriptPath: '/t/sub.jsonl',
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.recorder.recordSkillEvent).not.toHaveBeenCalled();
    h.service.stop();
  });

  it('respects the current telemetry setting', async () => {
    const h = harness(false);
    h.callbacks.expansion?.({
      skillSlug: 'review', sessionId: 'session', workspaceRoot: '/ws',
      timestamp: 100, expansionType: 'slash_command',
    } as never);
    await Promise.resolve();
    expect(h.recorder.recordSkillEvent).not.toHaveBeenCalled();
    h.service.stop();
  });

  it('does not harvest specs after Stop', () => {
    const h = harness();
    h.stopRegistry.notifyAll({
      workspaceRoot: '/ws', sessionId: 'session', lastAssistantMessage: null,
      effortLevel: null, hasBackgroundWork: false, timestamp: 100,
    });
    expect(h.stopRegistry.size).toBe(0);
    h.service.stop();
  });
});
