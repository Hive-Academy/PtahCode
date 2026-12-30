/**
 * What a JSON MCP entry says that the parsed `McpServerConfig` cannot (#1503).
 *
 * The facets keep only a transport, a command or URL, and string maps. That is
 * right for a list, but an import would then run something else than the file
 * declares: a server its CLI has turned off, a command without its working
 * directory, a tool filter that is gone. This reads the raw entries and names
 * those cases, so the scan reports them as blockers.
 */

import { readFileSync } from 'fs';
import { hashMcpConfig, jsonToConfig } from '@ptah-extension/harness-sync';
import type {
  McpImportBlockerCode,
  McpServerConfig,
} from '@ptah-extension/shared';

type EntryIssue = Extract<
  McpImportBlockerCode,
  'disabled' | 'unsupported-setting'
>;

/** Issues by server key; a key with none is absent. */
export type CliMcpEntryIssues = ReadonlyMap<string, readonly EntryIssue[]>;

/** Where a file declares servers, and which of them it turns off by name. */
export interface RawServerMaps {
  /** `mcpServers` maps; a later one wins, as in the reader. */
  readonly maps: readonly unknown[];
  readonly disabledKeys: ReadonlySet<string>;
}

/** The `type` values the shared parser maps onto the same transport. */
const KNOWN_TYPES = new Set([
  'stdio',
  'local',
  'remote',
  'http',
  'streamable-http',
  'streamable_http',
  'streamableHttp',
  'sse',
]);

/** Settings that change what runs, how it signs in, or which tools it offers. */
const MEANINGFUL_SETTINGS = [
  'cwd',
  'envFile',
  'headersHelper',
  'enabledTools',
  'disabledTools',
  'includeTools',
  'excludeTools',
];

/** The one root `mcpServers` map of agy, Copilot and Cursor. */
export function rootServerMaps(root: Record<string, unknown>): RawServerMaps {
  return { maps: [root['mcpServers']], disabledKeys: new Set() };
}

/**
 * Claude Code's user map, then the maps of the open project, which also lists
 * the servers the user turned off there (`disabledMcpServers`).
 */
export function claudeServerMaps(
  root: Record<string, unknown>,
  isOpenProject: (folder: string) => boolean,
): RawServerMaps {
  const maps: unknown[] = [root['mcpServers']];
  const disabledKeys = new Set<string>();
  const projects = isPlainObject(root['projects']) ? root['projects'] : {};
  for (const [folder, project] of Object.entries(projects)) {
    if (!isPlainObject(project) || !isOpenProject(folder)) continue;
    maps.push(project['mcpServers']);
    const disabled = project['disabledMcpServers'];
    if (!Array.isArray(disabled)) continue;
    for (const key of disabled) {
      if (typeof key === 'string') disabledKeys.add(key);
    }
  }
  return { maps, disabledKeys };
}

/** {@link jsonEntryIssues} for a small config file, read again as a whole. */
export function readJsonEntryIssues(
  configPath: string,
  servers: ReadonlyMap<string, McpServerConfig>,
  mapsOf: (root: Record<string, unknown>) => RawServerMaps,
): CliMcpEntryIssues {
  if (servers.size === 0) return new Map();
  const root = readRoot(configPath);
  return jsonEntryIssues(
    servers,
    root === null ? { maps: [], disabledKeys: new Set() } : mapsOf(root),
  );
}

/**
 * The issues of every server a reader reported, from the maps it stands in.
 *
 * The raw entry is matched by content, not by key alone: when the file changed
 * between two reads, or the entry cannot be found again, what the entry says is
 * unknown and it is reported as not importable.
 */
export function jsonEntryIssues(
  servers: ReadonlyMap<string, McpServerConfig>,
  { maps, disabledKeys }: RawServerMaps,
): CliMcpEntryIssues {
  const issues = new Map<string, readonly EntryIssue[]>();
  for (const [serverKey, config] of servers) {
    const raw = findRawEntry(maps, serverKey, config);
    const found: EntryIssue[] = [];
    if (disabledKeys.has(serverKey) || (raw !== null && isDisabled(raw))) {
      found.push('disabled');
    }
    if (raw === null || hasUnsupportedSetting(raw)) {
      found.push('unsupported-setting');
    }
    if (found.length > 0) issues.set(serverKey, found);
  }
  return issues;
}

function readRoot(configPath: string): Record<string, unknown> | null {
  try {
    const text = readFileSync(configPath, 'utf-8').replace(/^\uFEFF/, '');
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    // degradation-audit: reported - every server of the file is then listed
    // with a blocker, so an entry nobody could check is never imported.
    return null;
  }
}

function findRawEntry(
  maps: readonly unknown[],
  serverKey: string,
  config: McpServerConfig,
): Record<string, unknown> | null {
  const wanted = hashMcpConfig(config);
  let found: Record<string, unknown> | null = null;
  for (const map of maps) {
    if (!isPlainObject(map)) continue;
    const entry = map[serverKey];
    if (!isPlainObject(entry)) continue;
    found = hashMcpConfig(jsonToConfig(entry)) === wanted ? entry : null;
  }
  return found;
}

function isDisabled(raw: Record<string, unknown>): boolean {
  return raw['disabled'] === true || raw['enabled'] === false;
}

/** Whether the parsed config dropped or changed something the entry declares. */
function hasUnsupportedSetting(raw: Record<string, unknown>): boolean {
  const type = raw['type'];
  return (
    ![type, raw['command']].every(isAbsentOr(isString)) ||
    (isString(type) && !KNOWN_TYPES.has(type)) ||
    ![raw['disabled'], raw['enabled']].every(isAbsentOr(isBoolean)) ||
    !isAbsentOr(isStringArray)(raw['args']) ||
    ![raw['env'], raw['environment'], raw['headers']].every(
      isAbsentOr(isStringMap),
    ) ||
    MEANINGFUL_SETTINGS.some((key) => !isEmptySetting(raw[key])) ||
    !allowsEveryTool(raw['tools'])
  );
}

/** Copilot writes `tools: ["*"]` for "no filter"; anything else is a filter. */
function allowsEveryTool(tools: unknown): boolean {
  if (tools === undefined || tools === null || tools === '*') return true;
  return Array.isArray(tools) && tools.includes('*');
}

function isEmptySetting(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

function isAbsentOr(
  check: (value: unknown) => boolean,
): (value: unknown) => boolean {
  return (value) => value === undefined || value === null || check(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(isString);
}

function isStringMap(value: unknown): boolean {
  return isPlainObject(value) && Object.values(value).every(isString);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
