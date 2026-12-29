import {
  COMMAND_CENTER_PERSONA,
  COMMAND_CENTER_SPOKEN_FORMAT,
  CHAT_DELEGATE_FIRST_PERSONA,
  commandCenterPersonaFor,
  commandCenterSessionRoleFor,
  chatDelegateFirstModeFor,
  chatDelegateFirstPersonaFor,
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
      'Open with the first spoken block; its first sentence gives the answer or what happens next.',
    );
    expect(persona).toContain(
      'Before a costly delegation, say one sentence repeating the request inside a spoken block written before that tool call (the opening block when you already know); then proceed without waiting for a yes.',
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
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain('<!-- spoken: ... -->');
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain('1-2 natural sentences');
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain(
      'before your first tool call',
    );
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain('one more block');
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
    expect(CHAT_DELEGATE_FIRST_PERSONA).toContain('ONE short sentence');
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
});
