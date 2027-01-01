import { z } from 'zod';
import type {
  CodexExecutionProfile,
  CodexJsonValue,
} from './codex-runtime.types';

/**
 * Context size at which Ptah asks Codex to compact a thread when the user set
 * no size. Lanes use the same number (`CODEX_AUTO_COMPACT_SAFE_CEILING`).
 */
export const CODEX_DEFAULT_AUTO_COMPACT_TOKENS = 127_500;

const tokens = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const codexThreadLimitsSchema = z.strictObject({
  autoCompactTokens: tokens.optional(),
  toolOutputTokens: tokens.optional(),
  nativeSubagents: z.boolean().optional(),
});

/**
 * Usage limits of one chat or gateway thread. They are an open option and not
 * part of the execution profile: the profile fingerprint must stay the same,
 * or every existing thread would refuse to resume.
 */
export interface CodexThreadLimits {
  /** Codex compacts the thread at this context size. Absent: Codex decides. */
  readonly autoCompactTokens?: number;
  /** Largest part of one tool output that stays in the context. */
  readonly toolOutputTokens?: number;
  /** `false` removes the native sub-agent tools from the thread. */
  readonly nativeSubagents?: boolean;
}

/** Adds the limits to the `config` of a thread/start or thread/resume frame. */
export function applyCodexThreadLimits(
  config: Record<string, CodexJsonValue>,
  consumer: CodexExecutionProfile['consumer'],
  limits: CodexThreadLimits | undefined,
): Record<string, CodexJsonValue> {
  if (limits === undefined) return config;
  // Lanes and background runs carry their own validated limits.
  if (consumer !== 'chat' && consumer !== 'gateway')
    throw new Error('Codex thread limits require a chat or gateway consumer');
  const parsed = codexThreadLimitsSchema.safeParse(limits);
  if (!parsed.success) throw new Error('Invalid Codex thread limits');
  const { autoCompactTokens, toolOutputTokens, nativeSubagents } = parsed.data;
  return {
    ...config,
    ...(nativeSubagents === false ? { agents: { enabled: false } } : {}),
    ...(autoCompactTokens === undefined
      ? {}
      : { model_auto_compact_token_limit: autoCompactTokens }),
    ...(toolOutputTokens === undefined
      ? {}
      : { tool_output_token_limit: toolOutputTokens }),
  };
}
