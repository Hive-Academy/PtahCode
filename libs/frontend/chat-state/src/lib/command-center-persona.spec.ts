import {
  COMMAND_CENTER_PERSONA,
  COMMAND_CENTER_SPOKEN_FORMAT,
  commandCenterPersonaFor,
} from './command-center-persona';

describe('commandCenterPersonaFor', () => {
  it('applies only to a valid marker', () => {
    expect(
      commandCenterPersonaFor({
        commandCenterOrigin: {
          workspaceId: '/ws',
          createdAt: 1,
          version: 1,
        },
      }),
    ).toBe(COMMAND_CENTER_PERSONA);
    expect(commandCenterPersonaFor({})).toBeUndefined();
    expect(
      commandCenterPersonaFor({
        commandCenterOrigin: {
          workspaceId: '',
          createdAt: 1,
          version: 1,
        },
      }),
    ).toBeUndefined();
  });

  it('keeps generic Command Center instructions', () => {
    expect(
      COMMAND_CENTER_PERSONA.endsWith(`\n\n${COMMAND_CENTER_SPOKEN_FORMAT}`),
    ).toBe(true);
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain('<!-- spoken: ... -->');
    expect(COMMAND_CENTER_SPOKEN_FORMAT).toContain(
      '1-4 short, natural sentences',
    );
    expect(COMMAND_CENTER_PERSONA).toContain('COMMAND_CENTER_STATUS_CONTEXT');
    expect(Buffer.byteLength(COMMAND_CENTER_PERSONA)).toBeLessThanOrEqual(
      16 * 1024,
    );
  });
});
