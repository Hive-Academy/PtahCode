import {
  CONNECTION_DISPLAY_NAMES,
  type CodexActivationConfirmation,
  type CodexCommandResult,
  type CodexHomeSnapshot,
  type NativeApiKeyStatus,
} from '@ptah-extension/shared';

const api = CONNECTION_DISPLAY_NAMES['codex-api'];
const subscription = CONNECTION_DISPLAY_NAMES['openai-codex'];

export interface CodexConfirmationContext {
  readonly home: CodexHomeSnapshot;
  readonly slot: NativeApiKeyStatus;
  /** Display labels grouped by payer, independent of which drawer is open. */
  readonly apiConsumers: readonly string[];
  readonly subscriptionConsumers: readonly string[];
}

type Choice =
  | {
      action: 'save';
      intent: 'store-and-activate';
      confirmation: CodexActivationConfirmation;
    }
  | { action: 'save' | 'save-only'; intent: 'store-only'; confirmation?: never }
  | { action: 'activate'; confirmation: CodexActivationConfirmation }
  | { action: 'login'; confirmation?: 'B' }
  | { action: 'delete'; confirmation: 'C' | 'D' | 'I' }
  | { action: 'consent'; use: true; confirmation: 'E' }
  | { action: 'stop'; use: false; confirmation?: never };

export type CodexConnectionCommand = Readonly<
  Choice & { expectedRevision: number }
>;
export type CodexConnectionAction = Choice['action'];

function choose(
  action: CodexConnectionAction,
  { home, slot }: CodexConfirmationContext,
): Choice | null {
  const {
    homeAccount: kind,
    ptahActivated,
    activeAccountConfirmed,
    revision,
  } = home;
  const saved = slot.status === 'saved';
  const missing = slot.status === 'missing';
  if (
    home.busy ||
    home.reason === 'stale' ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    (ptahActivated && (kind !== 'apiKey' || !saved)) ||
    (activeAccountConfirmed && (kind !== 'apiKey' || !missing))
  )
    return null;

  if (action === 'login') {
    if (!home.installed) return null;
    return kind === 'apiKey' || kind === 'unknown'
      ? { action, confirmation: 'B' }
      : { action };
  }
  if (slot.status === 'disabled') return null;
  switch (action) {
    case 'save-only':
      return kind === 'chatgpt' ? { action, intent: 'store-only' } : null;
    case 'save':
    case 'activate': {
      if (action === 'activate' && (!saved || ptahActivated)) return null;
      // review follow-up: a missing home cannot be activated either — there is
      // no account to activate yet — so it takes the same safe store-only path
      // as an unreadable ('unknown') home, never the signed-out ('H') path.
      if (kind === 'unknown' || kind === 'homeMissing')
        return action === 'save' ? { action, intent: 'store-only' } : null;
      const confirmation =
        kind === 'chatgpt' ? 'A' : kind === 'apiKey' ? 'F' : 'H';
      return action === 'save'
        ? { action, intent: 'store-and-activate', confirmation }
        : { action, confirmation };
    }
    case 'delete':
      if (missing) return null;
      return {
        action,
        confirmation: ptahActivated
          ? 'C'
          : kind === 'unknown' || kind === 'apiKey'
            ? 'I'
            : 'D',
      };
    case 'consent':
      return kind === 'apiKey' && missing && !activeAccountConfirmed
        ? { action, use: true, confirmation: 'E' }
        : null;
    case 'stop':
      return activeAccountConfirmed ? { action, use: false } : null;
    default:
      return null;
  }
}

export interface CodexConfirmation {
  readonly title: string;
  readonly body: string;
  readonly confirm: string;
  readonly cancel: 'Cancel';
  readonly tone: 'warning' | 'danger' | 'primary';
}

function account({ home, slot }: CodexConfirmationContext): string {
  if (!home.ptahActivated) {
    return slot.status === 'missing'
      ? 'an API account that Ptah did not save'
      : 'an API account that Ptah did not activate';
  }
  const hint = slot.status === 'saved' ? slot.keyHint : undefined;
  return (
    'the API account of your saved key' +
    (hint && /^•••• [\w-]{4}$/.test(hint) ? ` ${hint}` : '')
  );
}

function affected(labels: readonly string[]): string {
  return `Affected now: ${labels.join(', ') || 'None'}.`;
}

function confirmationCopy(
  letter: Choice['confirmation'],
  context: CodexConfirmationContext,
): CodexConfirmation | null {
  const { home, slot, apiConsumers, subscriptionConsumers } = context;
  const unknown = home.homeAccount === 'unknown';
  const cancel = 'Cancel';
  const billing =
    "OpenAI bills every Codex request from Ptah to this key's API account.";
  switch (letter) {
    case 'A':
      return {
        title: 'Switch this Codex home to the API key?',
        body: `Codex keeps one account per home. This signs the home out of ChatGPT. ${subscription} stops working until you sign in with ChatGPT again, and ${billing} ${affected(subscriptionConsumers)}`,
        confirm: 'Activate key',
        cancel,
        tone: 'warning',
      };
    case 'B': {
      const lead = unknown
        ? 'Ptah could not read which account this Codex home uses. Signing in with ChatGPT replaces whatever account it uses now.'
        : `Codex keeps one account per home. Signing in with ChatGPT signs the home out of ${account(context)}.`;
      const keyLine =
        unknown || slot.status === 'unreadable' || slot.status === 'disabled'
          ? ''
          : slot.status === 'saved'
            ? ` Your saved ${api} key stays in Ptah, not active; you can activate it again later.`
            : ` Ptah has no saved key for that account, so there is no key to keep. To use an API key later, save one in ${api}.`;
      return {
        title: unknown
          ? 'Sign this Codex home in with ChatGPT?'
          : 'Switch this Codex home to ChatGPT?',
        body: `${lead} From then on your ChatGPT plan pays for Codex.${keyLine} ${api} stops working. ${affected(apiConsumers)}`,
        confirm: 'Continue to ChatGPT sign-in',
        cancel,
        tone: 'primary',
      };
    }
    case 'C':
      return {
        title: `Remove the active ${api} key?`,
        body: `Ptah removes the key and signs this Codex home out of it. ${api} stops. To use your plan, sign in with ChatGPT on ${subscription}.`,
        confirm: 'Remove key',
        cancel,
        tone: 'danger',
      };
    case 'D':
    case 'I': {
      const inactive =
        home.homeAccount === 'signedOut'
          ? 'The Codex home stays signed out.'
          : 'Your ChatGPT sign-in stays as it is.';
      const unchanged = unknown
        ? 'Check again after removal to see which account the home uses.'
        : 'The home keeps the API account it uses now.';
      return {
        title: `Remove the saved ${api} key?`,
        body:
          letter === 'D'
            ? `The key is not active. ${inactive}`
            : `Ptah cannot confirm that this Codex home uses this key. Ptah removes the key from Ptah only and does not sign the home out. ${unchanged}`,
        confirm: 'Remove key',
        cancel,
        tone: 'danger',
      };
    }
    case 'E':
      return {
        title: 'Use the API account already active in Codex?',
        body: `Codex is signed in with an API key that Ptah did not save. Ptah cannot see which key it is and does not copy or save it. OpenAI bills ${api} runs to that account.`,
        confirm: 'Use active account',
        cancel,
        tone: 'primary',
      };
    case 'F': {
      const owner =
        account(context) +
        (home.ptahActivated ? '' : '. Ptah cannot see which key it is');
      return {
        title: 'Replace the API account in this Codex home?',
        body: `Codex keeps one account per home. It is signed in now with ${owner}. This key replaces it, and ${billing} ${affected(apiConsumers)}`,
        confirm: 'Use this key',
        cancel,
        tone: 'warning',
      };
    }
    case 'H':
      return {
        title: 'Sign this Codex home in with the API key?',
        body: `The Codex home is signed out. Ptah signs it in with this key, and ${billing} ${subscription} stays signed out until you sign in with ChatGPT.`,
        confirm: 'Activate key',
        cancel,
        tone: 'warning',
      };
    default:
      return null;
  }
}

/** Re-select activate with a fresh snapshot on retry. Drafts never enter this model. */
export function codexConnectionConfirmation(
  action: CodexConnectionAction,
  context: CodexConfirmationContext,
) {
  const choice = choose(action, context);
  if (!choice) return null;
  const command: CodexConnectionCommand = {
    ...choice,
    expectedRevision: context.home.revision,
  };
  return { command, prompt: confirmationCopy(choice.confirmation, context) };
}

/** Rebuild from current facts before dispatch. Never upgrade a stale confirmation. */
export function confirmedCodexCommand(
  action: CodexConnectionAction,
  context: CodexConfirmationContext,
  pending: Readonly<Record<string, unknown>> | null,
): CodexConnectionCommand | null {
  const expected = codexConnectionConfirmation(action, context)?.command;
  if (
    !expected ||
    !pending ||
    Object.keys(expected).length !== Object.keys(pending).length
  )
    return null;
  return Object.entries(expected).every(
    ([key, value]) => Object.hasOwn(pending, key) && pending[key] === value,
  )
    ? expected
    : null;
}

export const CODEX_ACTIVATING = 'Switching this Codex home to the API key…';

/** Fixed status copy for completed operations. Other failures use the drawer's error state. */
export function codexCommandMessage(
  command: CodexConnectionCommand,
  result: CodexCommandResult,
): string | null {
  const { activation, logout, storage, codexHome } = result;
  if (activation === 'unconfirmed')
    return 'Ptah could not confirm which API account Codex uses. Check again.';
  if (
    activation === 'failed' &&
    (storage === 'saved' || command.action === 'activate')
  ) {
    const payer =
      codexHome.homeAccount === 'chatgpt' ? 'ChatGPT' : 'its previous account';
    return `The key is saved, but Codex could not switch to it. The home still uses ${payer}. Retry, replace or remove the key.`;
  }
  if (!result.success) return null;
  if (logout === 'failed')
    return 'The key was removed from Ptah, but Codex may still be signed in with it. Check again.';
  if (logout === 'skipped')
    return 'Key removed. Ptah could not confirm that Codex uses this key, so Codex was not signed out.';
  if (command.action === 'stop')
    return `${api} no longer uses the active API account. Codex was not signed out.`;
  if (command.action === 'save' && command.intent === 'store-only') {
    return 'Key saved. Ptah could not read the Codex home, so the key is not active. Check again, then activate it.';
  }
  switch (command.confirmation) {
    case 'A':
      return `Codex now uses the API key. ${subscription} is signed out.`;
    case 'F':
      return 'Codex now uses this API key. The previous API account is no longer used.';
    case 'H':
      return `Codex now uses the API key. ${subscription} stays signed out.`;
    case 'C':
      return `Key removed and this Codex home signed out of it. ${subscription} needs a ChatGPT sign-in.`;
    case 'D':
      return codexHome.homeAccount === 'signedOut'
        ? 'Key removed. The Codex home stays signed out.'
        : 'Key removed. Your ChatGPT sign-in is unchanged.';
    case 'E':
      return `${api} now uses the API account already active in Codex. Ptah did not save a key.`;
    default:
      return null;
  }
}
