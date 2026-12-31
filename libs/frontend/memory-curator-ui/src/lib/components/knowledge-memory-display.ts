import {
  revealHiddenCharacters,
  type KnowledgeImportedMemoryWire,
} from '@ptah-extension/shared';

export interface MemoryDisplayField {
  readonly name: string;
  readonly label: string;
  readonly values: readonly string[];
}

/** A held memory as the review shows it: hidden characters are markers. */
export interface MemoryDisplay {
  readonly id: string;
  readonly tier: KnowledgeImportedMemoryWire['tier'];
  readonly kind: KnowledgeImportedMemoryWire['kind'];
  readonly title: string;
  readonly content: string;
  readonly fields: readonly MemoryDisplayField[];
  readonly passages: readonly string[];
  /** Hidden characters in all the texts of the memory together. */
  readonly hiddenCount: number;
}

/** The first 60 characters. A marker counts as one, so none is cut in half. */
const TITLE_START_RE = /^(?:⟦U\+[0-9A-F]{4,6}⟧|[\s\S]){0,60}/u;

/**
 * The subject, or else the first words of the content. Only a single word
 * longer than the limit is cut. Takes text that is already revealed.
 */
function memoryTitle(subject: string, content: string): string {
  if (subject.trim()) return subject.trim();
  const whole = content.trim();
  if (whole === '') return 'No subject';
  const start = TITLE_START_RE.exec(whole)?.[0] ?? '';
  if (start.length === whole.length) return whole;
  const endsInsideWord = /\S/.test(whole.charAt(start.length));
  return `${endsInsideWord ? start.replace(/\s+\S*$/, '') : start.trimEnd()}…`;
}

/**
 * Prepares a held memory for the review. Accepting a memory puts its text in
 * the model prompt, so every text goes through `revealHiddenCharacters`: the
 * user must not accept a character they cannot see.
 */
export function memoryDisplay(
  memory: KnowledgeImportedMemoryWire,
): MemoryDisplay {
  let hiddenCount = 0;
  const reveal = (text: string | null): string => {
    const revealed = revealHiddenCharacters(text ?? '');
    for (const { count } of revealed.hidden) hiddenCount += count;
    return revealed.text;
  };
  // Reveal before the blank filter: a value of only hidden characters stays.
  const field = (
    name: string,
    label: string,
    values: readonly (string | null)[],
  ): MemoryDisplayField => ({
    name,
    label,
    values: values.map(reveal).filter((value) => value.trim() !== ''),
  });

  const content = reveal(memory.content);
  const title = memoryTitle(reveal(memory.subject), content);
  const fields = [
    field('request', 'Request', [memory.request]),
    field('investigated', 'Investigated', [memory.investigated]),
    field('learned', 'Learned', [memory.learned]),
    field('completed', 'Completed', [memory.completed]),
    field('nextSteps', 'Next steps', [memory.nextSteps]),
    field('concepts', 'Concepts', memory.concepts),
    field('files', 'Files', memory.files),
  ].filter(({ values }) => values.length > 0);
  const passages = memory.passages.map(reveal);

  return {
    id: memory.id,
    tier: memory.tier,
    kind: memory.kind,
    title,
    content,
    fields,
    passages,
    hiddenCount,
  };
}
