/**
 * The only prompt renderer. No live caller exists yet. A shadow call must import
 * this function, so that training and serving see the same bytes. Values are enums and numbers.
 */
import type { PHASE_KINDS } from '../../libs/shared/src/lib/types/phase-contract.types';
import type { Candidate } from './source-schema';

export interface ModelInput {
  readonly phase_kind: (typeof PHASE_KINDS)[number] | null;
  readonly machine_capabilities: readonly string[] | null;
  readonly planned_tokens: number | null;
  readonly candidate: Omit<Candidate, 'lane' | 'model'>;
  readonly history: {
    readonly passes: number;
    readonly fails: number;
    readonly unknowns: number;
    readonly median_minutes: number | null;
  };
}

export type Target = 'pass' | 'fail';
export interface ChatMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

const show = (value: string | number | null): string => (value === null ? 'unknown' : String(value));
const list = (value: readonly string[] | null): string =>
  value === null ? 'unknown' : value.length === 0 ? 'none' : [...value].sort().join(',');
const round = (value: number | null, digits: number): number | null =>
  value === null ? null : Number(value.toFixed(digits));

export function renderPrompt(input: ModelInput): string {
  const { candidate: c, history: h } = input;
  return [
    'Predict the first CI result if this candidate does the task. Answer pass or fail.',
    'task:',
    `phase=${show(input.phase_kind)}`,
    `needs=${list(input.machine_capabilities)}`,
    `planned_tokens=${show(input.planned_tokens)}`,
    'candidate:',
    `effort=${show(c.effort)}`,
    `context_tokens=${show(c.context_tokens)}`,
    `has=${list(c.machine_capabilities)}`,
    `limit_state=${c.limit_state}`,
    `used_pct=${show(round(c.used_pct, 0))}`,
    `hours_to_reset=${show(round(c.hours_to_reset, 1))}`,
    `billing=${c.billing}`,
    'history:',
    `passes=${h.passes} fails=${h.fails} unknowns=${h.unknowns}`,
    `median_minutes=${show(round(h.median_minutes, 1))}`,
  ].join('\n');
}

export function renderMessages(input: ModelInput, target: Target): ChatMessage[] {
  return [
    { role: 'user', content: renderPrompt(input) },
    { role: 'assistant', content: target },
  ];
}

export const MAX_ROW_TOKENS = 2048;
/** Room for the role markers and the empty reasoning block of the template. */
const TEMPLATE_RESERVE = 256;

/**
 * An upper bound, not a count: a byte-level BPE token covers at least one UTF-8
 * byte. A row that passes fits the window with any such tokenizer.
 */
export function maxPossibleTokens(messages: readonly ChatMessage[]): number {
  return messages.reduce(
    (sum, message) => sum + Buffer.byteLength(message.content, 'utf8'),
    TEMPLATE_RESERVE,
  );
}
