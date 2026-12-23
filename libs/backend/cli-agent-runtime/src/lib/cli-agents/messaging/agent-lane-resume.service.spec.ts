import { AgentId, type AgentProcessInfo } from '@ptah-extension/shared';
import { AgentLaneResumeService } from './agent-lane-resume.service';

const ptahCli = () => ({ resume: jest.fn(), resumePtahCli: jest.fn() });

describe('AgentLaneResumeService', () => {
  const info = { agentId: AgentId.create(), cli: 'codex', status: 'completed', task: 'original',
    workingDirectory: '.', cliSessionId: 'session', parentSessionId: 'parent' } as AgentProcessInfo;

  it.each([
    ['codex', 'codex-api', 'codex-api'],
    ['codex-api', 'codex', 'openai-codex'],
    ['codex', 'codex', 'codex-api'],
    ['codex-api', 'codex-api', 'openai-codex'],
  ] as const)('refuses %s resume of %s with %s before release or spawn', async (cli, original, providerId) => {
    const previous = { ...info, cli: original, providerId };
    const spawn = jest.fn();
    const releaseIdleForResume = jest.fn();
    const service = new AgentLaneResumeService({
      spawn, releaseIdleForResume, findAgentInfo: () => previous, prepareSdkHandleSpawn: jest.fn(),
    }, ptahCli());
    await expect(service.resumeRequest({
      cli, task: 'next', resumeSessionId: 'session', resumedFromAgentId: info.agentId,
    })).rejects.toThrow('different Codex provider or legacy login');
    await expect(service.resume({ ...previous, cli }, 'next')).rejects.toThrow('different Codex provider or legacy login');
    expect(spawn).not.toHaveBeenCalled();
    expect(releaseIdleForResume).not.toHaveBeenCalled();
  });

  it('checks the durable API identity before releasing a cold lane', async () => {
    const previous = { ...info, cli: 'codex-api', providerId: 'codex-api' } as const;
    const assertCodexResume = jest.fn().mockRejectedValueOnce(new Error('legacy login')).mockResolvedValue(undefined);
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const releaseIdleForResume = jest.fn();
    const service = new AgentLaneResumeService({
      spawn, releaseIdleForResume, findAgentInfo: () => previous, prepareSdkHandleSpawn: jest.fn(), assertCodexResume,
    }, ptahCli());
    await expect(service.resume(previous, 'next')).rejects.toThrow('legacy login');
    expect(releaseIdleForResume).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    await service.resume(previous, 'next');
    expect(assertCodexResume).toHaveBeenCalledWith('codex-api', 'session');
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ cli: 'codex-api', resumeSessionId: 'session' }));
  });

  it('does not trust an API resume without a manager identity check', async () => {
    const spawn = jest.fn();
    const service = new AgentLaneResumeService({
      spawn, releaseIdleForResume: jest.fn(), findAgentInfo: jest.fn(), prepareSdkHandleSpawn: jest.fn(),
    }, ptahCli());
    await expect(service.resumeRequest({ cli: 'codex-api', task: 'next', resumeSessionId: 'session' }))
      .rejects.toThrow('Start a new thread to continue.');
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each(['gemini-api', undefined] as const)('preserves %s on cold and explicit resume', async nativeConnectionId => {
    const original = { ...info, cli: 'antigravity', nativeConnectionId } as const;
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const releaseIdleForResume = jest.fn();
    const service = new AgentLaneResumeService({
      spawn, releaseIdleForResume, findAgentInfo: jest.fn(() => original), prepareSdkHandleSpawn: jest.fn(),
    }, ptahCli());
    const request = { cli: original.cli, task: 'continue', model: 'gemini-model',
      resumeSessionId: info.cliSessionId, resumedFromAgentId: info.agentId };
    const changed = nativeConnectionId ? 'antigravity-cli' : 'gemini-api';
    await expect(service.resumeRequest({ ...request, nativeConnectionId: changed })).rejects.toThrow('Cannot change');
    await expect(service.resume({ ...original, nativeConnectionId: changed }, 'continue')).rejects.toThrow('Cannot change');
    await expect(service.resumeRequest(Object.assign(Object.create({ env: { GEMINI_API_KEY: 'override-sentinel' } }), request)))
      .rejects.toThrow('credential override');
    expect(releaseIdleForResume).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    await service.resume(original, 'continue');
    await service.resumeRequest(request);
    expect(spawn.mock.calls.map(([input]) => input.nativeConnectionId))
      .toEqual(Array(2).fill(nativeConnectionId ?? 'antigravity-cli'));
    expect(JSON.stringify(spawn.mock.calls)).not.toContain('override-sentinel');
  });

  it('caps an explicit resume using the live parent level', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli(),
      (id) => id === 'parent' ? 'plan' : undefined);
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', parentSessionId: 'parent' });
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ parentLevel: 'plan' }));
  });

  it('keeps the limit of the lane record on a resume request', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const previous = { ...info, limitedByChild: true } as AgentProcessInfo;
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(() => previous), releaseIdleForResume: jest.fn() }, ptahCli());
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', resumedFromAgentId: previous.agentId });
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ limitedByChild: true }));
  });

  it.each([['child', true], ['top-level', false]] as const)('marks a resume request of a %s parent as limited: %s', async (_name, marked) => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli(),
      undefined, undefined, undefined, () => marked);
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', parentSessionId: 'parent' });
    expect(spawn.mock.calls[0][0].limitedByChild).toBe(marked ? true : undefined);
  });

  it('passes the stored limit of a thread to the Ptah CLI resume', async () => {
    const resumePtahCli = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resumeRecord = jest.fn(() => ({ cli: 'ptah-cli' as const, limitedByChild: true as const, routeFacts: null }));
    const resume = new AgentLaneResumeService({ spawn: jest.fn(), prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn(), resumeRecord },
      { resume: jest.fn(), resumePtahCli });
    const params = { cliSessionId: 'session', cli: 'ptah-cli' as const, task: 'continue', ptahCliId: 'p' };
    await resume.resumePtahCli(params, '/w');
    expect(resumePtahCli).toHaveBeenCalledWith(expect.objectContaining({ limitedByChild: true }), '/w');
    resumeRecord.mockReturnValue({ cli: 'ptah-cli' as const, routeFacts: null } as never);
    await resume.resumePtahCli(params, '/w');
    expect(resumePtahCli.mock.calls[1][0]).not.toHaveProperty('limitedByChild');
  });

  it.each([
    ['its stored level', { permission: 'auto-edit' as const, network: 'allow' as const }, 'auto-edit'],
    ['plan when no level is stored', undefined, 'plan'],
    ['plan when the stored level is yolo', { permission: 'yolo' as const }, 'plan'],
  ])('resumes a lane of a limited child with %s, even without a parent', async (_name, policy, expected) => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const previous = { ...info, limitedByChild: true, effectivePolicy: policy } as AgentProcessInfo;
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(() => previous), releaseIdleForResume: jest.fn() }, ptahCli());
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', resumedFromAgentId: previous.agentId });
    expect(spawn.mock.calls[0][0]).toMatchObject({ permission: expected, resumePolicy: { permission: expected } });
  });

  it('resumes at plan when the request names no previous agent and the session record is marked', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resumeRecord = jest.fn(() => ({ cli: 'codex' as const, limitedByChild: true as const, routeFacts: null }));
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn(), resumeRecord }, ptahCli());
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session' });
    expect(spawn.mock.calls[0][0]).toMatchObject({ limitedByChild: true, permission: 'plan', resumePolicy: { permission: 'plan' } });
  });

  it('resumes at plan when the parent is limited and no record is stored', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli(),
      undefined, undefined, undefined, () => true);
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', parentSessionId: 'parent' });
    expect(spawn.mock.calls[0][0]).toMatchObject({ limitedByChild: true, permission: 'plan' });
  });

  it('caps a resume when the previous agent is unmarked but the session record is marked', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const previous = { ...info } as AgentProcessInfo;
    const resumeRecord = jest.fn(() => ({ cli: 'codex' as const, limitedByChild: true as const, routeFacts: null }));
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(() => previous), releaseIdleForResume: jest.fn(), resumeRecord }, ptahCli());
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', resumedFromAgentId: previous.agentId });
    expect(spawn.mock.calls[0][0]).toMatchObject({ limitedByChild: true, permission: 'plan' });
  });

  it('keeps an unrestricted lane unrestricted when the parent level is unknown', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resumeRecord = jest.fn(() => ({ cli: 'codex' as const, unrestrictedByChild: true as const, routeFacts: null }));
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn(), resumeRecord }, ptahCli(),
      undefined, undefined, undefined, (_parent, unrestricted) => unrestricted !== true);
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', parentSessionId: 'parent' });
    const sent = spawn.mock.calls[0][0];
    expect(sent.limitedByChild).toBeUndefined();
    expect(sent.unrestrictedByChild).toBe(true);
    expect(sent).not.toHaveProperty('resumePolicy');
  });

  it.each([
    ['yolo', 'plan'],
    ['auto-edit', 'auto-edit'],
  ] as const)('does not let a caller policy of %s lift a marked lane (resumes at %s)', async (level, expected) => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const previous = { ...info, limitedByChild: true } as AgentProcessInfo;
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(() => previous), releaseIdleForResume: jest.fn() }, ptahCli());
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', resumedFromAgentId: previous.agentId, resumePolicy: { permission: level } });
    expect(spawn.mock.calls[0][0]).toMatchObject({ permission: expected });
  });

  it('adds no policy to a resume of a lane that has no limit', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const previous = { ...info, effectivePolicy: { permission: 'yolo' } } as AgentProcessInfo;
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(() => previous), releaseIdleForResume: jest.fn() }, ptahCli());
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', resumedFromAgentId: previous.agentId });
    expect(spawn.mock.calls[0][0]).not.toHaveProperty('resumePolicy');
  });

  it('drops the host-internal usage workspace root before spawning', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli());
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session', usageWorkspaceRoot: 'D:/other' });
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ resumeSessionId: 'session', workingDirectory: '.' }));
    expect(spawn.mock.calls[0][0]).not.toHaveProperty('usageWorkspaceRoot');
  });

  it('keeps an explicitly parentless resume parentless', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const lookup = jest.fn(() => 'plan' as const);
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli(), lookup);
    await resume.resumeRequest({ cli: 'codex', task: 'continue', workingDirectory: '.', resumeSessionId: 'session' });
    expect(lookup).not.toHaveBeenCalled();
    expect(spawn.mock.calls[0][0].parentSessionId).toBeUndefined();
    expect(spawn.mock.calls[0][0].parentLevel).toBeUndefined();
  });

  it('uses the manager resume gate and forwards the original session', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const releaseIdleForResume = jest.fn().mockResolvedValue(undefined);
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume }, ptahCli());
    await resume.resume(info, 'follow up');
    expect(releaseIdleForResume).toHaveBeenCalledWith(info.agentId);
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
      cli: 'codex', resumeSessionId: 'session', task: 'follow up', parentSessionId: 'parent',
      resumedFromAgentId: info.agentId,
    }));
  });

  it('waits for the old live handle to release before spawning a replacement', async () => {
    let completeRelease: (() => void) | undefined;
    const releaseIdleForResume = jest.fn(() => new Promise<void>((resolve) => {
      completeRelease = resolve;
    }));
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume }, ptahCli());
    const result = resume.resume(info, 'follow up');
    expect(spawn).not.toHaveBeenCalled();
    completeRelease?.();
    await result;
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('forwards held images of a cold send to the resumed spawn (L3)', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(),
      releaseIdleForResume: jest.fn().mockResolvedValue(undefined) }, ptahCli());
    const images = [{ data: 'iVBORw0KGgo=', mediaType: 'image/png' }];
    await resume.resume({ ...info, cli: 'claude' }, 'look', undefined, undefined, images);
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ cli: 'claude', task: 'look', turnImages: images }));
  });

  it('refuses images on a Ptah CLI cold resume before any spawn', async () => {
    const ptah = ptahCli();
    const resume = new AgentLaneResumeService({ spawn: jest.fn(), prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(),
      releaseIdleForResume: jest.fn() }, ptah);
    await expect(resume.resume({ ...info, cli: 'ptah-cli' }, 'look', undefined, undefined,
      [{ data: 'x', mediaType: 'image/png' }])).rejects.toMatchObject({ code: 'turn-input-refused' });
    expect(ptah.resume).not.toHaveBeenCalled();
  });

  describe('resume model (F1)', () => {
    const claude = { ...info, cli: 'claude' } as AgentProcessInfo;
    const manager = (spawn: jest.Mock, findAgentInfo: jest.Mock = jest.fn()) => ({
      spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo,
      releaseIdleForResume: jest.fn().mockResolvedValue(undefined),
    });

    it('resumes a Claude lane with no stored model on the model it last ran', async () => {
      const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
      const lastModel = jest.fn(async () => 'claude-haiku-4-5-20251001');
      const resume = new AgentLaneResumeService(manager(spawn), ptahCli(), undefined, lastModel);
      await resume.resume(claude, 'Reply OK.');
      expect(lastModel).toHaveBeenCalledWith(claude);
      expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-haiku-4-5-20251001' }));
    });

    it('keeps a stored model and never looks the last one up', async () => {
      const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
      const lastModel = jest.fn(async () => 'claude-opus-5-5');
      const resume = new AgentLaneResumeService(manager(spawn), ptahCli(), undefined, lastModel);
      await resume.resume({ ...claude, model: 'claude-haiku-4-5' }, 'Reply OK.');
      expect(lastModel).not.toHaveBeenCalled();
      expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-haiku-4-5' }));
    });

    it('leaves the model unset when nothing is known, and never looks up other CLIs', async () => {
      const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
      const lastModel = jest.fn(async () => undefined);
      const resume = new AgentLaneResumeService(manager(spawn), ptahCli(), undefined, lastModel);
      await resume.resume(claude, 'Reply OK.');
      expect(spawn.mock.calls[0][0]).not.toHaveProperty('model');
      await resume.resume(info, 'follow up');
      expect(lastModel).toHaveBeenCalledTimes(1);
    });

    it('fills the model of an explicit resume from the record it resumes', async () => {
      const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
      const lastModel = jest.fn(async () => 'claude-haiku-4-5-20251001');
      const find = jest.fn(() => claude);
      const resume = new AgentLaneResumeService(manager(spawn, find), ptahCli(), undefined, lastModel);
      await resume.resumeRequest({ cli: 'claude', task: 'continue', workingDirectory: '.',
        resumeSessionId: 'session', resumedFromAgentId: claude.agentId });
      expect(find).toHaveBeenCalledWith(claude.agentId);
      expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-haiku-4-5-20251001' }));
    });
  });

  it('refuses a record without a session', async () => {
    const spawn = jest.fn();
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli());
    await expect(resume.resume({ ...info, cliSessionId: undefined }, 'follow up')).rejects.toThrow('No CLI session');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('replays effective permission and network restrictions on cold resume', async () => {
    const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli());
    await resume.resume({ ...info, effectivePolicy: { permission: 'plan', network: 'deny' } }, 'follow up');
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ permission: 'plan', network: 'deny' }));
  });

  it('prepares an explicit Ptah CLI resume through the manager gate', async () => {
    const prepareSdkHandleSpawn = jest.fn().mockResolvedValue({ task: 'follow up', resumeSessionId: 'session' });
    const resume = new AgentLaneResumeService({ spawn: jest.fn(), prepareSdkHandleSpawn, findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli());
    await expect(resume.prepareSdkResume({ cli: 'ptah-cli', task: 'follow up', resumeSessionId: 'session' }))
      .resolves.toEqual({ task: 'follow up', resumeSessionId: 'session' });
    expect(prepareSdkHandleSpawn).toHaveBeenCalledWith({
      cli: 'ptah-cli', task: 'follow up', resumeSessionId: 'session',
    });
  });

  it('routes every Ptah CLI lane through the required Ptah resumer', async () => {
    const spawn = jest.fn();
    const ptah = ptahCli();
    ptah.resume.mockResolvedValue({ agentId: AgentId.create() });
    const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptah);
    const ptahInfo = { ...info, cli: 'ptah-cli', ptahCliId: 'config' } as AgentProcessInfo;
    await resume.resume(ptahInfo, 'follow up');
    expect(ptah.resume).toHaveBeenCalledWith(ptahInfo, 'follow up');
    expect(spawn).not.toHaveBeenCalled();
  });

  describe('blocked-command guard and turn settings', () => {
    const guard = { rawBody: '  /always-approve on', blocked: ['always-approve'] };

    it('refuses a blocked /command before any spawn', async () => {
      const spawn = jest.fn();
      const prepareSdkHandleSpawn = jest.fn();
      const ptah = ptahCli();
      const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn, findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptah);
      for (const record of [info, { ...info, cli: 'ptah-cli', ptahCliId: 'config' } as AgentProcessInfo]) {
        await expect(resume.resume(record, '[Ptah message]\n/always-approve on', guard)).rejects.toMatchObject({
          name: 'LaneResumeError', code: 'blocked-command',
          message: 'Ptah does not allow /always-approve in a lane: its approval mode is set at spawn.',
        });
      }
      expect(spawn).not.toHaveBeenCalled();
      expect(prepareSdkHandleSpawn).not.toHaveBeenCalled();
      expect(ptah.resume).not.toHaveBeenCalled();
    });

    it('spawns a normal body and carries model, effort and files (A11)', async () => {
      const spawn = jest.fn().mockResolvedValue({ agentId: AgentId.create() });
      const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli(),
        undefined, undefined, () => true);
      await resume.resume({ ...info, model: 'gpt-5', reasoningEffort: 'high' }, 'follow up',
        { rawBody: 'follow up', blocked: ['always-approve'] }, ['src/a.ts']);
      expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
        task: 'follow up', model: 'gpt-5', effort: 'high', files: ['src/a.ts'],
      }));
    });

    it('passes files to the Ptah CLI resumer only when present', async () => {
      const ptah = ptahCli();
      ptah.resume.mockResolvedValue({ agentId: AgentId.create() });
      const resume = new AgentLaneResumeService({ spawn: jest.fn(), prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptah,
        undefined, undefined, () => true);
      const ptahInfo = { ...info, cli: 'ptah-cli', ptahCliId: 'config' } as AgentProcessInfo;
      await resume.resume(ptahInfo, 'follow up', undefined, ['a.ts']);
      expect(ptah.resume).toHaveBeenCalledWith(ptahInfo, 'follow up', ['a.ts']);
    });

    it('refuses with attachment-unavailable when a file no longer exists, before any spawn', async () => {
      const spawn = jest.fn();
      const ptah = ptahCli();
      const fileExists = jest.fn((path: string) => path !== 'gone.ts');
      const resume = new AgentLaneResumeService({ spawn, prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptah,
        undefined, undefined, fileExists);
      await expect(resume.resume(info, 'follow up', undefined, ['kept.ts', 'gone.ts'])).rejects.toMatchObject({
        name: 'LaneResumeError', code: 'attachment-unavailable',
        message: 'An attached file is no longer available on this device. Attach it again and resend.',
      });
      expect(spawn).not.toHaveBeenCalled();
      expect(ptah.resume).not.toHaveBeenCalled();
      expect(fileExists).toHaveBeenCalledWith('kept.ts');
      expect(fileExists).toHaveBeenCalledWith('gone.ts');
    });

    it('counts every missing file in the attachment-unavailable message', async () => {
      const resume = new AgentLaneResumeService({ spawn: jest.fn(), prepareSdkHandleSpawn: jest.fn(), findAgentInfo: jest.fn(), releaseIdleForResume: jest.fn() }, ptahCli(),
        undefined, undefined, () => false);
      await expect(resume.resume(info, 'follow up', undefined, ['a.ts', 'b.ts'])).rejects.toMatchObject({
        code: 'attachment-unavailable',
        message: '2 attached files are no longer available on this device. Attach them again and resend.',
      });
    });
  });
});
