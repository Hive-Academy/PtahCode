/**
 * Guard: the SDK permission mode comes from ONE function.
 *
 * A production file must not set `permissionMode`, call `setPermissionMode(`
 * or index `PERMISSION_MODE_MAP[` unless it is on the list below. Each entry
 * names why it is safe. A file marked `usesFunction` must also call
 * `resolveSdkPermissionMode(` or `limitSdkPermissionMode(`.
 *
 * Why it matters: the bundled CLI approves an in-directory edit in mode
 * `acceptEdits` before `canUseTool`, so a limited child or lane must never
 * reach that mode.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

interface Allowed {
  readonly reason: string;
  readonly usesFunction?: boolean;
}

const ALLOWED: Readonly<Record<string, Allowed>> = {
  'libs/backend/agent-sdk/src/lib/permission/sdk-permission-mode.ts': {
    reason: 'the function itself',
  },
  'libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts': {
    reason: 'final options; the value is clamped by limitSdkPermissionMode',
    usesFunction: true,
  },
  'libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts': {
    reason: 'initial mode from resolveSdkPermissionMode; the other hit is a log field',
    usesFunction: true,
  },
  'libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.ts': {
    reason: 'live toggle; the mode comes from resolveSdkPermissionMode',
    usesFunction: true,
  },
  'libs/backend/agent-sdk/src/lib/codex-app-server/legacy-session-controls.ts': {
    reason: 'live toggle; the mode comes from resolveSdkPermissionMode',
    usesFunction: true,
  },
  'libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts': {
    reason: 'declares the Query.setPermissionMode type only',
  },
  'libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts': {
    reason: 'headless one-shot queries with no session, no child policy and no UI; one hit is a log field',
  },
  'libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts': {
    reason: 'lane options; the mode comes from resolveSdkPermissionMode',
    usesFunction: true,
  },
  'libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts': {
    reason: 'translation type and value from resolveSdkPermissionMode (not limited-aware; the adapter limits it)',
    usesFunction: true,
  },
  'libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts': {
    reason: 'final lane options; the value is clamped by limitSdkPermissionMode',
    usesFunction: true,
  },
  'libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts': {
    reason: 'ptah-cli lanes are never limited children (value from the lane policy); the other hit is the bypass auth probe with no tools',
  },
  'libs/backend/workspace-intelligence/src/autocomplete/agent-discovery.service.ts': {
    reason: 'reads the permissionMode field of an agent definition file; it sets no SDK mode',
  },
};

const PATTERN =
  /\bpermissionMode\??\s*(?::|=(?!=))|\bsetPermissionMode\(|\bPERMISSION_MODE_MAP\[/;

function repoRoot(): string {
  let dir = __dirname;
  while (!existsSync(join(dir, 'nx.json'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error('repo root not found');
    dir = parent;
  }
  return dir;
}

function* productionFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'testing' || entry.name === '__tests__') continue;
      yield* productionFiles(full);
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.(spec|test)\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    ) {
      yield full;
    }
  }
}

function hits(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      return !(t.startsWith('*') || t.startsWith('//') || t.startsWith('/*'));
    })
    .filter((line) => PATTERN.test(line));
}

describe('SDK permission mode guard', () => {
  const root = repoRoot();
  const found = new Map<string, string[]>();
  for (const top of ['libs', 'apps']) {
    for (const file of productionFiles(join(root, top))) {
      const text = readFileSync(file, 'utf8');
      if (!PATTERN.test(text)) continue;
      const lines = hits(text);
      if (lines.length > 0) {
        found.set(relative(root, file).split(sep).join('/'), lines);
      }
    }
  }

  it('sets the mode only in the allowlisted files', () => {
    const outside = [...found.keys()].filter((f) => !(f in ALLOWED));
    expect(outside).toEqual([]);
  });

  it('keeps the allowlist free of stale entries', () => {
    const stale = Object.keys(ALLOWED).filter((f) => !found.has(f));
    expect(stale).toEqual([]);
  });

  it.each(
    Object.entries(ALLOWED).filter(([, a]) => a.usesFunction),
  )('%s takes its value from the function', (file) => {
    const text = readFileSync(join(root, file), 'utf8');
    expect(text).toMatch(/(resolve|limit)SdkPermissionMode\(/);
  });
});
