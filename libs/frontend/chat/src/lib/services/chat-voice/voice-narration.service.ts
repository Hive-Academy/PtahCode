import { inject, Injectable } from '@angular/core';
import { SPOKEN_BLOCK_FORMAT } from '@ptah-extension/shared';
import {
  TabManagerService,
  validCommandCenterOrigin,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';

/** Lines the model receives with a message; the chat never shows them. */
export const CHAT_SPOKEN_FORMAT = {
  full: SPOKEN_BLOCK_FORMAT,
  reminder:
    'Keep writing the invisible spoken blocks: with tools, a short opening block before the first tool call and a closing block with the result; without tools, one block with the answer. Start each block on its own line, with no text before it.',
  stop: 'Live voice is off. Stop writing the spoken block.',
} as const;

/**
 * Instruction lines that earlier versions sent. A stored or queued prompt can
 * still carry one of them (last, or before a Command Center status block), so
 * they stay removable from the visible text.
 */
const LEGACY_CHAT_SPOKEN_FORMAT = [
  `Write invisible spoken blocks in this format: <!-- spoken: ... -->. If this reply needs tools, first write one short block, before your first tool call: 1-2 natural sentences that say what you understood and what you will do now. Then do the work. After the work, write one closing block that says the result in 1-4 short sentences. If no tools are needed, write one block only, at the start, with the answer. The chat shows only the written reply, so it must answer on its own, once; it must not copy a block word for word. Write sentences a person can listen to, in the language of the user's last message. Inside a block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Start each block on its own line, with no indentation and no text before it on that line. Put the full written reply outside the blocks.`,
  `Write invisible spoken blocks in this format: <!-- spoken: ... -->. If this reply needs tools, first write one short block, before your first tool call: 1-2 natural sentences that say what you understood and what you will do now. Then do the work. After the work, write one closing block that says the result in 1-4 short sentences. If no tools are needed, write one block only, at the start, with the answer. The chat shows only the written reply, so it must answer on its own, once; it must not copy a block word for word. Write sentences a person can listen to, in the language of the user's last message. Inside a block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Put the full written reply outside the blocks.`,
  'Keep writing the invisible spoken blocks: with tools, a short opening block before the first tool call and a closing block with the result; without tools, one block with the answer.',
  `Write invisible spoken blocks in this format: <!-- spoken: ... -->. If this reply needs tools, first write one short block, before your first tool call: 1-2 natural sentences that say what you understood and what you will do now. Then do the work. Start the final text with one more block that says the result in 1-4 short sentences. If no tools are needed, write one block only, at the start, with the answer. Write sentences a person can listen to, in the language of the user's last message. Inside a block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Put the full written reply outside the blocks.`,
  `Start this reply with exactly one invisible spoken block, in the first text segment only, in this format: <!-- spoken: ... -->. Write 1-4 short, natural sentences a person can listen to. Match the language of the user's last message. Give the answer or outcome first, then say what is running, done or failed. Inside the block use no URLs, file paths, commit hashes, IDs, code, inline code, tables or Markdown, and never "--" or "-->". Put the full written reply after the block.`,
  'Keep starting each reply with the one invisible spoken block, in the first text segment only.',
] as const;

type SpokenPhase = keyof typeof CHAT_SPOKEN_FORMAT;

/** The narration part of one send. */
export interface NarrationStamp {
  /** The backend prompt. The bubble and the stored message keep the clean text. */
  apply(prompt: string): string;
  /** The backend took the message with this id. */
  accepted(messageId: string): void;
}

/** The instruction the session of a tab got. */
interface Instruction {
  readonly messageId: string;
  /** Null until the session of a first message has its id. */
  sessionId: string | null;
  /** The message that carried the stop line; it counts once it is in the tab. */
  stopMessageId?: string;
}

const NO_STAMP: NarrationStamp = {
  apply: (prompt) => prompt,
  accepted: () => undefined,
};
/** Queued messages whose stamp is remembered for a repeated submission. */
const MAX_QUEUED_STAMPS = 100;

/**
 * Asks the model of the chat session that owns live voice for invisible
 * spoken blocks: an opening block before the first tool call and a closing
 * block with the result. A first message gets the full instruction, later
 * messages a short reminder, and the first message after voice ends a stop
 * line. No chat runtime takes a new system prompt inside a session, so each
 * request travels with the message in a `<system-reminder>` block.
 */
@Injectable({ providedIn: 'root' })
export class VoiceNarrationService {
  private readonly owner = inject(VoiceOwnerService);
  private readonly tabs = inject(TabManagerService);

  private readonly instructed = new Map<string, Instruction>();
  private readonly queued = new Map<string, NarrationStamp>();

  stamp(
    tabId: string,
    content: string,
    origin: 'generated' | undefined,
  ): NarrationStamp {
    const phase = this.phaseFor(tabId, content, origin);
    if (!phase) return NO_STAMP;
    return {
      apply: (prompt) => defuse(prompt) + blockOf(CHAT_SPOKEN_FORMAT[phase]),
      accepted: (messageId) => {
        const record = this.instructed.get(tabId);
        if (phase === 'full')
          this.instructed.set(tabId, {
            messageId,
            sessionId: this.tabOf(tabId)?.claudeSessionId ?? null,
          });
        // A queued message can still be withdrawn, so the record stays.
        else if (phase === 'stop' && record) record.stopMessageId = messageId;
      },
    };
  }

  /**
   * The stamp of a message for the backend queue. The backend compares a
   * repeated submission with the first one, so both must carry the same text.
   */
  stampQueued(
    clientMessageId: string,
    tabId: string,
    content: string,
    origin: 'generated' | undefined,
  ): NarrationStamp {
    const known = this.queued.get(clientMessageId);
    if (known) return known;
    const stamp = this.stamp(tabId, content, origin);
    this.queued.set(clientMessageId, stamp);
    if (this.queued.size > MAX_QUEUED_STAMPS) {
      const [oldest] = this.queued.keys();
      this.queued.delete(oldest);
    }
    return stamp;
  }

  private phaseFor(
    tabId: string,
    content: string,
    origin: 'generated' | undefined,
  ): SpokenPhase | null {
    // The rest of a slash command is its arguments.
    if (origin || content.trimStart().startsWith('/')) return null;
    const tab = this.tabOf(tabId);
    const has = (id: string | undefined) =>
      id !== undefined && !!tab?.messages.some((message) => message.id === id);
    const record = this.instructionOf(tabId, has);
    if (!this.owner.isActive(tabId) && !this.awaitsRebind(tabId)) {
      if (!record) return null;
      if (!has(record.stopMessageId)) return 'stop';
      this.instructed.delete(tabId);
      return null;
    }
    // Without presence the microphone still opens, and voice can start muted.
    const presence = this.owner.presence();
    if (!presence || presence.muted) return null;
    // A rewind or a compaction removes the message that carried the instruction.
    return record && !record.stopMessageId && has(record.messageId)
      ? 'reminder'
      : 'full';
  }

  /**
   * True for the first turn of a new Command Center. Its voice was claimed
   * before the tab existed, and the claim gets the tab id only after this send.
   */
  private awaitsRebind(tabId: string): boolean {
    const owner = this.owner.owner();
    if (owner?.surface !== 'command-center' || owner.tabId !== '') return false;
    const tab = this.tabOf(tabId);
    return (
      !tab?.claudeSessionId &&
      validCommandCenterOrigin(tab?.commandCenterOrigin)
    );
  }

  /** Forgets the instruction when `/clear` or a loaded session replaced its session. */
  private instructionOf(
    tabId: string,
    has: (messageId: string) => boolean,
  ): Instruction | null {
    const record = this.instructed.get(tabId);
    if (!record) return null;
    const sessionId = this.tabOf(tabId)?.claudeSessionId ?? null;
    if (has(record.messageId)) record.sessionId ??= sessionId;
    else if (record.sessionId === null || record.sessionId !== sessionId) {
      this.instructed.delete(tabId);
      return null;
    }
    return record;
  }

  private tabOf(tabId: string) {
    return this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab;
  }
}

function blockOf(line: string): string {
  return `\n\n<system-reminder>\n${line}\n</system-reminder>`;
}

const REMINDER_OPEN = '\n\n<system-reminder>\n';
const CLOSE_TAG = '</system-reminder>';
const REMINDER_CLOSE = `\n${CLOSE_TAG}`;

/**
 * The text the user wrote, from a prompt the backend gives back. A Command
 * Center status block can follow the instruction; it stays where it is.
 */
export function withoutNarration(prompt: string): string {
  const stripped = withoutTrailingNarration(prompt);
  if (stripped !== prompt) return stripped;
  const at = prompt.lastIndexOf(REMINDER_OPEN);
  if (at < 0 || !prompt.endsWith(REMINDER_CLOSE)) return prompt;
  const tail = prompt.slice(at);
  // A tail with an earlier closing tag is not one block.
  if (tail.indexOf(CLOSE_TAG) !== tail.length - CLOSE_TAG.length) return prompt;
  const head = prompt.slice(0, at);
  const headStripped = withoutTrailingNarration(head);
  return headStripped === head ? prompt : headStripped + tail;
}

function withoutTrailingNarration(prompt: string): string {
  for (const line of [
    ...Object.values(CHAT_SPOKEN_FORMAT),
    ...LEGACY_CHAT_SPOKEN_FORMAT,
  ]) {
    const block = blockOf(line);
    if (prompt.endsWith(block)) return prompt.slice(0, -block.length);
  }
  return prompt;
}

/** A reminder tag the user typed stays visible text and cannot end the block. */
function defuse(text: string): string {
  return text.replace(/<(\/?)system-reminder>/gi, '<$1system_reminder>');
}
