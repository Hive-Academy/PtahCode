import { createHash } from 'node:crypto';
import {
  canonicalBotDraftJson,
  type BotDraftInput,
  type BotDraftOperation,
} from '@ptah-extension/shared';

export interface BotDraftHashInput {
  operation: BotDraftOperation;
  targetBotId: string | null;
  baseRevision: number | null;
  workspaceRoot: string | null;
  rationale?: string | null;
  proposed: BotDraftInput;
}

/** Computes the SHA-256 hex digest of the canonical draft payload. */
export function computeBotDraftHash(input: BotDraftHashInput): string {
  const canonical = canonicalBotDraftJson({
    operation: input.operation,
    targetBotId: input.targetBotId,
    baseRevision: input.baseRevision,
    workspaceRoot: input.workspaceRoot,
    rationale: input.rationale ?? null,
    proposed: input.proposed,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
