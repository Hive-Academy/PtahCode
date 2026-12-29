import { endsInOpenClause } from './open-clause';
import type {
  VoiceProviderDirection,
  VoiceProviderReadiness,
} from '../state/voice-state.types';

/** Semantic completion class of a hands-free voice draft. */
export type TurnEndClass = 'open' | 'question' | 'statement' | 'none';

/** User-facing hands-free speed presets. */
export type HandsFreePreset = 'fast' | 'normal' | 'patient';

export interface TurnEndWaits {
  readonly question: number;
  readonly statement: number;
  readonly none: number;
  readonly openHoldMax: number;
}

export const DEFAULT_HANDS_FREE_PRESET: HandsFreePreset = 'normal';

/** Delay after pause onset before taking an STT snapshot. */
export const SNAPSHOT_PAUSE_DELAY_MS = 350;

/**
 * Waits in ms counted from the start of a pause (when silence began inside
 * the utterance), by preset and semantic class.
 */
export const HANDS_FREE_PRESET_WAITS: Readonly<
  Record<HandsFreePreset, TurnEndWaits>
> = {
  fast: { question: 560, statement: 720, none: 1120, openHoldMax: 1500 },
  normal: { question: 700, statement: 900, none: 1400, openHoldMax: 2500 },
  patient: { question: 1120, statement: 1440, none: 2240, openHoldMax: 4000 },
};

const ENGLISH_QUESTION_WORDS: ReadonlySet<string> = new Set([
  'what',
  'how',
  'why',
  'where',
  'who',
  'which',
]);

const ARABIC_QUESTION_WORDS: ReadonlySet<string> = new Set([
  'هل',
  'ليه',
  'لماذا',
  'ازاي',
  'إزاي',
  'كيف',
  'امتى',
  'إمتى',
  'متى',
  'فين',
  'أين',
  'اين',
  'مين',
  'ايه',
  'إيه',
  'ماذا',
  'كام',
]);

const TRAILING_QUESTION = /[?\u061F]$/;
const TRAILING_STATEMENT = /[.!\u06D4]$/;
const TRAILING_ELLIPSIS = /(?:\.\.|\u2026)$/;
const SENTENCE_CLOSERS = new Set(['.', '!', '?', '\u061F', '\u06D4']);
const LEADING_WORD = /^[^\p{L}\p{N}]*([\p{L}\p{N}']+)/u;
const ENGLISH_CONTRACTION_SUFFIX = /'(?:s|re|ll|d|ve)$/i;

function endsSentence(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || TRAILING_ELLIPSIS.test(trimmed)) return false;
  return SENTENCE_CLOSERS.has(trimmed[trimmed.length - 1]);
}

function lastSentenceOf(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  for (let i = trimmed.length - 2; i >= 0; i--) {
    const ch = trimmed[i];
    if (!SENTENCE_CLOSERS.has(ch)) continue;
    if (!/\s/.test(trimmed[i + 1])) continue;
    if (ch === '.' && i > 0 && trimmed[i - 1] === '.') continue;
    return trimmed.slice(i + 1).trimStart();
  }
  return trimmed;
}

function classifySegment(
  tail: string,
  sentenceText: string,
  allowQuestionWord: boolean,
): TurnEndClass {
  if (!tail) return 'none';
  if (endsInOpenClause(sentenceText)) return 'open';
  if (TRAILING_QUESTION.test(tail)) return 'question';

  if (allowQuestionWord) {
    const normalized = tail.toLowerCase().replace(/\p{Mn}/gu, '');
    const firstMatch = LEADING_WORD.exec(normalized);
    if (firstMatch) {
      const rawFirst = firstMatch[1];
      const baseFirst = rawFirst.replace(ENGLISH_CONTRACTION_SUFFIX, '');
      if (
        ENGLISH_QUESTION_WORDS.has(baseFirst) ||
        ARABIC_QUESTION_WORDS.has(rawFirst)
      ) {
        return 'question';
      }
    }
  }

  if (TRAILING_STATEMENT.test(tail)) return 'statement';
  return 'none';
}

/**
 * Classifies a draft by its last sentence so hands-free voice can send a
 * finished question or statement quickly while holding an open clause longer.
 * `open` is checked first and overrides every faster class.
 */
export function classifyDraft(text: string): TurnEndClass {
  const lastSentence = lastSentenceOf(text);
  return classifySegment(lastSentence, lastSentence, true);
}

/**
 * Classifies ordered draft segments by the last segment/sentence. The
 * question-word rule applies only when the last segment begins the current
 * sentence (no earlier segment in the same sentence).
 */
export function classifyDraftSegments(
  segments: readonly string[],
): TurnEndClass {
  const nonEmpty = segments.map((segment) => segment.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return 'none';
  const last = nonEmpty[nonEmpty.length - 1];
  const lastSentence = lastSentenceOf(last);
  if (lastSentence !== last || nonEmpty.length === 1) {
    return classifySegment(lastSentence, lastSentence, true);
  }
  let sentenceStart = nonEmpty.length - 1;
  while (sentenceStart > 0 && !endsSentence(nonEmpty[sentenceStart - 1])) {
    sentenceStart--;
  }
  const sentenceText = nonEmpty.slice(sentenceStart).join(' ');
  const allowQuestionWord = sentenceStart === nonEmpty.length - 1;
  return classifySegment(last, sentenceText, allowQuestionWord);
}

/** Returns the wait in ms from pause start for a draft class and preset. */
export function waitForClass(
  kind: TurnEndClass,
  preset: HandsFreePreset = DEFAULT_HANDS_FREE_PRESET,
): number {
  const waits = HANDS_FREE_PRESET_WAITS[preset];
  return kind === 'open' ? waits.openHoldMax : waits[kind];
}

/** Maps a legacy `commandCenterSendWaitMs` setting to the nearest preset. */
export function presetFromSendWaitMs(sendWaitMs: number): HandsFreePreset {
  if (!Number.isFinite(sendWaitMs)) return DEFAULT_HANDS_FREE_PRESET;
  if (sendWaitMs <= 3000) return 'fast';
  if (sendWaitMs <= 5000) return 'normal';
  return 'patient';
}

/**
 * The one switch for pause-time snapshot transcription with a cloud
 * speech-to-text service (D52). `true` takes early snapshots for every
 * service, so a cloud service gets more transcription requests. `false`
 * limits snapshots to local STT; cloud then keeps the clip-at-endpoint path.
 */
export const CLOUD_STT_SNAPSHOTS = true as boolean;

/** Whether a snapshot may go to this speech-to-text service. */
export function snapshotProviderAllowed(
  providerId: VoiceProviderDirection['providerId'] | null | undefined,
): boolean {
  if (!providerId) return false;
  return providerId === 'local' || CLOUD_STT_SNAPSHOTS;
}

/** Single gate controlling whether pause-time snapshot transcription runs. */
export function snapshotAllowed(
  provider: VoiceProviderReadiness | null | undefined,
): boolean {
  return snapshotProviderAllowed(provider?.stt?.providerId);
}
