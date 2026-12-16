import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type {
  IAuthSecretsService,
  RpcHandler,
} from '@ptah-extension/vscode-core';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import {
  configureEmbeddingWorkspace,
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

async function sanitized<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch {
    // degradation-audit: reported - discard storage exceptions and all input details at the RPC boundary.
    throw new Error('Embedding settings unavailable or outdated');
  }
}

export class EmbeddingSettingsHandlers {
  private binding?: { root: string; token: string };
  constructor(
    private readonly workspace?: IWorkspaceProvider,
    private readonly connection?: { readonly db: SqliteDatabase },
    private readonly router?: EmbeddingProviderRouter,
    private readonly coordinator?: Pick<ReembedCoordinator, 'refreshWorkspace'>,
    private readonly secrets?: Pick<
      IAuthSecretsService,
      'hasProviderKey' | 'setProviderKey' | 'deleteProviderKey'
    >,
  ) {}
  private active(token?: string) {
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
    if (this.binding?.root !== root)
      this.binding = { root, token: randomUUID() };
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
    const binding = this.active(token);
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
    this.active(binding.token);
    if (readEmbeddingSelection(this.db, binding.root).revision !== revision)
      throw new Error('Selection changed');
    const failure = authorization && this.router?.failure(authorization);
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
      effectiveProvider:
        reasonCode || reembed?.stage !== 'ready' ? 'local' : config.providerId,
      reasonCode: conflict ? 'revision-conflict' : reasonCode,
      reembed:
        reembed && failure
          ? {
              ...reembed,
              stage: failure.until === Infinity ? 'failed' : 'waiting',
              reasonCode: 'offline',
            }
          : reembed,
    };
  }
  retry() {
    if (
      this.binding &&
      this.workspace?.getWorkspaceRoot() === this.binding.root
    )
      this.coordinator?.refreshWorkspace(this.binding.root);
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
          const { root, token } = this.active(input.workspaceRevision);
          const changed = configureEmbeddingWorkspace(
            this.db,
            root,
            input.expectedRevision,
            input.config,
            input.allowHosted,
          );
          if (changed) this.coordinator?.refreshWorkspace(root);
          return this.snapshot(token, !changed);
        }),
    );
    rpc.registerMethod<EmbedderKeyParams, EmbedderKeyResult>(
      'embedder:key',
      (params) =>
        sanitized(async () => {
          const input = key.parse(params);
          const { root, token } = this.active(input.workspaceRevision);
          if (!this.router?.enabled || !this.secrets)
            throw new Error('No secure storage');
          const id = embeddingKeySlot(input.providerId, input.endpoint);
          if (input.action === 'set')
            await this.secrets.setProviderKey(id, input.value);
          else await this.secrets.deleteProviderKey(id);
          this.coordinator?.refreshWorkspace(root);
          const hasKey = await this.secrets.hasProviderKey(id);
          this.active(token);
          return { hasKey };
        }),
    );
  }
}
