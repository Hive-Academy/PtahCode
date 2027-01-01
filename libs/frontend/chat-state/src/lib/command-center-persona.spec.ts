import { SPOKEN_BLOCK_FORMAT } from '@ptah-extension/shared';
import {
  COMMAND_CENTER_PERSONA,
  COMMAND_CENTER_SPOKEN_FORMAT,
  CHAT_DELEGATE_FIRST_PERSONA,
  commandCenterPersonaFor,
  commandCenterSessionRoleFor,
  chatDelegateFirstModeFor,
  chatDelegateFirstPersonaFor,
  delegateFirstProviderSupported,
  knownDelegateFirstProviderFor,
  sessionPersonaFor,
  COMMAND_CENTER_ORCHESTRATOR_RULES,
} from './command-center-persona';

describe('commandCenterPersonaFor', () => {
  const commandCenterOrigin = {
    workspaceId: '/ws',
    createdAt: 1,
    version: 1,
  } as const;

  it('adds the role and bounded instructions only for delegation', () => {
    const tab = { commandCenterOrigin };
    expect(commandCenterSessionRoleFor(tab)).toBe('command-center');
    const persona = commandCenterPersonaFor(tab);
    expect(persona).toBe(
      COMMAND_CENTER_PERSONA + '\n\n' + COMMAND_CENTER_ORCHESTRATOR_RULES,
    );
    expect(persona).toContain(
      'If the live voice reminder for this turn asks for spoken blocks, open with a block whose first sentence gives the answer or what happens next.',
    );
    expect(persona).toContain(
      'For a costly delegation, give the read-back once, as one short sentence just before the first delegation call (inside the opening spoken block when the live voice reminder asks for blocks), then proceed without waiting for a yes. Do not repeat it before later delegations.',
    );
    expect(COMMAND_CENTER_ORCHESTRATOR_RULES).not.toContain(
      'Your first output must be ONE short',
    );
    expect(persona).toContain(
      'Actions that always require approval still follow the existing approval flow.',
    );
    expect(persona).toContain(
      'Hand longer work to ptah_session_start or ptah_agent_spawn, then end your turn immediately',
    );
    expect(persona).toContain(
      'Never wait for a child session or lane inside your turn',
    );
    expect(persona).toContain('these rules override the task-start steps');
    expect(persona).toContain(
      'A typed "do it yourself" does not lift these rules',
    );
    expect(persona).toContain(
      'with ptah_session_start (child session) or ptah_agent_spawn (CLI lane)',
    );
    expect(persona).toContain(
      'these are the only delegation routes for such work',
    );
    expect(persona).toContain('only for read-only research and lookups');
    expect(new Blob([persona ?? '']).size).toBeLessThan(16 * 1024);
    const handsOn = { ...tab, commandCenterHandsOn: true };
    expect(commandCenterSessionRoleFor(handsOn)).toBeUndefined();
    expect(commandCenterPersonaFor(handsOn)).toBe(COMMAND_CENTER_PERSONA);
  });

  it('ignores absent and invalid origins', () => {
    for (const tab of [
      {},
      { commandCenterOrigin: { ...commandCenterOrigin, workspaceId: '' } },
    ]) {
      expect(commandCenterSessionRoleFor(tab)).toBeUndefined();
      expect(commandCenterPersonaFor(tab)).toBeUndefined();
    }
  });

  it('keeps generic Command Center instructions', () => {
    expect(
      COMMAND_CENTER_PERSONA.endsWith(`\n\n${COMMAND_CENTER_SPOKEN_FORMAT}`),
    ).toBe(true);
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain(SPOKEN_BLOCK_FORMAT);
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain('<!-- spoken: ... -->');
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain('1-2 natural sentences');
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain(
      'Start each block on its own line, with no indentation',
    );
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain(
      'before your first tool call',
    );
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain('one closing block');
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain(
      'must not copy a block word for word',
    );
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain(
      'Write no blocks when no live voice reminder',
    );
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain(
      'If no tools are needed, write one block only',
    );
    expect(COMMAND_CENTER_PERSONA).toContain('COMMAND_CENTER_STATUS_CONTEXT');
    expect(Buffer.byteLength(COMMAND_CENTER_PERSONA)).toBeLessThanOrEqual(
      16 * 1024,
    );
  });

  it('provides answer-first rules and mode only for ordinary chat tabs with delegateFirst toggled', () => {
    expect(chatDelegateFirstModeFor({})).toBeUndefined();
    expect(chatDelegateFirstPersonaFor({})).toBeUndefined();
    expect(sessionPersonaFor({})).toBeUndefined();

    expect(chatDelegateFirstModeFor({ delegateFirst: false })).toBe('hands-on');
    expect(
      chatDelegateFirstPersonaFor({ delegateFirst: false }),
    ).toBeUndefined();
    expect(sessionPersonaFor({ delegateFirst: false })).toBeUndefined();

    expect(chatDelegateFirstModeFor({ delegateFirst: true })).toBe(
      'delegate-first',
    );
    expect(chatDelegateFirstPersonaFor({ delegateFirst: true })).toBe(
      CHAT_DELEGATE_FIRST_PERSONA,
    );
    expect(sessionPersonaFor({ delegateFirst: true })).toBe(
      CHAT_DELEGATE_FIRST_PERSONA,
    );
    expect(CHAT_DELEGATE_FIRST_PERSONA).toContain('give the read-back once');
    expect(CHAT_DELEGATE_FIRST_PERSONA).toContain(
      'when a spoken block is required, it is the first sentence of that block',
    );
    expect(CHAT_DELEGATE_FIRST_PERSONA).toContain('end your turn immediately');
    expect(CHAT_DELEGATE_FIRST_PERSONA).toContain('read-back');

    // Command Center tabs ignore delegateFirst and keep Command Center persona
    const ccTab = { commandCenterOrigin, delegateFirst: true };
    expect(chatDelegateFirstModeFor(ccTab)).toBeUndefined();
    expect(chatDelegateFirstPersonaFor(ccTab)).toBeUndefined();
    expect(sessionPersonaFor(ccTab)).toBe(commandCenterPersonaFor(ccTab));

    // Child/agent tabs never emit chat delegateFirst overrides or persona
    for (const childTab of [
      { isChildSession: true, delegateFirst: false },
      {
        agentOrigin: {
          parentTabId: 'p1',
          parentSessionId: null,
          label: 'Child',
          branch: 'feat/child',
          worktreePath: '/wt',
          startedAt: 1,
        },
        delegateFirst: true,
      },
    ]) {
      expect(chatDelegateFirstModeFor(childTab)).toBeUndefined();
      expect(chatDelegateFirstPersonaFor(childTab)).toBeUndefined();
      expect(sessionPersonaFor(childTab)).toBeUndefined();
    }
  });

  describe('Delegate first provider support', () => {
    it.each([
      [null, true],
      [undefined, true],
      ['', true],
      ['anthropic', true],
      ['openai-codex', false],
      ['ptah-cli', false],
      ['vscode-lm', false],
    ])('delegateFirstProviderSupported(%p) is %p', (providerId, supported) => {
      expect(delegateFirstProviderSupported(providerId)).toBe(supported);
    });

    it('resolves the known provider like the composer switch', () => {
      const unbound = { claudeSessionId: null };
      const bound = { claudeSessionId: 'sess-1' as never };
      expect(
        knownDelegateFirstProviderFor(
          { ...bound, providerId: 'openai-codex' },
          { selectedPtahCliAgentId: 'cli-1', activeProviderId: 'anthropic' },
        ),
      ).toBe('openai-codex');
      expect(
        knownDelegateFirstProviderFor(unbound, {
          selectedPtahCliAgentId: 'cli-1',
          activeProviderId: 'anthropic',
        }),
      ).toBe('ptah-cli');
      expect(
        knownDelegateFirstProviderFor(unbound, {
          activeProviderId: 'openai-codex',
        }),
      ).toBe('openai-codex');
      expect(knownDelegateFirstProviderFor(unbound)).toBeNull();
      expect(knownDelegateFirstProviderFor(undefined)).toBeNull();
      expect(
        knownDelegateFirstProviderFor(bound, {
          selectedPtahCliAgentId: 'cli-1',
          activeProviderId: 'openai-codex',
        }),
      ).toBeNull();
    });

    it.each(['openai-codex', 'ptah-cli', 'vscode-lm'])(
      'sends no persona and only a clearing hands-on for %s',
      (providerId) => {
        const on = { delegateFirst: true };
        expect(chatDelegateFirstModeFor(on, providerId)).toBe('hands-on');
        expect(chatDelegateFirstPersonaFor(on, providerId)).toBeUndefined();
        expect(sessionPersonaFor(on, providerId)).toBeUndefined();
        expect(on.delegateFirst).toBe(true);

        const off = { delegateFirst: false };
        expect(chatDelegateFirstModeFor(off, providerId)).toBeUndefined();
        expect(sessionPersonaFor(off, providerId)).toBeUndefined();
        expect(chatDelegateFirstModeFor({}, providerId)).toBeUndefined();
      },
    );

    it.each(['anthropic', null, undefined])(
      'keeps delegate-first and the persona for %p',
      (providerId) => {
        const on = { delegateFirst: true };
        expect(chatDelegateFirstModeFor(on, providerId)).toBe('delegate-first');
        expect(sessionPersonaFor(on, providerId)).toBe(
          CHAT_DELEGATE_FIRST_PERSONA,
        );
        expect(
          chatDelegateFirstModeFor({ delegateFirst: false }, providerId),
        ).toBe('hands-on');
      },
    );

    it('leaves Command Center personas unchanged on any provider', () => {
      const ccTab = { commandCenterOrigin, delegateFirst: true };
      expect(sessionPersonaFor(ccTab, 'openai-codex')).toBe(
        commandCenterPersonaFor(ccTab),
      );
      expect(chatDelegateFirstModeFor(ccTab, 'openai-codex')).toBeUndefined();
      expect(commandCenterSessionRoleFor(ccTab)).toBe('command-center');
    });
  });
});
