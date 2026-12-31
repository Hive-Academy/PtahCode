/**
 * Local clean-up of speech-to-text results before they reach captions, the narration
 * draft, question routing or chat. Pure string functions; no Angular or I/O.
 */

/** Words that mark a bracketed tag as an audio event rather than user content. */
const AUDIO_EVENT_WORD =
  /(?<![\p{L}\p{N}_])(?:music(?:al)?|jingle|intro|outro|laugh(?:s|ing|ter)?|chuckl(?:e|es|ing)|giggl(?:e|es|ing)|applause|clap(?:s|ping)?|cough(?:s|ing)?|sigh(?:s|ing)?|breath(?:s|ing)?|inhales?|exhales?|sniff(?:s|ing)?|gasp(?:s|ing)?|groan(?:s|ing)?|yawn(?:s|ing)?|whistl(?:e|es|ing)|silence|static|noise|inaudible|unintelligible|indistinct|blank_audio|crosstalk|beep(?:s|ing)?|ringing|background|footsteps|typing|clicking|sound effects?|no speech)(?![\p{L}\p{N}_])/iu;

/**
 * A bracketed, parenthesised or asterisk-wrapped tag that stands alone (not glued to a
 * word, as in `items[music]`), holds only letters, spaces, `_`, `'` and `-`, and is short.
 */
const BOUNDED_TAG =
  /(?<![\p{L}\p{N}_])([[(*])\s*([\p{L}_][\p{L}_'’\- ]{0,39}?)\s*([\])*])(?![\p{L}\p{N}_])/gu;

const CLOSING: Readonly<Record<string, string>> = {
  '[': ']',
  '(': ')',
  '*': '*',
};
const MAX_TAG_WORDS = 4;
const MUSIC_NOTES = /[♩♪♫♬]/gu;

/** Standalone hesitation tokens: um, uh, uhm, erm, er, hmm, hm, mm, mhm and stretched forms. */
const FILLER = /^(?:u+m+|u+h+m*|e+r+m*|h+m+|m{2,}|mhm)$/iu;
/** An all-caps token ("ER", "ERM", "MM") is an acronym or name, not a hesitation. */
const ALL_CAPS = /^\p{Lu}{2,}$/u;
const MILLIMETRE = /^m{2}$/iu;
const ENDS_WITH_NUMBER = /\p{N}$/u;
/**
 * Stretched Arabic hesitation sounds: "آآآ", "اااا", "ممم", "امم", "إممم". Arabic has
 * no letter case, so none of the Latin-only exceptions below apply here. "أمم" is a real
 * word ("nations") and stays.
 */
const ARABIC_FILLER = /^(?:آ+|ا{2,}|[اإ]?م{2,})$/u;

/** A filler unless it is all caps, or "mm" used as a unit after a number ("4 mm"). */
function isFiller(core: string, previous: string | undefined): boolean {
  if (ARABIC_FILLER.test(core)) return true;
  if (!FILLER.test(core) || ALL_CAPS.test(core)) return false;
  return !(
    MILLIMETRE.test(core) &&
    previous !== undefined &&
    ENDS_WITH_NUMBER.test(previous)
  );
}

const ATTACHABLE_PUNCTUATION = /^[,.;:!?…]+$/u;
const TERMINAL_PUNCTUATION = /[.!?…]/u;
/** Leftover separators; a sign or decimal point attached to a number (`-5`, `.5`) stays. */
const LEADING_SEPARATORS = /^(?:[\s,;:–—]|[.-](?!\p{N}))+/u;
const TRAILING_SEPARATORS = /[\s,;:\-–—]+$/u;
const MEANINGFUL = /[\p{L}\p{N}]/u;
const WORD_CORE = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/su;

function removeAudioEventTags(text: string): string {
  return text
    .replace(
      BOUNDED_TAG,
      (match, open: string, content: string, close: string) => {
        if (CLOSING[open] !== close) return match;
        const words = content.trim().split(/\s+/u);
        if (words.length > MAX_TAG_WORDS || !AUDIO_EVENT_WORD.test(content))
          return match;
        return ' ';
      },
    )
    .replace(MUSIC_NOTES, ' ');
}

/** Appends trailing punctuation from a dropped token to the kept word before it. */
function attachPunctuation(previous: string, punctuation: string): string {
  if (!punctuation) return previous;
  if (TERMINAL_PUNCTUATION.test(punctuation) && /[,;:]$/u.test(previous)) {
    return previous.replace(/[,;:]+$/u, '') + punctuation;
  }
  if (/\p{P}$/u.test(previous)) return previous;
  return previous + punctuation;
}

function removeFillers(text: string): string {
  const kept: string[] = [];
  for (const token of text.split(/\s+/u)) {
    if (!token) continue;
    const [, , core = '', trailing = ''] = WORD_CORE.exec(token) ?? [];
    const dropped = isFiller(core, kept[kept.length - 1])
      ? trailing
      : !core && ATTACHABLE_PUNCTUATION.test(token)
        ? token
        : null;
    if (dropped === null) {
      kept.push(token);
      continue;
    }
    if (kept.length > 0) {
      kept[kept.length - 1] = attachPunctuation(kept[kept.length - 1], dropped);
    }
  }
  return kept.join(' ');
}

/**
 * Known recognizer mishearings corrected to their canonical spelling, matched whole-word
 * (Latin or Arabic) and case-insensitively. Each entry is an unambiguous mis-transcription
 * with no legitimate competing meaning. "Unsupervised" (a real ML term), "Quinn"/"coin" (a
 * real name and a real word) and "فتاح" (a real Arabic name and word, "opener") are
 * deliberately left out: a blind replace would corrupt a sentence that genuinely uses them.
 */
const GLOSSARY: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<![\p{L}\p{N}_])Bataj(?![\p{L}\p{N}_])/giu, 'Ptah'],
  [/(?<![\p{L}\p{N}_])MCB(?![\p{L}\p{N}_])/giu, 'MCP'],
  [/(?<![\p{L}\p{N}_])An[ao]slos(?![\p{L}\p{N}_])/giu, 'Unsloth'],
];

function applyGlossary(text: string): string {
  return GLOSSARY.reduce(
    (acc, [pattern, replacement]) => acc.replace(pattern, replacement),
    text,
  );
}

/** Lowercased word core (via the shared `WORD_CORE` split), for repeat comparison only. */
function normalizeForCompare(token: string): string {
  const [, , core = ''] = WORD_CORE.exec(token) ?? [];
  return core.toLowerCase();
}

const MAX_REPEAT_PHRASE_WORDS = 6;

function sameBlock(
  tokens: readonly string[],
  a: number,
  b: number,
  length: number,
): boolean {
  for (let k = 0; k < length; k++) {
    if (
      normalizeForCompare(tokens[a + k]) !== normalizeForCompare(tokens[b + k])
    )
      return false;
  }
  return true;
}

/**
 * Drops an exact repeated phrase said twice in a row (a false start), such as
 * "deploy it, deploy it" or "the the build". Comparison ignores case and the
 * punctuation attached to each word; the first occurrence is kept.
 */
function removeAdjacentRepetition(text: string): string {
  const tokens = text.split(/\s+/u).filter((token) => token.length > 0);
  const kept: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const maxLength = Math.min(
      MAX_REPEAT_PHRASE_WORDS,
      Math.floor((tokens.length - i) / 2),
    );
    let matchLength = 0;
    // Smallest period first: a 1-word unit repeated 4x ("the the the the") also looks like
    // a 2-word period repeated twice, so starting from the longest length would leave half
    // the repeats uncollapsed.
    for (let length = 1; length <= maxLength; length++) {
      if (
        normalizeForCompare(tokens[i]) &&
        sameBlock(tokens, i, i + length, length)
      ) {
        matchLength = length;
        break;
      }
    }
    if (matchLength === 0) {
      kept.push(tokens[i]);
      i += 1;
      continue;
    }
    let repeatStart = i + matchLength;
    while (
      repeatStart + matchLength <= tokens.length &&
      sameBlock(tokens, i, repeatStart, matchLength)
    ) {
      repeatStart += matchLength;
    }
    for (let k = 0; k < matchLength; k++) kept.push(tokens[i + k]);
    i = repeatStart;
  }
  return kept.join(' ');
}

export interface FilterTranscriptOptions {
  /** True for very short (<250 ms) hands-free clips, where STT cough/thud hallucinations are dropped. */
  readonly shortClip?: boolean;
  /** True for hands-free clips of any length that started while agent audio played. */
  readonly overPlayback?: boolean;
}

/**
 * Exact normalized phrases Whisper/STT commonly hallucinates on short (<250 ms)
 * non-speech bursts (coughs, keyboard thuds) and on noise over playback. Kept disjoint from short user answers
 * ("no", "yes", "stop", "wait", "ok", "لا", "نعم", "وقف", "استنى", "خلاص").
 */
const SHORT_CLIP_HALLUCINATIONS = new Set([
  'thank you',
  'thank you very much',
  'thank you so much',
  'thank you for watching',
  'thanks',
  'thanks for watching',
  'you',
  'bye',
  'bye bye',
  'goodbye',
  'see you',
  'see you later',
  'subtitles',
  'captions',
  'please subscribe',
  'like and subscribe',
  'subscribe',
  'the end',
  'all rights reserved',
  'شكرا',
  'شكرا لك',
  'شكرا لكم',
  'شكرا جزيلا',
  'شكرا للمشاهدة',
  'شكرا على المشاهدة',
  'اشكرك',
  'اشكركم',
  'مع السلامة',
  'الى اللقاء',
  'ترجمة',
  'الترجمة',
  'اشتركوا في القناة',
  'لا تنسوا الاشتراك',
]);

/** Said alone over playback these are a listener's nod or noise; otherwise they are answers. */
const ACKNOWLEDGEMENTS = new Set([
  'yeah',
  'okay',
  'ok',
  'اه',
  'ايوه',
  'ايوة',
  'اوكي',
  'تمام',
]);

/** True when the transcript is nothing but "yeah", "okay" or an Arabic equivalent. */
export function isAcknowledgement(text: string): boolean {
  return ACKNOWLEDGEMENTS.has(normalizeForHallucination(text));
}

// "عفوا" stays out of the list: it is also a real one-word reply ("pardon?").
const SUBTITLE_ATTRIBUTION =
  /^(?:(?:subtitles?|captions?|translated|transcribed)\s+by\b|ترجمة\s+\S+)/u;

function normalizeForHallucination(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\p{Mn}\u0640]/gu, '')
    .replace(/[أإآٱ]/gu, 'ا')
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** A longer text can open like a credit and be a real request ("ترجمة الملف ده محتاجة…"). */
const MAX_ATTRIBUTION_WORDS = 3;

function isHallucination(
  text: string,
  { shortClip, overPlayback }: FilterTranscriptOptions,
): boolean {
  if (!shortClip && !overPlayback) return false;
  const normalized = normalizeForHallucination(text);
  if (SHORT_CLIP_HALLUCINATIONS.has(normalized)) return true;
  return (
    SUBTITLE_ATTRIBUTION.test(normalized) &&
    (shortClip === true ||
      text.trim().split(/\s+/u).length <= MAX_ATTRIBUTION_WORDS)
  );
}

/**
 * Removes audio-event tags (`[music]`, `[outro jingle]`, `(laughs)`), standalone filler
 * (`um`, `uh`, Arabic stretched vowels), a repeated phrase, and corrects known recognizer
 * mishearings via the glossary. For very short (<250 ms) clips (`options.shortClip`),
 * exact normalized Whisper hallucination phrases are also dropped; clips that started over
 * playback (`options.overPlayback`) lose those at any length. Returns `''` when
 * nothing meaningful remains, so the caller can discard the clip before any caption,
 * draft insertion or send.
 */
export function filterTranscriptNoise(
  text: string,
  options: FilterTranscriptOptions = {},
): string {
  const cleaned = removeAdjacentRepetition(
    removeFillers(removeAudioEventTags(applyGlossary(text))),
  )
    .replace(LEADING_SEPARATORS, '')
    .replace(TRAILING_SEPARATORS, '');
  if (!MEANINGFUL.test(cleaned)) return '';
  if (isHallucination(cleaned, options)) return '';
  return cleaned;
}

/**
 * Terminal end phrase ("that's all", "send it", "خلاص", "ابعت"), case-insensitive (Latin
 * only; Arabic has no case), trailing punctuation ignored. It must be the last words of the
 * clip, not a whole word glued to the one before, and not opened by a quote (`says "send
 * it".` only mentions the phrase).
 */
const END_PHRASE =
  /(?<![\p{L}\p{N}_'’"“‘«])(?:that['’]?s\s+all|send\s+it|خلاص|ابعت)[\s\p{P}]*$/iu;
/**
 * A negation in the same clause, up to three words before the phrase ("do not automatically",
 * "لا ابعت"). An over-eager match here only drops a valid end cue (the user repeats it or ends
 * manually); a missed one would wrongly auto-submit, so this errs toward matching too much.
 */
const NEGATED =
  /(?:^|[^\p{L}])(?:\p{L}*n['’]t|dont|do\s+not|never|not|cannot|لا|مش|ما)(?:\s+[\p{L}'’]+){0,3}\s*$/iu;

/**
 * Detects a terminal end phrase in an already filtered clip and strips it. Mid-sentence
 * uses ("that's all the files") and negated ones ("don't send it") are not cues. Mode gating
 * (Tap only) belongs to the caller.
 */
export function splitNarrationEndPhrase(text: string): {
  text: string;
  done: boolean;
} {
  const match = END_PHRASE.exec(text);
  if (!match) return { text, done: false };
  const before = text.slice(0, match.index);
  if (NEGATED.test(before)) return { text, done: false };
  return {
    text: before.replace(TRAILING_SEPARATORS, '').trim(),
    done: true,
  };
}
