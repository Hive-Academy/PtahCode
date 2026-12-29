import type { BackgroundRole } from '@ptah-extension/shared';

export interface LocalModelRoleBudget {
  readonly timeoutMs: number;
  readonly maxTurns: number;
  readonly maxToolEvents: number;
  readonly maxOutputTokens?: number;
}

export interface LocalModelAdapterRef {
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly adapterPath: string;
}

/**
 * Metadata for one `BackgroundRole` served by a local model. Non-secret: the
 * provider's API key stays in `AuthSecretsService`, never here.
 *
 * This phase (TASK_2026_2496_6e9f PR 1) defines, validates and persists this
 * shape only. No GPU lease and no adapter exist yet: `adapter` is always
 * `null` and `device`/`exclusive`/`concurrency`/`trainingInterlock` carry
 * their declared defaults, unread by any dispatch path until a later phase.
 */
export interface LocalModelRoleDescriptor {
  /** The role id, one of BackgroundRole. */
  readonly roleId: BackgroundRole;
  /** A custom provider id, validated by CUSTOM_PROVIDER_ID_PATTERN. */
  readonly providerId: string;
  /** A served model id, or a tier sentinel the resolver understands. */
  readonly model: string;
  readonly enabled: boolean;
  readonly budget: LocalModelRoleBudget;
  /** Null selects the base model, served without --lora. */
  readonly adapter: LocalModelAdapterRef | null;
  /** Which device the role needs. */
  readonly device: 'gpu' | 'cpu' | 'remote';
  /** True when the loaded model fills the device. */
  readonly exclusive: boolean;
  /** Concurrent requests this role may hold. 1 for an exclusive role. */
  readonly concurrency: number;
  /** Advisory, for the load planner and the renderer. */
  readonly vramBudgetMiB?: number;
  /** Sampling the role submits, recorded on every episode. */
  readonly sampling?: Readonly<Record<string, number>>;
  /** What the role does when a training job holds the device. */
  readonly trainingInterlock: 'yield' | 'block';
}
