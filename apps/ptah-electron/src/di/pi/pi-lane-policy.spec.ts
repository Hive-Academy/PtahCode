import 'reflect-metadata';
import { realpathSync } from 'node:fs';
import {
  AgentSpawnEnvironment,
  type PiInstruction,
  type PiLaneCall,
} from '@ptah-extension/cli-agent-runtime';
import type { CliAdapterManifest } from '@ptah-extension/shared';
import {
  PiGate,
  type PiGateAuthority,
  type PiInstructionCard,
} from './pi-gate';

const supported = { state: 'supported' } as const;
const manifest: CliAdapterManifest = {
  permissionModes: {
    'auto-edit': { ...supported, networkModes: ['allow'] },
    yolo: { ...supported, networkModes: ['allow'] },
  },
  networkModes: {
    allow: supported,
    deny: { state: 'unsupported', reason: 'unavailable' },
  },
  roleChannel: 'task-prompt',
  messaging: {
    steer: supported,
    interrupt: supported,
    continuation: supported,
    resume: supported,
  },
  mcp: supported,
  limitReader: { state: 'no-reliable-source' },
};
const adapter = { name: 'copilot' as const, capabilities: () => manifest };
const folder = realpathSync('.');
const card: PiInstructionCard = {
  action: 'spawn',
  target: adapter.name,
  folder,
  instruction: 'Review the change',
  effectiveMode: 'auto-edit',
  proposedMode: 'auto-edit',
  network: true,
  separateLaneSpending: true,
};
const launchPolicy = (parentLevel: PiGateAuthority['mode']) =>
  AgentSpawnEnvironment.resolveLanePolicy(
    adapter,
    { permission: 'auto-edit', parentLevel },
    { info: jest.fn() },
    { copilot: { permission: 'yolo' } },
  ).requested;

describe('Pi lane policy', () => {
  it('exposes the Gate card and call context through the runtime package', () => {
    type SameShape<A, B> = [A, keyof A] extends [B, keyof B]
      ? [B, keyof B] extends [A, keyof A]
        ? true
        : false
      : false;
    const cardContract: SameShape<PiInstruction, PiInstructionCard> = true;
    const contextContract: SameShape<
      PiLaneCall,
      Parameters<typeof AgentSpawnEnvironment.withPiCall>[0]
    > = true;
    expect(cardContract && contextContract).toBe(true);
  });
  it.each(['ask', 'auto-edit', 'plan', 'yolo'] as const)(
    'launch under %s',
    async (mode) => {
      const policy: PiGateAuthority = {
        sessionId: 'owner',
        threadId: 'thread',
        generation: 1,
        turnId: 'turn',
        revision: 1,
        capability: 'privileged',
        mode,
      };
      const request = jest.fn().mockResolvedValue('accept');
      const launch = jest.fn();
      const signal = new AbortController().signal;
      const gate = new PiGate(
        () => policy,
        signal,
        { request },
        () => 'valid',
      );
      const result = gate.call(
        'one',
        'ptah_agent_spawn',
        { permission: 'auto-edit' },
        signal,
        () => ({
          kind: 'lane',
          prepare: async () => ({
            card,
            execute: async (check) =>
              AgentSpawnEnvironment.withPiCall(
                { ownerId: policy.sessionId, chatMode: mode, card, check },
                () => {
                  const resolved = launchPolicy(mode);
                  launch(resolved?.permission, resolved?.network);
                },
              ),
          }),
        }),
      );
      if (mode === 'plan') {
        await expect(result).rejects.toThrow();
        expect(launch).not.toHaveBeenCalled();
      } else {
        await result;
        expect(launch).toHaveBeenCalledWith(card.effectiveMode, 'allow');
      }
      expect(request).toHaveBeenCalledTimes(
        mode === 'ask' || mode === 'auto-edit' ? 1 : 0,
      );
      if (request.mock.calls.length)
        expect(request.mock.calls[0][0].input).toEqual({
          ...card,
          model: 'agent default',
          chatMode: mode,
        });
      expect(launchPolicy('yolo')?.permission).toBe('yolo');
    },
  );

  it.each(['ask', 'auto-edit'] as const)(
    'requires a fresh decision per instruction in %s',
    async (mode) => {
      const authority: PiGateAuthority = {
        sessionId: 'owner',
        threadId: 'thread',
        generation: 1,
        turnId: 'turn',
        revision: 1,
        capability: 'privileged',
        mode,
      };
      const signal = new AbortController().signal;
      const request = jest.fn().mockResolvedValue('acceptForSession');
      const gate = new PiGate(
        () => authority,
        signal,
        { request },
        () => 'valid',
      );
      const delivered = jest.fn();
      for (const action of ['resume', 'message', 'start', 'send'] as const) {
        const session = action === 'start' || action === 'send';
        const instruction = {
          action,
          target: adapter.name,
          folder,
          instruction: 'inspect',
          ...(action !== 'start' && { targetId: 'child' }),
          effectiveMode: mode,
          network: true,
          separateLaneSpending: true,
        };
        for (const attempt of [1, 2]) {
          await gate.call(
            action + attempt,
            'ptah_' + action,
            { task: 'inspect' },
            signal,
            () => ({
              kind: session ? 'session' : 'lane',
              prepare: async () => ({
                card: instruction,
                execute: async (check) => {
                  AgentSpawnEnvironment.checkPiTarget(
                    {
                      ownerId: 'owner',
                      chatMode: mode,
                      card: instruction,
                      check,
                    },
                    {
                      ...instruction,
                      owner: 'owner',
                      permission: mode,
                      network: 'allow',
                    },
                  );
                  delivered(action);
                },
              }),
            }),
          );
        }
      }
      expect(request).toHaveBeenCalledTimes(8);
      expect(delivered).toHaveBeenCalledTimes(8);
    },
  );

  it.each([
    { owner: 'other' },
    { action: 'message' as const },
    { target: 'other' },
    { targetId: 'other' },
    { folder: '/' },
    { instruction: 'changed' },
    { permission: 'yolo' },
    { network: 'deny' },
  ])('refuses drift in %j', (change) => {
    const call = {
      ownerId: 'owner',
      chatMode: 'ask' as const,
      card,
      check: jest.fn(),
    };
    expect(() =>
      AgentSpawnEnvironment.checkPiTarget(call, {
        action: 'spawn',
        owner: 'owner',
        target: 'copilot',
        folder,
        permission: 'auto-edit',
        network: 'allow',
        instruction: card.instruction,
        ...change,
      }),
    ).toThrow();
  });
  it('refuses a Copilot ACP resume when the recorded permission changes after approval', () => {
    const context: PiLaneCall = {
      ownerId: 'owner',
      chatMode: 'yolo',
      check: jest.fn(),
      card: { ...card, action: 'resume', targetId: 'thread' },
    };
    expect(() =>
      AgentSpawnEnvironment.withPiCall(context, () =>
        AgentSpawnEnvironment.resolveLanePolicy(
          adapter,
          {
            parentLevel: 'yolo',
            resumePolicy: { permission: 'yolo', network: 'allow' },
          },
          { info: jest.fn() },
        ),
      ),
    ).toThrow('Resolved lane differs from Pi instruction approval');
  });

  it('directs registry requests to the supported CLI lane list', () => {
    for (const [cli, configuredId] of [
      ['ptah-cli', undefined],
      [undefined, 'configured-agent'],
    ]) {
      expect(() =>
        AgentSpawnEnvironment.checkPiRegistryTarget(cli, configuredId),
      ).toThrow('Use a cli lane from ptah_agent_list');
    }
    expect(() =>
      AgentSpawnEnvironment.checkPiRegistryTarget('copilot'),
    ).not.toThrow();
  });

  it.each([
    'accountSelection',
    'nativeConnectionId',
    'force',
    'attachMcp',
    'phase',
    'skills',
    'route',
    'routingContext',
    'pluginPaths',
    'roleDefinition',
    'projectGuidance',
    'turnImages',
  ])('rejects host choice %s only for Pi', (key) => {
    const request = { [key]: false };
    const run = () => AgentSpawnEnvironment.rejectPiAuthorityFields(request);
    expect(() =>
      AgentSpawnEnvironment.withPiCall(
        { ownerId: 'owner', chatMode: 'ask', check: jest.fn() },
        run,
      ),
    ).toThrow('Pi cannot set ' + key);
    expect(run).not.toThrow();
  });

  it('rejects a forged context in tool arguments', () => {
    const forged = () =>
      AgentSpawnEnvironment.rejectPiAuthorityFields({ piCall: {} });
    expect(() =>
      AgentSpawnEnvironment.withPiCall(
        { ownerId: 'owner', chatMode: 'ask', card, check: jest.fn() },
        forged,
      ),
    ).toThrow();
    expect(forged).not.toThrow();
  });
});
