import {
  isCostlyDecision,
  type ProjectDecision,
  type ProjectDecisionOption,
  type ProjectPart,
} from '@ptah-extension/shared';
import type { ProjectOutboxService } from '../state/project-outbox.service';

/** The four profile lines of a build-path option, in reading order. */
export const PROFILE_LINES = [
  { key: 'cost', label: 'Cost' },
  { key: 'limits', label: 'Limits' },
  { key: 'lockIn', label: 'Lock-in' },
  { key: 'leave', label: 'Leaving' },
] as const;

/**
 * The option title for the chosen depth. Simple view shows the plain label when
 * the data has one, never the technical label beside it; Technical shows the
 * real label.
 */
export function optionTitle(
  option: Pick<ProjectDecisionOption, 'label' | 'simple'>,
  simple: boolean,
): string {
  const plain = option.simple?.label.trim();
  return simple && plain ? plain : option.label;
}

/** What the option means: the plain meaning in Simple view when present, else the description. */
export function optionMeaning(
  option: Pick<ProjectDecisionOption, 'description' | 'simple'>,
  simple: boolean,
): string {
  const plain = option.simple?.meaning.trim();
  return simple && plain ? plain : option.description;
}

/** The lead text of a decision: plain "what + meaning" in Simple view, else the technical text. */
export function decisionLede(
  decision: Pick<ProjectDecision, 'explain' | 'simple'>,
  simple: boolean,
): string {
  return simple && decision.simple
    ? `${decision.simple.what} ${decision.simple.meaning}`
    : decision.explain;
}

/** Words for the costly marker. The marker is always a word plus an icon, never colour alone. */
export function costlyLabel(
  decision: Pick<ProjectDecision, 'expensive' | 'expensiveAfter'>,
): string | null {
  if (!isCostlyDecision(decision)) return null;
  if (decision.expensive) return 'Costly to change';
  const when = (decision.expensiveAfter ?? '')
    .trim()
    .replace(/[-_]+/g, ' ')
    .toLowerCase();
  if (when === '') return 'Costly to change later';
  return when.startsWith('first') || when.startsWith('after')
    ? `Costly to change after ${when.replace(/^after\s+/, '').replace(/^first\b/, 'the first')}`
    : `Costly to change after ${when}`;
}

const NOTICE_PATTERN = /tax or legal advice/i;
const FOLLOW_UP = /^(confirm|ask|check)\b/i;

/**
 * The sentence in which the data says "Ptah gives no tax or legal advice",
 * with the sentence after it when that one tells the reader what to do
 * ("Confirm this with a tax adviser..."). `null` when the data has none:
 * the page never adds the line to a decision that does not carry it.
 */
export function taxNotice(
  decision: Pick<ProjectDecision, 'explain' | 'simple'>,
): string | null {
  const sources = [
    decision.explain,
    decision.simple?.why,
    decision.simple?.meaning,
    decision.simple?.what,
  ];
  for (const text of sources) {
    if (!text) continue;
    const sentences = text.split(/(?<=[.!?])\s+/);
    const at = sentences.findIndex((s) => NOTICE_PATTERN.test(s));
    if (at < 0) continue;
    const next = sentences[at + 1];
    return next && FOLLOW_UP.test(next)
      ? `${sentences[at]} ${next}`
      : sentences[at];
  }
  return null;
}

const UNCONFIRMED = /not confirmed|not researched/i;

/** True when a profile line or a note says it was not confirmed. */
export function isUnconfirmed(text: string | undefined): boolean {
  return text !== undefined && UNCONFIRMED.test(text);
}

/**
 * Every sentence of a build-path profile or part note that says "not
 * confirmed" or "not researched", named by option and line. They stay
 * visible: a missing check is part of the choice.
 */
export function unconfirmedItems(
  options: readonly ProjectDecisionOption[],
  parts: readonly ProjectPart[],
): string[] {
  const items: string[] = [];
  for (const option of options) {
    const profile = option.profile ?? {};
    const lines = PROFILE_LINES.map((l) => profile[l.key] ?? '');
    if (
      lines.every((text) => /not researched/i.test(text)) &&
      lines.length > 0
    ) {
      items.push(
        `${option.label}: cost, limits, lock-in and leaving are not researched.`,
      );
      continue;
    }
    for (const line of PROFILE_LINES) {
      for (const sentence of (profile[line.key] ?? '').split(/(?<=\.)\s+/)) {
        if (isUnconfirmed(sentence)) {
          items.push(
            `${option.label}, ${line.label.toLowerCase()}: ${sentence}`,
          );
        }
      }
    }
    for (const part of parts) {
      const note = part.pathMap?.[option.id as keyof typeof part.pathMap]?.note;
      if (isUnconfirmed(note)) {
        items.push(`${option.label}, ${part.name.toLowerCase()}: ${note}`);
      }
    }
  }
  return items;
}

/**
 * "Choose this option" and "Save answer": stage the answer in the local
 * outbox and put it in the chat box of the wizard tab, when there is one.
 * Nothing is sent; the user presses Send in the chat box.
 */
export function stageAnswer(
  outbox: Pick<ProjectOutboxService, 'draftDecision' | 'composeDrafted'>,
  rootKey: string,
  tabId: string | null,
  decision: Pick<ProjectDecision, 'id' | 'title' | 'options'>,
  optionId: string,
): boolean {
  const drafted = outbox.draftDecision(rootKey, decision, optionId);
  if (drafted && tabId !== null) outbox.composeDrafted(rootKey, tabId);
  return drafted;
}
