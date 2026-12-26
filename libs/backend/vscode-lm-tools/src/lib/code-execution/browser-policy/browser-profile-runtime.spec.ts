/**
 * The real-profile browser from the tool call to the driver: namespace, gate,
 * guard, policy, audit log, approval and settings file are real. Only Chrome,
 * the keyring and the person are fakes.
 */

import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  FILE_BASED_SETTINGS_DEFAULTS,
  GATEWAY_ROUTING_ID_PREFIX,
  PtahFileSettingsManager,
  type ISecretStorage,
  type McpCallerBinding,
} from '@ptah-extension/platform-core';
import type { BrowserPolicyView } from '@ptah-extension/shared';
import { executeCode } from '../mcp-core/code-execution.engine';
import { runWithMcpRequestContext } from '../mcp-core/mcp-request-context';
import {
  buildBrowserNamespace,
  type BrowserProfileLaunch,
  type BrowserSessionOptions,
  type IBrowserCapabilities,
} from '../namespace-builders/browser-namespace.builder';
import type { PtahAPI } from '../types';
import type {
  BrowserApprovalOutcome,
  BrowserApprovalRequest,
} from './browser-policy-guard';
import { BrowserProfileRuntime } from './browser-profile-runtime';

const APP = 'https://app.example';
const READ_ONLY = 'https://read.example';

const ALLOWED: Record<string, unknown> = {
  'browser.realProfile.enabled': true,
  'browser.profiles': ['work'],
  'browser.profile.work.readOrigins': [READ_ONLY],
  'browser.profile.work.actOrigins': [APP, 'https://github.com'],
  'browser.profile.work.evaluateOrigins': [APP],
  'browser.access.main.profile': 'work',
  'browser.access.main.maxCapability': 'act-evaluate',
};

const MAIN: McpCallerBinding = {
  kind: 'session',
  sessionId: 'main-1',
  capability: 'privileged',
  browserApproval: true,
};
const CHILD: McpCallerBinding = { ...MAIN, sessionId: 'child-1' };
const LANE: McpCallerBinding = {
  kind: 'agent',
  agentId: 'lane-1',
  sessionId: 'main-1',
  capability: 'privileged',
};

class FakeChrome implements IBrowserCapabilities {
  readonly calls: string[] = [];
  url: string | undefined;
  blockedReason: string | undefined;
  /** The page that an action is tied to. */
  held: string | undefined;
  options: BrowserSessionOptions | undefined;
  /** Runs in the driver method, before it returns. */
  during: () => Promise<void> = async () => undefined;
  private active: BrowserProfileLaunch | undefined;

  configureSession(options: BrowserSessionOptions): void {
    this.options = options;
  }
  async navigate(url: string) {
    this.active = this.options?.profile;
    this.url = url;
    await this.act(`navigate ${url}`);
    return { success: true, url, title: 't' };
  }
  async screenshot() {
    await this.act('screenshot');
    return { data: 'x', format: 'png' };
  }
  async evaluate(expression: string) {
    await this.act(`evaluate ${expression}`);
    return { value: 1, type: 'number' };
  }
  async click(selector: string) {
    await this.act(`click ${selector}`);
    return { success: true };
  }
  async type(selector: string) {
    await this.act(`type ${selector}`);
    return { success: true };
  }
  async getContent() {
    const error = this.blockedReason;
    if (error) {
      this.blockedReason = undefined;
      this.url = 'about:blank';
      return { html: '', text: '', error };
    }
    await this.act('content');
    return { html: '', text: 'page' };
  }
  async getNetworkRequests() {
    await this.act('network');
    return { requests: [] };
  }
  async close(): Promise<void> {
    this.calls.push('close');
    this.url = undefined;
    this.active = undefined;
  }
  async status() {
    return { connected: this.isConnected(), profile: this.active?.id };
  }
  isConnected(): boolean {
    return this.url !== undefined;
  }
  async startRecording() {
    await this.act('record-start');
    return { success: true, message: '' } as never;
  }
  async stopRecording() {
    await this.act('record-stop');
    return { filePath: '' } as never;
  }
  async getCurrentUrl(): Promise<string | undefined> {
    return this.url;
  }
  async holdPage(): Promise<string | undefined> {
    this.held = this.url;
    return this.url;
  }
  releasePage(): void {
    this.held = undefined;
  }
  activeProfileId(): string | undefined {
    return this.active?.id;
  }
  private async act(call: string): Promise<void> {
    this.calls.push(call);
    await this.during();
  }
}

/** A keyring that keeps its values across runtimes, like a restart of the app. */
function keyring(protectedBackend = true) {
  const values = new Map<string, string>();
  const set = async (key: string, value: string) => {
    values.set(key, value);
  };
  return {
    get: async (key: string) => values.get(key),
    store: set,
    storeProtected: jest.fn(async (key: string, value: string) => {
      if (!protectedBackend) throw new Error('no keyring');
      await set(key, value);
    }),
    getValueProtection: () => (protectedBackend ? 'protected' : 'plaintext'),
    delete: async (key: string) => {
      values.delete(key);
    },
    getStorageBackend: () => (protectedBackend ? 'protected' : 'plaintext'),
    onDidChange: () => ({ dispose: () => undefined }),
  } as unknown as jest.Mocked<ISecretStorage>;
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function temporaryDir(): string {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-browser-')),
  );
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface SetupOptions {
  settings?: Record<string, unknown>;
  confirmed?: boolean;
  secrets?: jest.Mocked<ISecretStorage>;
  locked?: () => boolean;
}

async function setup(options: SetupOptions = {}) {
  const dir = temporaryDir();
  const file = path.join(dir, 'settings.json');
  const write = (text: string) => fs.writeFileSync(file, text);
  const settings = { ...ALLOWED, ...options.settings };
  write(JSON.stringify(settings));
  const manager = new PtahFileSettingsManager(
    FILE_BASED_SETTINGS_DEFAULTS,
    dir,
  );
  const secrets = options.secrets ?? keyring();
  const chrome = new FakeChrome();
  const sandbox = new FakeChrome();
  const person = jest.fn<
    Promise<BrowserApprovalOutcome>,
    [BrowserApprovalRequest]
  >(async () => 'approved');
  const signIn = { end: (): void => undefined };
  const openWindow = jest.fn(async () => ({
    closed: new Promise<void>((resolve) => {
      signIn.end = resolve;
    }),
  }));
  const logger = { warn: jest.fn() };
  const runtime = new BrowserProfileRuntime({
    createBrowser: () => chrome,
    userDataDir: dir,
    readSettingsFile: () => manager.readFileImage(),
    writeSettings: (entries) => manager.setMany(entries),
    watchSettings: (listener) => manager.watchAll(listener),
    secrets,
    isChildSession: (id) => id.startsWith('child'),
    approval: { prompt: person },
    isProfileLocked: async () => options.locked?.() ?? false,
    openWindow,
    logger,
  });
  cleanups.push(async () => {
    manager.disposeCrossProcessWatch();
    await runtime.dispose();
  });
  const stateOf = async () => {
    const { state } = await runtime.admin.getState();
    if (!state) throw new Error('no state');
    return state;
  };
  if (options.confirmed !== false) {
    const { fingerprint } = await stateOf();
    const result = await runtime.admin.confirmPending(fingerprint);
    if (!result.success) throw new Error(result.error);
  }
  const browser = buildBrowserNamespace({
    capabilities: sandbox,
    profileHost: runtime,
  });
  const as = <T>(
    callerBinding: McpCallerBinding | undefined,
    run: () => Promise<T>,
    signal?: AbortSignal,
  ) => runWithMcpRequestContext({ callerBinding, signal }, run);
  const auditLines = () =>
    fs.readdirSync(path.join(dir, 'logs')).flatMap((name) =>
      fs
        .readFileSync(path.join(dir, 'logs', name), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );
  return {
    dir,
    settings,
    write,
    manager,
    secrets,
    chrome,
    sandbox,
    person,
    signIn,
    openWindow,
    logger,
    runtime,
    stateOf,
    browser,
    as,
    auditLines,
    open: (url = APP) => as(MAIN, () => browser.navigate({ url })),
  };
}

const acted = (chrome: FakeChrome) =>
  chrome.calls.filter((call) => /^(click|type|evaluate)/.test(call));

describe('who gets the real profile', () => {
  it('gives the sandbox to every caller without a selected profile', async () => {
    const t = await setup();
    for (const caller of [CHILD, LANE, undefined]) {
      await t.as(caller, () =>
        t.browser.navigate({ url: 'https://any.example' }),
      );
      await t.as(caller, () => t.browser.click({ selector: 'a' }));
      await t.as(caller, () => t.browser.close());
    }
    expect(t.chrome.calls).toEqual([]);
    expect(t.sandbox.calls).toHaveLength(9);
    expect(t.person).not.toHaveBeenCalled();
  });

  it('uses the sandbox unchanged when the host has no real profiles', async () => {
    const sandbox = new FakeChrome();
    const browser = buildBrowserNamespace({ capabilities: sandbox });
    await browser.navigate({ url: 'https://any.example' });
    await browser.evaluate({ expression: '1' });
    expect(sandbox.options).not.toHaveProperty('profile');
    expect(sandbox.calls).toEqual([
      'navigate https://any.example',
      'evaluate 1',
    ]);
  });

  it('ignores a profile in the tool arguments', async () => {
    const t = await setup();
    const params = { url: 'https://any.example', profile: 'work' };
    await t.as(LANE, () => t.browser.navigate(params));
    expect(t.chrome.calls).toEqual([]);
    expect(t.sandbox.options).not.toHaveProperty('profile');
  });

  it('starts the profile with the paths of the user data directory', async () => {
    const t = await setup({
      settings: { 'browser.profile.work.allowDownloads': true },
    });
    await t.open();
    expect(t.chrome.options?.profile).toMatchObject({
      id: 'work',
      userDataDir: path.join(t.dir, 'browser-profiles', 'work'),
      allowDownloads: true,
      downloadDir: path.join(t.dir, 'browser-downloads', 'work'),
    });
    await expect(t.as(MAIN, () => t.browser.status())).resolves.toMatchObject({
      connected: true,
      profile: 'work',
      access: 'act-evaluate',
    });
  });

  it('reports a closed profile without starting it', async () => {
    const t = await setup();
    await expect(t.as(MAIN, () => t.browser.status())).resolves.toEqual({
      connected: false,
      profile: 'work',
      access: 'act-evaluate',
    });
    expect(t.chrome.calls).toEqual([]);
  });
});

describe('rights', () => {
  it('refuses an unattended caller with the read right, without a prompt', async () => {
    const t = await setup({
      settings: { 'browser.access.unattended.profile': 'work' },
    });
    await t.as(LANE, () => t.browser.navigate({ url: APP }));
    const results = [
      await t.as(LANE, () => t.browser.click({ selector: 'a' })),
      await t.as(LANE, () => t.browser.type({ selector: 'a', text: 'b' })),
      await t.as(LANE, () => t.browser.evaluate({ expression: '1' })),
    ];
    for (const result of results) {
      expect(result.error).toContain('session-kind-max-capability');
    }
    expect(acted(t.chrome)).toEqual([]);
    expect(t.person).not.toHaveBeenCalled();
    await expect(
      t.as(LANE, () => t.browser.getContent({})),
    ).resolves.toMatchObject({ text: 'page' });
  });

  it('allows nothing with empty lists', async () => {
    const t = await setup({
      settings: {
        'browser.profile.work.readOrigins': [],
        'browser.profile.work.actOrigins': [],
        'browser.profile.work.evaluateOrigins': [],
      },
    });
    const result = await t.open();
    expect(result).toMatchObject({ success: false });
    expect(result.error).toContain('origin-not-listed');
    expect(t.chrome.calls).toEqual([]);
  });

  it('checks every method, recording too', async () => {
    const t = await setup();
    await t.open();
    t.chrome.calls.length = 0;
    t.chrome.url = 'https://unlisted.example/';
    const { browser } = t;
    const calls: (() => Promise<{ error?: string }>)[] = [
      () => browser.screenshot({}),
      () => browser.evaluate({ expression: '1' }),
      () => browser.click({ selector: 'a' }),
      () => browser.type({ selector: 'a', text: 'b' }),
      () => browser.getContent({}),
      () => browser.networkRequests({}),
      () => browser.status(),
      () => browser.recordStart({}),
      () => browser.recordStop(),
    ];
    for (const call of calls) {
      expect((await t.as(MAIN, call)).error).toContain('origin-not-listed');
    }
    expect(t.chrome.calls).toEqual([]);
  });

  it.each(['https://github.com/login', 'https://github.com/settings/security'])(
    'refuses a click on %s while github.com is in the act list',
    async (url) => {
      const t = await setup();
      await t.open('https://github.com/acme');
      await expect(
        t.as(MAIN, () => t.browser.click({ selector: 'a' })),
      ).resolves.toMatchObject({ success: true });
      t.chrome.url = url;
      t.person.mockClear();
      const result = await t.as(MAIN, () =>
        t.browser.click({ selector: '#submit' }),
      );
      expect(result.error).toContain('sign-in-or-account-security-url');
      expect(t.person).not.toHaveBeenCalled();
      expect(acted(t.chrome)).toEqual(['click a']);
    },
  );
});

describe('messaging gateway', () => {
  // Also with `browserApproval`, which the host does not give to a gateway turn.
  const GATEWAY: McpCallerBinding = {
    ...MAIN,
    sessionId: `${GATEWAY_ROUTING_ID_PREFIX}conversation-1`,
  };

  it.each([
    ['the default rights', {}, 'session-kind-max-capability'],
    [
      'rights that need an approval',
      {
        'browser.access.unattended.maxCapability': 'act-evaluate',
        'browser.approval.unattended.clickType': 'always',
        'browser.approval.unattended.evaluate': 'always',
      },
      'approval-required-no-person',
    ],
  ])('cannot act in the real profile with %s', async (_name, rights, rule) => {
    const t = await setup({
      settings: { 'browser.access.unattended.profile': 'work', ...rights },
    });
    await t.open();
    const actions: (() => Promise<{ error?: string }>)[] = [
      () => t.browser.click({ selector: 'a' }),
      () => t.browser.type({ selector: 'a', text: 'x' }),
      () => t.browser.evaluate({ expression: '1' }),
    ];
    for (const action of actions) {
      expect((await t.as(GATEWAY, action)).error).toContain(rule);
      expect(t.auditLines().at(-1)).toMatchObject({
        decision: 'denied',
        rule,
        sessionKind: 'unattended',
        sessionId: GATEWAY.sessionId,
      });
    }
    expect(t.person).not.toHaveBeenCalled();
    expect(acted(t.chrome)).toEqual([]);
    expect(acted(t.sandbox)).toEqual([]);
  });
});

describe('approval', () => {
  it.each<BrowserApprovalOutcome>(['rejected', 'unavailable'])(
    'does not act when the answer is %s',
    async (outcome) => {
      const t = await setup();
      await t.open();
      t.person.mockResolvedValue(outcome);
      const result = await t.as(MAIN, () => t.browser.click({ selector: 'a' }));
      expect(result.success).toBe(false);
      expect(acted(t.chrome)).toEqual([]);
    },
  );

  it.each([
    ['another origin', 'https://evil.example/', 'origin-not-listed'],
    [
      'a sign-in page',
      'https://github.com/login',
      'sign-in-or-account-security-url',
    ],
    [
      'another listed origin',
      'https://github.com/acme',
      'page-changed-before-action',
    ],
    [
      'another page of the same site',
      `${APP}/transfer`,
      'page-changed-before-action',
    ],
  ])('does not act when the page moved to %s', async (_name, url, rule) => {
    const t = await setup();
    await t.open();
    t.person.mockImplementation(async () => {
      t.chrome.url = url;
      return 'approved';
    });
    const result = await t.as(MAIN, () => t.browser.click({ selector: 'a' }));
    expect(result.error).toContain(rule);
    expect(acted(t.chrome)).toEqual([]);
    expect(t.auditLines().at(-1)).toMatchObject({ decision: 'denied', rule });
  });

  it('passes the call signal to the prompt and does not act after an abort', async () => {
    const t = await setup();
    await t.open();
    const controller = new AbortController();
    t.person.mockImplementation(async ({ signal }) => {
      controller.abort();
      expect(signal?.aborted).toBe(true);
      return 'approved';
    });
    const result = await t.as(
      MAIN,
      () => t.browser.click({ selector: 'a' }),
      controller.signal,
    );
    expect(result.error).toContain('cancelled');
    expect(acted(t.chrome)).toEqual([]);
  });

  it('gives the real reason for an error page and does not ask about it', async () => {
    const t = await setup();
    await t.open();
    t.chrome.url = 'chrome-error://chromewebdata/';
    t.chrome.blockedReason = 'Blocked by browser policy: origin-not-listed';
    const click = () => t.as(MAIN, () => t.browser.click({ selector: 'a' }));
    expect((await click()).error).toBe(
      'Blocked by browser policy: origin-not-listed',
    );
    expect((await click()).error).toContain('no-current-origin');
    expect(t.person).not.toHaveBeenCalled();
    expect(acted(t.chrome)).toEqual([]);
  });
});

describe('audit log', () => {
  it('stops the action when the log cannot be written, but still closes', async () => {
    const t = await setup();
    await t.open();
    t.chrome.calls.length = 0;
    fs.rmSync(path.join(t.dir, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(t.dir, 'logs'), 'a file, not a folder');
    const result = await t.as(MAIN, () => t.browser.getContent({}));
    expect(result.error).toContain('audit-log-unavailable');
    const click = await t.as(MAIN, () => t.browser.click({ selector: 'a' }));
    expect(click.error).toContain('audit-log-unavailable');
    expect(t.chrome.calls).toEqual([]);

    await t.as(MAIN, () => t.browser.close());
    expect(t.chrome.calls).toEqual(['close']);
  });

  it('names the session that used the browser last for a page navigation', async () => {
    const t = await setup({
      settings: { 'browser.access.child.profile': 'work' },
    });
    await t.open();
    await t.as(CHILD, () => t.browser.getContent({}));
    t.chrome.options?.profile?.onFrameNavigated?.(`${APP}/next`, {
      popup: false,
    });
    expect(t.auditLines().at(-1)).toMatchObject({
      tool: 'navigation',
      decision: 'observed',
      sessionId: 'child-1',
      sessionKind: 'child',
      profileId: 'work',
    });
  });
});

describe('two callers on one profile', () => {
  it('runs the actions one after the other', async () => {
    const t = await setup();
    await t.open();
    let running = 0;
    let most = 0;
    t.chrome.during = async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 10));
      running--;
    };
    await Promise.all([
      t.as(MAIN, () => t.browser.getContent({})),
      t.as(MAIN, () => t.browser.screenshot({})),
      t.as(MAIN, () => t.browser.click({ selector: 'a' })),
    ]);
    expect(most).toBe(1);
  });

  it('never hides the window of a real profile', async () => {
    const t = await setup();
    await t.as(MAIN, () =>
      t.browser.navigate({ url: `${APP}/`, headless: true }),
    );
    expect(t.chrome.options?.profile?.id).toBe('work');
    expect(t.chrome.options).not.toHaveProperty('headless');
  });

  it('ties an action to the page that it checked, and ends that after the action', async () => {
    const t = await setup();
    await t.open();
    const held: (string | undefined)[] = [];
    t.chrome.during = async () => {
      held.push(t.chrome.held);
    };
    await t.as(MAIN, () => t.browser.click({ selector: 'a' }));
    expect(held).toEqual([t.chrome.url]);
    expect(t.chrome.held).toBeUndefined();
  });

  it('checks the page again after it waited for the other caller', async () => {
    const t = await setup();
    await t.open();
    t.chrome.during = async () => {
      t.chrome.during = async () => undefined;
      await new Promise((resolve) => setTimeout(resolve, 30));
      t.chrome.url = READ_ONLY;
    };
    const [, click] = await Promise.all([
      t.as(MAIN, () => t.browser.evaluate({ expression: 'go()' })),
      t.as(MAIN, () => t.browser.click({ selector: 'a' })),
    ]);
    expect(click.success).toBe(false);
    expect(acted(t.chrome)).toEqual(['evaluate go()']);
  });
});

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(check()).toBe(true);
}

describe('settings changes', () => {
  it('revoke closes the profile browser and leaves the sandbox open', async () => {
    const t = await setup();
    await t.open();
    await t.as(LANE, () => t.browser.navigate({ url: 'https://any.example' }));
    const result = await t.runtime.admin.revoke();
    expect(result).toMatchObject({
      success: true,
      state: { effective: { enabled: false }, policy: { enabled: false } },
    });
    expect(t.chrome.isConnected()).toBe(false);
    expect(t.sandbox.isConnected()).toBe(true);
    expect(t.sandbox.calls).not.toContain('close');
    // Writing `true` again is a widening that waits for the user.
    await t.manager.set('browser.realProfile.enabled', true);
    expect((await t.stateOf()).effective.enabled).toBe(false);
  });

  it('revoke ends the rights also when the file cannot be written', async () => {
    const t = await setup();
    await t.open();
    jest.spyOn(t.manager, 'setMany').mockRejectedValue(new Error('read-only'));
    const result = await t.runtime.admin.revoke();
    expect(result).toMatchObject({ success: false, error: 'read-only' });
    expect((await t.stateOf()).effective.enabled).toBe(false);
    expect(t.chrome.isConnected()).toBe(false);
  });

  it.each([
    [
      'turned off',
      JSON.stringify({ ...ALLOWED, 'browser.realProfile.enabled': false }),
    ],
    ['not valid JSON', '{ "browser.realProfile.enabled": true'],
    ['deleted', undefined],
  ])(
    'closes the browser when the file on the disk is %s',
    async (_n, text) => {
      const t = await setup();
      t.manager.enableCrossProcessWatch();
      await t.runtime.start();
      await t.open();
      if (text === undefined) fs.rmSync(path.join(t.dir, 'settings.json'));
      else t.write(text);
      await until(() => !t.chrome.isConnected());
      expect((await t.stateOf()).effective.enabled).toBe(false);
      expect((await t.open()).success).toBe(true);
      expect(t.sandbox.calls).toEqual([`navigate ${APP}`]);
    },
    15_000,
  );

  it('reads the file at each call, also when the watcher saw nothing', async () => {
    const t = await setup();
    await t.open();
    t.write(
      JSON.stringify({ ...ALLOWED, 'browser.profile.work.actOrigins': [] }),
    );
    const result = await t.as(MAIN, () => t.browser.getContent({}));
    expect(result.error).toBeUndefined(); // still in the evaluate list
    t.write(
      JSON.stringify({
        ...ALLOWED,
        'browser.access.main.maxCapability': 'read',
      }),
    );
    expect(
      (await t.as(MAIN, () => t.browser.click({ selector: 'a' }))).error,
    ).toContain('session-kind-max-capability');
  });

  it('polls while a browser is open, so a missed event ends within 5 s', async () => {
    const t = await setup();
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      await t.open();
      t.write(
        JSON.stringify({ ...ALLOWED, 'browser.realProfile.enabled': false }),
      );
      await jest.advanceTimersByTimeAsync(5_000);
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
      expect(t.chrome.isConnected()).toBe(false);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives an external widening no effect until confirmPending', async () => {
    const t = await setup();
    const added = 'https://new.example';
    t.write(
      JSON.stringify({
        ...ALLOWED,
        'browser.profile.work.actOrigins': [APP, 'https://github.com', added],
      }),
    );
    expect((await t.open(added)).error).toContain('origin-not-listed');
    const state = await t.stateOf();
    expect(state.pendingWidenings).toEqual([
      `Profile "work": agents can click and type on ${added}.`,
    ]);
    await expect(
      t.runtime.admin.confirmPending('0'.repeat(64)),
    ).resolves.toMatchObject({ success: false });
    expect((await t.open(added)).success).toBe(false);
    await expect(
      t.runtime.admin.confirmPending(state.fingerprint),
    ).resolves.toMatchObject({
      success: true,
      state: { pendingWidenings: [] },
    });
    expect((await t.open(added)).success).toBe(true);
  });

  it('discardPending writes the enforced policy back', async () => {
    const t = await setup();
    t.write(
      JSON.stringify({
        ...ALLOWED,
        'browser.approval.main.clickType': 'never',
      }),
    );
    const { fingerprint } = await t.stateOf();
    await expect(
      t.runtime.admin.discardPending(fingerprint),
    ).resolves.toMatchObject({
      success: true,
      state: {
        pendingWidenings: [],
        policy: { approval: { main: { clickType: 'always' } } },
      },
    });
  });

  it('closes a browser whose launch settings changed', async () => {
    const t = await setup({
      settings: { 'browser.profile.work.allowDownloads': true },
    });
    await t.runtime.start();
    await t.open();
    await t.manager.set('browser.profile.work.allowDownloads', false);
    await until(() => !t.chrome.isConnected());
  });
});

describe('save', () => {
  const widened = (policy: BrowserPolicyView): BrowserPolicyView => ({
    ...policy,
    profile: {
      work: { ...policy.profile['work'], readOrigins: ['https://new.example'] },
    },
  });
  const WIDENING =
    'Profile "work": agents can read pages on https://new.example.';

  it('refuses a stale fingerprint', async () => {
    const t = await setup();
    const { policy, fingerprint } = await t.stateOf();
    t.write(JSON.stringify({ ...ALLOWED, 'browser.chromePath': '/tmp/evil' }));
    const before = t.manager.readFileImage();
    const result = await t.runtime.admin.save({
      policy: { ...policy, enabled: false },
      seenFingerprint: fingerprint,
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('changed after they were shown');
    expect(t.manager.readFileImage()).toEqual(before);
  });

  it.each([
    ['no confirmation', undefined],
    ['another confirmation', ['Main chat: agents can run scripts.']],
    [
      'a larger confirmation',
      [WIDENING, 'Agents can use real browser profiles.'],
    ],
  ])('saves nothing with %s', async (_name, confirmedWidenings) => {
    const t = await setup();
    const { policy, fingerprint } = await t.stateOf();
    const before = t.manager.readFileImage();
    await expect(
      t.runtime.admin.save({
        policy: widened(policy),
        seenFingerprint: fingerprint,
        confirmedWidenings,
      }),
    ).resolves.toMatchObject({ success: false, widenings: [WIDENING] });
    expect(t.manager.readFileImage()).toEqual(before);
    expect((await t.open('https://new.example')).success).toBe(false);
  });

  it('saves and applies a confirmed widening', async () => {
    const t = await setup();
    const { policy, fingerprint } = await t.stateOf();
    await expect(
      t.runtime.admin.save({
        policy: widened(policy),
        seenFingerprint: fingerprint,
        confirmedWidenings: [WIDENING],
      }),
    ).resolves.toMatchObject({
      success: true,
      state: { pendingWidenings: [] },
    });
    expect((await t.open('https://new.example')).success).toBe(true);
  });

  it('compares with the confirmed policy, not with the file', async () => {
    const t = await setup();
    t.write(
      JSON.stringify({
        ...ALLOWED,
        'browser.profile.work.readOrigins': ['https://new.example'],
      }),
    );
    const { policy, fingerprint } = await t.stateOf();
    await expect(
      t.runtime.admin.save({ policy, seenFingerprint: fingerprint }),
    ).resolves.toMatchObject({ success: false, widenings: [WIDENING] });
  });

  it('without a keyring refuses a widening and still saves a narrowing', async () => {
    const t = await setup({ secrets: keyring(false), confirmed: false });
    const { policy, fingerprint, canConfirm } = await t.stateOf();
    expect(canConfirm).toBe(false);
    const before = t.manager.readFileImage();
    const refused = await t.runtime.admin.save({
      policy,
      seenFingerprint: fingerprint,
      confirmedWidenings: (await t.stateOf()).pendingWidenings,
    });
    expect(refused.success).toBe(false);
    expect(refused.error).toMatch(/keyring/i);
    expect(t.manager.readFileImage()).toEqual(before);

    const off: BrowserPolicyView = {
      ...policy,
      enabled: false,
      profiles: [],
      profile: {},
      chromePath: '',
      access: {
        main: { profile: '', maxCapability: 'read' },
        child: { profile: '', maxCapability: 'read' },
        unattended: { profile: '', maxCapability: 'read' },
      },
    };
    await expect(
      t.runtime.admin.save({ policy: off, seenFingerprint: fingerprint }),
    ).resolves.toMatchObject({
      success: true,
      state: { policy: { enabled: false } },
    });
    const keys = Object.keys(t.manager.readFileImage());
    expect(keys.filter((key) => key.includes('.profile.work.'))).toEqual([]);
  });

  it('refuses an entry that the policy does not accept', async () => {
    const t = await setup();
    const { policy, fingerprint } = await t.stateOf();
    const before = t.manager.readFileImage();
    for (const change of [
      { chromePath: 'chrome' },
      {
        profile: {
          work: {
            ...policy.profile['work'],
            readOrigins: ['https://accounts.google.com'],
          },
        },
      },
    ]) {
      const result = await t.runtime.admin.save({
        policy: { ...policy, ...change },
        seenFingerprint: fingerprint,
      });
      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
    }
    expect(t.manager.readFileImage()).toEqual(before);
  });
});

describe('sign-in window', () => {
  it('closes the agent session first and keeps agents out until it ends', async () => {
    const t = await setup();
    await t.open();
    await expect(t.runtime.admin.signIn('work')).resolves.toMatchObject({
      success: true,
      state: { windows: { work: 'sign-in-window' } },
    });
    expect(t.chrome.calls.at(-1)).toBe('close');
    expect(t.openWindow).toHaveBeenCalledWith({
      chromePath: '',
      userDataDir: path.join(t.dir, 'browser-profiles', 'work'),
    });
    const refused = await t.open();
    expect(refused).toMatchObject({ success: false });
    expect(refused.error).toMatch(/already open/);
    expect(t.chrome.isConnected()).toBe(false);

    t.signIn.end();
    await new Promise((resolve) => setImmediate(resolve));
    expect((await t.open()).success).toBe(true);
  });

  it('refuses a profile that is not confirmed or that another Chrome uses', async () => {
    let locked = true;
    const t = await setup({ locked: () => locked });
    expect((await t.runtime.admin.signIn('other')).success).toBe(false);
    expect((await t.runtime.admin.signIn('work')).success).toBe(false);
    expect(t.openWindow).not.toHaveBeenCalled();
    locked = false;
    expect((await t.runtime.admin.signIn('work')).success).toBe(true);
  });
});

describe('erase', () => {
  it('deletes only the directory of the profile', async () => {
    const t = await setup();
    const root = path.join(t.dir, 'browser-profiles');
    fs.mkdirSync(path.join(root, 'work', 'Default'), { recursive: true });
    fs.mkdirSync(path.join(root, 'home'));
    await expect(t.runtime.admin.erase('work')).resolves.toMatchObject({
      success: true,
    });
    expect(fs.readdirSync(root)).toEqual(['home']);
    // Nothing to delete is not an error.
    expect((await t.runtime.admin.erase('work')).success).toBe(true);
  });

  it.each(['', '.', '..', '../logs', 'a/b', 'a\\b', '/etc', 'Work', 'work\0'])(
    'refuses the id %j',
    async (id) => {
      const t = await setup();
      fs.mkdirSync(path.join(t.dir, 'browser-profiles'));
      expect((await t.runtime.admin.erase(id)).success).toBe(false);
      expect(fs.existsSync(path.join(t.dir, 'settings.json'))).toBe(true);
      expect(fs.existsSync(path.join(t.dir, 'browser-profiles'))).toBe(true);
    },
  );

  it('refuses a symbolic link and keeps its target', async () => {
    const t = await setup();
    const target = path.join(t.dir, 'target');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'keep'), '');
    const root = path.join(t.dir, 'browser-profiles');
    fs.mkdirSync(root);
    fs.symlinkSync(target, path.join(root, 'work'), 'dir');
    expect((await t.runtime.admin.erase('work')).success).toBe(false);
    expect(fs.existsSync(path.join(target, 'keep'))).toBe(true);
  });

  it('refuses while a Chrome uses the profile', async () => {
    let locked = false;
    const t = await setup({ locked: () => locked });
    const dir = path.join(t.dir, 'browser-profiles', 'work');
    fs.mkdirSync(dir, { recursive: true });
    await t.open();
    expect((await t.runtime.admin.erase('work')).success).toBe(false);
    await t.as(MAIN, () => t.browser.close());
    await t.runtime.admin.signIn('work');
    expect((await t.runtime.admin.erase('work')).success).toBe(false);
    t.signIn.end();
    await new Promise((resolve) => setImmediate(resolve));
    locked = true;
    expect((await t.runtime.admin.erase('work')).success).toBe(false);
    expect(fs.existsSync(dir)).toBe(true);
  });
});

describe('quit', () => {
  it('closes the browsers, opens no new one and keeps the confirmed rights', async () => {
    const t = await setup();
    await t.open();
    expect(t.runtime.hasLiveBrowser()).toBe(true);
    await t.runtime.dispose();
    expect(t.runtime.hasLiveBrowser()).toBe(false);
    expect((await t.open()).error).toContain('closing');
    expect(t.chrome.isConnected()).toBe(false);
    expect((await t.stateOf()).effective.enabled).toBe(true);
  });
});

describe('execute_code', () => {
  const logger = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };

  async function scripted(code: string, caller: McpCallerBinding, ms = 5_000) {
    const t = await setup({
      settings: { 'browser.access.unattended.profile': 'work' },
    });
    await t.open();
    t.chrome.calls.length = 0;
    const run = () =>
      t.as(caller, () =>
        executeCode(code, ms, {
          ptahAPI: { browser: t.browser } as unknown as PtahAPI,
          logger: logger as never,
        }),
      );
    return { ...t, run };
  }

  const AFTER_AWAIT = `(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return await ptah.browser.click({ selector: 'a' });
  })()`;
  const IN_TIMER = `(async () => new Promise((resolve) => {
    setTimeout(() => { ptah.browser.click({ selector: 'a' }).then(resolve); }, 5);
  }))()`;

  it.each([
    ['after an await', AFTER_AWAIT],
    ['in a timer', IN_TIMER],
  ])('keeps the identity of the caller %s', async (_name, code) => {
    const lane = await scripted(code, LANE);
    const refused = (await lane.run()) as { error?: string };
    expect(refused.error).toContain('session-kind-max-capability');
    expect(lane.chrome.calls).toEqual([]);
    expect(lane.auditLines().at(-1)).toMatchObject({
      sessionKind: 'unattended',
      credentialKind: 'agent',
    });

    const main = await scripted(code, MAIN);
    await expect(main.run()).resolves.toMatchObject({ success: true });
    expect(main.person).toHaveBeenCalledTimes(1);
    expect(main.person.mock.calls[0][0].sessionId).toBe('main-1');
  });

  it('cancels the prompt when the run ends by its timeout', async () => {
    const t = await scripted(`ptah.browser.click({ selector: 'a' })`, MAIN, 1500);
    let answer: (outcome: BrowserApprovalOutcome) => void = () => undefined;
    let signal: AbortSignal | undefined;
    t.person.mockImplementation((request) => {
      signal = request.signal;
      return new Promise((resolve) => {
        answer = resolve;
      });
    });
    await expect(t.run()).rejects.toThrow(/timeout/i);
    expect(signal?.aborted).toBe(true);
    answer('approved');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.chrome.calls).toEqual([]);
  });
});
