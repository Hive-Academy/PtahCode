/**
 * What a CLI lane child's environment actually contains (#1715, B9).
 *
 * `spawnCli` used to hand each child `{ ...process.env, ...CLI_CLEAN_ENV,
 * ...options.env }`, so a lane inherited whatever provider variables the host
 * process was carrying — including ones Ptah had written while configuring a
 * *different* provider, and stale ones from a configuration the user had
 * since changed. These tests pin the three properties that replace it, and
 * they go through the real `spawnCli`: the composition is the thing under
 * test, so the only stub is the spawner that would otherwise start a process.
 */
import type {
  IProcessSpawner,
  ProcessSpawnRequest,
  SpawnedProcessHandle,
} from '@ptah-extension/platform-core';
import { laneEnvHasAnyOf, spawnCli } from './cli-adapter.utils';
import { OPENCODE_PROVIDER_ENV_KEYS } from './opencode-cli.adapter';
import { PI_PROVIDER_ENV_KEYS } from './pi-cli.adapter';
import {
  LANE_ENV_BASELINE_HOST_ENV,
  LANE_ENV_BASELINE_INTENTIONAL_SUBTRACTIONS,
  LANE_ENV_BASELINE_PRESERVED_KEYS,
  withLaneEnv,
} from './provider-session/lane-env-baseline.fixture';

/** Captures the env `spawnCli` composed, without starting anything. */
function captureChildEnv(input: {
  readonly ambient: Readonly<Record<string, string>>;
  readonly host: Readonly<Record<string, string>>;
  readonly laneEnv?: NodeJS.ProcessEnv;
}): Record<string, string | undefined> {
  const requests: ProcessSpawnRequest[] = [];
  const spawner: IProcessSpawner = {
    spawnProcess: (request) => {
      requests.push(request);
      return { pid: 1 } as unknown as SpawnedProcessHandle;
    },
  };
  withLaneEnv(input, () =>
    spawnCli('opencode', ['run'], { spawner, env: input.laneEnv }),
  );
  return (requests[0]?.env ?? {}) as Record<string, string | undefined>;
}

describe('the environment a CLI lane child receives', () => {
  describe('provenance', () => {
    it('drops a provider value that was not in the user’s shell', () => {
      // The core fix. `ANTHROPIC_BASE_URL` is in the live host env but was
      // not there when the ambient seed captured, so Ptah put it there — and
      // a lane for another provider must not be routed by it.
      const env = captureChildEnv({
        ambient: { PATH: '/usr/bin' },
        host: {
          PATH: '/usr/bin',
          ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
          ANTHROPIC_AUTH_TOKEN: 'ptah-wrote-this',
        },
      });

      expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL');
      expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
      expect(env['PATH']).toBe('/usr/bin');
    });

    it('keeps the user’s own exports, which Gate 2 declined to remove', () => {
      // O-7 for the gateway, O-5 for the keys. Both reach the child because
      // the seed holds them, which is the only evidence that the user, not
      // Ptah, set them.
      const ambient = {
        ANTHROPIC_BASE_URL: 'https://gateway.corp.example',
        ANTHROPIC_API_KEY: 'sk-ant-user',
        OPENROUTER_API_KEY: 'sk-or-user',
      };

      const env = captureChildEnv({ ambient, host: { ...ambient } });

      expect(env).toMatchObject(ambient);
    });

    it('lets the lane’s resolved value win over a differently-cased ambient one', () => {
      // Windows treats `openrouter_api_key` and `OPENROUTER_API_KEY` as one
      // variable; a plain object keeps both, and then the CLI's own
      // resolution order decides which credential it authenticates with. The
      // applied name must remove every variant first.
      const platform = process.platform;
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        configurable: true,
      });
      try {
        const env = captureChildEnv({
          ambient: { openrouter_api_key: 'sk-or-user-lowercase' },
          host: { openrouter_api_key: 'sk-or-user-lowercase' },
          laneEnv: { OPENROUTER_API_KEY: 'sk-or-stored-by-ptah' },
        });

        expect(env).not.toHaveProperty('openrouter_api_key');
        expect(env['OPENROUTER_API_KEY']).toBe('sk-or-stored-by-ptah');
      } finally {
        Object.defineProperty(process, 'platform', {
          value: platform,
          configurable: true,
        });
      }
    });

    it('treats an undefined lane value as unset, not as a present empty key', () => {
      // A present-but-undefined key survives structured clone as a present
      // key, which is the contract that broke across the off-thread spawner
      // boundary and the reason `ResolvedProviderEnv` is positive-only.
      const env = captureChildEnv({
        ambient: { OPENROUTER_API_KEY: 'sk-or-user' },
        host: { OPENROUTER_API_KEY: 'sk-or-user' },
        laneEnv: { OPENROUTER_API_KEY: undefined },
      });

      expect(env).not.toHaveProperty('OPENROUTER_API_KEY');
    });

    it('lets the lane’s own resolved value win over the user’s', () => {
      // `options.env` is how a lane passes what Ptah resolved for it (the
      // stored OpenRouter key, B7). Step 3 of the composition: the user keeps
      // their export everywhere else, but selecting a provider in Ptah has to
      // take effect in that provider's lane.
      const ambient = { OPENROUTER_API_KEY: 'sk-or-user' };

      const env = captureChildEnv({
        ambient,
        host: { ...ambient },
        laneEnv: { OPENROUTER_API_KEY: 'sk-or-stored-by-ptah' },
      });

      expect(env['OPENROUTER_API_KEY']).toBe('sk-or-stored-by-ptah');
    });
  });

  describe('nothing else is lost', () => {
    it('subtracts exactly the recorded provider names', () => {
      const env = captureChildEnv({
        ambient: {},
        host: LANE_ENV_BASELINE_HOST_ENV,
      });

      for (const key of LANE_ENV_BASELINE_PRESERVED_KEYS) {
        expect(Object.keys(env)).toContain(key);
      }
      for (const key of LANE_ENV_BASELINE_INTENTIONAL_SUBTRACTIONS) {
        expect(env).not.toHaveProperty(key);
      }
    });

    it('still suppresses colour output', () => {
      const env = captureChildEnv({ ambient: {}, host: {} });

      expect(env).toMatchObject({
        FORCE_COLOR: '0',
        NO_COLOR: '1',
        NODE_NO_READLINE: '1',
      });
    });

    it('keeps Pi offline, even over a user export', () => {
      const user = { PI_OFFLINE: '0' };
      const env = captureChildEnv({ ambient: user, host: user });

      expect(env).toMatchObject({
        PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1',
      });
    });
  });

  describe('detection and the child agree (the BD-2 regression)', () => {
    // Both adapters report "credentials present" by reading these names —
    // opencode from the composed lane base (`laneEnvHasAnyOf`), pi still from
    // live `process.env`. If the child did not receive what detection read,
    // the lane would show as signed in and then fail to authenticate. The
    // agreement holds in both directions only because B6/B7/B8 removed every
    // Ptah write to a provider global first: live `process.env` and the
    // ambient seed now agree by construction for these names.
    const detectionKeys = [
      ...new Set([...OPENCODE_PROVIDER_ENV_KEYS, ...PI_PROVIDER_ENV_KEYS]),
    ];

    it.each(detectionKeys)('delivers %s when the user exported it', (key) => {
      const ambient = { [key]: `value-of-${key}` };

      const env = captureChildEnv({ ambient, host: { ...ambient } });

      expect(env[key]).toBe(`value-of-${key}`);
    });

    it.each(detectionKeys)(
      'does not deliver %s when Ptah put it there',
      (key) => {
        const env = captureChildEnv({
          ambient: {},
          host: { [key]: `value-of-${key}` },
        });

        expect(env).not.toHaveProperty(key);
      },
    );
  });

  describe('laneEnvHasAnyOf: the probe reads what the child receives', () => {
    // `OpencodeCliAdapter.ensureTokensFresh` asks this instead of
    // `process.env`, because after B9 the two disagree in both directions.
    it('sees a user export that the live host env no longer has', () => {
      // `AuthManager.clearAllAuthEnvVars` deletes the user's own key from
      // `process.env` on every configuration; the seed restores it for the
      // child. Reading the live env here reported "no credential" for a lane
      // that was about to receive a working one.
      const answer = withLaneEnv(
        {
          ambient: { OPENROUTER_API_KEY: 'user-key' },
          host: { PATH: '/usr/bin' },
        },
        () => laneEnvHasAnyOf(['OPENROUTER_API_KEY']),
      );

      expect(answer).toBe(true);
    });

    it('does not see a value Ptah wrote, which the child never receives', () => {
      const answer = withLaneEnv(
        { ambient: {}, host: { OPENROUTER_API_KEY: 'ptah-wrote-this' } },
        () => laneEnvHasAnyOf(['OPENROUTER_API_KEY']),
      );

      expect(answer).toBe(false);
    });

    it('answers false when no name is present', () => {
      const answer = withLaneEnv(
        { ambient: { PATH: '/usr/bin' }, host: { PATH: '/usr/bin' } },
        () => laneEnvHasAnyOf([...OPENCODE_PROVIDER_ENV_KEYS]),
      );

      expect(answer).toBe(false);
    });

    it('ignores a name present but empty', () => {
      // An empty export is not a credential, and the previous `!!` check
      // treated it as absent too.
      const answer = withLaneEnv(
        { ambient: { OPENROUTER_API_KEY: '' }, host: {} },
        () => laneEnvHasAnyOf(['OPENROUTER_API_KEY']),
      );

      expect(answer).toBe(false);
    });

    it('matches a case variant on Windows and not elsewhere', () => {
      // `process.env` is case-insensitive on Windows but a composed record is
      // not, so a user exporting `openrouter_api_key` is restored under that
      // spelling. The platform decides, so this asserts the live one.
      const answer = withLaneEnv(
        { ambient: { openrouter_api_key: 'user-key' }, host: {} },
        () => laneEnvHasAnyOf(['OPENROUTER_API_KEY']),
      );

      expect(answer).toBe(process.platform === 'win32');
    });

    it('reuses a base it is handed rather than recomposing one', () => {
      expect(laneEnvHasAnyOf(['OPENROUTER_API_KEY'], {})).toBe(false);
      expect(
        laneEnvHasAnyOf(['OPENROUTER_API_KEY'], {
          OPENROUTER_API_KEY: 'from-the-base',
        }),
      ).toBe(true);
    });
  });
});
