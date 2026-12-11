/**
 * What the two lane base builders produced **before** the #1715 B9 edit, and
 * the only subtractions that edit is allowed to make.
 *
 * ## Why a recorded fixture instead of a computed expectation
 *
 * The obvious test for "B9 removed only provider variables" is
 *
 * ```ts
 * expect(keysAfter).toEqual(keysBefore.filter((k) => !providerEnvStripSet().has(k)));
 * ```
 *
 * which asserts nothing: it computes the expectation from the same policy
 * function the code under test uses, so a mistake in the policy passes. The
 * research report names this failure mode directly — "silent in a unit test
 * and fatal in Electron", because what actually breaks is a lane child losing
 * `PATH`, `SYSTEMROOT` or `APPDATA`, and nothing in a policy-equals-itself
 * test can see that.
 *
 * So {@link LANE_ENV_BASELINE_KEYS} was **recorded by running the pre-edit
 * code**: a throwaway spec set `process.env` to {@link LANE_ENV_BASELINE_HOST_ENV}
 * on the tree as it stood at commit `846e51b785`, called `laneAcpBaseEnv()`
 * and captured `spawnCli`'s computed env through a fake spawner, and printed
 * the sorted key sets. **Both builders produced exactly this same 41-name
 * set**, which is itself worth recording: they are supposed to agree, and
 * after B9 they share one implementation.
 *
 * {@link LANE_ENV_BASELINE_INTENTIONAL_SUBTRACTIONS} is written out by hand
 * for the same reason. Deriving it from `providerEnvStripSet()` would restore
 * the circularity this file exists to break. Spelled out, the test becomes a
 * stronger statement than "nothing non-provider was lost": it proves the
 * subtraction is **exactly** these nine names and nothing else — which is the
 * whole correctness claim of the strip model.
 *
 * Update this file only by re-recording against a known-good tree, never by
 * pasting in what the current code happens to produce.
 */

import {
  resetSharedAmbientEnvSeedForTests,
  sharedAmbientEnvSeed,
} from '@ptah-extension/agent-sdk';

/**
 * A realistic Windows host environment: the platform surface a child cannot
 * run without, the four provider config homes, every provider auth/routing
 * name at issue in #1715, and unrelated user exports.
 */
export const LANE_ENV_BASELINE_HOST_ENV: Readonly<Record<string, string>> =
  Object.freeze({
    // --- Windows platform surface ---
    ALLUSERSPROFILE: 'C:\\ProgramData',
    APPDATA: 'C:\\Users\\dev\\AppData\\Roaming',
    COMSPEC: 'C:\\WINDOWS\\system32\\cmd.exe',
    HOMEDRIVE: 'C:',
    HOMEPATH: '\\Users\\dev',
    LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    NUMBER_OF_PROCESSORS: '16',
    OS: 'Windows_NT',
    PATH: 'C:\\WINDOWS\\system32;C:\\Program Files\\nodejs',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PROCESSOR_ARCHITECTURE: 'AMD64',
    PROGRAMDATA: 'C:\\ProgramData',
    PROGRAMFILES: 'C:\\Program Files',
    SYSTEMDRIVE: 'C:',
    SYSTEMROOT: 'C:\\WINDOWS',
    TEMP: 'C:\\Users\\dev\\AppData\\Local\\Temp',
    TMP: 'C:\\Users\\dev\\AppData\\Local\\Temp',
    USERNAME: 'dev',
    USERPROFILE: 'C:\\Users\\dev',
    WINDIR: 'C:\\WINDOWS',
    // --- provider config homes: config locations, never credentials, and so
    //     never members of the strip set (`provider-env-vars.ts:140-145`) ---
    CLAUDE_CONFIG_DIR: 'C:\\Users\\dev\\.claude-work',
    CODEX_HOME: 'C:\\Users\\dev\\.codex-work',
    GROK_HOME: 'C:\\Users\\dev\\.grok-work',
    KIMI_CODE_HOME: 'C:\\Users\\dev\\.kimi-work',
    // --- provider auth, routing and tier names: the nine subtractions ---
    ANTHROPIC_API_KEY: 'sk-ant-host',
    ANTHROPIC_AUTH_TOKEN: 'token-host',
    ANTHROPIC_BASE_URL: 'https://gateway.corp.example',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'haiku-host',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'opus-host',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'sonnet-host',
    GEMINI_API_KEY: 'AIza-host',
    OPENROUTER_API_KEY: 'sk-or-host',
    Z_AI_API_KEY: 'z-host',
    // --- unrelated user environment: must survive untouched ---
    EDITOR: 'code --wait',
    GIT_PAGER: 'cat',
    LANG: 'en_US.UTF-8',
    NODE_OPTIONS: '--max-old-space-size=4096',
    SSH_AUTH_SOCK: '\\\\.\\pipe\\openssh-ssh-agent',
  });

/**
 * The recorded pre-edit key set of **both** lane base builders, given
 * {@link LANE_ENV_BASELINE_HOST_ENV}. Sorted, as printed.
 *
 * The three names that are not host keys are the clean-output variables the
 * base has always added (`FORCE_COLOR`, `NO_COLOR`, `NODE_NO_READLINE`).
 */
export const LANE_ENV_BASELINE_KEYS: readonly string[] = Object.freeze([
  'ALLUSERSPROFILE',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'APPDATA',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'COMSPEC',
  'EDITOR',
  'FORCE_COLOR',
  'GEMINI_API_KEY',
  'GIT_PAGER',
  'GROK_HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'KIMI_CODE_HOME',
  'LANG',
  'LOCALAPPDATA',
  'NODE_NO_READLINE',
  'NODE_OPTIONS',
  'NO_COLOR',
  'NUMBER_OF_PROCESSORS',
  'OPENROUTER_API_KEY',
  'OS',
  'PATH',
  'PATHEXT',
  'PROCESSOR_ARCHITECTURE',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'SSH_AUTH_SOCK',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
  'USERNAME',
  'USERPROFILE',
  'WINDIR',
  'Z_AI_API_KEY',
]);

/**
 * The only names B9 may remove from {@link LANE_ENV_BASELINE_KEYS}, hand-listed
 * with the reason each is here.
 *
 * Every one is a provider credential, route or tier mapping. A value Ptah
 * wrote (or a stale one left over from an earlier configuration) must not
 * survive into a lane child — that is #1715. The user's **own** export of any
 * of these still reaches the child, because the captured ambient seed restores
 * it in step 2; the removals the user declined at Gate 2 (O-5, O-7) are
 * therefore intact. This list says "Ptah's value for this name is gone", not
 * "this name is gone".
 */
export const LANE_ENV_BASELINE_INTENTIONAL_SUBTRACTIONS: readonly string[] =
  Object.freeze([
    // Anthropic credentials — mutually exclusive spellings.
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    // The route. A stale value here is the original bug: it keeps sending
    // traffic to a provider the user has since switched away from.
    'ANTHROPIC_BASE_URL',
    // Per-tier model mappings. One provider's catalogue must not describe
    // another's (TASK_2026_180 R7).
    'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL',
    'ANTHROPIC_DEFAULT_SONNET_MODEL',
    // Third-party keys Ptah can write or forward.
    'GEMINI_API_KEY',
    'OPENROUTER_API_KEY',
    'Z_AI_API_KEY',
  ]);

/**
 * The baseline keys that must still be present after B9 — the complement of
 * the subtractions, computed here so each test states it once.
 */
export const LANE_ENV_BASELINE_PRESERVED_KEYS: readonly string[] =
  Object.freeze(
    LANE_ENV_BASELINE_KEYS.filter(
      (key) => !LANE_ENV_BASELINE_INTENTIONAL_SUBTRACTIONS.includes(key),
    ),
  );

/**
 * Run `body` with a chosen **ambient capture** and a chosen **live host
 * environment**, which is the only way to test the fix at all.
 *
 * The whole of #1715 is a question of provenance: a provider value the user
 * exported must reach a lane child, and one Ptah wrote must not — and the two
 * are indistinguishable in a live `process.env`. The only thing that can tell
 * them apart is *when* the value appeared, so a test has to be able to say
 * "this was there at capture time" and "this appeared afterwards". That is
 * what the two inputs are:
 *
 * - `ambient` is what the user's shell provided. The seed captures it.
 * - `host` is `process.env` at spawn time. Anything in it that is **not** in
 *   `ambient` is, by construction, something Ptah wrote or left behind.
 *
 * The shared seed is reset on the way in and on the way out: a seed that
 * leaked between tests would capture another test's planted values and the
 * provenance assertions would pass for the wrong reason.
 *
 * **Synchronous `body` only.** An async one would restore `process.env`
 * before its first `await` resumed, so its assertions would run against the
 * real environment and pass or fail for reasons that have nothing to do with
 * the test. That is silent, so it is rejected rather than documented.
 */
export function withLaneEnv<T>(
  input: {
    readonly ambient: Readonly<Record<string, string>>;
    readonly host: Readonly<Record<string, string>>;
  },
  body: () => T,
): T {
  const savedEnv = process.env;
  try {
    resetSharedAmbientEnvSeedForTests();
    process.env = { ...input.ambient } as NodeJS.ProcessEnv;
    // Force the capture while the live env is still the ambient one.
    sharedAmbientEnvSeed();
    process.env = { ...input.host } as NodeJS.ProcessEnv;
    const result = body();
    if (
      typeof (result as { then?: unknown } | undefined)?.then === 'function'
    ) {
      throw new Error(
        'withLaneEnv body must be synchronous: process.env is restored before ' +
          'an awaited body would resume, so its assertions would run against ' +
          'the real environment.',
      );
    }
    return result;
  } finally {
    process.env = savedEnv;
    resetSharedAmbientEnvSeedForTests();
  }
}
