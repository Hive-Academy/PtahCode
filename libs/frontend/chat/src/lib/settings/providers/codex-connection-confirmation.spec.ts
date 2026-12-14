import {
  CONNECTION_DISPLAY_NAMES,
  type CodexHomeSnapshot,
} from '@ptah-extension/shared';
import {
  codexCommandMessage,
  codexConnectionConfirmation as select,
  confirmedCodexCommand,
  type CodexConfirmationContext,
  type CodexConnectionAction,
} from './codex-connection-confirmation';

function context(
  homeAccount: CodexHomeSnapshot['homeAccount'],
  slot: CodexConfirmationContext['slot']['status'] = 'saved',
  flags: Partial<CodexHomeSnapshot> = {},
): CodexConfirmationContext {
  return {
    home: {
      homeAccount,
      installed: true,
      busy: false,
      revision: 7,
      ptahActivated: false,
      activeAccountConfirmed: false,
      ...flags,
    },
    slot:
      slot === 'saved'
        ? { status: slot, keyHint: '•••• demo' }
        : { status: slot },
    apiConsumers: ['Review', 'Build'],
    subscriptionConsumers: ['Chat'],
  };
}

function commandFor(
  action: CodexConnectionAction,
  facts: CodexConfirmationContext,
) {
  const plan = select(action, facts);
  if (!plan) throw new Error('Expected an available command');
  return plan.command;
}

const owned = context('apiKey', 'saved', { ptahActivated: true });
const external = context('apiKey', 'missing');
const confirmed = context('apiKey', 'missing', {
  activeAccountConfirmed: true,
});
const actions: CodexConnectionAction[] = [
  'save',
  'save-only',
  'activate',
  'login',
  'delete',
  'consent',
  'stop',
];

describe('Codex shared home', () => {
  // A dash means unavailable. Direct commands require no confirmation.
  it.each([
    [
      'ChatGPT',
      context('chatgpt'),
      ['A', 'direct', 'A', 'direct', 'D', '-', '-'],
    ],
    [
      'signed out',
      context('signedOut'),
      ['H', '-', 'H', 'direct', 'D', '-', '-'],
    ],
    ['unknown', context('unknown'), ['direct', '-', '-', 'B', 'I', '-', '-']],
    [
      // S1 review follow-up: a missing home cannot be activated — there is no
      // account yet — so it stores only, same as 'unknown', never the
      // signed-out ('H') activation path.
      'homeMissing',
      context('homeMissing'),
      ['direct', '-', '-', 'direct', 'D', '-', '-'],
    ],
    ['owned', owned, ['F', '-', '-', 'B', 'C', '-', '-']],
    ['C12', external, ['F', '-', '-', 'B', '-', 'E', '-']],
    ['C17', confirmed, ['F', '-', '-', 'B', '-', '-', 'direct']],
    ['C18', context('apiKey'), ['F', '-', 'F', 'B', 'I', '-', '-']],
  ] as const)(
    'selects and rechecks each action for %s',
    (_, facts, expected) => {
      actions.forEach((action, index) => {
        const plan = select(action, facts);
        expect(plan ? (plan.command.confirmation ?? 'direct') : '-').toBe(
          expected[index],
        );
        if (!plan) return;
        const { command, prompt } = plan;
        expect(command.expectedRevision).toBe(7);
        expect(prompt?.cancel ?? null).toBe(
          command.confirmation ? 'Cancel' : null,
        );
        expect(confirmedCodexCommand(action, facts, command)).toEqual(command);
        expect(
          confirmedCodexCommand(action, facts, {
            ...command,
            expectedRevision: 6,
          }),
        ).toBeNull();
        for (const letter of [
          'A',
          'B',
          'C',
          'D',
          'E',
          'F',
          'H',
          'I',
          undefined,
        ]) {
          if (letter === command.confirmation) continue;
          const forged = {
            ...command,
            confirmation: letter,
          };
          expect(confirmedCodexCommand(action, facts, forged)).toBeNull();
        }
      });
    },
  );

  it('stores only on unknown or by explicit secondary choice on ChatGPT', () => {
    expect(select('save', context('unknown', 'missing'))?.command).toEqual({
      action: 'save',
      intent: 'store-only',
      expectedRevision: 7,
    });
    expect(select('save', context('homeMissing', 'missing'))?.command).toEqual({
      action: 'save',
      intent: 'store-only',
      expectedRevision: 7,
    });
    expect(select('save-only', context('chatgpt'))?.command).toMatchObject({
      intent: 'store-only',
    });
    const save = commandFor('save', owned);
    expect(save).toMatchObject({
      intent: 'store-and-activate',
      confirmation: 'F',
    });
    expect(
      confirmedCodexCommand('save', owned, {
        ...save,
        intent: 'store-only',
      }),
    ).toBeNull();
    expect(
      confirmedCodexCommand('activate', context('apiKey'), save),
    ).toBeNull();
  });

  it('uses consent only for a missing slot and stops without a login or deletion', () => {
    expect(select('consent', external)?.command).toEqual({
      action: 'consent',
      use: true,
      expectedRevision: 7,
      confirmation: 'E',
    });
    expect(select('stop', confirmed)?.command).toEqual({
      action: 'stop',
      use: false,
      expectedRevision: 7,
    });
    expect(select('consent', context('apiKey', 'unreadable'))).toBeNull();
    expect(
      select('delete', context('apiKey', 'unreadable'))?.command.confirmation,
    ).toBe('I');
  });

  it('refuses busy, stale or inconsistent evidence and reselects retry after a home change', () => {
    for (const facts of [
      context('apiKey', 'missing', { ptahActivated: true }),
      context('apiKey', 'saved', { activeAccountConfirmed: true }),
      context('signedOut', 'saved', { busy: true }),
      context('unknown', 'missing', { reason: 'stale' }),
      context('chatgpt', 'saved', { revision: -1 }),
    ]) {
      expect(actions.every((action) => !select(action, facts))).toBe(true);
    }
    const previous = commandFor('activate', context('chatgpt'));
    expect(
      confirmedCodexCommand('activate', context('signedOut'), previous),
    ).toBeNull();
    expect(select('activate', context('signedOut'))?.command.confirmation).toBe(
      'H',
    );
  });

  it('names the affected payer and its own consumers', () => {
    const a = select('save', context('chatgpt'))?.prompt;
    expect(a?.body).toContain(CONNECTION_DISPLAY_NAMES['openai-codex']);
    expect(a?.body).toContain('Affected now: Chat.');
    for (const action of ['login', 'save'] as const) {
      expect(select(action, owned)?.prompt?.body).toContain(
        'Affected now: Review, Build.',
      );
      expect(select(action, owned)?.prompt?.body).toContain('•••• demo');
      expect(select(action, external)?.prompt?.body).toContain('did not save');
      expect(select(action, context('apiKey'))?.prompt?.body).toContain(
        'did not activate',
      );
    }
    expect(select('login', confirmed)?.prompt?.body).toContain('no saved key');
    expect(select('login', owned)?.prompt?.body).toContain(
      CONNECTION_DISPLAY_NAMES['codex-api'],
    );
    expect(select('login', context('unknown'))?.prompt?.body).not.toContain(
      'saved',
    );
    expect(
      select('login', context('unknown', 'missing'))?.prompt?.body,
    ).toContain('whatever account');
    expect(select('delete', context('unknown'))?.prompt?.body).toContain(
      'Check again',
    );
    expect(select('delete', context('apiKey'))?.prompt?.body).toContain(
      'Ptah removes the key from Ptah only and does not sign the home out. The home keeps the API account',
    );
    expect(select('delete', context('signedOut'))?.prompt?.body).toContain(
      'stays signed out',
    );
  });

  it('keeps malformed hints and extra fields out of commands, copy and logs', () => {
    const sentinel = 'SENTINEL_ONLY';
    const facts = {
      ...owned,
      slot: { status: 'saved' as const, keyHint: sentinel },
      apiKey: sentinel,
    };
    const spies = (['log', 'warn', 'error'] as const).map((method) =>
      jest.spyOn(console, method).mockImplementation(),
    );
    try {
      const plans = actions.map((action) => select(action, facts));
      expect(JSON.stringify(plans)).not.toContain(sentinel);
      expect(JSON.stringify(spies.map((spy) => spy.mock.calls))).not.toContain(
        sentinel,
      );
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it('keeps committed storage separate from activation and logout', () => {
    const result = {
      success: true,
      codexHome: owned.home,
      storage: 'saved',
      activation: 'failed',
      logout: 'unchanged',
    } as const;
    const save = commandFor('save', owned);
    expect(codexCommandMessage(save, result)).toContain(
      'Retry, replace or remove',
    );
    expect(
      codexCommandMessage(save, { ...result, activation: 'unconfirmed' }),
    ).toContain('Check again');
    const remove = commandFor('delete', owned);
    const deleted = {
      ...result,
      activation: 'unchanged',
      storage: 'deleted',
    } as const;
    expect(
      codexCommandMessage(remove, { ...deleted, logout: 'failed' }),
    ).toContain('The key was removed from Ptah, but Codex may still be signed in with it.');
    expect(
      codexCommandMessage(remove, { ...deleted, logout: 'skipped' }),
    ).toContain('was not signed out');
  });
});
