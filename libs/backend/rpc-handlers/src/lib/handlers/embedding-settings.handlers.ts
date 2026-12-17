import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  RpcUserError,
  type IAuthSecretsService,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import {
  configureEmbeddingWorkspace,
  embeddingDirectory,
  embeddingSelections,
  selectedEmbeddingRoute,
  readEmbeddingSelection,
  embeddingKeySlot,
  workspaceProgress,
  type EmbeddingProviderRouter,
  type ReembedCoordinator,
} from '@ptah-extension/memory-curator';
import type {
  EmbedderSettingsResult,
  EmbedderConfigureParams,
  EmbedderSettingsParams,
  EmbedderKeyParams,
  EmbedderKeyResult,
} from '@ptah-extension/shared';
import { findOpenWorkspaceRoot } from '../utils/workspace-authorization';

const native = z.enum(['voyage', 'cohere', 'jina']);
const endpoint = z.string().min(1).max(2048);
const model = z.string().regex(/^[!-~]{1,1024}$/);
const destination = {
  endpoint,
  model,
  dimension: z.number().int().min(32).max(4096),
};
const workspaceRevision = z.string().min(1);
const save = z
  .object({
    workspaceRevision,
    expectedRevision: z.number().int().nonnegative().safe(),
    allowHosted: z.boolean(),
    config: z.union([
      z.object({ providerId: z.literal('local') }).strict(),
      z
        .object({ ...destination, providerId: z.literal('openai-compat') })
        .strict(),
      z
        .object({
          ...destination,
          providerId: native,
          rerankModel: model.optional(),
        })
        .strict(),
    ]),
  })
  .strict();
const slot = {
  workspaceRevision,
  endpoint,
  providerId: z.union([native, z.literal('openai-compat')]),
};
const key = z.discriminatedUnion('action', [
  z
    .object({
      ...slot,
      action: z.literal('set'),
      value: z.string().regex(/^[!-~]{1,8192}$/),
    })
    .strict(),
  z.object({ ...slot, action: z.literal('delete') }).strict(),
]);

class StorageUnavailable extends Error {}
async function sanitized<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    // degradation-audit: reported - discard storage exceptions and all input details at the RPC boundary.
    if (error instanceof StorageUnavailable)
      throw new RpcUserError(
        'Unlock your operating system keychain before saving an embedding key.',
        'INVALID_PARAMS',
      );
    throw new RpcUserError(
      'Embedding settings unavailable or outdated',
      'INVALID_PARAMS',
    );
  }
}

export class EmbeddingSettingsHandlers {
  private binding?: {
    root: string;
    token: string;
    canonical: string;
    identity: string;
  };
  constructor(
    private readonly workspace?: IWorkspaceProvider,
    private readonly connection?: { readonly db: SqliteDatabase },
    private readonly router?: EmbeddingProviderRouter,
    private readonly coordinator?: Pick<ReembedCoordinator, 'refreshWorkspace'>,
    private readonly secrets?: Pick<
      IAuthSecretsService,
      'hasProviderKey' | 'setProtectedProviderKey' | 'deleteProviderKey'
    >,
  ) {}
  private active(token?: string, readOnly = false) {
    const current = this.workspace?.getWorkspaceRoot();
    const folder =
      current &&
      this.workspace &&
      findOpenWorkspaceRoot(current, this.workspace);
    if (!folder) {
      this.binding = undefined;
      throw new Error('No workspace');
    }
    const root = resolve(folder);
    const directory = embeddingDirectory(root, readOnly);
    if (!directory) {
      this.binding = undefined;
      throw new Error('Workspace unavailable');
    }
    if (
      this.binding?.root !== root ||
      this.binding.identity !== directory.identity ||
      this.binding.canonical !== directory.canonical
    )
      this.binding = { root, ...directory, token: randomUUID() };
    if (token !== undefined && token !== this.binding.token)
      throw new Error('Workspace changed');
    return this.binding;
  }
  private get db() {
    if (!this.connection) throw new Error('No database');
    return this.connection.db;
  }
  private async snapshot(
    token?: string,
    conflict = false,
  ): Promise<EmbedderSettingsResult> {
    const binding = this.active(token, true);
    const { config, revision, authorization } = readEmbeddingSelection(
      this.db,
      binding.root,
    );
    const hosted =
      config.providerId !== 'local' && (!authorization || authorization.hosted);
    const hasKey =
      config.providerId !== 'local' &&
      !!this.router?.enabled &&
      !!(await this.secrets?.hasProviderKey(
        embeddingKeySlot(config.providerId, config.endpoint),
      ));
    this.active(binding.token, true);
    if (readEmbeddingSelection(this.db, binding.root).revision !== revision)
      throw new Error('Selection changed');
    const state = authorization && this.router?.failure(authorization);
    const failure = state && state.until > Date.now() ? state : undefined;
    const routing =
      authorization &&
      (selectedEmbeddingRoute(this.db, binding.root, 'memory') ||
        selectedEmbeddingRoute(this.db, binding.root, 'code'));
    const reembed = authorization && workspaceProgress(this.db, authorization);
    const reasonCode =
      hosted && !authorization
        ? 'consent-required'
        : config.providerId !== 'local' && !this.router?.enabled
          ? 'unavailable'
          : hosted && !hasKey
            ? 'missing-key'
            : failure?.reason;
    return {
      workspaceRevision: binding.token,
      config,
      revision,
      consentRequired: hosted,
      optedIn: !!authorization?.hosted,
      hasKey,
      effectiveProvider: reasonCode || !routing ? 'local' : config.providerId,
      reasonCode: conflict ? 'revision-conflict' : reasonCode,
      reembed:
        reembed && failure
          ? {
              ...reembed,
              stage: failure.until === Infinity ? 'failed' : 'waiting',
              reasonCode:
                failure.reason === 'rate-limited'
                  ? 'busy'
                  : failure.reason === 'timeout'
                    ? 'offline'
                    : 'failed',
            }
          : reembed,
    };
  }
  retry(params: unknown): string | undefined {
    if (!this.coordinator || !this.router?.enabled) return;
    const input = z
      .object({ workspaceRevision, jobId: z.string().min(1) })
      .strict()
      .safeParse(params);
    if (!input.success) return;
    try {
      const { root } = this.active(input.data.workspaceRevision);
      const auth = readEmbeddingSelection(this.db, root).authorization;
      if (!auth) return;
      const { jobId } = workspaceProgress(this.db, auth);
      if (jobId !== input.data.jobId) return;
      return this.coordinator.refreshWorkspace(auth.root) ? jobId : undefined;
    } catch {
      // degradation-audit: reported - stale bindings cannot request a workspace retry.
      return undefined;
    }
  }
  register(rpc: Pick<RpcHandler, 'registerMethod'>) {
    rpc.registerMethod<EmbedderSettingsParams, EmbedderSettingsResult>(
      'embedder:settings',
      (params) =>
        sanitized(async () => {
          z.object({}).strict().parse(params);
          return this.snapshot();
        }),
    );
    rpc.registerMethod<EmbedderConfigureParams, EmbedderSettingsResult>(
      'embedder:configure',
      (params) =>
        sanitized(async () => {
          const input = save.parse(params);
          const binding = this.active(input.workspaceRevision);
          const { root, token } = binding;
          const previous = readEmbeddingSelection(this.db, root).authorization;
          const changed = configureEmbeddingWorkspace(
            this.db,
            root,
            input.expectedRevision,
            input.config,
            input.allowHosted,
            binding,
          );
          if (changed) {
            if (previous && previous.root !== root)
              this.coordinator?.refreshWorkspace(previous.root);
            this.coordinator?.refreshWorkspace(root);
          }
          return this.snapshot(token, !changed);
        }),
    );
    rpc.registerMethod<EmbedderKeyParams, EmbedderKeyResult>(
      'embedder:key',
      (params) =>
        sanitized(async () => {
          const input = key.parse(params);
          const { root } = this.active(input.workspaceRevision);
          if (!this.router?.enabled || !this.secrets)
            throw new StorageUnavailable();
          const id = embeddingKeySlot(input.providerId, input.endpoint);
          if (input.action === 'set') {
            let stored;
            try {
              stored = await this.secrets.setProtectedProviderKey?.(
                id,
                input.value,
              );
            } catch {
              // degradation-audit: reported - protected storage errors are sanitized at the RPC boundary.
              throw new StorageUnavailable();
            }
            if (!stored) throw new StorageUnavailable();
          } else await this.secrets.deleteProviderKey(id);
          // Storage completion belongs to the captured slot, even if the view
          // changed. Never make a committed write depend on a second key read.
          try {
            const affected = new Set([root]);
            for (const auth of embeddingSelections(this.db))
              if (auth.slot === id) affected.add(auth.root);
            for (const target of affected)
              this.coordinator?.refreshWorkspace(target);
          } catch {
            // degradation-audit: optional-capability - the next coordinator pass reads current credentials.
          }
          return { hasKey: input.action === 'set' };
        }),
    );
  }
}
