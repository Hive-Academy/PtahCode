import { test, expect, type ElectronApplication } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  LINK_LOGIN_HOMES_KEY,
  launchPtah,
  realLoginEnv,
  resolveLaunchEnv,
} from '../../support/electron-launcher';

/**
 * Guard: a launch never reaches the developer's real home.
 *
 * `--user-data-dir` moves Electron's userData, not `os.homedir()`. The app
 * keeps its settings and its sessions database under `<home>/.ptah`, so a
 * scenario that inherited the real home rewrote the user's own
 * `~/.ptah/settings.json` and `~/.ptah/state/*.sqlite`. These specs use a FAKE
 * "real" home that the test creates; they never read the user's folder.
 */

function fakeRealHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-fake-real-home-'));
  fs.mkdirSync(path.join(home, '.ptah', 'state'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.ptah', 'settings.json'),
    '{"fixture":"unchanged"}\n',
  );
  fs.writeFileSync(
    path.join(home, '.ptah', 'state', 'sessions-test.sqlite'),
    'x',
  );
  return home;
}

/** Every file under `dir` with its size and mtime, sorted. */
function snapshot(dir: string): string[] {
  const rows: string[] = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        rows.push(`d ${path.relative(dir, full)}`);
        walk(full);
      } else {
        const stat = fs.statSync(full);
        rows.push(`f ${path.relative(dir, full)} ${stat.size} ${stat.mtimeMs}`);
      }
    }
  };
  walk(dir);
  return rows.sort();
}

test.describe('launch home isolation', () => {
  test('resolveLaunchEnv gives each launch its own home and XDG roots', () => {
    const real = fakeRealHome();
    const created: string[] = [];
    try {
      const base = {
        HOME: real,
        USERPROFILE: real,
        XDG_CONFIG_HOME: path.join(real, '.config'),
        PTAH_SETTINGS_DIR: path.join(real, '.ptah'),
        PTAH_SESSIONS_DB_PATH: path.join(real, '.ptah', 'state', 's.sqlite'),
        GIT_AUTHOR_NAME: 'Fixture Name',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      };
      const a = resolveLaunchEnv({}, base);
      const b = resolveLaunchEnv({}, base);
      for (const run of [a, b]) {
        if (run.ownedHome) created.push(run.ownedHome);
        expect(run.ownedHome).toBeDefined();
        const home = run.ownedHome as string;
        expect(home.startsWith(real)).toBe(false);
        expect(run.env['HOME']).toBe(home);
        expect(run.env['USERPROFILE']).toBe(home);
        for (const key of [
          'XDG_CONFIG_HOME',
          'XDG_DATA_HOME',
          'XDG_CACHE_HOME',
          'XDG_STATE_HOME',
          'APPDATA',
          'LOCALAPPDATA',
        ])
          expect(run.env[key]?.startsWith(home)).toBe(true);
        // A shell value that points at a real profile is not inherited.
        expect(run.env['PTAH_SETTINGS_DIR']).toBeUndefined();
        expect(run.env['PTAH_SESSIONS_DB_PATH']).toBeUndefined();
        expect(run.env['PTAH_DB_PATH']?.startsWith(real)).toBe(false);
        // An identity that the shell already has stays.
        expect(run.env['GIT_AUTHOR_NAME']).toBe('Fixture Name');
      }
      expect(a.ownedHome).not.toBe(b.ownedHome);
    } finally {
      for (const home of created)
        fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(real, { recursive: true, force: true });
    }
  });

  test('resolveLaunchEnv keeps a home that the caller passes', () => {
    const real = fakeRealHome();
    const chosen = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-chosen-home-'));
    try {
      const run = resolveLaunchEnv(
        { env: { HOME: chosen, USERPROFILE: chosen, CODEX_HOME: '/x/codex' } },
        { HOME: real, USERPROFILE: real },
      );
      expect(run.ownedHome).toBeUndefined();
      expect(run.env['HOME']).toBe(chosen);
      expect(run.env['USERPROFILE']).toBe(chosen);
      expect(run.env['CODEX_HOME']).toBe('/x/codex');
    } finally {
      fs.rmSync(chosen, { recursive: true, force: true });
      fs.rmSync(real, { recursive: true, force: true });
    }
  });

  test('resolveLaunchEnv mirrors a single home variable and names logins explicitly', () => {
    const real = fakeRealHome();
    const chosen = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-chosen-home-'));
    try {
      const run = resolveLaunchEnv(
        { env: { HOME: chosen } },
        { HOME: real, USERPROFILE: real },
      );
      expect(run.env['USERPROFILE']).toBe(chosen);
      const logins = realLoginEnv({});
      for (const key of [
        'CLAUDE_CONFIG_DIR',
        'CODEX_HOME',
        'GROK_HOME',
        'KIMI_CODE_HOME',
      ])
        expect(path.isAbsolute(logins[key])).toBe(true);
      expect(realLoginEnv({ CODEX_HOME: '/x/codex' })['CODEX_HOME']).toBe(
        '/x/codex',
      );
      // The real data root is never handed to a launch.
      expect('XDG_DATA_HOME' in realLoginEnv({ XDG_DATA_HOME: '/x/d' })).toBe(
        false,
      );
    } finally {
      fs.rmSync(chosen, { recursive: true, force: true });
      fs.rmSync(real, { recursive: true, force: true });
    }
  });

  test('login folders found through the home are linked only when asked for', () => {
    const real = fakeRealHome();
    fs.mkdirSync(path.join(real, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(path.join(real, '.gemini', 'login.json'), '{"fixture":1}');
    fs.writeFileSync(
      path.join(real, '.gemini', 'config', 'settings.json'),
      '{"fixture":2}',
    );
    // A file that Ptah's own MCP install writes must stay out of the link.
    fs.writeFileSync(
      path.join(real, '.gemini', 'config', 'mcp_config.json'),
      '{"fixture":3}',
    );
    // A dangling link must not stop the entries after it from being linked.
    fs.symlinkSync(
      path.join(real, 'does-not-exist'),
      path.join(real, '.gemini', '0-dangling'),
    );
    fs.mkdirSync(path.join(real, '.copilot'));
    fs.writeFileSync(path.join(real, '.copilot', 'token.json'), '{"f":4}');
    fs.writeFileSync(path.join(real, '.copilot', 'mcp-config.json'), '{"f":5}');
    // OpenCode's login lives under the data root; the rest of it stays out.
    fs.mkdirSync(path.join(real, '.local', 'share', 'opencode'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(real, '.local', 'share', 'opencode', 'auth.json'),
      '{"f":6}',
    );
    fs.mkdirSync(path.join(real, '.local', 'share', 'other'));
    fs.writeFileSync(path.join(real, '.local', 'share', 'other', 'x'), 'x');
    const owned: string[] = [];
    try {
      const plain = resolveLaunchEnv({}, { HOME: real, USERPROFILE: real });
      owned.push(plain.ownedHome as string);
      expect(
        fs.existsSync(path.join(plain.ownedHome as string, '.gemini')),
      ).toBe(false);

      const asked = resolveLaunchEnv(
        { env: { [LINK_LOGIN_HOMES_KEY]: '1' } },
        { HOME: real, USERPROFILE: real },
      );
      owned.push(asked.ownedHome as string);
      const home = asked.ownedHome as string;
      // The folder is a real one; its login entries are links to the real ones.
      const gemini = path.join(home, '.gemini');
      expect(fs.lstatSync(gemini).isSymbolicLink()).toBe(false);
      expect(
        fs.lstatSync(path.join(gemini, 'login.json')).isSymbolicLink(),
      ).toBe(true);
      expect(fs.readFileSync(path.join(gemini, 'login.json'), 'utf8')).toBe(
        '{"fixture":1}',
      );
      expect(
        fs.readFileSync(path.join(gemini, 'config', 'settings.json'), 'utf8'),
      ).toBe('{"fixture":2}');
      expect(
        fs.lstatSync(path.join(gemini, '0-dangling')).isSymbolicLink(),
      ).toBe(true);
      // The MCP configuration files are not reachable from the launch.
      expect(
        fs.existsSync(path.join(gemini, 'config', 'mcp_config.json')),
      ).toBe(false);
      expect(
        fs.existsSync(path.join(home, '.copilot', 'mcp-config.json')),
      ).toBe(false);
      expect(fs.existsSync(path.join(home, '.copilot', 'token.json'))).toBe(
        true,
      );
      const data = path.join(home, '.local', 'share');
      expect(asked.env['XDG_DATA_HOME']).toBe(data);
      expect(
        fs.readFileSync(path.join(data, 'opencode', 'auth.json'), 'utf8'),
      ).toBe('{"f":6}');
      expect(fs.existsSync(path.join(data, 'other'))).toBe(false);
      // A folder that does not exist is not linked, and the home itself never is.
      expect(fs.existsSync(path.join(home, '.cursor'))).toBe(false);
      expect(fs.lstatSync(home).isSymbolicLink()).toBe(false);
      expect(LINK_LOGIN_HOMES_KEY in asked.env).toBe(false);
      expect(realLoginEnv({})[LINK_LOGIN_HOMES_KEY]).toBe('1');
      expect(asked.env['HOME']).toBe(home);
    } finally {
      for (const dir of owned) {
        // Remove every link first so nothing is removed through one.
        for (const rel of [
          ['.gemini', 'login.json'],
          ['.gemini', '0-dangling'],
          ['.gemini', 'config', 'settings.json'],
          ['.copilot', 'token.json'],
          ['.local', 'share', 'opencode', 'auth.json'],
          ['.cursor'],
          ['.config', 'cursor'],
        ])
          fs.rmSync(path.join(dir, ...rel), { force: true });
        fs.rmSync(dir, { recursive: true, force: true });
      }
      // Removing the temporary homes left the real login folders alone.
      const survived = [
        ['.gemini', 'login.json'],
        ['.gemini', 'config', 'settings.json'],
        ['.gemini', 'config', 'mcp_config.json'],
        ['.copilot', 'token.json'],
        ['.local', 'share', 'opencode', 'auth.json'],
        ['.local', 'share', 'other', 'x'],
      ].every((rel) => fs.existsSync(path.join(real, ...rel)));
      fs.rmSync(real, { recursive: true, force: true });
      expect(survived).toBe(true);
    }
  });

  test('an app started by launchPtah leaves the "real" home untouched and removes its own home', async () => {
    test.setTimeout(120_000);
    const real = fakeRealHome();
    const before = snapshot(real);
    const saved = {
      HOME: process.env['HOME'],
      USERPROFILE: process.env['USERPROFILE'],
    };
    // The Playwright process itself now looks like a user with the fake home.
    process.env['HOME'] = real;
    process.env['USERPROFILE'] = real;
    let ownedHome: string | undefined;
    let app: ElectronApplication | undefined;
    try {
      app = await launchPtah({ timeout: 120_000 });
      // What the app process itself sees; getPath('home') can differ on Windows.
      const childHome = await app.evaluate(
        () => process.env['HOME'] ?? process.env['USERPROFILE'] ?? '',
      );
      ownedHome = childHome;
      expect(childHome).not.toBe('');
      expect(childHome.startsWith(real)).toBe(false);
      expect(childHome).not.toBe(real);
      await app.close();
      app = undefined;
      // The temporary home goes away with the process.
      await expect
        .poll(() => fs.existsSync(childHome), { timeout: 15_000 })
        .toBe(false);
      expect(snapshot(real)).toEqual(before);
    } finally {
      await app?.close().catch(() => undefined);
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (ownedHome) fs.rmSync(ownedHome, { recursive: true, force: true });
      fs.rmSync(real, { recursive: true, force: true });
    }
  });
});
