/**
 * The encrypted secret envelope of one imported MCP server (issue #1503).
 *
 * An import reads a server out of another CLI's config, where a header or an
 * environment entry may hold a literal credential. That value must not land in
 * `~/.ptah/mcp-installed.json`, which is plain JSON: it is stored here, in the
 * host's encrypted secret store, and the intent records only a
 * `ptah-secret:<kind>.<name>` reference ({@link MCP_SECRET_REFERENCE_PREFIX} in
 * `@ptah-extension/shared`).
 *
 * One envelope per record, in the provider-key slot that
 * {@link mcpImportSecretSlot} names:
 *
 *     { "env": { "API_KEY": "..." }, "header": { "Authorization": "..." } }
 *
 * The slot id is dotted, so `isSdkAuthSecretKey` classifies it as connector
 * data: writing one never re-initializes an SDK adapter or ends a live session.
 *
 * SECURITY: the envelope is only ever read back by the owner of that server
 * key. The MCP gateway resolves references for an INTENT with exactly that key
 * and asks for no other slot, so a config file of another tool cannot name its
 * way to a stored value.
 */

import { createHash } from 'crypto';
import { NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES } from '@ptah-extension/platform-core';
import {
  mcpSecretReference,
  parseMcpSecretReference,
  type CapabilityScope,
  type McpServerConfig,
} from '@ptah-extension/shared';

/** Slot prefix of an import envelope, declared as connector (non-auth) data. */
export const MCP_IMPORT_SECRET_PREFIX =
  NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES.mcpImport;

/**
 * The encrypted values of one server. Both maps hold VALUES only: the keys are
 * the environment/header names the intent references.
 */
export interface McpImportSecretEnvelope {
  readonly env?: Readonly<Record<string, string>>;
  readonly header?: Readonly<Record<string, string>>;
}

/** The provider-key slots an envelope is stored in. */
export interface McpImportSecretSlots {
  getProviderKey(id: string): Promise<string | undefined>;
  setProviderKey(id: string, value: string): Promise<void>;
  deleteProviderKey(id: string): Promise<void>;
}

/**
 * Slot id of one server's envelope.
 *
 * The identity is the bucket, not the key alone: `global`, or a workspace's
 * own record (`workspace.<hash of the canonical workspace key>`). Two
 * workspaces can hold the same server key with different credentials, and a
 * shared slot would make the second import change what the first workspace
 * resolves.
 *
 * The workspace key is hashed because it is a path and may hold dots, like the
 * server key: joined as text, two different pairs could give one id. The fixed
 * length keeps the parts apart, and no path reaches a log that names the slot.
 *
 * @throws when a workspace record is asked for without its workspace key. The
 *   global slot belongs to another record and is never the answer.
 */
export function mcpImportSecretSlot(
  serverKey: string,
  scope: CapabilityScope = 'global',
  workspaceKey?: string,
): string {
  if (scope !== 'workspace') {
    return `${MCP_IMPORT_SECRET_PREFIX}global.${serverKey}`;
  }
  if (workspaceKey === undefined || workspaceKey === '') {
    throw new Error('A workspace MCP secret slot needs a workspace key.');
  }
  const workspace = createHash('sha256').update(workspaceKey).digest('hex');
  return `${MCP_IMPORT_SECRET_PREFIX}workspace.${workspace}.${serverKey}`;
}

/** One envelope over another: the later map wins per name. */
export function mergeMcpImportEnvelopes(
  base: McpImportSecretEnvelope,
  over: McpImportSecretEnvelope,
): McpImportSecretEnvelope {
  const merge = (
    a: Readonly<Record<string, string>> | undefined,
    b: Readonly<Record<string, string>> | undefined,
  ): Record<string, string> | undefined => {
    const merged = { ...(a ?? {}), ...(b ?? {}) };
    return Object.keys(merged).length === 0 ? undefined : merged;
  };
  const env = merge(base.env, over.env);
  const header = merge(base.header, over.header);
  return {
    ...(env === undefined ? {} : { env }),
    ...(header === undefined ? {} : { header }),
  };
}

/** Whether an envelope holds anything. */
export function isEmptyEnvelope(envelope: McpImportSecretEnvelope): boolean {
  return (
    Object.keys(envelope.env ?? {}).length === 0 &&
    Object.keys(envelope.header ?? {}).length === 0
  );
}

/**
 * Move every literal secret of a config into an envelope and leave a reference
 * in its place.
 *
 * Only an empty value is kept as written. The config always comes from another
 * tool's file, so a value that LOOKS like a `ptah-secret:` reference is stored
 * as the literal text it is: only this function creates references. No value
 * holds a `${VAR}`: the scan refuses such an entry before it gets here.
 */
export function extractMcpSecrets(config: McpServerConfig): {
  config: McpServerConfig;
  secrets: McpImportSecretEnvelope;
} {
  const env: Record<string, string> = {};
  const header: Record<string, string> = {};
  const move = (
    values: Record<string, string> | undefined,
    into: Record<string, string>,
    kind: 'env' | 'header',
  ): Record<string, string> | undefined => {
    if (values === undefined) return undefined;
    const kept: Record<string, string> = {};
    for (const [name, value] of Object.entries(values)) {
      if (value !== '') {
        into[name] = value;
        kept[name] = mcpSecretReference(kind, name);
      } else {
        kept[name] = value;
      }
    }
    return kept;
  };
  const keptEnv = move(config.env, env, 'env');
  const base = {
    ...config,
    ...(keptEnv === undefined ? {} : { env: keptEnv }),
  };
  const next: McpServerConfig =
    base.type === 'stdio'
      ? base
      : {
          ...base,
          headers: move(base.headers, header, 'header') ?? base.headers,
        };
  return {
    config: next,
    secrets: {
      ...(Object.keys(env).length === 0 ? {} : { env }),
      ...(Object.keys(header).length === 0 ? {} : { header }),
    },
  };
}

/**
 * The config with every secret reference replaced by its stored value, or
 * `null` when one of them is not in the envelope.
 *
 * `null` is the "not servable" answer, never a config with a hole: a header
 * left as the literal `ptah-secret:header.Authorization` would be sent to the
 * upstream as if it were a credential.
 */
export function resolveMcpSecretReferences(
  config: McpServerConfig,
  envelope: McpImportSecretEnvelope,
): McpServerConfig | null {
  const resolveMap = (
    values: Record<string, string> | undefined,
  ): Record<string, string> | undefined | null => {
    if (values === undefined) return undefined;
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(values)) {
      const ref = parseMcpSecretReference(value);
      if (ref === null) {
        out[name] = value;
        continue;
      }
      const stored =
        ref.kind === 'env'
          ? envelope.env?.[ref.name]
          : envelope.header?.[ref.name];
      if (stored === undefined) return null;
      out[name] = stored;
    }
    return out;
  };
  const env = resolveMap(config.env);
  if (env === null) return null;
  const base = { ...config, ...(env === undefined ? {} : { env }) };
  if (base.type === 'stdio') return base;
  const header = resolveMap(base.headers);
  if (header === null) return null;
  return { ...base, headers: header ?? base.headers };
}

/**
 * Reads, writes and deletes the envelopes of one host's secret store.
 *
 * An absent slot reader means the host cannot keep secrets: an import that
 * needs one is refused by {@link write} rather than silently leaving the
 * literal value in the intent file.
 */
export class McpImportSecretStore {
  constructor(private readonly slots?: McpImportSecretSlots) {}

  /** Whether this host can store an imported secret. */
  get available(): boolean {
    return this.slots !== undefined;
  }

  /**
   * The stored envelope of one record, or `{}`.
   *
   * A workspace record reads its own envelope over the global one of the same
   * key, so its own values win. A promotion to global moves the envelope with
   * the record ({@link copyToGlobal}). A missing or
   * unparseable record reads as empty: the caller then reports the references
   * as unresolved instead of serving a half-filled request.
   */
  async read(
    serverKey: string,
    scope: CapabilityScope = 'global',
    workspaceKey?: string,
  ): Promise<McpImportSecretEnvelope> {
    const global = await this.readSlot(
      mcpImportSecretSlot(serverKey, 'global'),
    );
    if (scope !== 'workspace') return global;
    const local = await this.readSlot(
      mcpImportSecretSlot(serverKey, 'workspace', workspaceKey),
    );
    return mergeMcpImportEnvelopes(global, local);
  }

  private async readSlot(slot: string): Promise<McpImportSecretEnvelope> {
    if (this.slots === undefined) return {};
    const raw = await this.slots.getProviderKey(slot);
    return raw ? parseEnvelope(raw) : {};
  }

  /**
   * The stored envelope of exactly one bucket, without the global fallback
   * {@link read} applies. Used by a writer that must know what the slot it is
   * about to replace holds, so it can put it back and never copies the global
   * values into the workspace slot.
   */
  async readExact(
    serverKey: string,
    scope: CapabilityScope = 'global',
    workspaceKey?: string,
  ): Promise<McpImportSecretEnvelope> {
    return this.readSlot(mcpImportSecretSlot(serverKey, scope, workspaceKey));
  }

  /**
   * Replace the envelope of one record. An empty envelope deletes the slot,
   * so a server whose secrets were removed leaves nothing behind.
   *
   * @throws `McpImportSecretUnavailableError` when a value has to be stored on
   *   a host with no secret storage; the caller reports the import as failed.
   */
  async write(
    serverKey: string,
    envelope: McpImportSecretEnvelope,
    scope: CapabilityScope = 'global',
    workspaceKey?: string,
  ): Promise<void> {
    const slot = mcpImportSecretSlot(serverKey, scope, workspaceKey);
    if (this.slots === undefined) {
      if (!isEmptyEnvelope(envelope)) {
        throw new McpImportSecretUnavailableError();
      }
      return;
    }
    if (isEmptyEnvelope(envelope)) {
      await this.slots.deleteProviderKey(slot);
      return;
    }
    await this.slots.setProviderKey(slot, JSON.stringify(envelope));
  }

  /** Drop the envelope of one record, if the host has a store. */
  async delete(
    serverKey: string,
    scope: CapabilityScope = 'global',
    workspaceKey?: string,
  ): Promise<void> {
    await this.slots?.deleteProviderKey(
      mcpImportSecretSlot(serverKey, scope, workspaceKey),
    );
  }

  /**
   * {@link delete} for a record that is about to be dropped. Returns the undo,
   * for when the record then turns out to stay.
   *
   * An envelope that cannot be read is still deleted, so it never keeps its
   * server from being removed; the undo then rejects.
   */
  async release(
    serverKey: string,
    scope: CapabilityScope,
    workspaceKey?: string,
  ): Promise<() => Promise<void>> {
    let previous: McpImportSecretEnvelope | undefined;
    let readFailure: unknown;
    try {
      previous = await this.readExact(serverKey, scope, workspaceKey);
    } catch (error: unknown) {
      // degradation-audit: reported - the undo rejects with it; without an
      // undo the value is gone anyway, which is what the caller asked for.
      readFailure = error;
    }
    await this.delete(serverKey, scope, workspaceKey);
    return async () => {
      if (previous === undefined) throw readFailure;
      if (isEmptyEnvelope(previous)) return;
      await this.write(serverKey, previous, scope, workspaceKey);
    };
  }

  /**
   * Make the global envelope of a key the one of this workspace's record,
   * which is about to become the global record. Returns the undo.
   */
  async copyToGlobal(
    serverKey: string,
    workspaceKey: string,
  ): Promise<() => Promise<void>> {
    const local = await this.readExact(serverKey, 'workspace', workspaceKey);
    const previous = await this.readExact(serverKey, 'global');
    await this.write(serverKey, local, 'global');
    return () => this.write(serverKey, previous, 'global');
  }
}

/** A host with no secret storage was asked to keep an imported credential. */
export class McpImportSecretUnavailableError extends Error {
  constructor() {
    super('This app cannot store the secret of an imported MCP server.');
    this.name = 'McpImportSecretUnavailableError';
  }
}

/** Parse one stored envelope, rejecting any shape that is not the documented one. */
function parseEnvelope(raw: string): McpImportSecretEnvelope {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    const record = parsed as Record<string, unknown>;
    const map = (value: unknown): Record<string, string> | undefined => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined;
      }
      const out: Record<string, string> = {};
      for (const [name, entry] of Object.entries(value)) {
        if (typeof entry === 'string') out[name] = entry;
      }
      return Object.keys(out).length === 0 ? undefined : out;
    };
    const env = map(record['env']);
    const header = map(record['header']);
    return {
      ...(env === undefined ? {} : { env }),
      ...(header === undefined ? {} : { header }),
    };
  } catch {
    // degradation-audit: optional-capability - an unparseable envelope is
    // indistinguishable from no stored secret to every caller, and both make
    // the intent unservable (the references cannot resolve), so `{}` fails
    // closed rather than hiding a failure the user could act on differently.
    return {};
  }
}
