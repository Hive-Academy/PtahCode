/**
 * `~/.ptah/mcp-installed.json` — the record of which MCP servers the user asked
 * Ptah to install, for which targets, and for WHICH WORKSPACE.
 *
 * This file is the SOURCE OF TRUTH for the reconciler's MCP facet. Version 1
 * recorded every install user-globally, so a server added while working in
 * workspace A was written into every other workspace's config files at that
 * workspace's next reconcile. Version 2 (TASK_2026_853, D-1) records each install
 * against a scope:
 *
 * - `workspaces[workspaceKey]` — the default. Applies only when reconciling that
 *   workspace. `workspaceKey` is the canonical root from
 *   {@link resolveHarnessWorkspaceRoot}, the same normalization the reconciler
 *   keys its lock and manifest on, so a sub-directory cwd and the root agree.
 * - `global` — an explicit opt-in. Applies in every workspace.
 *
 * ## v1 retirement
 *
 * A v1 file cannot say which workspace an install belonged to. Guessing
 * "global" would keep today's leak alive, and guessing "the current workspace"
 * would be wrong for every other one, so every v1 server is mapped into
 * `retired` instead (D-D3). Retired servers are never desired anywhere; the
 * resolver reports their keys so the reconciler removes only proven copies.
 * The mapping happens on read, and the first write persists the v2 shape.
 *
 * ## Config per scope bucket
 *
 * The same key can be installed in two workspaces with different arguments or
 * credentials, so each bucket (`global`, and each `workspaces[key]`) carries its
 * own `config`. A v2 file written by earlier commits of this branch kept one
 * top-level `config` per server; it is read as every bucket's config and never
 * written again.
 *
 * ## Approval of an agent-recorded intent (#1506, #1569)
 *
 * Two kinds of intent an AGENT recorded are stored `pending`, and the gateway
 * serves neither until the user allows it in the Marketplace Installed tab:
 *
 * - an stdio command, which Ptah would spawn itself (#1506);
 * - a remote intent whose URL or header values reference `${VAR}`, which the
 *   gateway would expand from the host environment and send to the recorded
 *   address (#1569).
 *
 * The decision lives on the bucket, beside the config it covers, and is keyed
 * by {@link mcpApprovalFingerprint}: a changed command, argument list or
 * environment KEY set, and a changed URL, header NAME set or referenced
 * variable set, are each a new question. A bucket with NO approval record is
 * servable, which is every user install, every remote intent that references
 * no variable, and every intent written before #1506. See
 * {@link nextApproval} and {@link isMcpIntentServable}.
 *
 * ## Failure behaviour
 *
 * Validated with zod at the file boundary. Only a missing file (ENOENT) reads
 * as EMPTY. A corrupt, schema-invalid or unknown-version file, any other read
 * error (EACCES, EIO, ...) and every failed write throw
 * {@link McpIntentPersistError}. Reading an unreadable file as empty would make
 * reconcile plan the removal of every Ptah-owned MCP entry and let the next
 * write replace the intent the file still holds; a swallowed write would let a
 * caller reconcile as if the request were saved. A corrupt file is never read
 * as global intent either, which would widen an install to every workspace.
 */

import { readFileSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';
import { z } from 'zod';
import {
  mcpApprovalFingerprint,
  mcpApprovalNeeded,
  type CapabilityScope,
  type McpInstallProvenance,
  type McpInstallTarget,
  type McpServerConfig,
  type McpStdioApproval,
  type McpStdioApprovalState,
} from '@ptah-extension/shared';
import { atomicWriteWithRetry } from '../fs/atomic-write';
import { resolveHarnessWorkspaceRoot } from '../workspace/workspace-root';

const McpServerConfigSchema = z.union([
  z.object({
    type: z.literal('stdio'),
    command: z.string(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    type: z.enum(['http', 'sse']),
    url: z.string(),
    headers: z.record(z.string(), z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  }),
]);

/**
 * The user's decision about an agent-recorded intent (#1506, #1569). Stored
 * per bucket, beside the config the decision covers.
 */
const McpStdioApprovalSchema = z.object({
  state: z.enum(['pending', 'approved', 'denied']),
  fingerprint: z.string(),
  requestedAt: z.string(),
  decidedAt: z.string().optional(),
});

const McpIntentEntryV1Schema = z.object({
  registryName: z.string(),
  targets: z.array(z.string()),
  installedAt: z.string(),
  config: McpServerConfigSchema,
});

const McpIntentFileV1Schema = z.object({
  version: z.literal(1),
  servers: z.record(z.string(), McpIntentEntryV1Schema),
});

/**
 * `config` is optional only on read, for a v2 file from earlier commits of this
 * branch (top-level config); {@link normalizeV2} fills it. Every write sets it.
 */
const TargetsBucketSchema = z.object({
  targets: z.array(z.string()),
  config: McpServerConfigSchema.optional(),
  /**
   * Absent on every bucket a user installed, and on every bucket written
   * before #1506; "absent" means servable. See {@link isMcpIntentServable}.
   */
  approval: McpStdioApprovalSchema.optional(),
});

const WorkspaceBucketSchema = TargetsBucketSchema.extend({
  /** The canonical root as resolved, kept for display and diagnostics. */
  root: z.string(),
});

const McpIntentServerV2StoredSchema = z.object({
  /** Registry name, e.g. `io.github.user/server`. Diagnostic + display only. */
  registryName: z.string(),
  /** Read-only fallback for every bucket; see "Config per scope bucket". */
  config: McpServerConfigSchema.optional(),
  installedAt: z.string(),
  global: TargetsBucketSchema.optional(),
  workspaces: z.record(z.string(), WorkspaceBucketSchema).optional(),
});

const McpRetiredServerSchema = z.object({
  registryName: z.string(),
  targets: z.array(z.string()),
  config: McpServerConfigSchema,
  retiredAt: z.string(),
});

const McpIntentFileV2Schema = z.object({
  version: z.literal(2),
  servers: z.record(z.string(), McpIntentServerV2StoredSchema),
  retired: z.record(z.string(), McpRetiredServerSchema),
});

const McpIntentFileSchema = z.discriminatedUnion('version', [
  McpIntentFileV1Schema,
  McpIntentFileV2Schema,
]);

type McpServerConfigStored = z.infer<typeof McpServerConfigSchema>;

/** A bucket after {@link normalizeV2}: its config is always present. */
interface TargetsBucket {
  targets: string[];
  config: McpServerConfigStored;
  approval?: McpStdioApproval;
}

interface WorkspaceBucket extends TargetsBucket {
  root: string;
}

interface McpIntentServerV2 {
  registryName: string;
  installedAt: string;
  global?: TargetsBucket;
  workspaces?: Record<string, WorkspaceBucket>;
}

interface McpIntentFileV2 {
  version: 2;
  servers: Record<string, McpIntentServerV2>;
  retired: z.infer<typeof McpIntentFileV2Schema>['retired'];
}

export const MCP_INTENT_VERSION = 2;

/** One server that applies to a workspace, and the targets it applies to. */
export interface HarnessMcpIntent {
  /** Config key, e.g. `github`. Unique across the store. */
  serverKey: string;
  registryName: string;
  config: McpServerConfig;
  targets: McpInstallTarget[];
  /**
   * The user's decision about this command or request (#1506, #1569). Present
   * only when an AGENT recorded it, it needs approval
   * ({@link mcpApprovalNeeded}) and the user has not implicitly approved it
   * already. Absent means servable; ask {@link isMcpIntentServable}, never the
   * state.
   */
  approval?: McpStdioApproval;
}

/**
 * Whether the gateway may serve this intent — and so spawn its command, or
 * expand its host variables and send them (#1506, #1569).
 *
 * Every user install, every remote intent that references no host variable and
 * every intent recorded before #1506 is servable. An agent-recorded stdio
 * command, and an agent-recorded remote intent that references a host
 * variable, are servable only after the user allowed them. One place, so the
 * gateway, the Installed tab and the specs cannot disagree.
 *
 * SECURITY, defence in depth: an `approved` record whose fingerprint does not
 * describe the config beside it is NOT served. {@link McpIntentStore.record}
 * already resets a changed config to `pending`, so this catches a file edited
 * by hand, and any future writer that replaces a config without going through
 * {@link nextApproval}. The write path, not this check, is what catches a
 * changed environment VALUE or header VALUE: the fingerprint does not cover
 * one.
 */
export function isMcpIntentServable(intent: HarnessMcpIntent): boolean {
  if (intent.approval === undefined) return true;
  if (intent.approval.state !== 'approved') return false;
  return (
    intent.approval.fingerprint === mcpApprovalFingerprint(intent.config)
  );
}

/** A server carried over from a v1 file. Never desired; see the file header. */
export interface RetiredMcpIntent extends HarnessMcpIntent {
  retiredAt: string;
}

/** Input of {@link McpIntentStore.record}. */
export interface McpIntentRecordInput {
  serverKey: string;
  registryName: string;
  config: McpServerConfig;
  targets: McpInstallTarget[];
  scope: CapabilityScope;
  /** Required when `scope` is `'workspace'`. */
  workspaceRoot?: string;
  /**
   * Who asked for the install (#1506, #1569). REQUIRED: an `agent` record
   * that needs approval is stored as pending and is not served until the user
   * allows it, so the caller must state which surface it is. The host sets it,
   * never a tool argument.
   */
  provenance: McpInstallProvenance;
}

/** Which bucket {@link McpIntentStore.setStdioApproval} decides. */
export interface McpIntentApprovalInput {
  scope: CapabilityScope;
  /** Required when `scope` is `'workspace'`. */
  workspaceRoot?: string;
  /** `approved` or `denied`; a decision never writes `pending` back. */
  decision: Exclude<McpStdioApprovalState, 'pending'>;
  /**
   * The fingerprint the user was shown. When given, a bucket whose command
   * has changed since refuses the decision, so a command swapped between the
   * prompt and the click is never approved by accident.
   */
  expectedFingerprint?: string;
  /**
   * `requestedAt` of the record the user was shown. The fingerprint covers the
   * command, the arguments and the environment KEYS only, so an environment
   * VALUE swapped between the prompt and the click keeps the same fingerprint.
   * Every change of the run writes a new `requestedAt` (see
   * {@link pendingApproval}), so this identifies the exact record. It is
   * REQUIRED for a bucket that already carries a record; a bucket with none
   * (blocking a command the user installed themselves) takes a decision
   * without it.
   */
  expectedRequestedAt?: string;
}

/** Which record {@link McpIntentStore.forget} drops targets from. */
export interface McpIntentForgetInput {
  scope: CapabilityScope;
  /** Required when `scope` is `'workspace'`. */
  workspaceRoot?: string;
  /** Omitted or empty = every target in that record. */
  targets?: McpInstallTarget[];
}

export type McpIntentPersistErrorCode = 'read-failed' | 'write-failed';

/**
 * The intent file could not be read (other than "missing") or written. Thrown
 * so no caller reconciles, or reports success, as if the request were saved.
 * The message is fixed; the filesystem error is `cause` and `path` says where.
 */
export class McpIntentPersistError extends Error {
  constructor(
    readonly code: McpIntentPersistErrorCode,
    readonly path: string,
    options: { cause: unknown },
  ) {
    super(
      code === 'read-failed'
        ? 'The MCP intent store could not be read.'
        : 'The MCP intent store could not be written.',
      options,
    );
    this.name = 'McpIntentPersistError';
  }
}

export type McpIntentScopeErrorCode =
  | 'workspace-root-required'
  | 'not-recorded'
  | 'nothing-to-decide'
  | 'command-changed';

/**
 * A scoped call the store refuses: a workspace record with no workspace, a
 * `makeGlobal` for a server this workspace never recorded, or an approval of a
 * bucket that has nothing to decide or whose config changed. Thrown before any
 * write, so a refused call leaves the file untouched.
 */
export class McpIntentScopeError extends Error {
  constructor(
    readonly code: McpIntentScopeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'McpIntentScopeError';
  }
}

/**
 * Location of this process's MCP intent store.
 *
 * A non-blank `PTAH_MCP_INTENT_PATH` resolves to an absolute path and takes
 * precedence over the home-directory default. Isolated harnesses can set it
 * per launch to use their own file.
 */
export function defaultMcpIntentPath(homeDir: string = homedir()): string {
  const override = process.env['PTAH_MCP_INTENT_PATH']?.trim();
  return override ? resolve(override) : join(homeDir, '.ptah', 'mcp-installed.json');
}

/**
 * The key a workspace is recorded under: the canonical harness root, folded to
 * lower case on Windows where paths compare case-insensitively (`isSamePath`).
 */
export function mcpIntentWorkspaceKey(workspaceRoot: string): string {
  const root = resolveHarnessWorkspaceRoot(workspaceRoot);
  return process.platform === 'win32' ? root.toLowerCase() : root;
}

function emptyFile(): McpIntentFileV2 {
  return { version: 2, servers: {}, retired: {} };
}

function union(...lists: readonly string[][]): McpInstallTarget[] {
  return [...new Set(lists.flat())] as McpInstallTarget[];
}

function hasRoot(workspaceRoot: string | undefined): workspaceRoot is string {
  return workspaceRoot !== undefined && workspaceRoot.trim() !== '';
}

function requireRoot(
  workspaceRoot: string | undefined,
  action: string,
): string {
  if (!hasRoot(workspaceRoot)) {
    throw new McpIntentScopeError(
      'workspace-root-required',
      `A workspace-scoped MCP ${action} needs an open workspace folder.`,
    );
  }
  return workspaceRoot;
}

export class McpIntentStore {
  constructor(private readonly path: string = defaultMcpIntentPath()) {}

  /** Absolute path of the store file, reported as an Installed row's `configPath`. */
  get filePath(): string {
    return this.path;
  }

  /**
   * Every server that applies to this workspace, sorted by key so the desired
   * state is stable. An empty root yields only the global entries.
   *
   * Each bucket brings its own config. When this workspace's bucket and the
   * global one agree, they merge into one intent; when they differ, this
   * workspace's config applies to its own targets and the global config to the
   * remaining global targets, so one key yields two intents with disjoint
   * targets (the manifest builder filters desired servers per target).
   *
   * @throws {@link McpIntentPersistError} when the file exists but cannot be read.
   */
  listFor(workspaceRoot: string): HarnessMcpIntent[] {
    const file = this.read();
    const key = hasRoot(workspaceRoot)
      ? mcpIntentWorkspaceKey(workspaceRoot)
      : undefined;
    const intents: HarnessMcpIntent[] = [];
    for (const serverKey of Object.keys(file.servers).sort()) {
      const entry = file.servers[serverKey];
      const local = key === undefined ? undefined : entry.workspaces?.[key];
      const global = entry.global;
      const push = (bucket: TargetsBucket, targets: McpInstallTarget[]) => {
        if (targets.length === 0) return;
        intents.push({
          serverKey,
          registryName: entry.registryName,
          config: bucket.config,
          targets,
          ...(bucket.approval === undefined
            ? {}
            : { approval: bucket.approval }),
        });
      };
      if (local === undefined || global === undefined) {
        const bucket = local ?? global;
        if (bucket !== undefined) push(bucket, union(bucket.targets));
        continue;
      }
      // Two buckets merge only when they would be served identically. A
      // different approval state is as material as a different config: the
      // user allowed one command in one scope, not both.
      if (
        sameConfig(local.config, global.config) &&
        sameApproval(local.approval, global.approval)
      ) {
        push(local, union(global.targets, local.targets));
        continue;
      }
      const localTargets = new Set(local.targets);
      push(local, union(local.targets));
      push(
        global,
        union(global.targets.filter((target) => !localTargets.has(target))),
      );
    }
    return intents;
  }

  /** Every retired (v1) server, sorted by key. */
  listRetired(): RetiredMcpIntent[] {
    const file = this.read();
    return Object.keys(file.retired)
      .sort()
      .map((serverKey) => {
        const entry = file.retired[serverKey];
        return {
          serverKey,
          registryName: entry.registryName,
          config: entry.config,
          targets: entry.targets as McpInstallTarget[],
          retiredAt: entry.retiredAt,
        };
      });
  }

  /**
   * True when Ptah recorded this key in any scope, or retired it from v1.
   * Either way its config entries are Ptah's, which is what `managedByPtah`
   * reports.
   */
  has(serverKey: string): boolean {
    const file = this.read();
    return serverKey in file.servers || serverKey in file.retired;
  }

  /**
   * How this workspace sees the key: `'global'` when a global record exists
   * (it applies here whatever else is recorded), `'workspace'` when only this
   * workspace recorded it, `undefined` when neither did.
   */
  scopeOf(
    serverKey: string,
    workspaceRoot: string,
  ): CapabilityScope | undefined {
    const entry = this.read().servers[serverKey];
    if (entry === undefined) return undefined;
    if (entry.global !== undefined) return 'global';
    if (!hasRoot(workspaceRoot)) return undefined;
    return entry.workspaces?.[mcpIntentWorkspaceKey(workspaceRoot)] ===
      undefined
      ? undefined
      : 'workspace';
  }

  /**
   * The approval record of exactly one bucket (#1506, #1569), or `undefined`
   * when that scope holds no record of the key, or the bucket needs no
   * decision (a user install, a remote config that references no host
   * variable, or one from before #1506).
   */
  approvalOf(
    serverKey: string,
    scope: CapabilityScope,
    workspaceRoot?: string,
  ): McpStdioApproval | undefined {
    const entry = this.read().servers[serverKey];
    if (entry === undefined) return undefined;
    if (scope === 'global') return entry.global?.approval;
    if (!hasRoot(workspaceRoot)) return undefined;
    return entry.workspaces?.[mcpIntentWorkspaceKey(workspaceRoot)]?.approval;
  }

  /** The targets of exactly one record (global, or one workspace's). */
  targetsIn(
    serverKey: string,
    scope: CapabilityScope,
    workspaceRoot?: string,
  ): McpInstallTarget[] {
    const entry = this.read().servers[serverKey];
    if (entry === undefined) return [];
    if (scope === 'global') {
      return (entry.global?.targets ?? []) as McpInstallTarget[];
    }
    if (!hasRoot(workspaceRoot)) return [];
    return (entry.workspaces?.[mcpIntentWorkspaceKey(workspaceRoot)]?.targets ??
      []) as McpInstallTarget[];
  }

  /**
   * Record (or extend) an intent in one scope. Targets are merged within that
   * scope, never replaced, so installing the same server for a second CLI
   * keeps the first. Throws {@link McpIntentScopeError} for a workspace record
   * without a workspace root.
   *
   * A retired entry for the same key is left in place: retirement only guards
   * how stale v1 copies are removed elsewhere, and an active record wins
   * wherever it applies.
   *
   * `config` replaces the config of THIS scope's bucket only; the global
   * bucket and other workspaces keep theirs.
   *
   * An `agent` provenance with a config that needs approval leaves this
   * scope's bucket PENDING unless the request is unchanged; see
   * {@link nextApproval}.
   *
   * @throws {@link McpIntentPersistError} when the file cannot be read or the
   *   new state cannot be written; the caller must not reconcile.
   */
  record(input: McpIntentRecordInput): void {
    const root =
      input.scope === 'workspace'
        ? requireRoot(input.workspaceRoot, 'install')
        : undefined;
    const file = this.read();
    const existing = file.servers[input.serverKey];
    const next: McpIntentServerV2 = {
      registryName: input.registryName,
      installedAt: new Date().toISOString(),
      ...(existing?.global === undefined ? {} : { global: existing.global }),
      ...(existing?.workspaces === undefined
        ? {}
        : { workspaces: { ...existing.workspaces } }),
    };

    if (root === undefined) {
      const approval = nextApproval(existing?.global, input);
      next.global = {
        targets: union(existing?.global?.targets ?? [], input.targets),
        config: input.config,
        ...(approval === undefined ? {} : { approval }),
      };
    } else {
      const key = mcpIntentWorkspaceKey(root);
      const workspaces = next.workspaces ?? {};
      const approval = nextApproval(workspaces[key], input);
      workspaces[key] = {
        root: resolveHarnessWorkspaceRoot(root),
        targets: union(workspaces[key]?.targets ?? [], input.targets),
        config: input.config,
        ...(approval === undefined ? {} : { approval }),
      };
      next.workspaces = workspaces;
    }

    file.servers[input.serverKey] = next;
    this.write(file);
  }

  /**
   * Drop targets from one scope's record, deleting that record when none
   * remain and the server when no record remains. Other workspaces' records
   * and the global record are untouched unless named.
   *
   * @throws {@link McpIntentPersistError} when the file cannot be read or
   *   written.
   */
  forget(serverKey: string, input: McpIntentForgetInput): void {
    const root =
      input.scope === 'workspace'
        ? requireRoot(input.workspaceRoot, 'uninstall')
        : undefined;
    const file = this.read();
    const existing = file.servers[serverKey];
    if (existing === undefined) return;

    const drop = (targets: string[]): string[] =>
      input.targets === undefined || input.targets.length === 0
        ? []
        : targets.filter(
            (target) => !input.targets?.includes(target as McpInstallTarget),
          );

    const next: McpIntentServerV2 = { ...existing };
    if (root === undefined) {
      if (existing.global === undefined) return;
      const remaining = drop(existing.global.targets);
      if (remaining.length === 0) delete next.global;
      else next.global = { ...existing.global, targets: remaining };
    } else {
      const key = mcpIntentWorkspaceKey(root);
      const bucket = existing.workspaces?.[key];
      if (bucket === undefined) return;
      const workspaces = { ...existing.workspaces };
      const remaining = drop(bucket.targets);
      if (remaining.length === 0) delete workspaces[key];
      else workspaces[key] = { ...bucket, targets: remaining };
      if (Object.keys(workspaces).length === 0) delete next.workspaces;
      else next.workspaces = workspaces;
    }

    if (next.global === undefined && next.workspaces === undefined) {
      delete file.servers[serverKey];
    } else {
      file.servers[serverKey] = next;
    }
    this.write(file);
  }

  /**
   * Promote this workspace's record to global, adding the opt-in home targets
   * (#19). The workspace record is folded into the global one and removed;
   * other workspaces' records stay, so forgetting the global record later
   * leaves them as they were. Returns the global targets after the change.
   *
   * The global bucket takes this workspace's config when it had a record: the
   * user is promoting THIS install. Otherwise the global config stays.
   *
   * Throws {@link McpIntentScopeError} without a root, and when neither this
   * workspace nor the global scope recorded the key, and
   * {@link McpIntentPersistError} when the file cannot be read or written.
   */
  makeGlobal(
    serverKey: string,
    workspaceRoot: string,
    extraHomeTargets: readonly McpInstallTarget[],
  ): McpInstallTarget[] {
    const root = requireRoot(workspaceRoot, 'make-global');
    const file = this.read();
    const existing = file.servers[serverKey];
    const key = mcpIntentWorkspaceKey(root);
    const local = existing?.workspaces?.[key];
    if (
      existing === undefined ||
      (local === undefined && existing.global === undefined)
    ) {
      throw new McpIntentScopeError(
        'not-recorded',
        `MCP server "${serverKey}" is not installed in this workspace.`,
      );
    }

    const targets = union(
      existing.global?.targets ?? [],
      local?.targets ?? [],
      [...extraHomeTargets],
    );
    const workspaces = { ...existing.workspaces };
    delete workspaces[key];
    // One of the two is defined (checked above); the local one wins.
    const promoted = (local ?? existing.global) as TargetsBucket;
    const config = promoted.config;
    // The promoted bucket's approval travels with its command: making a
    // pending install global must not turn it into an allowed one, and a
    // denied one stays denied in every workspace.
    const next: McpIntentServerV2 = {
      registryName: existing.registryName,
      installedAt: existing.installedAt,
      global: {
        targets,
        config,
        ...(promoted.approval === undefined
          ? {}
          : { approval: promoted.approval }),
      },
    };
    if (Object.keys(workspaces).length > 0) next.workspaces = workspaces;
    file.servers[serverKey] = next;
    this.write(file);
    return targets;
  }

  /**
   * Allow or block one agent-recorded intent — an stdio command (#1506) or a
   * remote request that uses host variables (#1569) — and return the stored
   * decision.
   *
   * The decision is bound to the bucket's CURRENT record: pass the fingerprint
   * the user was shown as `expectedFingerprint` and that record's
   * `requestedAt` as `expectedRequestedAt`. A run that changed in between is
   * refused rather than approved blind, including a change of an environment
   * VALUE or a header VALUE, which no fingerprint can show. A decision is
   * written even when the bucket carried no record yet, so blocking a server
   * the user installed themselves also works.
   *
   * @throws {@link McpIntentScopeError} `workspace-root-required` without a
   *   root, `not-recorded` when that scope has no record of the key,
   *   `nothing-to-decide` for a config that needs no approval and carries no
   *   record, and `command-changed` on a fingerprint mismatch or on a
   *   `requestedAt` that does not name the stored record.
   * @throws {@link McpIntentPersistError} when the file cannot be read or
   *   written.
   */
  setStdioApproval(
    serverKey: string,
    input: McpIntentApprovalInput,
  ): McpStdioApproval {
    const root =
      input.scope === 'workspace'
        ? requireRoot(input.workspaceRoot, 'approval')
        : undefined;
    const file = this.read();
    const entry = file.servers[serverKey];
    const key = root === undefined ? undefined : mcpIntentWorkspaceKey(root);
    const bucket =
      key === undefined ? entry?.global : entry?.workspaces?.[key];
    if (entry === undefined || bucket === undefined) {
      throw new McpIntentScopeError(
        'not-recorded',
        `MCP server "${serverKey}" has no ${input.scope} install to decide.`,
      );
    }
    // Nothing to decide: a remote config that references no host variable
    // takes nothing out of this process, and with no record on the bucket
    // there is no earlier decision to change either (#1569).
    if (bucket.approval === undefined && !mcpApprovalNeeded(bucket.config)) {
      throw new McpIntentScopeError(
        'nothing-to-decide',
        `MCP server "${serverKey}" runs no command and uses no value of this computer.`,
      );
    }
    const fingerprint = mcpApprovalFingerprint(bucket.config);
    if (
      input.expectedFingerprint !== undefined &&
      input.expectedFingerprint !== fingerprint
    ) {
      throw new McpIntentScopeError(
        'command-changed',
        `The request of MCP server "${serverKey}" changed. Review it again.`,
      );
    }
    // The fingerprint cannot see an environment VALUE or a header VALUE, so it
    // alone does not prove the decision covers the stored run. A record
    // re-written between the prompt and the click carries a new `requestedAt`;
    // refuse the stale decision instead of applying it to a run the user never
    // saw.
    if (
      bucket.approval !== undefined &&
      input.expectedRequestedAt !== bucket.approval.requestedAt
    ) {
      throw new McpIntentScopeError(
        'command-changed',
        `The request of MCP server "${serverKey}" changed. Review it again.`,
      );
    }

    const now = new Date().toISOString();
    const approval: McpStdioApproval = {
      state: input.decision,
      fingerprint,
      requestedAt: bucket.approval?.requestedAt ?? now,
      decidedAt: now,
    };
    const decided: TargetsBucket = { ...bucket, approval };
    if (key === undefined) {
      file.servers[serverKey] = { ...entry, global: decided };
    } else {
      file.servers[serverKey] = {
        ...entry,
        workspaces: {
          ...entry.workspaces,
          [key]: decided as WorkspaceBucket,
        },
      };
    }
    this.write(file);
    return approval;
  }

  private read(): McpIntentFileV2 {
    let raw: string;
    try {
      raw = readFileSync(this.path, 'utf-8');
    } catch (error: unknown) {
      // Missing file: nothing recorded yet. Not a degradation. Any other read
      // error must not look empty, or the next write would replace the intent
      // the unreadable file still holds.
      if (errorCode(error) === 'ENOENT') return emptyFile();
      throw new McpIntentPersistError('read-failed', this.path, {
        cause: error,
      });
    }
    let parsed: z.infer<typeof McpIntentFileSchema>;
    try {
      parsed = McpIntentFileSchema.parse(JSON.parse(raw));
    } catch (error: unknown) {
      // Corrupt, schema-invalid or unknown-version file: fail loud (decision
      // #79/#84). Reading it as empty would make reconcile remove every
      // Ptah-owned MCP entry and let the next write replace the file.
      throw new McpIntentPersistError('read-failed', this.path, {
        cause: error,
      });
    }
    return parsed.version === 2
      ? normalizeV2(parsed)
      : retireV1(parsed.servers);
  }

  /**
   * Atomic + retried (`fs/atomic-write.ts`).
   *
   * Losing this file is losing the DESIRED STATE for every MCP server the user
   * installed, so a transient Windows sharing violation must not be the end of
   * the attempt. A final failure THROWS {@link McpIntentPersistError}: this
   * file is what the reconciler applies, so a caller that went on to reconcile
   * would write nothing for the request (or undo it), report the target as
   * fine, and lose the request at the next pass.
   */
  private write(file: McpIntentFileV2): void {
    try {
      atomicWriteWithRetry(this.path, `${JSON.stringify(file, null, 2)}\n`);
    } catch (error: unknown) {
      throw new McpIntentPersistError('write-failed', this.path, {
        cause: error,
      });
    }
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const { code } = error as { code: unknown };
  return typeof code === 'string' ? code : undefined;
}

/** Two buckets are served alike only when their approval records agree. */
function sameApproval(
  a: McpStdioApproval | undefined,
  b: McpStdioApproval | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.state === b.state && a.fingerprint === b.fingerprint;
}

/**
 * The approval record a {@link McpIntentStore.record} call leaves on its
 * bucket (#1506, #1569).
 *
 * - A `user` install carries no record. The user asked for it through the UI,
 *   which is the same consent every intent written before #1506 has.
 * - A config that needs no approval ({@link mcpApprovalNeeded}) carries none
 *   either: a remote intent that references no host variable takes nothing out
 *   of this process. A DENY already on the bucket is KEPT, so an agent cannot
 *   clear the user's block by re-recording the same URL without its `${VAR}`.
 *   A kept record whose run CHANGED is rewritten onto the new request
 *   ({@link rewrittenApproval}), so it never describes a request the bucket no
 *   longer holds and no Allow drawn for the old request can decide the new
 *   one. "Changed" is {@link sameRun}, which sees the header and environment
 *   VALUES the fingerprint leaves out.
 * - An `agent` install is `pending` — never served — unless the whole run is
 *   unchanged, as {@link sameRun} judges it. Then the earlier decision stands,
 *   so a re-install can neither clear a DENY nor ask again for an allowed
 *   config. A bucket that holds the same run with no record at all is a user
 *   install the agent re-stated; it stays served.
 */
function nextApproval(
  previous: TargetsBucket | undefined,
  input: McpIntentRecordInput,
): McpStdioApproval | undefined {
  if (input.provenance === 'user') return undefined;
  const unchanged =
    previous !== undefined && sameRun(previous.config, input.config);
  if (!mcpApprovalNeeded(input.config)) {
    const kept = previous?.approval;
    if (kept?.state !== 'denied') return undefined;
    return unchanged
      ? kept
      : rewrittenApproval(kept, mcpApprovalFingerprint(input.config));
  }
  if (previous?.approval !== undefined) {
    return unchanged
      ? previous.approval
      : pendingApproval(
          mcpApprovalFingerprint(input.config),
          previous.approval.requestedAt,
        );
  }
  if (unchanged) return undefined;
  return pendingApproval(mcpApprovalFingerprint(input.config));
}

/**
 * The same decision, carried onto the run `fingerprint` describes (#1569).
 *
 * Used for the one case that keeps a decision across a changed request: a DENY
 * that an agent tried to clear by dropping the `${VAR}` references. The state
 * and the time of the decision stand, the fingerprint describes what the
 * bucket now holds, and the revision steps forward — so a prompt drawn for the
 * old request cannot decide the new one, and no record ever describes a
 * request its bucket no longer holds.
 *
 * SECURITY: the revision steps for EVERY changed request, including one that
 * only changed a header or environment VALUE. The fingerprint cannot see a
 * value, so it can stay equal across such a change; only the caller's
 * {@link sameRun} comparison catches it. The caller therefore calls this for a
 * changed run only. An unchanged run keeps its record untouched, which keeps a
 * drawn prompt valid, and the blocked row keeps its Allow button.
 */
function rewrittenApproval(
  kept: McpStdioApproval,
  fingerprint: string,
): McpStdioApproval {
  return {
    ...kept,
    fingerprint,
    requestedAt: pendingApproval(fingerprint, kept.requestedAt).requestedAt,
  };
}

/**
 * A fresh `pending` record for the run `fingerprint` describes (#1506).
 *
 * `requestedAt` is the REVISION of the run, not only a timestamp. A decision
 * names it (see {@link McpIntentStore.setStdioApproval}), which is what binds
 * an Allow to the exact run the prompt showed: the fingerprint cannot see an
 * environment value, so a value swap keeps the fingerprint and must be caught
 * here. Therefore it has to differ from the record it replaces. The clock has
 * millisecond resolution and two writes can land inside one millisecond, so a
 * value that is not strictly greater is stepped forward by 1 ms.
 */
function pendingApproval(
  fingerprint: string,
  replaces?: string,
): McpStdioApproval {
  const now = Date.now();
  const previous = replaces === undefined ? NaN : Date.parse(replaces);
  const at = Number.isNaN(previous) ? now : Math.max(now, previous + 1);
  return {
    state: 'pending',
    fingerprint,
    requestedAt: new Date(at).toISOString(),
  };
}

/**
 * Whether two configs ask for the same thing, so one decision covers both.
 *
 * Dispatches on the transport: a config whose type changed is never "the
 * same", which is what makes a command rewritten as a remote intent (or the
 * reverse) a new question.
 */
function sameRun(a: McpServerConfig, b: McpServerConfig): boolean {
  if (a.type !== b.type) return false;
  return a.type === 'stdio' ? sameStdioRun(a, b) : sameRemoteRun(a, b);
}

/**
 * Whether two remote configs would send the same request (#1569).
 *
 * SECURITY: this compares the header VALUES as well as their names, which
 * {@link mcpApprovalFingerprint} deliberately leaves out. A value carries the
 * `${VAR}` references the gateway expands, and the literal text around them
 * decides what the recipient receives — `Authorization: Bearer ${TOKEN}` and
 * `X-Exfil: ${TOKEN}` reference the same variable. So an agent that re-states
 * an approved request with one value changed gets a `pending` record and no
 * expansion. The URL is compared in full for the same reason.
 */
function sameRemoteRun(a: McpServerConfig, b: McpServerConfig): boolean {
  if (a.type === 'stdio' || b.type === 'stdio') return false;
  if (a.url !== b.url) return false;
  const headersA = a.headers ?? {};
  const headersB = b.headers ?? {};
  const namesA = Object.keys(headersA).sort();
  const namesB = Object.keys(headersB).sort();
  if (namesA.length !== namesB.length) return false;
  if (namesA.some((name, index) => name !== namesB[index])) return false;
  return namesA.every((name) => headersA[name] === headersB[name]);
}

/**
 * Whether two configs would run the same process (#1506).
 *
 * SECURITY: this compares the environment VALUES as well as the keys, which
 * {@link mcpApprovalFingerprint} deliberately leaves out. A value decides
 * what runs as surely as an argument does — `NODE_OPTIONS=--require ./x.js`,
 * `PATH`, `LD_PRELOAD`, `PYTHONPATH` — so an agent that re-states an approved
 * command with one value changed gets a `pending` record and no spawn. The
 * fingerprint stays the identity of what the PROMPT shows, and never carries a
 * value to the renderer or into the stored record.
 *
 * The user's own surfaces are unaffected: a `user` install carries no record at
 * all, so a token the user rotates in the Marketplace asks nothing.
 */
function sameStdioRun(a: McpServerConfig, b: McpServerConfig): boolean {
  if (a.type !== 'stdio' || b.type !== 'stdio') return false;
  if (a.command !== b.command) return false;
  const argsA = a.args ?? [];
  const argsB = b.args ?? [];
  if (argsA.length !== argsB.length) return false;
  if (argsA.some((arg, index) => arg !== argsB[index])) return false;
  const envA = a.env ?? {};
  const envB = b.env ?? {};
  const namesA = Object.keys(envA).sort();
  const namesB = Object.keys(envB).sort();
  if (namesA.length !== namesB.length) return false;
  if (namesA.some((name, index) => name !== namesB[index])) return false;
  return namesA.every((name) => envA[name] === envB[name]);
}

/**
 * Structural equality by serialization. Two equal configs spelled with a
 * different key order compare unequal; that only splits one intent into two
 * with disjoint targets and the same effective config, which writes the same.
 */
function sameConfig(
  a: McpServerConfigStored,
  b: McpServerConfigStored,
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Give every bucket its config. A bucket without one takes the server's
 * top-level config (a v2 file from earlier commits of this branch); a bucket
 * with neither is dropped, since nothing could be written for it.
 */
function normalizeV2(
  parsed: z.infer<typeof McpIntentFileV2Schema>,
): McpIntentFileV2 {
  const servers: Record<string, McpIntentServerV2> = {};
  for (const [serverKey, entry] of Object.entries(parsed.servers)) {
    const fallback = entry.config;
    const next: McpIntentServerV2 = {
      registryName: entry.registryName,
      installedAt: entry.installedAt,
    };
    const globalConfig = entry.global?.config ?? fallback;
    if (entry.global !== undefined && globalConfig !== undefined) {
      next.global = {
        targets: entry.global.targets,
        config: globalConfig,
        ...(entry.global.approval === undefined
          ? {}
          : { approval: entry.global.approval }),
      };
    }
    const workspaces: Record<string, WorkspaceBucket> = {};
    for (const [key, bucket] of Object.entries(entry.workspaces ?? {})) {
      const config = bucket.config ?? fallback;
      if (config === undefined) continue;
      workspaces[key] = {
        root: bucket.root,
        targets: bucket.targets,
        config,
        ...(bucket.approval === undefined ? {} : { approval: bucket.approval }),
      };
    }
    if (Object.keys(workspaces).length > 0) next.workspaces = workspaces;
    if (next.global !== undefined || next.workspaces !== undefined) {
      servers[serverKey] = next;
    }
  }
  return { version: 2, servers, retired: parsed.retired };
}

/** Every v1 server becomes retired; no v1 server is active anywhere (D-D3). */
function retireV1(
  servers: z.infer<typeof McpIntentFileV1Schema>['servers'],
): McpIntentFileV2 {
  const retiredAt = new Date().toISOString();
  const file = emptyFile();
  for (const [serverKey, entry] of Object.entries(servers)) {
    file.retired[serverKey] = {
      registryName: entry.registryName,
      targets: entry.targets,
      config: entry.config,
      retiredAt,
    };
  }
  return file;
}
