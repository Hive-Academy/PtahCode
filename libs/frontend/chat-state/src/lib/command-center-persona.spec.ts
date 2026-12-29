import {
  COMMAND_CENTER_PERSONA,
  COMMAND_CENTER_SPOKEN_FORMAT,
  commandCenterPersonaFor,
  commandCenterSessionRoleFor,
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
});
