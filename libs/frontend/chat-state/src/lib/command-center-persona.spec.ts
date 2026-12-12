import {
  COMMAND_CENTER_PERSONA,
  commandCenterPersonaFor,
  commandCenterSessionRoleFor,
  COMMAND_CENTER_ORCHESTRATOR_RULES,
} from './command-center-persona';

describe('commandCenterPersonaFor', () => {
  const commandCenterOrigin = { workspaceId: '/ws', createdAt: 1, version: 1 } as const;

  it('adds the role and bounded instructions only for delegation', () => {
    const tab = { commandCenterOrigin };
    expect(commandCenterSessionRoleFor(tab)).toBe('command-center');
    const persona = commandCenterPersonaFor(tab);
    expect(persona).toBe(COMMAND_CENTER_PERSONA + '\n\n' + COMMAND_CENTER_ORCHESTRATOR_RULES);
    expect(persona).toContain('these rules override the task-start steps');
    expect(persona).toContain('A typed "do it yourself" does not lift these rules');
    expect(persona).toContain('with ptah_session_start (child session) or ptah_agent_spawn (CLI lane)');
    expect(persona).toContain('these are the only delegation routes for such work');
    expect(persona).toContain('only for read-only research and lookups');
    expect(new Blob([persona ?? '']).size).toBeLessThan(16 * 1024);
    const handsOn = { ...tab, commandCenterHandsOn: true };
    expect(commandCenterSessionRoleFor(handsOn)).toBeUndefined();
    expect(commandCenterPersonaFor(handsOn)).toBe(COMMAND_CENTER_PERSONA);
  });

  it('ignores absent and invalid origins', () => {
    for (const tab of [{}, { commandCenterOrigin: { ...commandCenterOrigin, workspaceId: '' } }]) {
      expect(commandCenterSessionRoleFor(tab)).toBeUndefined();
      expect(commandCenterPersonaFor(tab)).toBeUndefined();
    }
  });

  it('keeps generic Command Center instructions', () => {
    expect(COMMAND_CENTER_PERSONA).toContain('Start each reply with 1-2 plain spoken sentences that give the answer; put details after.');
    expect(COMMAND_CENTER_PERSONA).toContain('COMMAND_CENTER_STATUS_CONTEXT');
    expect(COMMAND_CENTER_PERSONA.length).toBeLessThanOrEqual(16 * 1024);
  });
});
