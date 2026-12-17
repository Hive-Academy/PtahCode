import { createHash, randomBytes } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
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
export function embeddingDirectory(root: string, readOnly = false) {
  if (!isAbsolute(root) || resolve(root) !== normalizeShareRoot(root))
    return undefined;
  try {
    const canonical = normalizeShareRoot(realpathSync.native(root));
    const stat = statSync(canonical, { bigint: true });
    if (!stat.isDirectory() || (!stat.ino && !readOnly)) return undefined;
    return { canonical, identity: stat.ino ? stat.dev + ':' + stat.ino : '' };
  } catch {
    // degradation-audit: optional-capability - missing or inaccessible directories cannot authorize uploads.
    return undefined;
  }
}

// Mapped drives can resolve to a UNC share without Windows' root separator.
export function normalizeShareRoot(root: string) {
  return /^\\\\[^\\]+\\[^\\]+$/.test(root) ? root + '\\' : root;
}

// A directory's (dev, inode) identity can be reused by the filesystem once
// the original directory is deleted, so an unrelated later directory can
// carry a consented identity at the same path. The marker token lives inside
// the directory itself (not the DB) so deleting that directory always takes
// the token with it, regardless of inode reuse. Only its hash is persisted
// (`consent_marker`): a leaked DB (e.g. a backup) cannot hand out a value
// that, written into some other directory, would itself pass the check.
function markerDir(canonical: string) {
  return join(canonical, '.ptah', 'memory');
}
function markerPath(canonical: string) {
  return join(markerDir(canonical), 'embedding-consent.token');
}

function readMarkerToken(canonical: string): string | undefined {
  try {
    const value = readFileSync(markerPath(canonical), 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(value) ? value : undefined;
  } catch {
    // degradation-audit: optional-capability - a missing or unreadable marker cannot authorize traffic.
    return undefined;
  }
}

// Called only after the DB transaction that stores hash(token) has already
// committed, so a failure here can only leave this directory's own new,
// not-yet-readable grant unmatched (fails closed on the next read) — it can
// never undo or corrupt a previously valid, unrelated grant via a DB
// rollback racing an already-written file.
function writeMarkerFile(canonical: string, token: string): void {
  const dir = markerDir(canonical);
  mkdirSync(dir, { recursive: true });
  writeFileSync(markerPath(canonical), token + '\n', { mode: 0o600 });
  // The token is a secret proof of physical continuity, not a build
  // artifact: committing it would let a restored or re-cloned copy of this
  // same path (including, in the rare case a filesystem reuses an inode, an
  // unrelated directory someone deliberately seeded with the committed
  // bytes) keep passing this check on this machine. Self-ignore regardless
  // of whether the project's own .gitignore covers `.ptah/`.
  writeFileSync(join(dir, '.gitignore'), '*\n');
}

// Mirrors the grant path: a revoked or reconfigured-away-from-hosted row no
// longer has a `consent_marker` to match, so the file backing it is cleared
// too, rather than left behind as a stale, still-valid-format token that a
// restored older DB snapshot/backup could later match again.
function clearMarkerFile(canonical: string): void {
  try {
    unlinkSync(markerPath(canonical));
  } catch {
    // degradation-audit: optional-capability - nothing to clear, or the directory is already gone.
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
  const row =
    directory && directory.identity
      ? readEmbeddingWorkspace(db, directory.canonical, directory.identity)
      : null;
  const revision = row?.selection_revision ?? 0;
  const local = { revision, config: { providerId: 'local' } as const };
  if (!row || row.provider_id === 'local' || !directory) return local;
  const { identity } = directory;
  // An alias can preserve caller casing. The signed canonical path must still
  // be the live target of the original source, with the requested identity.
  const canonical = row.workspace_root;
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
    const marker = readMarkerToken(canonical);
    if (
      row.endpoint !== config.endpoint ||
      (hosted &&
        (row.consent_at === null ||
          // A pre-marker consent row (migrated from before this check
          // existed) has no token to verify: fail closed and ask again.
          row.consent_marker === null ||
          marker === undefined ||
          hash(marker) !== row.consent_marker ||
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
  return selectedIndex(db, root, kind)?.route ?? null;
}

export function selectedIndex(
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
  return { route, job };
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
    !directory?.identity ||
    (expectedDirectory &&
      (expectedDirectory.identity !== directory.identity ||
        expectedDirectory.canonical !== directory.canonical))
  )
    throw new Error('Workspace changed');
  const { canonical, identity } = directory;
  if (
    !Number.isSafeInteger(expected) ||
    expected < 0 ||
    !Number.isSafeInteger(expected + 1)
  )
    throw new Error('Invalid workspace selection');
  const c = config.providerId === 'local' ? null : normalize(config);
  const result = db.transaction(() => {
    const current = readEmbeddingWorkspace(db, canonical, identity);
    if ((current?.selection_revision ?? 0) !== expected)
      return { committed: false, token: null };
    // A moved directory can leave jobs behind after its selection follows it.
    // Fence every lease and cursor still associated with this source path.
    const prior = db
      .prepare(
        'SELECT max(selection_revision) AS revision FROM embedding_index_jobs WHERE scope=?',
      )
      .get(root) as { revision: number | null };
    const revision = Math.max(expected, prior.revision ?? 0) + 1;
    if (!Number.isSafeInteger(revision))
      throw new Error('Invalid workspace selection');
    const consent =
      c && allowHosted === true && !isLoopbackEndpoint(new URL(c.endpoint))
        ? digest(canonical, identity, root, c, revision)
        : null;
    // Generated fresh on every grant, so it always matches the directory
    // that is live right now, even if an earlier grant's marker was lost or
    // belonged to a directory that has since been replaced at this path.
    // Only the hash is persisted here; the plaintext file write happens
    // after this transaction commits (see below), so a failure writing it
    // can only leave this row's own, not-yet-readable grant unmatched —
    // never a previously committed, unrelated grant.
    const token = consent ? randomBytes(32).toString('hex') : null;
    const marker = token ? hash(token) : null;
    // Collapse older alias rows atomically, including on revocation.
    db.prepare(
      'DELETE FROM embedding_workspace WHERE directory_id=? OR workspace_root=?',
    ).run(identity, canonical);
    const committed =
      db
        .prepare(
          `INSERT INTO embedding_workspace(workspace_root,source_root,directory_id,provider_id,endpoint,model_id,dim,rerank_model,selection_revision,consent_digest,consent_at,consent_marker)
 VALUES (@root,@source,@identity,@id,@endpoint,@model,@dim,@rerank,@revision,@consent,@time,@marker)`,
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
          consent,
          time: consent ? Date.now() : null,
          marker,
        }).changes === 1;
    return { committed, token: committed ? token : null };
  })();
  if (result.committed) {
    // Mirrors the grant path for symmetry: a row that no longer carries a
    // marker should not leave a stale, still-valid-format token file behind
    // for a later DB restore to match again.
    if (result.token) writeMarkerFile(canonical, result.token);
    else clearMarkerFile(canonical);
  }
  return result.committed;
}
