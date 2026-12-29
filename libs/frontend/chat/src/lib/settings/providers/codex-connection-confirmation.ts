import { CONNECTION_DISPLAY_NAMES, type CodexHomeSnapshot } from '@ptah-extension/shared';

export interface CodexConnectionCommand {
  readonly expectedRevision: number;
  readonly confirmation?: 'B';
}

export interface CodexConfirmation {
  readonly title: string;
  readonly body: string;
  readonly confirm: string;
  readonly cancel: string;
}

export function codexConnectionConfirmation(home: CodexHomeSnapshot) {
  if (!home.installed || home.busy || home.reason === 'stale' ||
      !Number.isSafeInteger(home.revision) || home.revision < 0) return null;

  const expectedRevision = home.revision;
  const unknown = home.homeAccount === 'unknown';
  if (!unknown && home.homeAccount !== 'apiKey')
    return { command: { expectedRevision }, prompt: null };

  const lead = unknown
    ? 'Ptah could not identify the current account. Signing in replaces the current Codex login.'
    : 'Signing in with ChatGPT replaces the old Codex CLI API login.';
  return {
    command: { expectedRevision, confirmation: 'B' as const },
    prompt: {
      title: 'Sign in with ChatGPT?',
      body: `${lead} This does not affect ${CONNECTION_DISPLAY_NAMES['codex-api']} in Ptah.`,
      confirm: 'Continue to ChatGPT sign-in',
      cancel: 'Cancel',
    },
  };
}

/** Never upgrade a stale sign-in confirmation. */
export function confirmedCodexCommand(home: CodexHomeSnapshot, pending: CodexConnectionCommand) {
  const choice = codexConnectionConfirmation(home);
  if (!choice?.prompt || pending.confirmation !== 'B' ||
      choice.command.expectedRevision !== pending.expectedRevision) return null;
  return choice.command;
}
