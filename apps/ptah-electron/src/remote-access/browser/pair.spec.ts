/**
 * @jest-environment jsdom
 */
// U3 /pair page (design-spec.md 5.2-5.5, implementation plan 4.13.3).
// Lives outside src/assets because the Electron build ships every file there.
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ASSETS = join(__dirname, '..', '..', 'assets', 'remote-access');
const pairHtml = readFileSync(join(ASSETS, 'pair.html'), 'utf8');
const pairJs = readFileSync(join(ASSETS, 'pair.js'), 'utf8');
const bridgeJs = readFileSync(join(ASSETS, 'bridge.js'), 'utf8');

const TOKEN_KEY = 'ptah.remote.deviceToken.v1';
const PAIRING_ID_KEY = 'ptah.remote.pairingId.v1';
const OTHER_KEYS = {
  'ptah.remote.drafts': 'similar key',
  'ptah.tabs.main': 'tabs',
  unrelated: 'value',
};

function seedStorage(): void {
  // Neighbours: a loop from the start would skip every second draft.
  for (const id of ['a', 'b', 'c', 'd']) {
    window.localStorage.setItem(`ptah.remote.drafts.v1.${id}`, '{}');
  }
  for (const [key, value] of Object.entries(OTHER_KEYS)) {
    window.localStorage.setItem(key, value);
  }
}

const draftCount = (): number =>
  Object.keys(window.localStorage).filter((key) =>
    key.startsWith('ptah.remote.drafts.v1.'),
  ).length;

function expectOtherKeysKept(): void {
  for (const [key, value] of Object.entries(OTHER_KEYS)) {
    expect(window.localStorage.getItem(key)).toBe(value);
  }
}
const DUMMY_CODE = 'ABCD-EFGH';
const DUMMY_TOKEN =
  'ptr1.ABCDEFGHJKMN.dummy-token-secret-value-for-tests-only-0000000';

interface FakeLocation {
  search: string;
  replace: jest.Mock;
}

interface Env {
  location: FakeLocation;
  fetch: jest.Mock;
}

interface LoadOptions {
  removeItemThrows?: boolean;
  search?: string;
  storageBlocked?: boolean;
  setItemThrows?: string;
  /** Runs before each write or removal, as another tab could. */
  onChange?: (change: string) => void;
  cryptoMissing?: boolean;
}

function makeResponse(status: number, body?: unknown): Response {
  return {
    status,
    json: () =>
      body === undefined
        ? Promise.reject(new Error('no body'))
        : Promise.resolve(body),
  } as unknown as Response;
}

/** A reply whose body is present but unparsable, as `fetch` reports it. */
function notJson(status: number): Response {
  return {
    status,
    json: () => Promise.reject(new SyntaxError('Unexpected end of JSON input')),
  } as unknown as Response;
}

function load(options: LoadOptions = {}): Env {
  // Test fixture only: the page itself never writes HTML strings.
  document.documentElement.innerHTML = pairHtml.replace(
    /^<!doctype html>/i,
    '',
  );
  const location: FakeLocation = {
    search: options.search ?? '',
    replace: jest.fn(),
  };
  const fetchMock = jest.fn();
  const storage = {
    setItem: (key: string, value: string): void => {
      options.onChange?.(`set ${key}`);
      if (options.setItemThrows === key) {
        throw new DOMException('quota', 'QuotaExceededError');
      }
      window.localStorage.setItem(key, value);
    },
    removeItem: (key: string): void => {
      options.onChange?.(`remove ${key}`);
      if (options.removeItemThrows && key.startsWith('ptah.remote.drafts')) {
        throw new DOMException('blocked', 'SecurityError');
      }
      window.localStorage.removeItem(key);
    },
    getItem: (key: string): string | null => window.localStorage.getItem(key),
    key: (index: number): string | null => window.localStorage.key(index),
    get length(): number {
      return window.localStorage.length;
    },
  };
  const fakeWindow = new Proxy(window, {
    get(target, prop) {
      if (prop === 'location') return location;
      if (prop === 'fetch') return fetchMock;
      if (prop === 'crypto') {
        return options.cryptoMissing ? undefined : webcrypto;
      }
      if (prop === 'localStorage') {
        if (options.storageBlocked) {
          throw new DOMException('blocked', 'SecurityError');
        }
        return storage;
      }
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  new Function('window', pairJs)(fakeWindow);
  return { location, fetch: fetchMock };
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};
const codeInput = (): HTMLInputElement => $<HTMLInputElement>('pair-code');
const labelInput = (): HTMLInputElement => $<HTMLInputElement>('pair-label');
const banner = (): HTMLElement | null => document.getElementById('pair-banner');

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function submit(code = DUMMY_CODE, label = ''): Event {
  codeInput().value = code;
  labelInput().value = label;
  const event = new Event('submit', { cancelable: true, bubbles: true });
  $('pair-form').dispatchEvent(event);
  return event;
}

beforeEach(() => {
  window.localStorage.clear();
});

describe('pair.html markup', () => {
  beforeEach(() => {
    load();
  });

  it('is inert without script: no action, POST, and no field names', () => {
    const form = $<HTMLFormElement>('pair-form');
    expect(form.hasAttribute('action')).toBe(false);
    expect(form.getAttribute('method')).toBe('post');
    expect(form.hasAttribute('novalidate')).toBe(true);
    expect(form.querySelectorAll('[name]')).toHaveLength(0);
    expect(pairHtml).toContain(
      'Pairing needs JavaScript. Turn it on for this address.',
    );
  });

  it('has no inline script, inline style or event attributes', () => {
    expect(pairHtml).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(pairHtml).not.toMatch(/\sstyle=/i);
    expect(pairHtml).not.toMatch(/<style/i);
    expect(pairHtml).not.toMatch(/\son[a-z]+=/i);
    expect(pairHtml).toContain('src="/pair/pair.js"');
    expect(pairHtml).toContain('href="/pair/pair.css"');
    expect(pairHtml).toContain("form-action 'none'");
  });

  it('labels each field and sets the code input attributes', () => {
    expect(document.querySelector('label[for="pair-code"]')?.textContent).toBe(
      'Pairing code',
    );
    expect(
      document.querySelector('label[for="pair-label"]')?.textContent?.trim(),
    ).toBe('Device name (optional)');
    const code = codeInput();
    expect(code.getAttribute('maxlength')).toBe('9');
    expect(code.getAttribute('autocomplete')).toBe('off');
    expect(code.getAttribute('autocapitalize')).toBe('characters');
    expect(code.getAttribute('spellcheck')).toBe('false');
    expect(code.getAttribute('aria-describedby')).toContain('pair-code-error');
    expect(document.querySelectorAll('h1')).toHaveLength(1);
  });

  it('focuses the code field when no banner shows', () => {
    expect(banner()).toBeNull();
    expect(document.activeElement).toBe(codeInput());
  });
});

describe('storage probe (F8)', () => {
  it('blocks the form and never submits when storage is blocked', async () => {
    const env = load({ storageBlocked: true });
    expect(banner()?.getAttribute('role')).toBe('alert');
    expect(banner()?.textContent).toBe(
      'This browser blocks site storage. Allow it for this address to pair.',
    );
    expect(codeInput().disabled).toBe(true);
    expect($<HTMLButtonElement>('pair-submit').disabled).toBe(true);
    const event = submit();
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(env.fetch).not.toHaveBeenCalled();
  });
});

describe('reason banners', () => {
  it.each([
    ['expired', 'Session expired. Pair this device again.'],
    ['revoked', 'Signed out from the desktop.'],
    ['invalid', 'This device is not paired.'],
    ['auth-required', 'This device is not paired.'],
    [
      'restarted',
      'Ptah on your computer was restarted. Pair this device again.',
    ],
  ])('reason=%s shows its banner', (reason, text) => {
    load({ search: `?reason=${reason}` });
    expect(banner()?.textContent).toBe(text);
    expect(banner()?.getAttribute('role')).toBe('status');
    expect($('pair-open').hidden).toBe(true);
  });

  it('explains a sign-out requested from this device', () => {
    load({ search: '?reason=signed-out-here' });
    expect(banner()?.textContent).toContain('You signed out this device');
    expect(banner()?.textContent).toContain(
      'All devices were signed out. Pair again from Ptah on your computer to keep using Ptah.',
    );
    expect(banner()?.getAttribute('role')).toBe('status');
    expect($('pair-open').hidden).toBe(true);
  });

  it('never echoes an unknown reason value', () => {
    load({ search: '?reason=%3Cimg%20src%3Dx%3Eevil' });
    expect(banner()?.textContent).toBe('This device is not paired.');
    expect(document.body.textContent).not.toContain('evil');
    expect(document.querySelector('img')).toBeNull();
  });

  it('auth-timeout shows the F16 copy and the Open Ptah link', () => {
    load({ search: '?reason=auth-timeout' });
    expect(banner()?.textContent).toBe(
      'Ptah took too long to sign in this device. Try opening Ptah again.',
    );
    const open = $<HTMLAnchorElement>('pair-open');
    expect(open.hidden).toBe(false);
    expect(open.getAttribute('href')).toBe('/');
    expect(open.textContent).toBe('Open Ptah');
  });
});

describe('submit', () => {
  it('prevents the native submit and posts JSON to /api/pair', async () => {
    const env = load();
    env.fetch.mockReturnValue(new Promise(() => undefined));
    const event = submit('abcd efgh', '  My phone ');
    expect(event.defaultPrevented).toBe(true);
    expect(env.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = env.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/pair');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect(JSON.parse(String(init.body))).toEqual({
      code: DUMMY_CODE,
      label: 'My phone',
    });
  });

  it('omits an empty label', () => {
    const env = load();
    env.fetch.mockReturnValue(new Promise(() => undefined));
    submit(DUMMY_CODE, '   ');
    const init = env.fetch.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ code: DUMMY_CODE });
  });

  it('clears the code at dispatch and shows the F2 state', () => {
    const env = load();
    env.fetch.mockReturnValue(new Promise(() => undefined));
    submit();
    expect(codeInput().value).toBe('');
    expect(codeInput().disabled).toBe(true);
    expect(labelInput().disabled).toBe(true);
    expect($('pair-submit-text').textContent).toBe('Checking...');
    expect($('pair-spinner').hidden).toBe(false);
    expect($('pair-status').textContent).toBe('Checking the code');
  });

  it('checks the length locally without a request', () => {
    const env = load();
    submit('ABC');
    expect(env.fetch).not.toHaveBeenCalled();
    expect($('pair-code-error').textContent).toBe(
      'Enter the 8 characters from the desktop.',
    );
    expect(codeInput().getAttribute('aria-invalid')).toBe('true');
  });

  it('formats the code while typing', () => {
    load();
    codeInput().value = 'abcd efgh';
    codeInput().dispatchEvent(new Event('input'));
    expect(codeInput().value).toBe(DUMMY_CODE);
  });
});

describe('response map', () => {
  const codeError = (): string => $('pair-code-error').textContent ?? '';

  async function respond(
    reply: Response | Error,
  ): Promise<Env & { text: () => string }> {
    const env = load();
    env.fetch.mockReturnValue(
      reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply),
    );
    submit();
    await flush();
    return { ...env, text: () => document.body.textContent ?? '' };
  }

  it.each([400, 401])(
    '%i shows the uniform F6 error on the code field',
    async (status) => {
      const env = await respond(makeResponse(status, { reason: 'rejected' }));
      expect(codeError()).toBe(
        'Code not accepted. Ask for a new code on the desktop.',
      );
      expect(codeInput().getAttribute('aria-invalid')).toBe('true');
      expect(document.activeElement).toBe(codeInput());
      expect(codeInput().value).toBe('');
      expect(env.location.replace).not.toHaveBeenCalled();
    },
  );

  // A correct code presented at the wrong address: the host answers 400 with
  // `{"reason":"wrong-address"}` and the page must not call the code wrong.
  it('400 wrong-address says the code is correct and the address is not', async () => {
    const env = await respond(makeResponse(400, { reason: 'wrong-address' }));
    expect(banner()?.textContent).toBe(
      'This code is correct. It is for a different address.' +
        'Open the address that Ptah shows with the code. Then enter the code again.',
    );
    expect(banner()?.getAttribute('role')).toBe('alert');
    expect(document.activeElement).toBe(banner());
    expect(codeError()).toBe('');
    expect(codeInput().getAttribute('aria-invalid')).toBeNull();
    expect(env.text()).not.toContain(
      'Code not accepted. Ask for a new code on the desktop.',
    );
    expect(codeInput().disabled).toBe(false);
    expect(codeInput().value).toBe('');
    expect(env.location.replace).not.toHaveBeenCalled();
  });

  it('the wrong-address copy names no address and no scope', async () => {
    const env = await respond(makeResponse(400, { reason: 'wrong-address' }));
    const text = banner()?.textContent ?? '';
    expect(text).not.toMatch(
      /https?:|:\d{2,5}\b|localhost|127\.0\.0\.1|loopback|tailnet|tailscale|\blan\b|\bwi-?fi\b/i,
    );
    expect(text).not.toContain('wrong-address');
    expect(env.text()).not.toContain(DUMMY_CODE);
  });

  it('400 rejected keeps the uniform field error and raises no banner', async () => {
    await respond(makeResponse(400, { reason: 'rejected' }));
    expect(codeError()).toBe(
      'Code not accepted. Ask for a new code on the desktop.',
    );
    expect(banner()).toBeNull();
  });

  it.each([
    ['no body at all', makeResponse(400)],
    ['a body that is not JSON', notJson(400)],
    ['a null body', makeResponse(400, null)],
    ['a bare string body', makeResponse(400, 'wrong-address')],
    ['an unknown reason', makeResponse(400, { reason: 'something-else' })],
    ['a non-string reason', makeResponse(400, { reason: 42 })],
  ])('400 with %s falls back to the uniform F6 error', async (_name, reply) => {
    await respond(reply);
    expect(codeError()).toBe(
      'Code not accepted. Ask for a new code on the desktop.',
    );
    expect(banner()).toBeNull();
    expect(document.activeElement).toBe(codeInput());
    expect(codeInput().disabled).toBe(false);
  });

  it('429 shows the paused banner, focused, without a field error', async () => {
    await respond(makeResponse(429, { reason: 'paused' }));
    expect(banner()?.textContent).toBe('Pairing is paused. Try again later.');
    expect(banner()?.getAttribute('role')).toBe('alert');
    expect(document.activeElement).toBe(banner());
    expect(codeError()).toBe('');
  });

  it('503 shows F9 and focuses the code field', async () => {
    await respond(makeResponse(503, { reason: 'store-failed' }));
    expect(banner()?.textContent).toBe('Pairing failed. Ask for a new code.');
    expect(document.activeElement).toBe(codeInput());
  });

  it('403 shows F13 with its hint, focused', async () => {
    await respond(makeResponse(403));
    expect(banner()?.textContent).toBe(
      'This address is not allowed by the desktop.' +
        'Open Ptah with the address shown in Settings on your computer.',
    );
    expect(document.activeElement).toBe(banner());
  });

  it.each([
    ['502', makeResponse(502)],
    ['504', makeResponse(504)],
    ['a network error', new TypeError('Failed to fetch')],
  ])('%s shows F10', async (_name, reply) => {
    await respond(reply);
    expect(banner()?.textContent).toBe(
      'Cannot reach Ptah on the desktop. Check your connection and try again.',
    );
    expect(document.activeElement).toBe(codeInput());
  });

  it.each([413, 415, 500])('%i shows F14', async (status) => {
    await respond(makeResponse(status));
    expect(banner()?.textContent).toBe(
      'Could not send pairing details. Reload and try again.',
    );
  });

  it('a stalled 200 body times out into F10 and releases the form', async () => {
    jest.useFakeTimers();
    try {
      const env = load();
      env.fetch.mockResolvedValue({
        status: 200,
        json: () => new Promise(() => undefined),
      } as unknown as Response);
      submit();
      await flush();
      expect(codeInput().disabled).toBe(true);
      jest.advanceTimersByTime(15_000);
      await flush();
      expect(banner()?.textContent).toContain(
        'Cannot reach Ptah on the desktop.',
      );
      expect(codeInput().disabled).toBe(false);
      expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
      expect(env.location.replace).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('re-enables the form after a failure and keeps the label', async () => {
    const env = load();
    env.fetch.mockResolvedValue(makeResponse(400));
    submit(DUMMY_CODE, 'Tablet');
    await flush();
    expect(codeInput().disabled).toBe(false);
    expect(labelInput().value).toBe('Tablet');
    expect($('pair-submit-text').textContent).toBe('Pair this device');
  });

  it('200 writes the token, then shows F12 and opens /', async () => {
    const env = await respond(
      makeResponse(200, { token: DUMMY_TOKEN, deviceId: 'd1', expiresAt: 1 }),
    );
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(DUMMY_TOKEN);
    expect($('pair-title').textContent).toBe('Paired');
    expect(banner()?.textContent).toBe(
      'This device is paired. Opening Ptah...',
    );
    expect(env.location.replace).toHaveBeenCalledWith('/');
    expect(env.text()).not.toContain(DUMMY_TOKEN);
    expect(env.text()).not.toContain(DUMMY_CODE);
  });

  it('200 removes the unsent text of the earlier pairing', async () => {
    seedStorage();
    const env = load();
    expect(draftCount()).toBe(4);
    env.fetch.mockResolvedValue(makeResponse(200, { token: DUMMY_TOKEN }));
    submit();
    await flush();
    expect(draftCount()).toBe(0);
    expectOtherKeysKept();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(DUMMY_TOKEN);
    expect(env.location.replace).toHaveBeenCalledWith('/');
  });

  it('200 clears old text, stores a new id, then the token, then clears again', async () => {
    seedStorage();
    window.localStorage.setItem(PAIRING_ID_KEY, 'old-id');
    const changes: string[] = [];
    const env = load({
      onChange: (change) => {
        changes.push(change);
        // A page of the earlier pairing writes once more.
        if (change === `set ${TOKEN_KEY}`)
          window.localStorage.setItem('ptah.remote.drafts.v1.old-id.a', 'late');
      },
    });
    changes.length = 0;
    env.fetch.mockResolvedValue(makeResponse(200, { token: DUMMY_TOKEN }));
    submit();
    await flush();
    expect(changes.slice(0, 4).every((c) => c.startsWith('remove '))).toBe(
      true,
    );
    expect(changes.slice(4)).toEqual([
      `set ${PAIRING_ID_KEY}`,
      `set ${TOKEN_KEY}`,
      'remove ptah.remote.drafts.v1.old-id.a',
    ]);
    expect(draftCount()).toBe(0);
    expect(window.localStorage.getItem(PAIRING_ID_KEY)).toMatch(
      /^[0-9a-f]{32}$/,
    );
    expectOtherKeysKept();
    expect(env.location.replace).toHaveBeenCalledWith('/');
  });

  it('200 stores another id for each pairing', async () => {
    const ids = new Set<string | null>();
    for (let i = 0; i < 2; i += 1) {
      await respond(makeResponse(200, { token: DUMMY_TOKEN }));
      ids.add(window.localStorage.getItem(PAIRING_ID_KEY));
    }
    expect(ids.size).toBe(2);
  });

  it.each<[string, LoadOptions]>([
    ['the first clean-up fails', { removeItemThrows: true }],
    ['the browser has no crypto', { cryptoMissing: true }],
    ['the id cannot be stored', { setItemThrows: PAIRING_ID_KEY }],
    ['the token cannot be stored', { setItemThrows: TOKEN_KEY }],
    [
      'the second clean-up fails',
      {
        onChange: (change) => {
          if (change === `set ${TOKEN_KEY}`)
            window.localStorage.setItem('ptah.remote.drafts.v1.old.late', '{}');
          if (change === 'remove ptah.remote.drafts.v1.old.late')
            throw new DOMException('blocked', 'SecurityError');
        },
      },
    ],
  ])(
    '200 does not pair and keeps no id or token when %s',
    async (_name, options) => {
      seedStorage();
      const env = load(options);
      env.fetch.mockResolvedValue(makeResponse(200, { token: DUMMY_TOKEN }));
      submit();
      await flush();
      expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
      expect(window.localStorage.getItem(PAIRING_ID_KEY)).toBeNull();
      expect(banner()?.textContent).toContain('did not save the sign-in');
      expect(env.location.replace).not.toHaveBeenCalled();
      expect(codeInput().disabled).toBe(false);
      expectOtherKeysKept();
    },
  );

  it('a failed token write shows F15 and does not navigate', async () => {
    const env = load({ setItemThrows: TOKEN_KEY });
    env.fetch.mockResolvedValue(makeResponse(200, { token: DUMMY_TOKEN }));
    submit();
    await flush();
    expect(banner()?.textContent).toBe(
      'This browser did not save the sign-in. Allow site storage for this address, then ask for a new code.',
    );
    expect(document.activeElement).toBe(banner());
    expect(env.location.replace).not.toHaveBeenCalled();
    expect(codeInput().disabled).toBe(false);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('never renders the code or the token in any outcome', async () => {
    for (const status of [400, 403, 429, 503, 502, 500]) {
      const env = await respond(makeResponse(status, { token: DUMMY_TOKEN }));
      expect(env.text()).not.toContain(DUMMY_CODE);
      expect(env.text()).not.toContain(DUMMY_TOKEN);
    }
  });
});

describe('token ownership and DOM safety', () => {
  it('pair.js is the only writer of the token', () => {
    expect(pairJs).toMatch(/localStorage\.setItem\(STORAGE_KEYS\.token/);
    expect(bridgeJs).not.toMatch(/setItem\(STORAGE_KEYS\.token/);
    expect(bridgeJs).not.toContain(`setItem('${TOKEN_KEY}'`);
  });

  it('never writes HTML strings or uses cookies', () => {
    for (const source of [pairJs, bridgeJs]) {
      expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
      expect(source).not.toMatch(/document\.write|document\.cookie|eval\(/);
    }
  });
});
