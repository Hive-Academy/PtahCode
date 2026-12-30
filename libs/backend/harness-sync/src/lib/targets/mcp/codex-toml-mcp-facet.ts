/**
 * The Codex MCP facet: `[mcp_servers.<name>]` tables in `~/.codex/config.toml`.
 *
 * Codex was the one CLI Ptah could spawn but never configure. It does not read
 * `.mcp.json`, so every server the marketplace "installed for codex" landed in
 * a file Codex ignores (defect 12).
 *
 * **Why marker blocks instead of a TOML round-trip.** `~/.codex/config.toml` is
 * a file the user owns and hand-edits: model preferences, sandbox policy,
 * profiles, comments explaining why. No TOML library in this repo's dependency
 * tree preserves comments, key order and formatting across a parse/serialize
 * cycle, so a round-trip would silently reformat the user's whole config the
 * first time Ptah installed one server. Instead every Ptah table is fenced:
 *
 *     # ptah:begin github
 *     [mcp_servers.github]
 *     command = "npx"
 *     # ptah:end github
 *
 * Writing replaces the bytes between one pair of markers and touches nothing
 * else; removing deletes them. Everything outside a fence is preserved
 * byte-for-byte, which is exactly what E18 asks for.
 *
 * Reading is a deliberately small scanner rather than a full TOML parser: it
 * needs to answer "which server names are declared, and what transport does
 * each use" for `listInstalled` and for foreign-entry detection. Values it
 * cannot interpret degrade to empty strings rather than throwing, because a
 * config it cannot fully parse must not make the whole reconcile fail.
 * {@link CodexTomlMcpFacet.inspect} names the entries that lost something this
 * way, so the Marketplace import can refuse them.
 */

import { existsSync, readFileSync } from 'fs';
import { readFile } from 'fs/promises';
import { join } from 'path';
import type {
  HarnessTargetId,
  McpInstallTarget,
  McpServerConfig,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { atomicWriteWithRetry } from '../../fs/atomic-write';
import {
  describeError,
  errorCode,
  withWindowsRetrySync,
} from '../../fs/windows-retry';
import { codexHomeConfigFile, type CodexHomeOptions } from './codex-home';
import { withMcpConfigLock } from './mcp-config-lock';
import type {
  IHarnessMcpFacet,
  McpFacetInspection,
  McpSourceStatus,
} from './mcp-facet.port';

const TABLE_PREFIX = 'mcp_servers.';

/**
 * Why a listed entry is not what Codex would run: `disabled` (`enabled = false`)
 * or `unsupported-setting` (the parsed config lost something it declares).
 */
export type CodexMcpEntryIssue = 'disabled' | 'unsupported-setting';

/** {@link McpFacetInspection} plus what the parsed configs do not carry. */
export interface CodexMcpInspection extends McpFacetInspection {
  /** By server key; present only when an entry has an issue. */
  issues?: ReadonlyMap<string, readonly CodexMcpEntryIssue[]>;
}

export function beginMarker(serverKey: string): string {
  return `# ptah:begin ${serverKey}`;
}

export function endMarker(serverKey: string): string {
  return `# ptah:end ${serverKey}`;
}

export interface CodexTomlMcpFacetOptions extends CodexHomeOptions {
  /**
   * Which of Codex's TWO config files this facet addresses. Defaults to
   * `'home'`, so every existing caller is unchanged.
   *
   * **Codex reads both, and MERGES them** — verified on codex-cli 0.150.1:
   * `codex mcp list` in a workspace holding `.codex/config.toml` printed that
   * file's server ALONGSIDE the home file's, and `codex doctor` went from
   * `MCP servers 1` to `2`. Its own documentation names both ("edit
   * `~/.codex/config.toml` or a project-scoped `.codex/config.toml`"); `codex
   * --help` and `codex doctor` mention only the home one, which is misleading.
   *
   * **A project-scoped file is honoured only for a TRUSTED project.** The same
   * probe in a fresh `git init` temp repo with no `[projects.'<path>']
   * trust_level = "trusted"` entry in the home config reported `MCP servers 1`
   * — the file was ignored, silently. Codex prompts for trust on first use, so
   * a workspace the user actually runs Codex in has it; a workspace they do not
   * is one where the entry costs nothing either way.
   *
   * Which scope to pick is a question about the SERVER, not about Codex: a
   * server the user INSTALLED is a machine-wide choice and belongs in `home`
   * (that is what the reconciler writes), while Ptah's own server is bound to
   * one workspace's Ptah process and belongs in `workspace` — which is also the
   * only scope that can be right when two Ptah windows are open on two folders,
   * since one home file holds one port.
   */
  scope?: 'home' | 'workspace';
  /**
   * Receives a warning when the legacy read fails for a reason other than a
   * missing file. Optional, so callers without a logger keep working.
   */
  logger?: Pick<Logger, 'warn'>;
}

export class CodexTomlMcpFacet implements IHarnessMcpFacet {
  readonly target: HarnessTargetId = 'codex';
  readonly mcpTarget: McpInstallTarget = 'codex';

  constructor(private readonly options: CodexTomlMcpFacetOptions = {}) {}

  private get scope(): 'home' | 'workspace' {
    return this.options.scope ?? 'home';
  }

  configRelPath(): string {
    return this.scope === 'home'
      ? '~/.codex/config.toml'
      : '.codex/config.toml';
  }

  configPath(workspaceRoot = ''): string | null {
    // `~/.codex` is the DEFAULT, not the rule: `CODEX_HOME` relocates the whole
    // directory and the config sits directly inside it. `codex-home.ts` is the
    // one place that decides, shared with `codex-project-trust.ts` so a write
    // and a trust read can never disagree about which file they mean.
    if (this.scope === 'home') return codexHomeConfigFile(this.options);
    if (workspaceRoot === '') return null;
    return join(workspaceRoot, '.codex', 'config.toml');
  }

  readAll(workspaceRoot = ''): Map<string, McpServerConfig> {
    return parseMcpServerTables(this.readFile(workspaceRoot));
  }

  /**
   * The servers the file declares, and whether the file could be read at all.
   *
   * Goes through {@link readStatus}, never {@link readFile}: the legacy reader
   * turns EACCES into an empty string, which would report an unreadable config
   * as one that declares nothing (N9). The scanner itself never fails, so a
   * readable file is always `ok`.
   *
   * **`ok` is "readable", not "fully understood".** {@link parseMcpServerTables}
   * skips lines and table headers it cannot interpret (see the file header),
   * so a present-but-exotic table can drop out of `servers` while the status
   * stays `ok`. A caller that turns this inventory into a policy decision must
   * not read "absent from `servers`" as "the user declared no such server".
   * Quoted-key tables are the known case; parsing them is PR 2 (C4b).
   *
   * **No empty-file re-read, unlike `JsonMcpFacet.inspect`.** Batch 4 leaves
   * this out on purpose:
   * - The home scope is one global file, not a per-workspace one a project
   *   tool rewrites on every save. Ptah's own writes to it are atomic
   *   (temp+rename). A torn write by the user's editor or by Codex is possible
   *   but rare, and it is accepted for PR 1.
   * - TOML robustness as a whole (quoted keys, partial tables) is Batch 18's
   *   job, and a torn-write rule belongs with it rather than half of it here.
   * - PR 1 reports Codex lanes as "not enforced", so no policy decision rests
   *   on an `ok`-and-empty answer from this facet yet.
   *
   * An empty file therefore reads as `ok` with no servers.
   */
  async inspect(workspaceRoot = ''): Promise<CodexMcpInspection> {
    const read = await this.readStatus(workspaceRoot);
    if (read.status !== 'ok') {
      return {
        status: read.status,
        ...(read.error === undefined ? {} : { error: read.error }),
        servers: new Map(),
      };
    }
    const { servers, issues } = parseCodexServers(read.text);
    return {
      status: 'ok',
      servers,
      ...(issues.size === 0 ? {} : { issues }),
    };
  }

  canonicalize(config: McpServerConfig): McpServerConfig {
    // TOML carries no transport key; `toConfig` infers `sse` from the URL, so
    // a round trip through the same renderer and parser is the honest answer.
    return (
      parseMcpServerTables(renderBlock('canonical', config)).get('canonical') ??
      config
    );
  }

  /** Server names declared OUTSIDE any Ptah marker block. */
  foreignServerKeys(workspaceRoot = ''): Set<string> {
    return foreignServerKeysIn(this.readFile(workspaceRoot));
  }

  /**
   * Read-modify-write under the config-file lock, like every other facet.
   *
   * `~/.codex/config.toml` has only one writer today, so the lock buys nothing
   * against a rival module — it buys the case two OPEN WORKSPACES already had:
   * this file is user-global while the workspace lock that guards a reconcile
   * is not, so two hosts could splice two different blocks over one snapshot.
   * One rule for all six MCP config files is also cheaper to keep true than an
   * exemption nobody can see from here (see `mcp-config-lock.ts`).
   */
  write(
    workspaceRoot: string,
    serverKey: string,
    config: McpServerConfig,
  ): Promise<void> {
    const path = this.configPath(workspaceRoot);
    if (path === null) {
      return Promise.reject(
        new Error('Workspace-scoped ~/.codex config needs an open workspace'),
      );
    }
    return withMcpConfigLock(path, async () => {
      const content = this.readFileForWrite(path);
      if (foreignServerKeysIn(content).has(serverKey)) {
        // Two tables with the same name is a TOML parse error, which would take
        // Codex down entirely. Refusing is the only safe answer; the target has
        // already classified this key as foreign and will report it.
        throw new Error(
          `${this.configRelPath()} already declares [mcp_servers.${serverKey}] outside Ptah's block`,
        );
      }
      this.writeFile(
        workspaceRoot,
        spliceOwnedBlock(content, serverKey, renderBlock(serverKey, config)),
      );
    });
  }

  remove(workspaceRoot: string, serverKey: string): Promise<void> {
    const path = this.configPath(workspaceRoot);
    if (path === null) return Promise.resolve();
    return withMcpConfigLock(path, async () => {
      const content = this.readFileForWrite(path);
      const next = spliceOwnedBlock(content, serverKey, null);
      if (next !== content) this.writeFile(workspaceRoot, next);
    });
  }

  /**
   * The read the write path uses: strict where {@link readFile} is lenient.
   *
   * Only ENOENT reads as '' (Codex never configured), so a write creates the
   * file. Any other failure is REFUSED: splicing one block into '' and writing
   * that back would drop the user's whole config — every other server, model
   * and sandbox setting. The message names the failure kind, never contents.
   */
  private readFileForWrite(path: string): string {
    try {
      return readFileSync(path, 'utf-8');
    } catch (error: unknown) {
      if (errorCode(error) === 'ENOENT') return '';
      this.options.logger?.warn(
        '[harness-sync] Codex MCP config unreadable; write refused',
        { scope: this.scope, code: errorCode(error) },
      );
      throw new Error(
        `Refusing to change ${this.configRelPath()}: the file exists but could not be read (${errorCode(error) ?? 'unknown error'}). Fix the file, then retry.`,
        { cause: error },
      );
    }
  }

  private readFile(workspaceRoot = ''): string {
    const path = this.configPath(workspaceRoot);
    if (path === null) return '';
    try {
      return readFileSync(path, 'utf-8');
    } catch (error: unknown) {
      // degradation-audit: optional-capability - a missing config.toml (Codex
      // never configured) reads as ''; other read failures are logged at warn
      // when a logger is passed and also read as ''. `inspect` reports them
      // through `readStatus` as status 'error'.
      if (errorCode(error) !== 'ENOENT') {
        this.options.logger?.warn(
          '[harness-sync] Codex MCP config unreadable',
          {
            scope: this.scope,
            code: errorCode(error),
          },
        );
      }
      return '';
    }
  }

  /**
   * Read the config file, keeping the reason a read failed.
   *
   * Only ENOENT is `missing` — a machine where Codex was never configured.
   * Every other failure (EACCES, EISDIR, a sharing violation) is `error`: the
   * file exists and its contents are unknown. A workspace-scoped facet with no
   * workspace has no file to read, which is `missing` too.
   */
  private async readStatus(workspaceRoot = ''): Promise<{
    status: McpSourceStatus;
    text: string;
    error?: string;
  }> {
    const path = this.configPath(workspaceRoot);
    if (path === null) return { status: 'missing', text: '' };
    try {
      return { status: 'ok', text: await readFile(path, 'utf-8') };
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return { status: 'missing', text: '' };
      return { status: 'error', text: '', error: describeError(error) };
    }
  }

  /**
   * Back up, then write atomically with the Windows retry (`fs/atomic-write.ts`).
   *
   * The backup is best-effort and the write is not: a `.bak` we could not take
   * is no reason to refuse to configure Codex, but a config that silently failed
   * to land because a scanner held the file open is exactly the E21 failure this
   * lib exists to survive.
   */
  private writeFile(workspaceRoot: string, content: string): void {
    const path = this.configPath(workspaceRoot);
    if (path === null) return;
    try {
      if (existsSync(path)) {
        const previous = withWindowsRetrySync(() => readFileSync(path));
        atomicWriteWithRetry(`${path}.bak`, previous);
      }
    } catch {
      /* best effort — temp+rename below is what protects the real file */
    }
    atomicWriteWithRetry(path, content);
  }
}

/** Server names `content` declares OUTSIDE any Ptah marker block. */
function foreignServerKeysIn(content: string): Set<string> {
  const owned = new Set(ownedServerKeys(content));
  const foreign = new Set<string>();
  for (const key of parseMcpServerTables(stripAllOwnedBlocks(content)).keys()) {
    if (!owned.has(key)) foreign.add(key);
  }
  return foreign;
}

// ------------------------------------------------------------------ rendering

/** Escape a value for a single-line TOML basic string. */
function tomlString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

function tomlStringArray(values: string[]): string {
  return `[${values.map(tomlString).join(', ')}]`;
}

/**
 * Render one fenced `[mcp_servers.<name>]` table.
 *
 * `env` and `headers` become sub-tables, which must come AFTER every scalar of
 * their parent table — in TOML a `[a.b]` header ends `[a]`, so a scalar written
 * below it would silently land in the sub-table.
 */
function renderBlock(serverKey: string, config: McpServerConfig): string {
  const lines = [beginMarker(serverKey), `[${TABLE_PREFIX}${serverKey}]`];

  if (config.type === 'stdio') {
    lines.push(`command = ${tomlString(config.command)}`);
    if (config.args !== undefined && config.args.length > 0) {
      lines.push(`args = ${tomlStringArray(config.args)}`);
    }
  } else {
    lines.push(`url = ${tomlString(config.url)}`);
  }

  if (config.type !== 'stdio') {
    const headers = config.headers;
    if (headers !== undefined && Object.keys(headers).length > 0) {
      lines.push('', `[${TABLE_PREFIX}${serverKey}.headers]`);
      for (const key of Object.keys(headers).sort()) {
        lines.push(`${key} = ${tomlString(headers[key])}`);
      }
    }
  }

  const env = config.env;
  if (env !== undefined && Object.keys(env).length > 0) {
    lines.push('', `[${TABLE_PREFIX}${serverKey}.env]`);
    for (const key of Object.keys(env).sort()) {
      lines.push(`${key} = ${tomlString(env[key])}`);
    }
  }

  lines.push(endMarker(serverKey));
  return lines.join('\n');
}

// -------------------------------------------------------------------- splicing

/** Server names that currently sit inside a Ptah marker block. */
export function ownedServerKeys(content: string): string[] {
  const keys: string[] = [];
  const pattern = /^# ptah:begin (\S+)\s*$/gm;
  let match: RegExpExecArray | null = pattern.exec(content);
  while (match !== null) {
    keys.push(match[1]);
    match = pattern.exec(content);
  }
  return keys;
}

/**
 * Replace the marker block for `serverKey` with `replacement`, or delete it
 * when `replacement` is `null`. Appends when no block exists yet.
 *
 * Line-based rather than regex-based over the whole file so a stray `#
 * ptah:begin` inside a user's multi-line string cannot make the splice swallow
 * unrelated content: an unterminated block is left exactly as found.
 */
export function spliceOwnedBlock(
  content: string,
  serverKey: string,
  replacement: string | null,
): string {
  const usesCrlf = content.includes('\r\n');
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const begin = lines.indexOf(beginMarker(serverKey));

  if (begin === -1) {
    if (replacement === null) return content;
    const body = trimTrailingBlank(lines);
    const next =
      body.length === 0 ? [replacement, ''] : [...body, '', replacement, ''];
    return restore(next.join('\n'), usesCrlf);
  }

  const end = lines.indexOf(endMarker(serverKey), begin);
  if (end === -1) return content; // Unterminated — refuse to guess where it ends.

  const before = lines.slice(0, begin);
  const after = lines.slice(end + 1);
  const merged =
    replacement === null
      ? [...before, ...after]
      : [...before, replacement, ...after];
  return restore(collapseBlankRun(merged).join('\n'), usesCrlf);
}

/** Every Ptah block removed, used to find the user's own tables. */
function stripAllOwnedBlocks(content: string): string {
  let result = content;
  for (const key of ownedServerKeys(content)) {
    result = spliceOwnedBlock(result, key, null);
  }
  return result;
}

function trimTrailingBlank(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  return out;
}

/** Two blank lines where a block used to be read as sloppy; one does not. */
function collapseBlankRun(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (
      line.trim() === '' &&
      out.length > 0 &&
      out[out.length - 1].trim() === ''
    ) {
      continue;
    }
    out.push(line);
  }
  return out;
}

function restore(content: string, usesCrlf: boolean): string {
  return usesCrlf ? content.replace(/\n/g, '\r\n') : content;
}

// --------------------------------------------------------------------- parsing

/** A value this reader does not interpret (a number, a multi-line string). */
const OPAQUE = Symbol('opaque TOML value');

type TomlTable = Map<string, unknown>;

/** One entry as declared, before it becomes a transport config. */
interface RawServer {
  readonly table: TomlTable;
  /** A line of the entry could not be read at all. */
  incomplete: boolean;
}

/** One TOML key: bare, basic-quoted or literal-quoted. */
const KEY = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')`;
const KEY_PATH = String.raw`${KEY}(?:\s*\.\s*${KEY})*`;
const KEY_RE = new RegExp(KEY, 'g');
const PAIR_RE = new RegExp(String.raw`^(${KEY_PATH})\s*=\s*([\s\S]+)$`);
const HEADER_LIKE_RE = new RegExp(String.raw`^\[{1,2}\s*(${KEY_PATH})\s*\]`);
const BARE_NAME_RE = /^[A-Za-z0-9_-]+$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Entry keys that can be left out without changing what the server is: how long
 * Codex waits for it, and when Codex asks before a tool call (Ptah asks by its
 * own rules). Any other key outside the ones `toConfig` reads is an issue.
 */
const INERT_KEYS = new Set([
  'type',
  'name',
  'description',
  'required',
  'startup_timeout_sec',
  'startup_timeout_ms',
  'tool_timeout_sec',
  'default_tools_approval_mode',
  'supports_parallel_tool_calls',
  'tools',
]);

/**
 * Extract every `[mcp_servers.<name>]` table from a TOML document.
 *
 * Recognises the subset Codex configs use in practice: single-line strings,
 * arrays of them (also over several lines), booleans, and `env`/`headers` as
 * sub-tables, inline tables or dotted keys. Anything else is skipped, so an
 * exotic entry still reports its NAME (which is what ownership and
 * `listInstalled` need) with a degraded config.
 */
export function parseMcpServerTables(
  content: string,
): Map<string, McpServerConfig> {
  return parseCodexServers(content).servers;
}

/** {@link parseMcpServerTables} plus which entries were degraded, and how. */
function parseCodexServers(content: string): {
  servers: Map<string, McpServerConfig>;
  issues: Map<string, CodexMcpEntryIssue[]>;
} {
  const raw = new Map<string, RawServer>();
  // Servers another header adds to in a spelling that is not reported as the
  // same name (`[mcp_servers.a.env] # note`, `[mcp_servers."a".env]`).
  const elsewhere = new Set<string>();
  let current: { entry: RawServer; path: string[] } | null = null;
  // Off after a statement that ran past its line and never closed. Trying the
  // same from every line below it would read a large broken file once per line.
  let spansLines = true;

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (line === '' || line.startsWith('#')) continue;

    if (line.startsWith('[')) {
      const header = /^\[([^\]]+)\]$/.exec(line);
      const table = header === null ? null : parseTableHeader(header[1]);
      const path = keyPath(HEADER_LIKE_RE.exec(line)?.[1] ?? '');
      if (path[0] === 'mcp_servers' && path[1] !== table?.server) {
        elsewhere.add(path[1]);
      }
      // A header that is not understood still ends the table above it.
      current = null;
      if (table === null) continue;
      const entry = raw.get(table.server) ?? {
        table: new Map(),
        incomplete: false,
      };
      raw.set(table.server, entry);
      current = { entry, path: table.sub === null ? [] : keyPath(table.sub) };
      continue;
    }

    const statement = readStatement(
      lines,
      index,
      spansLines ? lines.length : index + 1,
    );
    if (statement.text !== null) index = statement.end;
    else if (statement.end > index) spansLines = false;
    if (current === null) continue;
    const pair = PAIR_RE.exec(statement.text?.trim() ?? '');
    if (
      pair === null ||
      !setAt(
        current.entry.table,
        [...current.path, ...keyPath(pair[1])],
        parseValue(pair[2]),
      )
    ) {
      current.entry.incomplete = true;
    }
  }

  const servers = new Map<string, McpServerConfig>();
  const issues = new Map<string, CodexMcpEntryIssue[]>();
  for (const [name, entry] of raw) {
    servers.set(name, toConfig(entry.table));
    const found: CodexMcpEntryIssue[] = [];
    if (entry.table.get('enabled') === false) found.push('disabled');
    if (
      entry.incomplete ||
      elsewhere.has(name) ||
      !BARE_NAME_RE.test(name) ||
      losesSettings(entry.table)
    ) {
      found.push('unsupported-setting');
    }
    if (found.length > 0) issues.set(name, found);
  }
  return { servers, issues };
}

function parseTableHeader(
  header: string,
): { server: string; sub: string | null } | null {
  if (!header.startsWith(TABLE_PREFIX)) return null;
  const rest = header.slice(TABLE_PREFIX.length);
  if (rest === '') return null;
  const dot = rest.indexOf('.');
  if (dot === -1) return { server: rest, sub: null };
  return { server: rest.slice(0, dot), sub: rest.slice(dot + 1) };
}

/** The names of a dotted key, unquoted. */
function keyPath(text: string): string[] {
  return (text.match(KEY_RE) ?? []).map((key) => {
    if (key.startsWith("'")) return key.slice(1, -1);
    return key.startsWith('"') ? (parseBasicString(key) ?? key) : key;
  });
}

/** Set a value at a dotted path. False when the path crosses a non-table. */
function setAt(table: TomlTable, path: string[], value: unknown): boolean {
  let target = table;
  for (const key of path.slice(0, -1)) {
    const next = target.get(key) ?? new Map<string, unknown>();
    if (!(next instanceof Map)) return false;
    target.set(key, next);
    target = next;
  }
  target.set(path[path.length - 1], value);
  return true;
}

/**
 * The statement that starts at `start`, without comments, and its last line.
 *
 * An array, an inline table or a triple-quoted string can span lines, up to
 * the line `limit`. The text is `null` when it never closes: the caller then
 * skips that one line, so a broken value cannot hide the tables below it.
 */
function readStatement(
  lines: string[],
  start: number,
  limit: number,
): { text: string | null; end: number } {
  const kept: string[] = [];
  let quote = '';
  let depth = 0;
  for (let index = start; index < limit; index++) {
    const line = lines[index];
    let end = line.length;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote !== '') {
        if (ch === '\\' && quote.startsWith('"')) i++;
        else if (line.startsWith(quote, i)) {
          i += quote.length - 1;
          // A triple-quoted string may end in one or two quotes of its own.
          if (quote.length === 3) while (line[i + 1] === ch) i++;
          quote = '';
        }
        continue;
      }
      if (ch === '#') {
        end = i;
        break;
      }
      if (ch === '"' || ch === "'") {
        quote = line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        i += quote.length - 1;
      } else if (ch === '[' || ch === '{') depth++;
      else if (ch === ']' || ch === '}') depth--;
    }
    kept.push(line.slice(0, end));
    if (quote.length === 1) return { text: null, end: index };
    if (quote === '' && depth <= 0)
      return { text: kept.join('\n'), end: index };
  }
  return { text: null, end: limit - 1 };
}

function toConfig(table: TomlTable): McpServerConfig {
  const env = recordFrom(table.get('env'));
  const command = table.get('command');

  if (typeof command === 'string') {
    const args = table.get('args');
    return {
      type: 'stdio',
      command,
      ...(Array.isArray(args) ? { args: args.filter(isString) } : {}),
      ...(env === undefined ? {} : { env }),
    };
  }

  const url = table.get('url');
  // Two spellings of the same thing: Ptah's marker blocks write `headers`,
  // while Codex's own config (and `codex-runtime`'s writer) uses
  // `http_headers`. A native entry read without the second one loses its
  // authentication, and an import would record it unauthenticated.
  const headers = {
    ...(recordFrom(table.get('headers')) ?? {}),
    ...(recordFrom(table.get('http_headers')) ?? {}),
    ...(bearerHeader(table) ?? {}),
  };
  const urlValue = typeof url === 'string' ? url : '';
  return {
    type: urlValue.includes('/sse') ? 'sse' : 'http',
    url: urlValue,
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
    ...(env === undefined ? {} : { env }),
  };
}

/**
 * `bearer_token_env_var = "NAME"` as the header Codex sends for it, or `null`
 * when it is absent or cannot be written that way (a name `${NAME}` does not
 * accept, or an `Authorization` header declared beside it).
 */
function bearerHeader(table: TomlTable): Record<string, string> | null {
  const name = table.get('bearer_token_env_var');
  if (!isString(name) || !ENV_NAME_RE.test(name)) return null;
  for (const key of ['headers', 'http_headers']) {
    const declared = Object.keys(recordFrom(table.get(key)) ?? {});
    if (declared.some((header) => header.toLowerCase() === 'authorization')) {
      return null;
    }
  }
  return { Authorization: `Bearer \${${name}}` };
}

/** Whether {@link toConfig} drops something that changes what the server is. */
function losesSettings(table: TomlTable): boolean {
  const remote = !table.has('command');
  for (const [key, value] of table) {
    switch (key) {
      case 'command':
        if (!isString(value)) return true;
        break;
      case 'url':
        if (!isString(value) || !remote) return true;
        break;
      case 'args':
        if (!remote && Array.isArray(value) && value.every(isString)) break;
        return true;
      case 'env':
        if (!isStringTable(value)) return true;
        break;
      case 'headers':
      case 'http_headers':
        if (!isStringTable(value) || !remote) return true;
        break;
      case 'bearer_token_env_var':
        if (!remote || bearerHeader(table) === null) return true;
        break;
      case 'enabled':
        if (typeof value !== 'boolean') return true;
        break;
      default:
        if (!INERT_KEYS.has(key)) return true;
    }
  }
  return false;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isStringTable(value: unknown): boolean {
  return value instanceof Map && [...value.values()].every(isString);
}

/** The string values of a table, or `undefined` when it has none. */
function recordFrom(source: unknown): Record<string, string> | undefined {
  if (!(source instanceof Map)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of source as TomlTable) {
    if (isString(value)) out[key] = value;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/** Deeper values are {@link OPAQUE}: a server entry nests one level or two. */
const MAX_VALUE_DEPTH = 16;

/**
 * A single-line string, a boolean, an array or an inline table of a statement
 * whose comments are already gone; {@link OPAQUE} for anything else.
 */
function parseValue(raw: string, depth = 0): unknown {
  if (depth > MAX_VALUE_DEPTH) return OPAQUE;
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value.startsWith('"')) return parseBasicString(value) ?? OPAQUE;
  if (value.startsWith("'")) {
    return /^'[^'\n]*'$/.test(value) ? value.slice(1, -1) : OPAQUE;
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    return splitTopLevel(value.slice(1, -1)).map((part) =>
      parseValue(part, depth + 1),
    );
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const table: TomlTable = new Map();
    for (const part of splitTopLevel(value.slice(1, -1))) {
      const pair = PAIR_RE.exec(part.trim());
      if (pair === null) return OPAQUE;
      if (!setAt(table, keyPath(pair[1]), parseValue(pair[2], depth + 1))) {
        return OPAQUE;
      }
    }
    return table;
  }
  return OPAQUE;
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
  '"': '"',
  '\\': '\\',
};

/** A whole basic string, or `undefined` when it is not exactly one. */
function parseBasicString(value: string): string | undefined {
  let out = '';
  for (let i = 1; i < value.length; i++) {
    const ch = value[i];
    if (ch === '"') return i === value.length - 1 ? out : undefined;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i++;
    const simple = SIMPLE_ESCAPES[value[i]];
    if (simple !== undefined) {
      out += simple;
      continue;
    }
    const digits = value[i] === 'u' ? 4 : value[i] === 'U' ? 8 : 0;
    const hex = value.slice(i + 1, i + 1 + digits);
    if (digits === 0 || !/^[0-9A-Fa-f]+$/.test(hex) || hex.length !== digits) {
      return undefined;
    }
    const code = parseInt(hex, 16);
    if (code > 0x10ffff) return undefined;
    out += String.fromCodePoint(code);
    i += digits;
  }
  return undefined;
}

/** Split an array or inline-table body on its own commas. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote !== null) {
      if (ch === '\\' && quote === '"') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts.filter((part) => part.trim() !== '');
}
