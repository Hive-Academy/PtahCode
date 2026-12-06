/**
 * Review family identity (Requirement 7.7).
 *
 * Executors that run the same vendor's models count as one family when a
 * reviewer is checked against the authors it covers, whatever their executor
 * kind. Claude subagents, the `claude` CLI lane and Ptah CLI agents on an
 * Anthropic provider (`anthropic-api`, `claude-cli`) all run Claude models, so
 * they share `SUBAGENT_FAMILY`. Every other family is its own review family.
 *
 * Pure: the alias table is the only input besides the argument.
 */
import { SUBAGENT_FAMILY } from '@ptah-extension/shared';

/** Lane families whose executors run Claude models. */
const CLAUDE_FAMILIES: ReadonlySet<string> = new Set([
  SUBAGENT_FAMILY,
  'anthropic-api',
  'claude-cli',
]);

/** Family used for reviewer independence: same-vendor executors map to one key. */
export function reviewFamilyOf(family: string): string {
  return CLAUDE_FAMILIES.has(family) ? SUBAGENT_FAMILY : family;
}
