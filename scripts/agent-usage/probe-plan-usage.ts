/**
 * Redacted live plan-usage probe.
 *
 * Run:
 * npx ts-node --transpile-only --project scripts/agent-usage/tsconfig.json -r tsconfig-paths/register scripts/agent-usage/probe-plan-usage.ts
 *
 * This never reads or prints auth files, tokens, emails, account IDs, or raw
 * provider responses. It uses the production readers; Codex also uses the
 * production App Server account-usage service and process-launch shape.
 */
import 'reflect-metadata';
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

// The production providers share logging tokens from vscode-core. Its root
// barrel also imports the VS Code host API, which a standalone Node script
// intentionally does not load. Keep the host-only module inert before the
// production reader modules are required.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Module = require('node:module') as {
  _load: (...args: unknown[]) => unknown;
};
const vscodeStub: CallableFunction = new Proxy(function vscodeHostStub() {}, {
  get: () => vscodeStub,
  apply: () => vscodeStub,
  construct: () => vscodeStub,
});
const nativeLoad = Module._load;
Module._load = function loadWithVscodeStub(
  request: unknown,
  ...args: unknown[]
): unknown {
  if (request === 'vscode') return vscodeStub;
  // PlanLimitsSnapshotService only needs these runtime DI keys. Loading either
  // public barrel in a Node probe eagerly reaches extension-only modules.
  if (request === '@ptah-extension/auth-providers') {
    return { AUTH_PROVIDERS_TOKENS: {} };
  }
  if (request === '@ptah-extension/cli-agent-runtime') {
    return { CLI_AGENT_RUNTIME_TOKENS: {} };
  }
  return nativeLoad.call(this, request, ...args);
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { CodexAccountUsageService } =
  require('../../libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service') as typeof import('../../libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createCodexPlanUsageReader } =
  require('../../libs/backend/auth-providers/src/lib/quota/readers/codex-plan-usage.reader') as typeof import('../../libs/backend/auth-providers/src/lib/quota/readers/codex-plan-usage.reader');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createAntigravityCliUsageReader } =
  require('../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source') as typeof import('../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createClaudePlanUsageReader } =
  require('../../libs/backend/auth-providers/src/lib/quota/readers/claude-plan-usage.reader') as typeof import('../../libs/backend/auth-providers/src/lib/quota/readers/claude-plan-usage.reader');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createOllamaCloudPlanUsageReader } =
  require('../../libs/backend/auth-providers/src/lib/quota/readers/ollama-cloud-plan-usage.reader') as typeof import('../../libs/backend/auth-providers/src/lib/quota/readers/ollama-cloud-plan-usage.reader');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createOpenCodeLocalUsageReader } =
  require('../../libs/backend/auth-providers/src/lib/quota/readers/opencode-local-usage.reader') as typeof import('../../libs/backend/auth-providers/src/lib/quota/readers/opencode-local-usage.reader');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createGrokSessionUsageReader } =
  require('../../libs/backend/auth-providers/src/lib/quota/readers/grok-session-usage.reader') as typeof import('../../libs/backend/auth-providers/src/lib/quota/readers/grok-session-usage.reader');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PlanUsageService } =
  require('../../libs/backend/auth-providers/src/lib/quota/plan-usage.service') as typeof import('../../libs/backend/auth-providers/src/lib/quota/plan-usage.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PlanLimitsSnapshotService } =
  require('../../libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service') as typeof import('../../libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service');

type ProbeResult = {
  provider: string;
  state: string;
  reason: string;
  windows: Array<{
    label: string;
    percent: number | null;
    resetAt: string | null;
  }>;
  localUsage?: {
    kind: 'local-usage';
    label: string;
    hasTokens: true;
    hasEstimatedCost: true;
    hasRange: boolean;
  };
  failure?: { step: string; errorClass: string; message: string };
};

type WindowProjection = Array<{
  label: string;
  percent: number | null;
  resetAt: string | null;
}>;

type CodexDelivery = {
  reader: WindowProjection;
  providerGetAccountUsage: WindowProjection;
  providerGetPlanLimits: WindowProjection;
};

type CodexRateLimitWindowShape = {
  windowDurationMins: number | null;
  usedPercent: number | null;
  resetsAt: number | null;
};

type CodexRateLimitBucketShape = {
  bucket: string;
  limitId: string | null;
  limitName: string | null;
  primary: CodexRateLimitWindowShape | null;
  secondary: CodexRateLimitWindowShape | null;
};

function redactedWindowShape(value: unknown): CodexRateLimitWindowShape | null {
  if (value === null || typeof value !== 'object') return null;
  const window = value as Record<string, unknown>;
  return {
    windowDurationMins:
      typeof window.windowDurationMins === 'number'
        ? window.windowDurationMins
        : null,
    usedPercent:
      typeof window.usedPercent === 'number' ? window.usedPercent : null,
    resetsAt: typeof window.resetsAt === 'number' ? window.resetsAt : null,
  };
}

function redactedBucketShape(
  bucket: string,
  value: unknown,
): CodexRateLimitBucketShape {
  const snapshot =
    value !== null && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {};
  return {
    bucket,
    limitId: typeof snapshot.limitId === 'string' ? snapshot.limitId : null,
    limitName:
      typeof snapshot.limitName === 'string' ? snapshot.limitName : null,
    primary: redactedWindowShape(snapshot.primary),
    secondary: redactedWindowShape(snapshot.secondary),
  };
}

/** A regular file the current user can run; directories and plain files do not count. */
function isRunnableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== 'win32') accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Absolute path of the `codex` the developer has installed, found over PATH
 * only (never the current directory). Windows tries each PATHEXT extension.
 */
function findCodexOnPath(): string {
  const windows = process.platform === 'win32';
  const extensions = windows
    ? (process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD')
        .split(';')
        .filter((ext) => ext !== '')
    : [''];
  const dirs = (process.env['PATH'] ?? '')
    .split(windows ? ';' : ':')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => dir !== '' && isAbsolute(dir));
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = join(dir, `codex${ext}`);
      if (isRunnableFile(candidate)) return candidate;
    }
  }
  throw new Error('codex was not found on PATH; install the Codex CLI first');
}

async function codexShape(): Promise<{
  rateLimitsByLimitIdKeys: string[];
  buckets: CodexRateLimitBucketShape[];
}> {
  const home = join(homedir(), '.codex');
  // Keep this separate from the production service: the diagnostic must read
  // the unprojected multi-bucket response while still using its App Server.
  //
  // Ptah no longer depends on `@openai/codex`
  // (`.ptah/specs/drop-bundled-codex-sdk/`), so this spawns the Codex the
  // developer has installed. Unlike production — where Electron's `execPath` is
  // not a Node runtime, hence `resolveCodexNativeBinaryPath` — this script runs
  // under Node, so the CLI on PATH is fine. Windows needs a shell to resolve
  // the name through PATHEXT: an npm install provides `codex.cmd`, while Scoop,
  // winget, cargo and `~/.codex/bin` provide a standalone `codex.exe`. Naming
  // the extension here would find only one of them (compare the candidate list
  // in `select-codex-executable.ts`). A bare name through `cmd.exe` would also
  // search the current directory first, so the lookup is done here, over PATH
  // only, and the absolute result is what gets spawned.
  const codexPath = findCodexOnPath();
  const needsShell = /\.(cmd|bat)$/i.test(codexPath);
  const child = spawn(
    needsShell ? `"${codexPath}"` : codexPath,
    ['app-server'],
    {
      env: { ...process.env, CODEX_HOME: home },
      stdio: ['pipe', 'pipe', 'ignore'],
      shell: needsShell,
      windowsHide: true,
    },
  );
  const response = await new Promise<unknown>(
    (resolvePromise, rejectPromise) => {
      let buffer = '';
      let complete = false;
      const finish = (action: () => void) => {
        if (complete) return;
        complete = true;
        clearTimeout(timeout);
        if (child.exitCode === null && child.signalCode === null) {
          if (
            process.platform === 'win32' &&
            child.pid !== undefined &&
            Number.isSafeInteger(child.pid) &&
            child.pid > 0
          ) {
            const root = [
              process.env['SystemRoot'],
              process.env['windir'],
            ].find((value) => value !== undefined && isAbsolute(value));
            // Never start a bare `taskkill`: the Windows search path can find a file in the current directory.
            const result =
              !root || !isAbsolute(root)
                ? {
                    error: new Error('SystemRoot is not an absolute path'),
                    status: null,
                    stdout: '',
                    stderr: '',
                  }
                : spawnSync(
                    join(root, 'System32', 'taskkill.exe'),
                    ['/PID', String(child.pid), '/T', '/F'],
                    { windowsHide: true, encoding: 'utf8', timeout: 3000 },
                  );
            if (
              result.error ||
              (result.status !== 0 &&
                result.status !== 128 &&
                !/not found|no running instance of the task/i.test(
                  `${result.stdout}\n${result.stderr}`,
                ))
            )
              process.stderr.write(
                `taskkill failed: ${result.error?.message ?? result.stderr ?? result.status}\n`,
              );
          }
          if (child.exitCode === null && child.signalCode === null)
            child.kill();
        }
        action();
      };
      const timeout = setTimeout(
        () => finish(() => rejectPromise(new Error('App Server timeout'))),
        10_000,
      );
      child.once('error', (error) => finish(() => rejectPromise(error)));
      child.once('close', () =>
        finish(() => rejectPromise(new Error('App Server closed'))),
      );
      child.stdout.on('data', (chunk: Buffer) => {
        buffer += String(chunk);
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          try {
            const message = JSON.parse(line) as {
              id?: number;
              result?: unknown;
              error?: unknown;
            };
            if (message.id === 1) {
              child.stdin.write(
                `${JSON.stringify({ method: 'initialized' })}\n`,
              );
              child.stdin.write(
                `${JSON.stringify({ id: 2, method: 'account/rateLimits/read' })}\n`,
              );
            } else if (message.id === 2) {
              if (message.error !== undefined)
                finish(() =>
                  rejectPromise(
                    new Error('App Server rate-limits read failed'),
                  ),
                );
              else finish(() => resolvePromise(message.result));
            }
          } catch {
            finish(() =>
              rejectPromise(new Error('App Server emitted invalid JSON')),
            );
          }
        }
      });
      child.stdin.write(
        `${JSON.stringify({
          id: 1,
          method: 'initialize',
          params: {
            clientInfo: { name: 'ptah-plan-usage-probe', version: '1' },
          },
        })}\n`,
      );
    },
  );
  const payload =
    response !== null && typeof response === 'object'
      ? (response as Record<string, unknown>)
      : {};
  const byLimitId =
    payload.rateLimitsByLimitId !== null &&
    typeof payload.rateLimitsByLimitId === 'object'
      ? (payload.rateLimitsByLimitId as Record<string, unknown>)
      : {};
  return {
    rateLimitsByLimitIdKeys: Object.keys(byLimitId),
    buckets: [
      redactedBucketShape('default', payload.rateLimits),
      ...Object.entries(byLimitId).map(([key, bucket]) =>
        redactedBucketShape(key, bucket),
      ),
    ],
  };
}

const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const target = (providerId: string) => ({
  providerId,
  ownerRef: {
    providerId,
    identityKind: 'unknown' as const,
    key: `${providerId}#unknown:probe`,
    label: `${providerId} probe`,
  },
});

function windowsOf(reading: {
  windows: readonly {
    label: string;
    used?: { kind: string; percent?: number };
    resetsAt?: number;
  }[];
}): WindowProjection {
  return reading.windows.map((window) => ({
    label: window.label,
    percent: window.used?.kind === 'percent' ? window.used.percent : null,
    resetAt:
      window.resetsAt === undefined
        ? null
        : new Date(window.resetsAt).toISOString(),
  }));
}

function toResult(
  provider: string,
  reading: {
    status: string;
    windows: readonly {
      label: string;
      used?: { kind: string; percent?: number };
      resetsAt?: number;
    }[];
    localUsage?: {
      kind: 'local-usage';
      label: string;
      tokens: number;
      estimatedCostUsd: number;
      range?: string;
    };
  },
  reason: string,
): ProbeResult {
  return {
    provider,
    state: reading.status,
    reason,
    windows: windowsOf(reading),
    ...(reading.localUsage && {
      localUsage: {
        kind: 'local-usage' as const,
        label: reading.localUsage.label,
        hasTokens: true as const,
        hasEstimatedCost: true as const,
        hasRange: reading.localUsage.range !== undefined,
      },
    }),
  };
}

function failure(provider: string, step: string, error: unknown): ProbeResult {
  const value = error instanceof Error ? error : new Error(String(error));
  return {
    provider,
    state: 'service-unavailable',
    reason: 'probe-failure',
    windows: [],
    failure: {
      step,
      errorClass: value.name,
      // Provider errors can contain identity material; keep a bounded type-only diagnostic.
      message: redactEmail(value.message).slice(0, 160),
    },
  };
}

function redactEmail(value: string): string {
  return value
    .split(/\s+/)
    .map((part) => (part.includes('@') ? '[redacted-email]' : part))
    .join(' ');
}

async function codex(): Promise<ProbeResult & { delivery?: CodexDelivery }> {
  const home = join(homedir(), '.codex');
  const spawner = {
    spawnProcess: ({ command, args, env }) =>
      spawn(command, [...args], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      }),
  };
  const usage = new CodexAccountUsageService(
    logger,
    { getAccountUsageEligibility: () => Promise.resolve('supported') } as never,
    { path: home } as never,
    spawner,
    { onAuthFileChanged: () => undefined } as never,
  );
  try {
    // Use a synthetic anonymous route only to avoid identity lookup. The App
    // Server reader, ledger merge, and snapshot/RPC layers are production
    // classes and still read the logged-in machine's actual plan limits.
    const codexTarget = target('openai-codex');
    const windowsByOwner = new Map<string, readonly unknown[]>();
    const ownerEvidenceByOwner = new Map<
      string,
      { observedAt: number; source: string }
    >();
    const ledger = {
      snapshotFor: (ownerKey: string) => {
        const windows = windowsByOwner.get(ownerKey);
        const evidence = ownerEvidenceByOwner.get(ownerKey);
        return windows || evidence
          ? {
              windows: windows ?? [],
              ownerEvidence: evidence ? [evidence] : [],
            }
          : undefined;
      },
      recordWindowEvidence: (owner: { key: string }, window: unknown) => {
        windowsByOwner.set(owner.key, [
          ...(windowsByOwner.get(owner.key) ?? []),
          window,
        ]);
      },
      removeProviderWindowEvidence: (owner: { key: string }, key: unknown) => {
        windowsByOwner.set(
          owner.key,
          (windowsByOwner.get(owner.key) ?? []).filter(
            (window) => (window as { key?: unknown }).key !== key,
          ),
        );
      },
      recordOwnerEvidence: (
        owner: { key: string },
        evidence: { observedAt: number; source: string },
      ) => {
        ownerEvidenceByOwner.set(owner.key, evidence);
      },
      clearProviderOwnerEvidence: (
        owner: { key: string },
        observedAt: number,
      ) => {
        const evidence = ownerEvidenceByOwner.get(owner.key);
        if (
          evidence?.source === 'provider-api' &&
          evidence.observedAt < observedAt
        ) {
          ownerEvidenceByOwner.delete(owner.key);
        }
      },
      sessionOwners: () => ({}),
    };
    const planUsage = new PlanUsageService(
      logger as never,
      ledger as never,
      {
        resolve: () =>
          Promise.resolve({
            kind: 'unavailable',
            status: 'unsupported-config',
          }),
      } as never,
      { readPlanUsage: () => Promise.resolve(null) } as never,
      usage,
    );
    const entry = {
      kind: 'read' as const,
      origin: 'selected-provider' as const,
      target: codexTarget,
    };
    const snapshots = new PlanLimitsSnapshotService(
      logger as never,
      {
        discoverSelectedProvider: () =>
          Promise.resolve({
            kind: 'owner' as const,
            entry,
          }),
        discoverTargets: () => Promise.resolve([entry]),
      } as never,
      planUsage,
      ledger as never,
    );
    const accountUsage = await snapshots.ownerSnapshotForProvider(
      'openai-codex',
      true,
    );
    const planLimits = await snapshots.snapshot({ providerId: 'openai-codex' });
    if (accountUsage.kind !== 'snapshot') {
      return {
        ...toResult(
          'Codex',
          { status: 'service-unavailable', windows: [] },
          'snapshot/unavailable',
        ),
      };
    }
    const reading = await createCodexPlanUsageReader(usage)({
      target: codexTarget,
      refresh: false,
    });
    return {
      ...toResult(
        'Codex',
        reading,
        reading.status === 'available' ? 'app-server' : 'account-usage-service',
      ),
      delivery: {
        reader: windowsOf(reading),
        // provider:getAccountUsage uses ownerSnapshotForProvider's windows.
        providerGetAccountUsage: windowsOf(accountUsage.snapshot),
        // provider:getPlanLimits uses the first matching owner snapshot.
        providerGetPlanLimits: windowsOf(
          planLimits.owners[0] ?? { windows: [] },
        ),
      },
    };
  } catch (error) {
    return failure('Codex', 'account/rateLimits/read', error);
  } finally {
    await usage.close();
  }
}

async function antigravity(): Promise<ProbeResult> {
  try {
    const reading = await createAntigravityCliUsageReader(logger)({
      target: target('antigravity'),
      refresh: true,
    });
    return toResult('Antigravity', reading, 'cli-command');
  } catch (error) {
    return failure('Antigravity', 'cli-command', error);
  }
}

async function opencode(): Promise<ProbeResult> {
  try {
    const reading = await createOpenCodeLocalUsageReader(logger)({
      target: target('opencode'),
      refresh: true,
    });
    return toResult('OpenCode', reading, 'local-cli:stats-json-cost');
  } catch (error) {
    return failure('OpenCode', 'local-cli:stats-json-cost', error);
  }
}

async function grok(): Promise<ProbeResult> {
  // The harness intentionally has no Ptah-started Grok session id. Do not
  // discover one: production only invokes this reader with a recorded id.
  const reading = await createGrokSessionUsageReader(logger)({
    target: target('grok'),
    refresh: true,
  });
  return toResult('Grok', reading, 'skipped:no-ptah-session-id');
}

async function ollamaCloud(): Promise<ProbeResult> {
  try {
    const reading = await createOllamaCloudPlanUsageReader(logger)({
      target: target('ollama-cloud'),
      refresh: true,
    });
    return toResult('Ollama Cloud', reading, 'credential/read');
  } catch (error) {
    return failure('Ollama Cloud', 'credential/read', error);
  }
}

async function claude(): Promise<ProbeResult> {
  try {
    const reading = await createClaudePlanUsageReader(
      { readPlanUsage: () => Promise.resolve(null) },
      logger,
    )({ target: target('anthropic'), refresh: true });
    return toResult('Claude', reading, 'account/read:no-open-session');
  } catch (error) {
    return failure('Claude', 'account/read', error);
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--codex-shape')) {
    console.log(JSON.stringify(await codexShape(), null, 2));
    return;
  }
  const results = await Promise.all([
    codex(),
    antigravity(),
    opencode(),
    grok(),
    ollamaCloud(),
    claude(),
  ]);
  console.log(
    JSON.stringify(
      { generatedAt: new Date().toISOString(), providers: results },
      null,
      2,
    ),
  );
}

void main().catch((error: unknown) => {
  console.log(JSON.stringify(failure('harness', 'initialize', error), null, 2));
  process.exitCode = 1;
});
