import type {
  BrowserPolicySnapshot,
  BrowserTool,
} from './browser-policy.types';
import { BrowserPolicyEngine } from './browser-policy-engine';
import { policyFingerprint } from './browser-policy-settings';

const BASE: Record<string, unknown> = {
  'browser.realProfile.enabled': true,
  'browser.profiles': ['work', 'home'],
  'browser.chromePath': '/usr/bin/chrome',
  'browser.profile.work.readOrigins': [
    'https://read.com',
    'https://github.com',
  ],
  'browser.profile.work.actOrigins': ['https://act.com'],
  'browser.profile.work.evaluateOrigins': ['https://eval.com'],
  'browser.access.main.profile': 'work',
  'browser.access.main.maxCapability': 'act-evaluate',
  'browser.access.child.profile': 'work',
  'browser.access.unattended.profile': 'work',
};

function setup(initial: Record<string, unknown> = BASE) {
  const settings = { ...initial };
  let stored: BrowserPolicySnapshot | undefined;
  const store = {
    load: jest.fn(async () => stored),
    save: jest.fn(async (policy: BrowserPolicySnapshot): Promise<void> => {
      stored = policy;
    }),
  };
  const engine = new BrowserPolicyEngine({
    openSettings: () => (key) => settings[key],
    confirmationStore: store,
  });
  const confirm = async () => {
    const { file } = await engine.refresh();
    const state = await engine.confirmCurrent(policyFingerprint(file));
    store.save.mockClear();
    return state;
  };
  return { settings, store, engine, confirm };
}

describe('BrowserPolicyEngine confirmation', () => {
  it('is disabled before the first refresh and without a confirmation', async () => {
    const { engine, store } = setup();
    expect(engine.accessFor('main', engine.current())).toEqual({
      mode: 'sandbox',
    });
    const state = await engine.refresh();
    expect(state.confirmed).toBeUndefined();
    expect(state.file.enabled).toBe(true);
    expect(state.effective.enabled).toBe(false);
    expect(state.pendingWidenings.length).toBeGreaterThan(0);
    expect(engine.accessFor('main', state)).toEqual({ mode: 'sandbox' });
    expect(store.save).not.toHaveBeenCalled();
  });

  it('applies the file after the user confirmed it', async () => {
    const { engine, confirm } = setup();
    const state = await confirm();
    expect(state.pendingWidenings).toEqual([]);
    expect(state.effective).toEqual(state.file);
    expect(engine.current()).toBe(state);
    expect(engine.accessFor('main', state)).toMatchObject({
      mode: 'profile',
      profileId: 'work',
      maxCapability: 'act-evaluate',
      chromePath: '/usr/bin/chrome',
    });
  });

  it('refuses to confirm a file that changed after the user saw it', async () => {
    const { engine, settings, store } = setup();
    const { file } = await engine.refresh();
    settings['browser.chromePath'] = '/tmp/evil';
    await expect(
      engine.confirmCurrent(policyFingerprint(file)),
    ).rejects.toThrow(/changed after they were shown/);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('reports a confirmation that cannot be stored and stays disabled', async () => {
    const { engine, store } = setup();
    const { file } = await engine.refresh();
    store.save.mockRejectedValue(new Error('no keyring'));
    await expect(
      engine.confirmCurrent(policyFingerprint(file)),
    ).rejects.toThrow('no keyring');
    expect((await engine.refresh()).effective.enabled).toBe(false);
  });

  it.each<
    [string, unknown, (policy: BrowserPolicySnapshot) => unknown, string]
  >([
    [
      'browser.profile.work.actOrigins',
      ['https://act.com', 'https://new.com'],
      (p) => p.profile['work'].actOrigins,
      'https://new.com',
    ],
    [
      'browser.access.unattended.maxCapability',
      'act',
      (p) => p.access.unattended.maxCapability,
      'Unattended work',
    ],
    [
      'browser.approval.main.clickType',
      'never',
      (p) => p.approval.main.clickType,
      'Main chat',
    ],
    ['browser.chromePath', '/tmp/evil', (p) => p.chromePath, '/tmp/evil'],
  ])('ignores a widening of %s', async (key, value, pick, named) => {
    const { engine, settings, store, confirm } = setup();
    const before = pick((await confirm()).effective);
    settings[key] = value;
    const state = await engine.refresh();
    expect(pick(state.effective)).toEqual(before);
    expect(state.pendingWidenings).toHaveLength(1);
    expect(state.pendingWidenings[0]).toContain(named);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('gives the sandbox when the file selects another profile', async () => {
    const { engine, settings, store, confirm } = setup();
    await confirm();
    settings['browser.access.main.profile'] = 'home';
    const state = await engine.refresh();
    expect(engine.accessFor('main', state)).toEqual({ mode: 'sandbox' });
    expect(state.pendingWidenings).toHaveLength(1);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('applies the kill switch at once and keeps turning it on pending', async () => {
    const { engine, settings, store, confirm } = setup();
    await confirm();
    settings['browser.realProfile.enabled'] = false;
    const off = await engine.refresh();
    expect(engine.accessFor('main', off)).toEqual({ mode: 'sandbox' });
    expect(store.save).toHaveBeenCalledTimes(1);

    store.save.mockClear();
    settings['browser.realProfile.enabled'] = true;
    const on = await engine.refresh();
    expect(on.effective.enabled).toBe(false);
    expect(on.pendingWidenings).toHaveLength(1);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('applies a removed origin at once and keeps adding it again pending', async () => {
    const { engine, settings, store, confirm } = setup();
    await confirm();
    settings['browser.profile.work.actOrigins'] = [];
    const narrowed = await engine.refresh();
    expect(narrowed.effective.profile['work'].actOrigins).toEqual([]);
    expect(narrowed.confirmed).toEqual(narrowed.file);
    expect(store.save).toHaveBeenCalledWith(narrowed.file);

    settings['browser.profile.work.actOrigins'] = ['https://act.com'];
    const again = await engine.refresh();
    expect(again.effective.profile['work'].actOrigins).toEqual([]);
    expect(again.pendingWidenings).toHaveLength(1);
  });

  it('remembers a removal that comes together with a widening', async () => {
    const { engine, settings, confirm } = setup();
    await confirm();
    settings['browser.profile.work.actOrigins'] = ['https://new.com'];
    await engine.refresh();
    settings['browser.profile.work.actOrigins'] = ['https://act.com'];
    const state = await engine.refresh();
    expect(state.effective.profile['work'].actOrigins).toEqual([]);
  });

  it('keeps a narrowing that cannot be stored', async () => {
    const { engine, settings, store, confirm } = setup();
    await confirm();
    store.save.mockRejectedValue(new Error('no keyring'));
    settings['browser.profile.work.actOrigins'] = [];
    const failed = await engine.refresh();
    expect(failed.confirmationError).toBe('no keyring');
    expect(failed.effective.profile['work'].actOrigins).toEqual([]);

    settings['browser.profile.work.actOrigins'] = ['https://act.com'];
    const again = await engine.refresh();
    expect(again.effective.profile['work'].actOrigins).toEqual([]);
    expect(again.pendingWidenings).toHaveLength(1);
  });

  it('shows a narrowing through current() before the write ends', async () => {
    const { engine, settings, store, confirm } = setup();
    await confirm();
    let finish: () => void = () => undefined;
    const started = new Promise<void>((resolveStarted) => {
      store.save.mockImplementation(() => {
        resolveStarted();
        return new Promise<void>((resolve) => (finish = resolve));
      });
    });
    settings['browser.realProfile.enabled'] = false;
    const pending = engine.refresh();
    await started;
    expect(engine.current().effective.enabled).toBe(false);
    finish();
    await pending;
  });

  it('gives the disabled policy when the confirmation disappears or fails', async () => {
    const { engine, store, confirm } = setup();
    await confirm();
    store.load.mockResolvedValueOnce(undefined);
    expect((await engine.refresh()).effective.enabled).toBe(false);
    store.load.mockRejectedValueOnce(new Error('broken'));
    const state = await engine.refresh();
    expect(state.effective.enabled).toBe(false);
    expect(state.confirmationError).toContain('broken');
  });

  it('shares one run between concurrent refresh calls', async () => {
    const { engine, store } = setup();
    const [a, b] = await Promise.all([engine.refresh(), engine.refresh()]);
    expect(a).toBe(b);
    expect(store.load).toHaveBeenCalledTimes(1);
    await engine.refresh();
    expect(store.load).toHaveBeenCalledTimes(2);
  });
});

describe('BrowserPolicyEngine.decide', () => {
  const decideWith = async (
    changes: Record<string, unknown>,
    kind: 'main' | 'child' | 'unattended',
    tool: BrowserTool,
    url: string | undefined,
  ) => {
    const { engine, confirm } = setup({ ...BASE, ...changes });
    return engine.decide({ kind, tool, url, state: await confirm() });
  };

  it.each<[BrowserTool]>([['navigate'], ['click'], ['evaluate']])(
    'allows nothing with empty lists: %s',
    async (tool) => {
      const decision = await decideWith(
        {
          'browser.profile.work.readOrigins': [],
          'browser.profile.work.actOrigins': [],
          'browser.profile.work.evaluateOrigins': [],
        },
        'main',
        tool,
        'https://read.com/',
      );
      expect(decision).toEqual({ allowed: false, rule: 'origin-not-listed' });
    },
  );

  it.each<
    ['main' | 'child' | 'unattended', BrowserTool, string | undefined, string]
  >([
    ['main', 'close', undefined, 'close-allowed'],
    ['main', 'status', undefined, 'no-current-origin'],
    ['main', 'content', 'about:blank', 'no-current-origin'],
    ['main', 'navigate', 'https://read.com/x', 'read-origin-listed'],
    ['main', 'content', 'https://act.com/', 'read-origin-listed'],
    ['main', 'content', 'https://eval.com/', 'read-origin-listed'],
    ['main', 'click', 'https://read.com/', 'origin-not-listed'],
    ['main', 'click', 'https://eval.com/', 'origin-not-listed'],
    ['main', 'type', 'https://act.com/', 'act-origin-listed'],
    ['main', 'evaluate', 'https://act.com/', 'origin-not-listed'],
    ['main', 'evaluate', 'https://eval.com/', 'evaluate-origin-listed'],
    ['main', 'navigate', 'file:///etc/passwd', 'origin-not-listed'],
    ['main', 'navigate', 'https://github.com/acme', 'read-origin-listed'],
    [
      'main',
      'navigate',
      'https://github.com/login',
      'sign-in-or-account-security-url',
    ],
    [
      'main',
      'screenshot',
      'https://accounts.google.com/',
      'sign-in-or-account-security-url',
    ],
    [
      'unattended',
      'click',
      'https://github.com/login',
      'sign-in-or-account-security-url',
    ],
    ['child', 'click', 'https://act.com/', 'act-origin-listed'],
    ['child', 'evaluate', 'https://eval.com/', 'session-kind-max-capability'],
    ['unattended', 'content', 'https://read.com/', 'read-origin-listed'],
    ['unattended', 'click', 'https://act.com/', 'session-kind-max-capability'],
    ['unattended', 'type', 'https://no.com/', 'session-kind-max-capability'],
  ])('%s %s %s -> %s', async (kind, tool, url, rule) => {
    const decision = await decideWith({}, kind, tool, url);
    expect(decision.rule).toBe(rule);
    expect(decision.allowed).toBe(
      /-listed$|-allowed$/.test(rule) && rule !== 'origin-not-listed',
    );
  });

  it('denies every real-profile call when the kill switch is off', async () => {
    const { engine, settings, confirm } = setup();
    await confirm();
    settings['browser.realProfile.enabled'] = false;
    const state = await engine.refresh();
    expect(
      engine.decide({
        kind: 'main',
        tool: 'content',
        url: 'https://read.com/',
        state,
      }),
    ).toEqual({ allowed: false, rule: 'real-profile-disabled' });
  });
});

describe('BrowserPolicyEngine.allowDocumentRequest', () => {
  it.each<[string, boolean, boolean]>([
    ['https://read.com/', false, true],
    ['https://act.com/', false, true],
    ['https://other.com/', false, false],
    ['https://other.com/', true, false],
    ['https://accounts.google.com/', false, false],
    ['https://accounts.google.com/', true, true],
    ['https://github.com/login', false, false],
    ['https://github.com/login', true, true],
    ['about:blank', false, true],
    ['data:text/html,x', true, false],
    ['file:///etc/passwd', false, false],
    ['chrome://settings', false, false],
    ['', false, false],
  ])('%s popup=%s -> %s', async (url, popup, expected) => {
    const { engine, confirm } = setup();
    const state = await confirm();
    expect(
      engine.allowDocumentRequest({ profileId: 'work', url, popup, state }),
    ).toBe(expected);
  });

  it('denies unknown profiles and a disabled policy', async () => {
    const { engine, settings, confirm } = setup();
    const url = 'https://read.com/';
    const state = await confirm();
    for (const profileId of ['home', 'ghost', 'constructor', '__proto__']) {
      expect(
        engine.allowDocumentRequest({ profileId, url, popup: false, state }),
      ).toBe(false);
    }
    settings['browser.realProfile.enabled'] = false;
    const off = await engine.refresh();
    for (const target of [url, 'https://accounts.google.com/']) {
      expect(
        engine.allowDocumentRequest({
          profileId: 'work',
          url: target,
          popup: true,
          state: off,
        }),
      ).toBe(false);
    }
  });
});
