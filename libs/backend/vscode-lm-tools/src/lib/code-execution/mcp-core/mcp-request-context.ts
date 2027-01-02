/**
 * MCP request-scoped context.
 *
 * An MCP tool call carries the identity of the session that made it via the
 * URL path (`/session/{id}`, decoded to `request._callerSessionId` by the HTTP
 * handler). Path-resolving tools must resolve a relative path against THAT
 * session's workspace — not the process-global active folder — otherwise a call
 * from one workspace silently reads another when several are open.
 *
 * The MCP server and PtahAPI are process-wide singletons with no per-call
 * parameters, so we thread the caller session through an AsyncLocalStorage.
 * Each `tools/call` runs inside `runWithMcpRequestContext`, and the workspace
 * resolver reads the caller session back via `getCallerSessionId`. Because
 * AsyncLocalStorage is per-async-context, concurrent tool calls from different
 * sessions never clobber each other's context.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { McpToolProfile, ExternalOwnerKey } from '@ptah-extension/shared';
import type {
  McpCallerBinding,
  McpCallerCapability,
} from '@ptah-extension/platform-core';

/** Data carried for the lifetime of a single MCP tool call. */
export interface McpRequestContext {
  /** tabId or realSessionId of the session that issued this tool call. */
  readonly callerSessionId?: string;
  /**
   * Workspace root the caller DECLARED via the `/workspace/{root}` URL segment
   * (decoded to `request._callerWorkspaceRoot` by the HTTP handler). This is
   * the identity channel for external callers (Claude Code, Codex, Cursor
   * reading `{ws}/.mcp.json`) that have no Ptah session id and would otherwise
   * be anonymous by construction.
   */
  readonly callerWorkspaceRoot?: string;
  /**
   * Spawned-agent id from the `/agent/{id}` URL segment (decoded to
   * `request._callerAgentId` by the HTTP handler, then normalised by
   * `resolveMcpCaller`: an empty or whitespace-only id is absent). The only
   * identity a spawned CLI agent has; `ptah_agent_report` attributes a report
   * to it and to nothing else.
   */
  readonly callerAgentId?: string;
  /** Effective tool profile resolved from the transport-owned URL field. */
  readonly callerToolProfile?: McpToolProfile;
  /**
   * Credential binding the HTTP gate accepted. Absent for in-process and
   * stdio calls, which stay privileged. Later checks read this value.
   */
  readonly callerBinding?: McpCallerBinding;
  /** Canonical agent cwd checked against open folders and their worktrees. */
  readonly validatedSpawnRoot?: string;
  /**
   * Workspace the HOST recorded for the calling session, looked up by the
   * dispatcher. Never the root the caller declared.
   */
  readonly callerSessionRoot?: string;
  /** Privilege copied from the binding. Absent means privileged. */
  readonly callerCapability?: McpCallerCapability;
  /** Authenticated HTTP connection owner, stamped by the transport. */
  readonly externalOwner?: ExternalOwnerKey;
  /**
   * Aborted when the caller stops waiting for this call (the HTTP connection
   * closed before the reply). Copied from the transport-owned
   * `request._abortSignal`; long-running tools stop on it.
   */
  readonly signal?: AbortSignal;
}

const storage = new AsyncLocalStorage<McpRequestContext>();

/** Coding is the default both inside an unprofiled call and outside MCP. */
export function getCallerToolProfile(): McpToolProfile {
  return storage.getStore()?.callerToolProfile ?? 'coding';
}

/**
 * Run `fn` with `context` bound as the current MCP request context. The context
 * is visible to every async operation started within `fn` (across awaits) and
 * is torn down automatically when `fn` settles.
 */
export function runWithMcpRequestContext<T>(
  context: McpRequestContext,
  fn: () => T,
): T {
  return storage.run(context, fn);
}

/**
 * Captures the context of the in-flight call and returns a function that runs
 * code inside it. For callbacks that leave this async context, such as calls
 * from a `node:vm` realm: without its identity a chat session would be treated
 * as an unknown caller.
 */
export function captureMcpRequestContext(): <T>(fn: () => T) => T {
  const context = storage.getStore();
  return (fn) => (context === undefined ? fn() : storage.run(context, fn));
}

/**
 * The caller session id of the in-flight MCP tool call, or `undefined` when not
 * running inside `runWithMcpRequestContext` (e.g. the stdio/CLI path or an
 * internal call).
 */
export function getCallerSessionId(): string | undefined {
  return storage.getStore()?.callerSessionId;
}

/**
 * The workspace root the in-flight MCP tool call declared in its URL, or
 * `undefined` when the caller declared none (bare URL) or when not running
 * inside `runWithMcpRequestContext`.
 */
export function getCallerWorkspaceRoot(): string | undefined {
  return storage.getStore()?.callerWorkspaceRoot;
}

/** Pin a search provider to the directory that passed the navigation check. */
export function withCheckedSearchRoot<T>(
  root: string | undefined,
  search: () => T,
): T {
  return root === undefined
    ? search()
    : storage.run({ ...storage.getStore(), callerWorkspaceRoot: root }, search);
}

/**
 * The spawned-agent id of the in-flight MCP tool call, or `undefined` when the
 * URL named no agent or when not running inside `runWithMcpRequestContext`.
 */
export function getCallerAgentId(): string | undefined {
  return storage.getStore()?.callerAgentId;
}

/** Credential binding of the in-flight call, if the HTTP gate stamped one. */
export function getCallerBinding(): McpCallerBinding | undefined {
  return storage.getStore()?.callerBinding;
}

/**
 * Only the dispatcher validates an agent's working directory. The credential
 * alone records where it ran, which can include a caller-selected directory.
 */
export function getCallerSpawnRoot(): string | undefined {
  const context = storage.getStore();
  return context?.callerBinding?.kind === 'agent'
    ? context.validatedSpawnRoot
    : undefined;
}

/**
 * The roots the host recorded for the in-flight caller, beside its open
 * folders: a lane's validated working directory, then the workspace of the
 * calling session. Every read tool that checks a path takes the caller's own
 * roots from here. A root the caller only declared is never included. The
 * first entry is the base of a relative path. Empty off an MCP call.
 */
export function getCallerReadRoots(): readonly string[] {
  return [getCallerSpawnRoot(), storage.getStore()?.callerSessionRoot].filter(
    (root): root is string => root !== undefined && root.trim() !== '',
  );
}

export function getAuthenticatedExternalOwner(): ExternalOwnerKey | undefined {
  return storage.getStore()?.externalOwner;
}

/**
 * Privilege of the in-flight call. Absent (in-process, stdio, or outside a
 * tool call) is privileged.
 */
export function getCallerCapability(): McpCallerCapability {
  return storage.getStore()?.callerCapability ?? 'privileged';
}

/**
 * The abort signal of the in-flight MCP tool call, or `undefined` when the
 * transport supplied none or when not running inside `runWithMcpRequestContext`.
 */
export function getRequestAbortSignal(): AbortSignal | undefined {
  return storage.getStore()?.signal;
}

/**
 * Whether an MCP tool call is currently in flight.
 *
 * `getCallerSessionId()` and `getCallerWorkspaceRoot()` both return `undefined`
 * for two very different callers: an ANONYMOUS MCP call (a `tools/call` whose
 * URL carried neither `/workspace/{root}` nor `/session/{id}`) and a call that
 * is not MCP at all (webview RPC, a file watcher, the indexer warm-up, the
 * stdio/CLI path). Only the first is ambiguous about which workspace it means;
 * the second legitimately has no caller identity and must keep resolving
 * through the platform provider.
 *
 * The AsyncLocalStorage store itself is the discriminator: every `tools/call`
 * runs inside `runWithMcpRequestContext`, which binds a store even when both
 * fields are absent, and nothing else binds one (TASK_2026_364 Batch D).
 */
export function isMcpRequestInFlight(): boolean {
  return storage.getStore() !== undefined;
}
