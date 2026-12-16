import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import {
  readEmbeddingWorkspace,
  VectorIndexRegistry,
  VectorIndexReader,
  type SqliteDatabase,
  type Space,
  type IndexKind,
} from '@ptah-extension/persistence-sqlite';
import type {
  EmbeddingConfigWire,
  EmbeddingProviderId,
} from '@ptah-extension/shared';
import { embeddingProviderKeySlot } from '@ptah-extension/platform-core';
import {
  isLoopbackEndpoint,
  normalizeEmbeddingEndpoint,
} from './embedding-endpoint';

type Destination = Exclude<EmbeddingConfigWire, { providerId: 'local' }>;
export interface Authorization {
  readonly root: string;
  readonly canonical: string;
  readonly identity: string;
  readonly requested: string;
  readonly revision: number;
  readonly config: Destination;
  readonly space: Space;
  readonly slot: string;
  readonly hosted: boolean;
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function keySlot(id: EmbeddingProviderId, endpoint: string) {
  const canonical = normalizeEmbeddingEndpoint(id, endpoint);
  return embeddingProviderKeySlot(
    id,
    id === 'openai-compat' ? hash(canonical) : undefined,
  );
}

function normalize(config: Destination): Destination {
  const { providerId, dimension, model, rerankModel } = config;
  const endpoint = normalizeEmbeddingEndpoint(providerId, config.endpoint);
  const valid = (value: string) =>
    typeof value === 'string' && /^[!-~]{1,1024}$/.test(value);
  if (
    !valid(model) ||
    !Number.isSafeInteger(dimension) ||
    dimension < 32 ||
    dimension > 4096 ||
    (rerankModel !== undefined &&
      (!valid(rerankModel) || String(providerId) === 'openai-compat'))
  )
    throw new Error('Invalid embedding configuration');
  const base = { endpoint, dimension, model };
  return Object.freeze(
    providerId === 'openai-compat'
      ? { ...base, providerId }
      : { ...base, providerId, ...(rerankModel ? { rerankModel } : {}) },
  );
}
export function embeddingDirectory(root: string) {
  if (!isAbsolute(root) || resolve(root) !== root) return undefined;
  try {
    const canonical = realpathSync.native(root);
    const stat = statSync(canonical, { bigint: true });
    if (!stat.isDirectory() || !stat.ino) return undefined;
    return { canonical, identity: stat.dev + ':' + stat.ino };
  } catch {
    // degradation-audit: optional-capability - missing or inaccessible directories cannot authorize uploads.
    return undefined;
  }
}

function digest(
  root: string,
  identity: string,
  source: string,
  c: Destination,
  revision: number,
) {
  return hash(
    JSON.stringify([
      root,
      identity,
      source,
      c.providerId,
      c.endpoint,
      c.model,
      c.dimension,
      c.rerankModel,
      revision,
    ]),
  );
}

export function workspaceTableAvailable(db: SqliteDatabase) {
  return !!db
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='embedding_workspace'",
    )
    .get();
}
export function readSelection(
  db: SqliteDatabase,
  root: string,
): {
  config: EmbeddingConfigWire;
  revision: number;
  authorization?: Authorization;
} {
  const directory = workspaceTableAvailable(db) && embeddingDirectory(root);
  const row = directory
    ? readEmbeddingWorkspace(db, directory.canonical)
    : null;
  const revision = row?.selection_revision ?? 0;
  const local = { revision, config: { providerId: 'local' } as const };
  if (!row || row.provider_id === 'local' || !directory) return local;
  const { canonical, identity } = directory;
  // Source tables retain the spelling used by the workspace that configured indexing.
  const source = row.source_root;
  const live =
    source === root ? directory : source && embeddingDirectory(source);
  if (
    !source ||
    !live ||
    live.canonical !== canonical ||
    live.identity !== identity ||
    row.directory_id !== identity
  )
    return local;
  try {
    const config = normalize({
      providerId: row.provider_id,
      endpoint: row.endpoint,
      model: row.model_id,
      dimension: row.dim,
      ...(row.rerank_model ? { rerankModel: row.rerank_model } : {}),
    } as Destination);
    const hosted = !isLoopbackEndpoint(new URL(config.endpoint));
    if (
      row.endpoint !== config.endpoint ||
      (hosted &&
        (row.consent_at === null ||
          row.consent_digest !==
            digest(canonical, identity, source, config, revision)))
    )
      return { config, revision };
    const space = Object.freeze({
      providerId: config.providerId,
      endpointId: hash(config.endpoint),
      modelId: config.model,
      dim: config.dimension,
      formatRevision: 'byo-v1',
    });
    return {
      config,
      revision,
      authorization: Object.freeze({
        root: source,
        canonical,
        identity,
        requested: root,
        revision,
        config,
        space,
        hosted,
        slot: keySlot(config.providerId, config.endpoint),
      }),
    };
  } catch {
    // degradation-audit: optional-capability - malformed persisted settings cannot authorize traffic.
    return local;
  }
}

export function authorize(db: SqliteDatabase, root?: string | null) {
  return root ? readSelection(db, root).authorization : undefined;
}

export function selectedRoute(
  db: SqliteDatabase,
  root: string | null | undefined,
  kind: IndexKind,
) {
  const auth = authorize(db, root);
  if (!auth) return null;
  const reader = new VectorIndexReader(db);
  const route = reader.lookup(auth.space, kind, auth.revision);
  if (!route || reader.resolve(route)?.kind !== kind) return null;
  const job = new VectorIndexRegistry(db).job(route.namespaceId, auth.root);
  if (
    !job ||
    job.selectionRevision !== auth.revision ||
    job.generation !== route.generation ||
    !['dirty', 'ready'].includes(job.stage)
  )
    return null;
  return route;
}

export function configure(
  db: SqliteDatabase,
  root: string,
  expected: number,
  config: EmbeddingConfigWire,
  allowHosted: boolean,
  expectedDirectory?: { canonical: string; identity: string },
) {
  const directory = embeddingDirectory(root);
  if (
    !directory ||
    (expectedDirectory &&
      (expectedDirectory.identity !== directory.identity ||
        expectedDirectory.canonical !== directory.canonical))
  )
    throw new Error('Workspace changed');
  const { canonical, identity } = directory;
  if (
    !isAbsolute(root) ||
    resolve(root) !== root ||
    !Number.isSafeInteger(expected) ||
    expected < 0 ||
    !Number.isSafeInteger(expected + 1)
  )
    throw new Error('Invalid workspace selection');
  const c = config.providerId === 'local' ? null : normalize(config);
  const revision = expected + 1;
  const consent =
    c && allowHosted === true && !isLoopbackEndpoint(new URL(c.endpoint))
      ? digest(canonical, identity, root, c, revision)
      : null;
  return (
    db
      .prepare(
        `INSERT INTO embedding_workspace(workspace_root,source_root,directory_id,provider_id,endpoint,model_id,dim,rerank_model,selection_revision,consent_digest,consent_at)
 SELECT @root,@source,@identity,@id,@endpoint,@model,@dim,@rerank,@revision,@consent,@time WHERE @expected=0 OR EXISTS(SELECT 1 FROM embedding_workspace WHERE workspace_root=@root AND selection_revision=@expected)
 ON CONFLICT(workspace_root) DO UPDATE SET source_root=@source,directory_id=@identity,provider_id=@id, endpoint=@endpoint,model_id=@model,dim=@dim,rerank_model=@rerank,selection_revision=@revision,consent_digest=@consent,consent_at=@time WHERE selection_revision=@expected`,
      )
      .run({
        root: canonical,
        source: root,
        identity,
        id: c?.providerId ?? 'local',
        endpoint: c?.endpoint ?? null,
        model: c?.model ?? null,
        dim: c?.dimension ?? null,
        rerank: c?.rerankModel ?? null,
        revision,
        expected,
        consent,
        time: consent ? Date.now() : null,
      }).changes === 1
  );
}
