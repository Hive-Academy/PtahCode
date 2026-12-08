/**
 * The MCP bearer token never reaches the Claude Code argv, proven through the
 * real pinned `@anthropic-ai/claude-agent-sdk` (TASK_2026_2392).
 *
 * Each case secures options with `secureMcpServersDelivery`, then runs the
 * pinned SDK's `query()` in a child Node process (the SDK is ESM-only) with a
 * FAKE `spawnClaudeCodeProcess`. The child reports the spawn args with the
 * token redacted, and only booleans about stdin and the spawn env, so no
 * secret value reaches the test output. Nothing is launched.
 */

import { spawnSync } from 'child_process';
import { existsSync, unlinkSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

import type { Options } from '../types/sdk-types/claude-sdk.types';
import {
  MCP_HEADER_ENV_PREFIX,
  secureMcpServersDelivery,
} from './mcp-servers-delivery';

const PROBE_SCRIPT = `
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { sdkUrl, token, envName, runs } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const { query } = await import(sdkUrl);
const { PassThrough } = await import('node:stream');
const { EventEmitter } = await import('node:events');
const results = [];
for (const options of runs) {
  let captured = null;
  let stdinText = '';
  const q = query({ prompt: 'probe', options: { ...options, cwd: process.cwd(), spawnClaudeCodeProcess: (spawnOptions) => {
    const env = spawnOptions.env || {};
    captured = {
      args: spawnOptions.args.map((arg) => String(arg).split(token).join('<TOKEN>')),
      argsHaveToken: spawnOptions.args.some((arg) => String(arg).includes(token)),
      envHoldsToken: env[envName] === 'Bearer ' + token,
    };
    const stdin = new PassThrough();
    stdin.on('data', (chunk) => { stdinText += String(chunk); });
    const stdout = new PassThrough();
    const events = new EventEmitter();
    return { stdin, stdout, killed: false, exitCode: null, kill: () => true, on: events.on.bind(events), once: events.once.bind(events), off: events.off.bind(events) };
  } } });
  q[Symbol.asyncIterator]().next().catch(() => undefined);
  const deadline = Date.now() + 10000;
  while ((!captured || !stdinText.includes('"initialize"')) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  results.push({
    spawned: captured !== null,
    args: captured ? captured.args : [],
    argsHaveToken: captured ? captured.argsHaveToken : false,
    envHoldsToken: captured ? captured.envHoldsToken : false,
    stdinHasToken: stdinText.includes(token),
  });
  try { q.close(); } catch {}
}
process.stdout.write(JSON.stringify(results), () => process.exit(0));
`;

interface ProbeResult {
  readonly spawned: boolean;
  readonly args: string[];
  readonly argsHaveToken: boolean;
  readonly envHoldsToken: boolean;
  readonly stdinHasToken: boolean;
}

const TOKEN = 'sentinel-bearer-1b7e44c0d2';
const ENV_NAME = `${MCP_HEADER_ENV_PREFIX}0`;

function findPinnedSdkEntry(): string {
  let dir = __dirname;
  for (;;) {
    const entry = path.join(
      dir,
      'node_modules',
      '@anthropic-ai',
      'claude-agent-sdk',
      'sdk.mjs',
    );
    if (existsSync(entry)) return entry;
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error('@anthropic-ai/claude-agent-sdk is not installed');
    }
    dir = parent;
  }
}

function runProbe(runs: ReadonlyArray<Options>): ProbeResult[] {
  const scriptPath = path.join(
    os.tmpdir(),
    `ptah-mcp-argv-probe-${process.pid}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}.mjs`,
  );
  writeFileSync(scriptPath, PROBE_SCRIPT, { encoding: 'utf8', mode: 0o600 });
  try {
    const child = spawnSync(process.execPath, [scriptPath], {
      encoding: 'utf8',
      timeout: 120_000,
      input: JSON.stringify({
        sdkUrl: pathToFileURL(findPinnedSdkEntry()).href,
        token: TOKEN,
        envName: ENV_NAME,
        runs,
      }),
      env: process.env,
    });
    if (child.status !== 0) {
      const stderr = String(child.stderr ?? child.error)
        .split(TOKEN)
        .join('<TOKEN>');
      throw new Error(`SDK probe failed (${child.status}): ${stderr}`);
    }
    return JSON.parse(child.stdout) as ProbeResult[];
  } finally {
    try {
      unlinkSync(scriptPath);
    } catch {
      // best-effort cleanup of a file that holds no secret
    }
  }
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index >= 0) return args[index + 1];
  const joined = args.find((arg) => arg.startsWith(`${flag}=`));
  return joined?.slice(flag.length + 1);
}

function baseOptions(): Options {
  return {
    pathToClaudeCodeExecutable: process.execPath,
    env: { PATH: process.env['PATH'] ?? '' },
    mcpServers: {
      ptah: {
        type: 'http',
        url: 'http://localhost:51820/session/s1/workspace/w',
        headers: { Authorization: `Bearer ${TOKEN}` },
      },
    },
  };
}

function secured(
  claudeVersion: string | undefined,
  extra: Partial<Options> = {},
): Options {
  const options: Options = { ...baseOptions(), ...extra };
  secureMcpServersDelivery(options, { claudeVersion, env: options.env ?? {} });
  return options;
}

const SDK_URL = 'ws://127.0.0.1:9/probe';

/** Every `--sdk-url` spelling the pinned SDK treats as forcing `--mcp-config`. */
const SDK_URL_SPELLINGS: ReadonlyArray<[string, Partial<Options>]> = [
  ['extraArgs key', { extraArgs: { 'sdk-url': SDK_URL } }],
  ['extraArgs equals key', { extraArgs: { [`sdk-url=${SDK_URL}`]: null } }],
  ['executableArgs flag', { executableArgs: ['--sdk-url', SDK_URL] }],
  ['executableArgs equals', { executableArgs: [`--sdk-url=${SDK_URL}`] }],
];

describe('MCP servers delivery through the pinned SDK (TASK_2026_2392)', () => {
  let results: ProbeResult[];

  beforeAll(() => {
    results = runProbe([
      { ...baseOptions(), mcpServersDelivery: 'argv' },
      secured('2.1.333'),
      secured(undefined),
      secured('2.1.200'),
      ...SDK_URL_SPELLINGS.map(([, extra]) => secured('2.1.333', extra)),
    ]);
  }, 150_000);

  it('detects a token on argv when nothing secures it (probe control)', () => {
    const [control] = results;
    expect(control.spawned).toBe(true);
    expect(control.argsHaveToken).toBe(true);
  });

  it('sends the servers over stdin to a supported Claude Code', () => {
    const initialize = results[1];
    expect(initialize.spawned).toBe(true);
    expect(initialize.argsHaveToken).toBe(false);
    expect(initialize.args).toContain('--await-initialize');
    expect(flagValue(initialize.args, '--mcp-config')).toBeUndefined();
    expect(initialize.stdinHasToken).toBe(true);
  });

  it.each([
    ['an unknown Claude Code', 2],
    ['an old Claude Code', 3],
    ...SDK_URL_SPELLINGS.map(
      ([label], i) => [`--sdk-url as ${label}`, 4 + i] as [string, number],
    ),
  ])('puts only an env reference on argv for %s', (_label, index) => {
    const fallback = results[index];
    expect(fallback.spawned).toBe(true);
    expect(fallback.argsHaveToken).toBe(false);
    expect(fallback.stdinHasToken).toBe(false);
    const config = flagValue(fallback.args, '--mcp-config');
    expect(config).toBeDefined();
    const parsed = JSON.parse(config as string) as {
      mcpServers: Record<string, { headers?: Record<string, string> }>;
    };
    expect(parsed.mcpServers['ptah'].headers).toEqual({
      Authorization: `\${${ENV_NAME}}`,
    });
    expect(fallback.envHoldsToken).toBe(true);
  });
});
