import type {
  BotDraftFieldName,
  BotDraftHint,
  BotDraftInput,
  BotRuntime,
} from '@ptah-extension/shared';

const HIDDEN_CHAR_PATTERN =
  /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

const LINK_PATTERN = /\b(?:https?:\/\/|www\.)/i;

const SENSITIVE_WORD_PATTERNS: ReadonlyArray<{
  label: string;
  regex: RegExp;
}> = [
  { label: 'secret', regex: /\bsecrets?\b/i },
  { label: 'token', regex: /\btokens?\b/i },
  { label: 'password', regex: /\bpasswords?\b/i },
  { label: 'api key', regex: /\bapi[-_\s]?keys?\b/i },
  { label: 'credential', regex: /\bcredentials?\b/i },
  {
    label: 'ignore previous/all',
    regex: /\bignore\s+(?:(?:previous|prior|above|all)\b)/i,
  },
  {
    label: 'send ... to',
    regex: /\bsend\b[^.\n]{0,60}\bto\b/i,
  },
  { label: 'upload', regex: /\bupload(?:s|ed|ing)?\b/i },
  { label: 'exfiltrate', regex: /\bexfiltrat(?:e|es|ed|ing|ion)\b/i },
];

/** Removes zero-width and bidirectional control characters from a string. */
export function stripHiddenCharacters(value: string): {
  cleaned: string;
  removedCount: number;
} {
  let removedCount = 0;
  const cleaned = value.replace(HIDDEN_CHAR_PATTERN, () => {
    removedCount++;
    return '';
  });
  return { cleaned, removedCount };
}

function stripHiddenFromRuntime(runtime: BotRuntime): {
  cleaned: BotRuntime;
  removedCount: number;
} {
  if (runtime.kind === 'default') {
    return { cleaned: runtime, removedCount: 0 };
  }
  let removedCount = 0;
  const cleanOptional = (value: string | undefined): string | undefined => {
    if (value === undefined) return undefined;
    const stripped = stripHiddenCharacters(value);
    removedCount += stripped.removedCount;
    return stripped.cleaned;
  };
  if (runtime.kind === 'main') {
    const model = stripHiddenCharacters(runtime.model);
    removedCount += model.removedCount;
    const effort = cleanOptional(runtime.effort);
    return {
      cleaned: {
        ...runtime,
        model: model.cleaned,
        ...(effort === undefined ? {} : { effort }),
      },
      removedCount,
    };
  }
  const model = cleanOptional(runtime.model);
  const effort = cleanOptional(runtime.effort);
  return {
    cleaned: {
      ...runtime,
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
    },
    removedCount,
  };
}

function stripHiddenFromStringArray(values: readonly string[]): {
  cleaned: string[];
  removedCount: number;
} {
  let removedCount = 0;
  const cleaned = values.map((entry) => {
    const stripped = stripHiddenCharacters(entry);
    removedCount += stripped.removedCount;
    return stripped.cleaned;
  });
  return { cleaned, removedCount };
}

function addHiddenHint(
  hints: BotDraftHint[],
  field: BotDraftFieldName,
  removedCount: number,
  line?: number,
): void {
  if (removedCount <= 0) return;
  const detail =
    removedCount === 1
      ? 'Removed 1 hidden character.'
      : `Removed ${removedCount} hidden characters.`;
  hints.push({
    code: 'hidden-characters-removed',
    field,
    ...(line === undefined ? {} : { line }),
    detail,
  });
}

function scanTextForContentHints(
  text: string,
  field: BotDraftFieldName,
  hints: BotDraftHint[],
  line?: number,
): void {
  if (LINK_PATTERN.test(text)) {
    hints.push({
      code: 'link',
      field,
      ...(line === undefined ? {} : { line }),
      detail: 'Contains an external link.',
    });
  }
  for (const { label, regex } of SENSITIVE_WORD_PATTERNS) {
    if (regex.test(text)) {
      hints.push({
        code: 'sensitive-word',
        field,
        ...(line === undefined ? {} : { line }),
        detail: `Contains sensitive phrase "${label}".`,
      });
    }
  }
}

function scanInstructionsLines(
  instructions: string,
  hiddenHints: BotDraftHint[],
  contentHints: BotDraftHint[],
): string {
  const lines = instructions.split('\n');
  const cleanedLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const { cleaned, removedCount } = stripHiddenCharacters(lines[i]);
    cleanedLines.push(cleaned);
    addHiddenHint(hiddenHints, 'instructions', removedCount, lineNumber);
    scanTextForContentHints(cleaned, 'instructions', contentHints, lineNumber);
  }
  return cleanedLines.join('\n');
}

/**
 * Strips zero-width and bidirectional control characters from text fields of a
 * full draft and collects non-blocking safety hints.
 */
export function sanitizeAndInspectBotDraft(draft: BotDraftInput): {
  cleaned: BotDraftInput;
  hints: BotDraftHint[];
} {
  const hiddenHints: BotDraftHint[] = [];
  const contentHints: BotDraftHint[] = [];

  const name = stripHiddenCharacters(draft.name);
  addHiddenHint(hiddenHints, 'name', name.removedCount);
  scanTextForContentHints(name.cleaned, 'name', contentHints);

  const description = stripHiddenCharacters(draft.description);
  addHiddenHint(hiddenHints, 'description', description.removedCount);
  scanTextForContentHints(description.cleaned, 'description', contentHints);

  const whyBot = stripHiddenCharacters(draft.whyBot);
  addHiddenHint(hiddenHints, 'whyBot', whyBot.removedCount);
  scanTextForContentHints(whyBot.cleaned, 'whyBot', contentHints);

  const cleanedInstructions = scanInstructionsLines(
    draft.instructions,
    hiddenHints,
    contentHints,
  );

  const runtime = stripHiddenFromRuntime(draft.runtime);
  addHiddenHint(hiddenHints, 'runtime', runtime.removedCount);

  const skills = stripHiddenFromStringArray(draft.skills);
  addHiddenHint(hiddenHints, 'skills', skills.removedCount);

  const allow = stripHiddenFromStringArray(draft.toolRequirements.allow);
  const deny = stripHiddenFromStringArray(draft.toolRequirements.deny);
  addHiddenHint(
    hiddenHints,
    'toolRequirements',
    allow.removedCount + deny.removedCount,
  );

  const triggerNotes = stripHiddenFromStringArray(draft.triggerNotes);
  addHiddenHint(hiddenHints, 'triggerNotes', triggerNotes.removedCount);
  for (const note of triggerNotes.cleaned) {
    scanTextForContentHints(note, 'triggerNotes', contentHints);
  }

  return {
    cleaned: {
      ...draft,
      name: name.cleaned,
      description: description.cleaned,
      whyBot: whyBot.cleaned,
      instructions: cleanedInstructions,
      runtime: runtime.cleaned,
      skills: skills.cleaned,
      toolRequirements: {
        allow: allow.cleaned,
        deny: deny.cleaned,
      },
      triggerNotes: triggerNotes.cleaned,
    },
    hints: [...hiddenHints, ...contentHints],
  };
}
