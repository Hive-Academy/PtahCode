import { codexSignInLabels } from './codex-sign-in-mode';
import {
  applyRecordedCheck,
  authModalityBadge,
  authModalityLabel,
  connectionAvatarTone,
  connectionCardSpine,
  connectionCardTone,
  connectionInitials,
  connectionStateCopy,
  connectionStateDot,
  connectionStateLabel,
  primaryConnectionAction,
  resolveConnectionState,
  resolveGeminiApiCardState,
  siblingKeyHint,
  type GeminiApiCardInput,
  type NativeCardState,
  type ResolvedConnectionState,
} from './provider-connection-card.state';

describe('codexSignInLabels', () => {
  it('supplies the card badge and full label for known modes', () => {
    expect(codexSignInLabels('openai-codex', 'api-key')).toEqual({
      badge: 'API key',
      label: 'API key',
    });
    expect(codexSignInLabels('openai-codex', 'chatgpt')).toEqual({
      badge: 'ChatGPT',
      label: 'ChatGPT sign-in',
    });
  });

  it('leaves unreadable keys and other providers to the usual modality labels', () => {
    expect(codexSignInLabels('openai-codex', undefined)).toBeNull();
    expect(codexSignInLabels('other', 'api-key')).toBeNull();
  });
});

describe('resolveConnectionState: a status that is not a confirmed success is never Connected', () => {
  it.each([
    ['unknown', null, 'not-checked'],
    ['skipped', null, 'check-unavailable'],
    ['missing', null, 'not-configured'],
    ['reachable', null, 'not-checked'],
    ['reachable', true, 'connected'],
    ['connected', false, 'not-checked'],
    ['connected', null, 'connected'],
    ['active', false, 'not-checked'],
    ['active', null, 'active'],
    ['needs-key', null, 'needs-key'],
    ['unreachable', null, 'unreachable'],
  ] as const)('%s with evidence %s → %s', (status, evidence, expected) => {
    expect(resolveConnectionState(status, evidence, false, false)).toBe(
      expected,
    );
  });

  it('a connected, selected and unblocked route is active; a blocked one stays connected', () => {
    expect(resolveConnectionState('connected', null, true, false)).toBe(
      'active',
    );
    expect(resolveConnectionState('connected', null, true, true)).toBe(
      'connected',
    );
  });
});

describe('state table: label, copy, tone, spine, dot (design-spec)', () => {
  const rows: readonly [
    ResolvedConnectionState,
    string,
    string,
    string,
    boolean,
    string,
  ][] = [
    [
      'active',
      'Active for main agent',
      'Used for new main-agent requests.',
      'primary',
      true,
      'bg-success',
    ],
    [
      'connected',
      'Connected',
      'Connected and available to use.',
      'neutral',
      false,
      'bg-success',
    ],
    [
      'needs-key',
      'Needs API key',
      'Add an API key to connect Kimi Code.',
      'warning',
      true,
      'bg-warning',
    ],
    [
      'unauthenticated',
      'Sign-in required',
      'Your credential is missing or expired; authenticate again.',
      'error',
      false,
      'bg-error',
    ],
    [
      'unreachable',
      'Unreachable',
      'Could not reach Kimi Code; check the connection and retry.',
      'warning',
      true,
      'bg-warning',
    ],
    [
      'not-installed',
      'Not installed',
      'Install Claude CLI to use this connection.',
      'neutral',
      false,
      'bg-base-content-muted',
    ],
    [
      'not-configured',
      'Not configured',
      'Set up Kimi Code when you are ready.',
      'neutral',
      false,
      'bg-base-content-muted',
    ],
    [
      'checking',
      'Checking…',
      'Checking Kimi Code…',
      'neutral',
      false,
      'bg-info animate-pulse',
    ],
    [
      'not-checked',
      'Not checked',
      'Connection has not been verified.',
      'neutral',
      false,
      'bg-base-content-muted',
    ],
    [
      'check-unavailable',
      'Check unavailable',
      'Could not check this connection. Retry.',
      'neutral',
      false,
      'bg-base-content-muted',
    ],
    [
      'check-failed',
      'Check failed',
      'The last check of Kimi Code failed. Retry, or open the details for the reason.',
      'error',
      true,
      'bg-error',
    ],
  ];
  it.each(rows)('%s', (state, label, copy, tone, spine, dot) => {
    expect(connectionStateLabel(state, false)).toBe(label);
    expect(connectionStateCopy(state, 'Kimi Code', 'Claude CLI')).toBe(copy);
    expect(connectionCardTone(state, false)).toBe(tone);
    expect(connectionCardSpine(state, false)).toBe(spine);
    expect(connectionStateDot(state)).toBe(dot);
  });

  it('a rejected credential reads "Credential rejected"', () => {
    expect(connectionStateLabel('unauthenticated', true)).toBe(
      'Credential rejected',
    );
  });

  it('a blocked main route always warns, with a spine', () => {
    expect(connectionCardTone('connected', true)).toBe('warning');
    expect(connectionCardSpine('not-checked', true)).toBe(true);
  });
});

describe('primaryConnectionAction: at most one inline action per state (plan :631)', () => {
  const base = { uncheckable: false, credentialRejected: false };
  it.each([
    ['active', base, null],
    ['checking', base, null],
    // Gate V 28: no "Use for main agent" on the card face (prototype); the Main Agent popover changes it.
    ['connected', base, null],
    ['needs-key', base, 'add-key'],
    ['unauthenticated', base, 'sign-in'],
    ['unauthenticated', { ...base, credentialRejected: true }, 'replace-key'],
    ['unreachable', base, 'retry'],
    ['not-installed', base, 'check-again'],
    ['not-configured', base, 'set-up'],
    // RUX-7, unchanged by design: a checkable Not checked connection is checked first.
    ['not-checked', base, 'check-connection'],
    ['not-checked', { ...base, uncheckable: true }, null],
    ['check-unavailable', base, 'retry'],
    ['check-unavailable', { ...base, uncheckable: true }, 'retry'],
    ['check-failed', base, 'retry'],
  ] as const)('%s %j → %s', (state, options, expected) => {
    expect(primaryConnectionAction(state, options)).toBe(expected);
  });
});

describe('auth modality: short badge and full provenance label', () => {
  it.each([
    ['apiKey', 'API key', 'API key'],
    ['api-key', 'API key', 'API key'],
    ['cli', 'CLI', 'CLI subscription'],
    ['oauth', 'OAuth', 'OAuth'],
    ['local-native', 'Local', 'Local endpoint'],
    ['local-proxy', 'Local', 'Local endpoint'],
    ['custom', 'custom', 'custom'],
    [null, null, null],
  ] as const)('%s → badge %s, label %s', (modality, badge, label) => {
    expect(authModalityBadge(modality)).toBe(badge);
    expect(authModalityLabel(modality)).toBe(label);
  });
});

describe('avatar', () => {
  it.each([
    ['Kimi Code', 'KC'],
    ['sovereigneg', 'SO'],
    ['Claude (subscription)', 'CS'],
    ['Codex (subscription)', 'CS'],
    ['', '?'],
  ])('initials of "%s" are %s', (name, initials) => {
    expect(connectionInitials(name)).toBe(initials);
  });

  it('keeps one tone per connection id, from the three avatar surfaces', () => {
    expect(connectionAvatarTone('z-ai')).toBe(connectionAvatarTone('z-ai'));
    const tones = new Set(
      ['a', 'b', 'c', 'd', 'e', 'f', 'z-ai', 'sovereigneg'].map(
        connectionAvatarTone,
      ),
    );
    for (const tone of tones)
      expect(tone).toMatch(
        /^border-(primary|secondary|info)\/\d+ bg-(primary|secondary|info)\/10$/,
      );
  });
});

describe('applyRecordedCheck: a failed recorded check wins on the card (Batch 53.1, B38-1)', () => {
  const failed = (checkedAt: string) => ({
    status: 'failed' as const,
    reason: 'credential-rejected' as const,
    latencyMs: null,
    checkedAt,
  });
  const verified = (checkedAt: string) => ({
    status: 'verified' as const,
    reason: null,
    latencyMs: 92,
    checkedAt,
  });
  const PROBED = '2026-10-02T10:00:00.000Z';
  it.each([
    ['connected', failed('2026-10-02T10:05:00.000Z'), PROBED, 'check-failed'],
    ['active', failed('2026-10-02T10:05:00.000Z'), PROBED, 'check-failed'],
    ['not-checked', failed('2026-10-02T10:05:00.000Z'), PROBED, 'check-failed'],
    [
      'check-unavailable',
      failed('2026-10-02T10:05:00.000Z'),
      PROBED,
      'check-failed',
    ],
    // Same instant: the check is not older, so it wins.
    ['connected', failed(PROBED), PROBED, 'check-failed'],
    // Older than the route's own probe: the route is newer evidence.
    ['connected', failed('2026-10-02T09:55:00.000Z'), PROBED, 'connected'],
    // No route probe time, or an unreadable check time: the failure is never hidden.
    ['connected', failed('2026-10-02T09:55:00.000Z'), null, 'check-failed'],
    ['connected', failed('not a date'), PROBED, 'check-failed'],
    // A later successful check replaces the record and clears it.
    ['connected', verified('2026-10-02T10:06:00.000Z'), PROBED, 'connected'],
    // No record.
    ['connected', null, PROBED, 'connected'],
    // A more specific state, or a running check, is kept.
    ['needs-key', failed('2026-10-02T10:05:00.000Z'), PROBED, 'needs-key'],
    ['unreachable', failed('2026-10-02T10:05:00.000Z'), PROBED, 'unreachable'],
    [
      'unauthenticated',
      failed('2026-10-02T10:05:00.000Z'),
      PROBED,
      'unauthenticated',
    ],
    [
      'not-installed',
      failed('2026-10-02T10:05:00.000Z'),
      PROBED,
      'not-installed',
    ],
    ['checking', failed('2026-10-02T10:05:00.000Z'), PROBED, 'checking'],
  ] as const)(
    '%s + %j (route probed %s) → %s',
    (state, check, probedAt, expected) => {
      expect(applyRecordedCheck(state, check, probedAt)).toBe(expected);
    },
  );
});

describe('resolveGeminiApiCardState (design §6.1 G1-G13)', () => {
  const NOW = Date.parse('2026-12-12T10:02:00.000Z');
  const HINT = '•••• 8f21';
  const verified = {
    status: 'verified' as const,
    reason: null,
    latencyMs: 92,
    checkedAt: '2026-12-12T10:00:00.000Z',
  };
  const failed = (
    reason:
      | 'credential-rejected'
      | 'authentication-deferred'
      | 'timeout'
      | 'unclassified'
      | 'cancelled'
      | 'method-unsupported',
    checkedAt = '2026-12-12T10:01:00.000Z',
  ) => ({ status: 'failed' as const, reason, latencyMs: null, checkedAt });
  const input = (
    over: Partial<GeminiApiCardInput> = {},
  ): GeminiApiCardInput => ({
    hostSupported: true,
    keyStatus: 'saved',
    keyHint: HINT,
    runtimeInstalled: true,
    lastCheck: null,
    checking: false,
    isDriver: false,
    usedByCount: 2,
    now: NOW,
    ...over,
  });
  const saved = `API key ${HINT} · pay-as-you-go`;
  const count = { kind: 'count' as const, count: 2 };
  const yes = { available: true, reason: null, note: null };
  const no = (reason: string) => ({ available: false, reason, note: null });
  const row = (over: Partial<NativeCardState>): NativeCardState => ({
    state: 'connected',
    statusText: 'Connected',
    tone: 'neutral',
    dot: 'bg-success',
    warningIcon: false,
    spine: false,
    credential: saved,
    lastCheck: 'Never',
    action: null,
    usedBy: count,
    picker: yes,
    active: false,
    current: false,
    blockedMain: false,
    ...over,
  });
  const add = { id: 'add-key' as const, label: 'Add API key' };
  const check = { id: 'check-connection' as const, label: 'Check connection' };
  const retry = { id: 'retry' as const, label: 'Retry' };
  const muted = 'bg-base-content-muted';

  it.each<[string, Partial<GeminiApiCardInput>, NativeCardState]>([
    [
      'G1 not configured',
      { keyStatus: 'missing', keyHint: null, usedByCount: 0 },
      row({
        state: 'needs-key',
        statusText: 'Needs API key',
        tone: 'warning',
        dot: 'bg-warning',
        spine: true,
        credential: 'API key · No key saved',
        lastCheck: '—',
        action: add,
        usedBy: { kind: 'count', count: 0 },
        picker: no('Needs an API key'),
      }),
    ],
    [
      'G2 saved, not checked',
      {},
      row({
        state: 'not-checked',
        statusText: 'Not checked',
        dot: muted,
        action: check,
      }),
    ],
    [
      'G3 checking keeps the previous time',
      { checking: true, lastCheck: verified },
      row({
        state: 'checking',
        statusText: 'Checking…',
        dot: 'bg-info animate-pulse',
        lastCheck: 'Checked 2 min ago',
      }),
    ],
    [
      'G4 ready',
      { lastCheck: verified },
      row({ lastCheck: 'Checked 2 min ago' }),
    ],
    [
      'G5 ready and selected',
      { lastCheck: verified, isDriver: true },
      row({
        state: 'active',
        statusText: 'Active for main agent',
        tone: 'primary',
        spine: true,
        lastCheck: 'Checked 2 min ago',
        active: true,
        current: true,
      }),
    ],
    [
      'G6 checked on open',
      { lastCheck: failed('authentication-deferred') },
      row({
        state: 'authentication-deferred',
        statusText: 'Key checked on open',
        dot: muted,
        lastCheck: 'Deferred until a session opens',
        action: check,
        picker: {
          available: true,
          reason: null,
          note: 'Gemini checks the key when a session opens',
        },
      }),
    ],
    [
      'G7 key rejected',
      { lastCheck: failed('credential-rejected') },
      row({
        state: 'credential-rejected',
        statusText: 'Credential rejected',
        tone: 'error',
        dot: 'bg-error',
        credential: `API key ${HINT} · rejected`,
        lastCheck: 'Failed 1 min ago: Google rejected the key',
        action: { id: 'replace-key', label: 'Replace key' },
        picker: no('Key rejected'),
      }),
    ],
    [
      'G8 runtime missing',
      { runtimeInstalled: false },
      row({
        state: 'not-installed',
        statusText: 'Not installed',
        dot: muted,
        lastCheck: 'agy not found',
        action: { id: 'check-again', label: 'Check again' },
        picker: no('Install agy'),
      }),
    ],
    [
      'G9 method unsupported',
      { protocolUnsupported: true },
      row({
        state: 'check-failed',
        statusText: 'Check failed',
        tone: 'error',
        dot: 'bg-error',
        spine: true,
        lastCheck: 'Failed: agy did not offer API-key sign-in',
        action: retry,
        picker: no('Check failed'),
      }),
    ],
    [
      'G9 method unsupported (recorded host reason)',
      { lastCheck: failed('method-unsupported') },
      row({
        state: 'check-failed',
        statusText: 'Check failed',
        tone: 'error',
        dot: 'bg-error',
        spine: true,
        lastCheck: 'Failed: agy did not offer API-key sign-in',
        action: retry,
        picker: no('Check failed'),
      }),
    ],
    [
      'G9 timeout',
      { lastCheck: failed('timeout') },
      row({
        state: 'check-failed',
        statusText: 'Check failed',
        tone: 'error',
        dot: 'bg-error',
        spine: true,
        lastCheck: 'Timed out',
        action: retry,
        picker: no('Check failed'),
      }),
    ],
    [
      'G10 unreadable key store',
      { keyStatus: 'unreadable', keyHint: null, lastCheck: verified },
      row({
        state: 'key-unreadable',
        statusText: 'Could not read the stored key.',
        dot: null,
        warningIcon: true,
        credential: 'API key · Stored key unreadable',
        lastCheck: 'Checked 2 min ago',
        action: retry,
        picker: no('Could not read the stored key.'),
      }),
    ],
    [
      'G11 status read failed',
      { keyStatus: 'unavailable', keyHint: null, usedByCount: 0 },
      row({
        state: 'check-unavailable',
        statusText: 'Check unavailable',
        dot: muted,
        credential: 'API key · Status unavailable',
        action: retry,
        usedBy: { kind: 'loading' },
        picker: no('Check unavailable'),
      }),
    ],
    [
      'G13 host lacks support',
      { hostSupported: false },
      row({
        state: 'disabled',
        statusText: 'Not available on this host',
        dot: muted,
        credential: 'API key · pay-as-you-go',
        lastCheck: '—',
        usedBy: { kind: 'hidden' },
        picker: no('Not available on this host'),
      }),
    ],
  ])('%s', (_name, over, expected) => {
    expect(resolveGeminiApiCardState(input(over))).toEqual(expected);
  });

  it.each<[string, Partial<GeminiApiCardInput>, string, string]>([
    ['G1', { keyStatus: 'missing' }, 'Needs API key', 'add-key'],
    [
      'G7',
      { lastCheck: failed('credential-rejected') },
      'Credential rejected',
      'replace-key',
    ],
    ['G8', { runtimeInstalled: false }, 'Not installed', 'check-again'],
    ['G9', { lastCheck: failed('unclassified') }, 'Check failed', 'retry'],
    [
      'G10',
      { keyStatus: 'unreadable' },
      'Could not read the stored key.',
      'retry',
    ],
    ['G11', { keyStatus: 'unavailable' }, 'Check unavailable', 'retry'],
  ])(
    'G12 flags a selected %s and keeps its action',
    (_row, over, label, action) => {
      const state = resolveGeminiApiCardState(
        input({ ...over, isDriver: true }),
      );
      expect(state).toMatchObject({
        statusText: `Main agent · Needs attention · ${label}`,
        tone: 'warning',
        dot: 'bg-warning',
        warningIcon: false,
        spine: true,
        blockedMain: true,
        current: true,
        active: false,
      });
      expect(state.action?.id).toBe(action);
    },
  );

  it('keeps a rejection over a missing runtime, and never claims Active without a check', () => {
    expect(
      resolveGeminiApiCardState(
        input({
          runtimeInstalled: false,
          lastCheck: failed('credential-rejected'),
        }),
      ).state,
    ).toBe('credential-rejected');
    expect(resolveGeminiApiCardState(input({ isDriver: true })).active).toBe(
      false,
    );
    expect(
      resolveGeminiApiCardState(input({ lastCheck: failed('cancelled') }))
        .state,
    ).toBe('not-checked');
  });

  it('shows Used By as loading, never as a false zero', () => {
    expect(
      resolveGeminiApiCardState(input({ usedByCount: null })).usedBy,
    ).toEqual({ kind: 'loading' });
  });
});

describe('siblingKeyHint (D-14, design §8.1 row A1)', () => {
  const stored = { hasKey: true };
  const main = [{ kind: 'main-agent' as const }];
  it.each(['main-agent', 'background-role', 'ptah-cli'] as const)(
    'shows for a confirmed %s use',
    (kind) => {
      expect(
        siblingKeyHint({
          connectionId: 'antigravity-cli',
          sibling: stored,
          usedBy: [{ kind }],
        }),
      ).toEqual({ providerLabel: 'Antigravity (API)', targetId: 'gemini-api' });
    },
  );

  it.each([
    [
      'system CLI lane only',
      'antigravity-cli',
      stored,
      [{ kind: 'system-cli' as const }],
    ],
    ['not used', 'antigravity-cli', stored, []],
    ['usage loading or failed', 'antigravity-cli', stored, null],
    ['no stored key', 'antigravity-cli', { hasKey: false }, main],
    [
      'unreadable key',
      'antigravity-cli',
      { hasKey: false, keyUnreadable: true },
      main,
    ],
    ['sibling not loaded', 'antigravity-cli', null, main],
    ['the API card itself', 'gemini-api', stored, main],
  ])('is absent: %s', (_name, connectionId, sibling, usedBy) => {
    expect(siblingKeyHint({ connectionId, sibling, usedBy })).toBeNull();
  });
});
