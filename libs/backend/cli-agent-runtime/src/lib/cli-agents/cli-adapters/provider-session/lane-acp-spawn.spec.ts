/**
 * The lane's ACP spawn policy: a Windows `.cmd` wrapper becomes
 * `node <script>` (`resolveDirectSpawn`), the resolved command line is checked
 * against the length limit, and the base environment is the de-leaked lane
 * base — the host environment with every provider name stripped and the
 * user's own values restored from the captured ambient seed (#1715, B9).
 *
 * Only the two spawn helpers are stubbed. The base builder is the real one:
 * mocking it would leave the thing under test out of the test.
 */
const mockResolveDirectSpawn = jest.fn();
const mockAssertCommandLine = jest.fn();

jest.mock('../cli-adapter.utils', () => {
  const actual = jest.requireActual<typeof import('../cli-adapter.utils')>(
    '../cli-adapter.utils',
  );
  return {
    ...actual,
    resolveDirectSpawn: (...args: unknown[]) => mockResolveDirectSpawn(...args),
    assertCommandLineWithinLimit: (...args: unknown[]) =>
      mockAssertCommandLine(...args),
  };
});

import { buildAcpSpawnEnv } from '@ptah-extension/acp-runtime';
import { laneAcpBaseEnv, laneAcpCommandPreparer } from './lane-acp-spawn';
import {
  LANE_ENV_BASELINE_HOST_ENV,
  LANE_ENV_BASELINE_INTENTIONAL_SUBTRACTIONS,
  LANE_ENV_BASELINE_PRESERVED_KEYS,
  withLaneEnv,
} from './lane-env-baseline.fixture';

describe('lane ACP spawn policy', () => {
  beforeEach(() => {
    mockResolveDirectSpawn.mockReset();
    mockAssertCommandLine.mockReset();
  });

  it('resolves a Windows .cmd wrapper and checks the resolved command line', async () => {
    mockResolveDirectSpawn.mockResolvedValue({
      command: 'C:\\node\\node.exe',
      prefixArgs: ['C:\\npm\\node_modules\\grok\\cli.js'],
    });

    await expect(
      laneAcpCommandPreparer('C:\\npm\\grok.cmd', ['agent', '--no-leader', 'stdio']),
    ).resolves.toEqual({
      command: 'C:\\node\\node.exe',
      prefixArgs: ['C:\\npm\\node_modules\\grok\\cli.js'],
    });
    expect(mockResolveDirectSpawn).toHaveBeenCalledWith('C:\\npm\\grok.cmd');
    expect(mockAssertCommandLine).toHaveBeenCalledWith('C:\\node\\node.exe', [
      'C:\\npm\\node_modules\\grok\\cli.js',
      'agent',
      '--no-leader',
      'stdio',
    ]);
  });

  it('rejects a command line over the limit, so the transport settles as a failed spawn', async () => {
    mockResolveDirectSpawn.mockResolvedValue({ command: 'grok', prefixArgs: [] });
    mockAssertCommandLine.mockImplementation(() => {
      throw new Error('command line too long');
    });
    await expect(laneAcpCommandPreparer('grok', [])).rejects.toThrow('command line too long');
  });

  describe('base environment', () => {
    /**
     * Narrowed from the test this replaces, which asserted only that the host
     * environment passed through. It still does — the strip model subtracts
     * provider names, not the user's environment — so the claim worth making
     * now is the one that distinguishes the two.
     */
    it('passes a non-provider host variable through but not a planted provider value', () => {
      const env = withLaneEnv(
        {
          ambient: {},
          host: { PTAH_LANE_ENV_SPEC: 'host', ANTHROPIC_AUTH_TOKEN: 'ptah-wrote-this' },
        },
        laneAcpBaseEnv,
      );

      expect(env).toMatchObject({ PTAH_LANE_ENV_SPEC: 'host', NO_COLOR: '1' });
      expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
    });

    it('keeps the user’s own exported provider values (O-5, O-7)', () => {
      const ambient = {
        ANTHROPIC_BASE_URL: 'https://gateway.corp.example',
        ANTHROPIC_AUTH_TOKEN: 'user-token',
        ANTHROPIC_API_KEY: 'sk-ant-user',
        OPENROUTER_API_KEY: 'sk-or-user',
        GEMINI_API_KEY: 'AIza-user',
      };

      const env = withLaneEnv({ ambient, host: { ...ambient } }, laneAcpBaseEnv);

      expect(env).toMatchObject(ambient);
    });

    it('lets the vendor profile’s resolved value override the user’s', () => {
      // An ACP lane's resolved values arrive as the profile's `set`, applied
      // over this base by `buildAcpSpawnEnv` — step 3 of the composition.
      const ambient = { ANTHROPIC_AUTH_TOKEN: 'user-token' };

      const child = withLaneEnv({ ambient, host: { ...ambient } }, () =>
        buildAcpSpawnEnv(laneAcpBaseEnv(), {
          mode: 'merge',
          set: { ANTHROPIC_AUTH_TOKEN: 'resolved-for-this-lane' },
        }),
      );

      expect(child['ANTHROPIC_AUTH_TOKEN']).toBe('resolved-for-this-lane');
    });

    it('subtracts exactly the recorded provider names and nothing else', () => {
      const env = withLaneEnv(
        { ambient: {}, host: LANE_ENV_BASELINE_HOST_ENV },
        laneAcpBaseEnv,
      );

      for (const key of LANE_ENV_BASELINE_PRESERVED_KEYS) {
        expect(Object.keys(env)).toContain(key);
      }
      for (const key of LANE_ENV_BASELINE_INTENTIONAL_SUBTRACTIONS) {
        expect(env).not.toHaveProperty(key);
      }
    });

    it.each([
      ['CLAUDE_CONFIG_DIR', 'C:\\Users\\dev\\.claude-work'],
      ['CODEX_HOME', 'C:\\Users\\dev\\.codex-work'],
      ['GROK_HOME', 'C:\\Users\\dev\\.grok-work'],
      ['KIMI_CODE_HOME', 'C:\\Users\\dev\\.kimi-work'],
    ])('leaves %s pointing where the user pointed it', (key, value) => {
      // A config home is a location, not a credential. Stripping one would
      // silently relocate an ambient-OAuth user's config directory and the
      // lane would report itself signed out (SR-2). It is also why Ptah
      // threads none of these itself: the lane and Ptah's own quota readers
      // (`provider-owner.resolver.ts:646-653`) read the same user value.
      const env = withLaneEnv(
        { ambient: {}, host: LANE_ENV_BASELINE_HOST_ENV },
        laneAcpBaseEnv,
      );

      expect(env[key]).toBe(value);
    });
  });
});
