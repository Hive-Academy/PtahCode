/**
 * The provider env-var name space (#1715, batch B2 membership source).
 *
 * These tests exist because the names are still duplicated in three files
 * that cannot import each other (see the module comment). Until B7/B9/B11
 * re-point those duplicates, the guard against drift is here: the shared list
 * must stay a superset of each duplicate's non-Anthropic names, and the
 * duplicates' names are read from their live source rather than copied here.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ANTHROPIC_ROUTING_ENV_VAR,
  PROVIDER_CONFIG_LOCATION_ENV_VARS,
  PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP,
  THIRD_PARTY_PROVIDER_KEY_ENV_VARS,
  providerCredentialEnvVars,
  registryAuthEnvVars,
} from './provider-env-vars';
import { ANTHROPIC_PROVIDERS } from './provider-registry';

const WORKSPACE_ROOT = join(__dirname, '..', '..', '..', '..', '..');

/**
 * Read the names out of a duplicate site's **live source**, so the guard is
 * real.
 *
 * An earlier version of this spec held transcribed copies of the three
 * lists, which CodeRabbit correctly flagged on #1721: a key added to an
 * adapter and not to the shared list would have changed nothing here, while
 * two comments claimed the drift was guarded. Parsing the declaration
 * instead means adding a provider to any of the three fails this test until
 * the shared list learns the name too.
 *
 * `declaration` is matched literally, then the scan runs from its opening
 * `[` or `{` to the **matching** closing delimiter, so only that
 * declaration's own names are read. Slicing to a fixed terminator instead
 * (an earlier attempt) ran one site's block to end-of-file and picked up an
 * unrelated literal, which would have made this guard fail on a change it
 * does not police. A moved or renamed declaration throws rather than
 * silently passing, which is the point: the duplicate it guards moved too.
 */
function namesDeclaredIn(relativePath: string, declaration: string): string[] {
  const source = readFileSync(join(WORKSPACE_ROOT, relativePath), 'utf8');
  const declared = source.indexOf(declaration);
  if (declared < 0) {
    throw new Error(
      `${relativePath} no longer declares ${declaration}. If the duplicate ` +
        'moved, re-point this guard; if it is gone, delete the row.',
    );
  }
  const first = source.slice(declared).search(/[[{]/);
  if (first < 0) {
    throw new Error(`${relativePath}: ${declaration} opens no [ or {`);
  }
  const from = declared + first;
  let depth = 0;
  let end = -1;
  for (let i = from; i < source.length; i++) {
    const char = source[i];
    if (char === '[' || char === '{') depth++;
    else if (char === ']' || char === '}') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) {
    throw new Error(`${relativePath}: ${declaration} is unbalanced`);
  }
  const names = [
    ...source.slice(from, end).matchAll(/'([A-Z][A-Z0-9_]{3,})'/g),
  ].map((match) => match[1]);
  if (names.length === 0) {
    throw new Error(`${relativePath}: ${declaration} yielded no names`);
  }
  return names;
}

const OPENCODE_ADAPTER = [
  'libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts',
  'OPENCODE_PROVIDER_ENV_KEYS',
] as const;
const PI_ADAPTER = [
  'libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts',
  'PI_PROVIDER_ENV_KEYS',
] as const;
const LLM_HANDLER = [
  'libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts',
  'PROVIDER_INFO',
] as const;

describe('providerCredentialEnvVars', () => {
  const all = providerCredentialEnvVars();

  it('covers every name the Anthropic provider registry can produce', () => {
    for (const provider of ANTHROPIC_PROVIDERS) {
      expect(all).toContain(provider.authEnvVar);
    }
  });

  it('covers the Anthropic routing variable', () => {
    expect(all).toContain(ANTHROPIC_ROUTING_ENV_VAR);
  });

  it.each([OPENCODE_ADAPTER, PI_ADAPTER, LLM_HANDLER])(
    'is a superset of the names %s still declares in %s',
    (path, declaration) => {
      for (const key of namesDeclaredIn(path, declaration)) {
        expect(all).toContain(key);
      }
    },
  );

  it('holds no duplicate and is stably ordered', () => {
    expect(new Set(all).size).toBe(all.length);
    expect([...all]).toEqual([...all].sort());
  });

  it('excludes every provider config-location variable', () => {
    // Stripping one of these would silently relocate a user's provider
    // config directory. This is the invariant BD-1 turns on.
    for (const name of PROVIDER_CONFIG_LOCATION_ENV_VARS) {
      expect(all).not.toContain(name);
    }
  });

  it('excludes the credential names held out of the strip set on purpose', () => {
    for (const name of PROVIDER_KEY_ENV_VARS_EXCLUDED_FROM_STRIP) {
      expect(all).not.toContain(name);
    }
  });

  it('contains no platform variable', () => {
    for (const name of ['PATH', 'HOME', 'USERPROFILE', 'TEMP', 'SHELL']) {
      expect(all).not.toContain(name);
    }
  });
});

describe('registryAuthEnvVars', () => {
  it('reads the registry rather than restating it', () => {
    const fromRegistry = new Set(ANTHROPIC_PROVIDERS.map((p) => p.authEnvVar));
    expect(new Set(registryAuthEnvVars())).toEqual(fromRegistry);
  });

  it('deduplicates providers that share a variable', () => {
    const vars = registryAuthEnvVars();
    expect(new Set(vars).size).toBe(vars.length);
    // Many providers share ANTHROPIC_AUTH_TOKEN, so the registry is larger
    // than its variable set. This is what makes dedup load-bearing.
    expect(ANTHROPIC_PROVIDERS.length).toBeGreaterThan(vars.length);
  });
});

describe('THIRD_PARTY_PROVIDER_KEY_ENV_VARS', () => {
  it('names no Anthropic variable', () => {
    // Anthropic names come from the registry; a copy here would be the same
    // duplication this module removes.
    for (const name of THIRD_PARTY_PROVIDER_KEY_ENV_VARS) {
      expect(name.startsWith('ANTHROPIC_')).toBe(false);
    }
  });

  it('has no duplicate entry', () => {
    expect(new Set(THIRD_PARTY_PROVIDER_KEY_ENV_VARS).size).toBe(
      THIRD_PARTY_PROVIDER_KEY_ENV_VARS.length,
    );
  });
});
