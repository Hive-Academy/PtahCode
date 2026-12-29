import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS,
  browserProfileKey,
  isBrowserPolicySettingKey,
} from './browser-policy-settings-keys';
import {
  FILE_BASED_SETTINGS_DEFAULTS,
  FILE_BASED_SETTINGS_KEYS,
  isFileBasedSettingKey,
} from './file-settings-keys';
import { PtahFileSettingsManager } from './file-settings-manager';

describe('browser policy setting keys', () => {
  it('are file based, with a default that gives no right', () => {
    const keys = Object.keys(BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS);
    expect(keys).toHaveLength(4 + 3 * 4);
    for (const key of keys) {
      expect(FILE_BASED_SETTINGS_KEYS.has(key)).toBe(true);
      expect(isBrowserPolicySettingKey(key)).toBe(true);
      expect(FILE_BASED_SETTINGS_DEFAULTS[key]).toEqual(
        BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS[key],
      );
    }
    expect(FILE_BASED_SETTINGS_DEFAULTS['browser.realProfile.enabled']).toBe(
      false,
    );
  });

  it.each([
    [browserProfileKey('work', 'readOrigins'), true],
    [browserProfileKey('a-1', 'allowDownloads'), true],
    ['browser.profile.Work.readOrigins', false],
    ['browser.profile.a.b.readOrigins', false],
    ['browser.profile.work.other', false],
    ['browser.profile.__proto__.readOrigins', false],
    ['browser.recordingDir', false],
    ['browser.allowLocalhost', false],
  ])('%s is a policy key: %s', (key, expected) => {
    expect(isBrowserPolicySettingKey(key)).toBe(expected);
    if (expected) expect(isFileBasedSettingKey(key)).toBe(true);
  });
});

describe('PtahFileSettingsManager for the browser policy', () => {
  let dir: string;
  let file: string;
  let manager: PtahFileSettingsManager;
  const KEY = browserProfileKey('work', 'readOrigins');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-policy-'));
    file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, '{"other":1}');
    manager = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS, dir);
  });
  afterEach(() => {
    manager.disposeCrossProcessWatch();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps lists as lists, also an empty one, and removes an undefined key', async () => {
    await manager.setMany({ [KEY]: ['https://a.com'], 'browser.profiles': [] });
    expect(manager.readFileImage()).toMatchObject({
      [KEY]: ['https://a.com'],
      'browser.profiles': [],
      other: 1,
    });
    await manager.setMany({ [KEY]: undefined });
    expect(manager.readFileImage()).not.toHaveProperty([KEY]);
  });

  it('does not put a default in the place of a key that is not set', () => {
    expect(manager.readFileImage()).toEqual({ other: 1 });
  });

  it('reads the disk, not the cache, and throws for invalid content', () => {
    fs.writeFileSync(file, '{"other":2}');
    expect(manager.readFileImage()).toEqual({ other: 2 });
    for (const text of ['{', '[]', 'null', '']) {
      fs.writeFileSync(file, text);
      expect(() => manager.readFileImage()).toThrow();
    }
    fs.rmSync(file);
    expect(manager.readFileImage()).toEqual({});
  });

  it('tells each change of any key until the subscription ends', async () => {
    const listener = jest.fn();
    const handle = manager.watchAll(listener);
    await manager.set(KEY, ['https://a.com']);
    expect(listener).toHaveBeenLastCalledWith([KEY]);
    await manager.setMany({ [KEY]: [], 'browser.chromePath': '/x' });
    expect([...listener.mock.lastCall[0]].sort()).toEqual([
      'browser.chromePath',
      KEY,
    ]);
    const calls = listener.mock.calls.length;
    handle.dispose();
    await manager.set(KEY, ['https://b.com']);
    expect(listener).toHaveBeenCalledTimes(calls);
  });

  it.each([
    ['an edit', '{"browser":{"chromePath":"/x"}}', ['browser.chromePath']],
    ['invalid JSON', '{', []],
    ['a deleted file', undefined, []],
  ])('tells %s by another process', async (_name, text, expected) => {
    manager.enableCrossProcessWatch();
    const seen: (readonly string[])[] = [];
    manager.watchAll((keys) => seen.push(keys));
    if (text === undefined) fs.rmSync(file);
    else fs.writeFileSync(file, text);
    for (let i = 0; i < 100 && seen.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toEqual(expect.arrayContaining(expected));
    if (expected.length === 0) expect(seen[0]).toEqual([]);
  });
});
