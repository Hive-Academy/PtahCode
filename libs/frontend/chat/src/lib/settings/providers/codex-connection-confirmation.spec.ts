import type { CodexHomeSnapshot } from '@ptah-extension/shared';
import { codexConnectionConfirmation, confirmedCodexCommand } from './codex-connection-confirmation';

describe('Codex subscription sign-in', () => {
  const home: CodexHomeSnapshot = {
    installed: true, busy: false, revision: 0, homeAccount: 'apiKey',
    ptahActivated: false, activeAccountConfirmed: false,
  };
  const pending = { expectedRevision: 0, confirmation: 'B' } as const;

  it.each(['apiKey', 'unknown'] as const)('confirms a %s login without affecting the API key', homeAccount => {
    const current = { ...home, homeAccount };
    const choice = codexConnectionConfirmation(current);
    expect(choice?.command).toEqual(pending);
    expect(choice?.prompt?.body).toContain('This does not affect Codex (API)');
    expect(confirmedCodexCommand(current, pending)).toEqual(pending);
  });

  it.each(['signedOut', 'chatgpt', 'homeMissing'] as const)('needs no switch for %s', homeAccount => {
    const current = { ...home, homeAccount };
    expect(codexConnectionConfirmation(current)?.prompt).toBeNull();
    expect(confirmedCodexCommand(current, pending)).toBeNull();
  });

  it.each([{ busy: true }, { reason: 'stale' }, { installed: false }, { revision: -1 }, { revision: 0.5 }] as const)(
    'refuses unavailable or invalid home %j', changes => {
      expect(codexConnectionConfirmation({ ...home, ...changes })).toBeNull();
    },
  );

  it('does not confirm a changed revision or missing confirmation', () => {
    expect(confirmedCodexCommand({ ...home, revision: 1 }, pending)).toBeNull();
    expect(confirmedCodexCommand(home, { expectedRevision: 0 })).toBeNull();
  });
});
