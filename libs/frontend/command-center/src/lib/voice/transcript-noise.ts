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

const CLOSING: Readonly<Record<string, string>> = { '[': ']', '(': ')', '*': '*' };
const MAX_TAG_WORDS = 4;
const MUSIC_NOTES = /[♩♪♫♬]/gu;

/** Standalone hesitation tokens: um, uh, uhm, erm, er, hmm, hm, mm, mhm and stretched forms. */
const FILLER = /^(?:u+m+|u+h+m*|e+r+m*|h+m+|m{2,}|mhm)$/iu;
/** An all-caps token ("ER", "ERM", "MM") is an acronym or name, not a hesitation. */
const ALL_CAPS = /^\p{Lu}{2,}$/u;
const MILLIMETRE = /^m{2}$/iu;
const ENDS_WITH_NUMBER = /\p{N}$/u;

/** A filler unless it is all caps, or "mm" used as a unit after a number ("4 mm"). */
function isFiller(core: string, previous: string | undefined): boolean {
  if (!FILLER.test(core) || ALL_CAPS.test(core)) return false;
  return !(MILLIMETRE.test(core) && previous !== undefined && ENDS_WITH_NUMBER.test(previous));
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
    .replace(BOUNDED_TAG, (match, open: string, content: string, close: string) => {
      if (CLOSING[open] !== close) return match;
      const words = content.trim().split(/\s+/u);
      if (words.length > MAX_TAG_WORDS || !AUDIO_EVENT_WORD.test(content)) return match;
      return ' ';
    })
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
    const dropped = isFiller(core, kept[kept.length - 1]) ? trailing : !core && ATTACHABLE_PUNCTUATION.test(token) ? token : null;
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
 * Removes audio-event tags (`[music]`, `[outro jingle]`, `(laughs)`) and standalone filler
 * (`um`, `uh`) from an STT result. Returns `''` when nothing meaningful remains, so the
 * caller can discard the clip before any caption, draft insertion or send.
 */
export function filterTranscriptNoise(text: string): string {
  const cleaned = removeFillers(removeAudioEventTags(text))
    .replace(LEADING_SEPARATORS, '')
    .replace(TRAILING_SEPARATORS, '');
  return MEANINGFUL.test(cleaned) ? cleaned : '';
}

/**
 * Terminal end phrase ("that's all", "send it"), case-insensitive, trailing punctuation
 * ignored. It must be the last words of the clip, not a whole word glued to the one before,
 * and not opened by a quote (`says "send it".` only mentions the phrase).
 */
const END_PHRASE = /(?<![\p{L}\p{N}_'’"“‘«])(?:that['’]?s\s+all|send\s+it)[\s\p{P}]*$/iu;
/** A negation in the same clause, up to three words before the phrase ("do not automatically"). */
const NEGATED =
  /(?:^|[^\p{L}])(?:\p{L}*n['’]t|dont|do\s+not|never|not|cannot)(?:\s+[\p{L}'’]+){0,3}\s*$/iu;

/**
 * Detects a terminal end phrase in an already filtered clip and strips it. Mid-sentence
 * uses ("that's all the files") and negated ones ("don't send it") are not cues. Mode gating
 * (Tap only) belongs to the caller.
 */
export function splitNarrationEndPhrase(text: string): { text: string; done: boolean } {
  const match = END_PHRASE.exec(text);
  if (!match) return { text, done: false };
  const before = text.slice(0, match.index);
  if (NEGATED.test(before)) return { text, done: false };
  return {
    text: before.replace(TRAILING_SEPARATORS, '').trim(),
    done: true,
  };
}
