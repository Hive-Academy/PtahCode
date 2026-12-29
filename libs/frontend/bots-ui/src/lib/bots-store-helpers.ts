import { RpcResult } from '@ptah-extension/core';
import type {
  BotCreateSource,
  BotEditable,
  BotLaneTarget,
  BotRecord,
} from '@ptah-extension/shared';

export interface BotDraft {
  readonly definition: BotEditable;
  readonly source?: BotCreateSource;
  readonly enabled: boolean;
  readonly revision: number;
}
export interface BotConflict {
  readonly latest: BotRecord;
  readonly mine: BotDraft;
}
export interface BotLaneChoice {
  readonly target: BotLaneTarget;
  readonly label: string;
  readonly available: boolean;
  readonly models: readonly { readonly id: string; readonly name: string }[];
  readonly diagnostics: readonly string[];
}
export type BotBlockedReason =
  'selecting' | 'saving' | 'conflict' | 'archived' | null;

export function editable(record: BotRecord): BotEditable {
  const {
    name,
    description,
    instructions,
    scope,
    skills,
    runtime,
    memoryScope,
    toolRequirements,
    triggers,
    approvalRules,
    avatar,
  } = record;
  return {
    name,
    description,
    instructions,
    scope,
    skills,
    runtime,
    memoryScope,
    toolRequirements,
    triggers,
    approvalRules,
    ...(avatar ? { avatar } : {}),
  };
}

export function asDraft(record: BotRecord): BotDraft {
  return {
    definition: editable(record),
    enabled: record.enabled,
    revision: record.revision,
  };
}

/** JSON-shaped values: object key order is irrelevant; array order is meaningful. */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value: unknown, index: number) =>
        deepEqual(value, right[index]),
      )
    );
  }
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object')
    return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a)
    .filter((key) => a[key] !== undefined)
    .sort();
  const otherKeys = Object.keys(b)
    .filter((key) => b[key] !== undefined)
    .sort();
  return (
    keys.length === otherKeys.length &&
    keys.every(
      (key, index) => key === otherKeys[index] && deepEqual(a[key], b[key]),
    )
  );
}

/** Wraps an RPC call so transport rejections normalize to a failed RpcResult. */
export async function safeRpcCall<T>(
  request: () => Promise<RpcResult<T>>,
): Promise<RpcResult<T>> {
  try {
    return await request();
  } catch (error: unknown) {
    return new RpcResult<T>(
      false,
      undefined,
      error instanceof Error ? error.message : 'Transport unavailable',
    );
  }
}
