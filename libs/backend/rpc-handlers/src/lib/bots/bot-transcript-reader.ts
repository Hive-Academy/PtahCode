import {
  BotDomainError,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import {
  BotRepositoryError,
  type BotRepository,
  type BotRunRepository,
  type StoredBotRun,
  type StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import {
  BOT_RUNS_MAX_LIMIT,
  BOT_TRANSCRIPT_MAX_LIMIT,
  BOT_TRANSCRIPT_TEXT_MAX_LENGTH,
  type BotScope,
  type BotTranscriptEntry,
  type BotTranscriptRole,
  type BotsTranscriptParams,
  type BotsTranscriptResult,
  type FlatStreamEventUnion,
  type SessionId,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { ChatHistoryReadService } from '../chat/session/chat-history-read.service';

export const BOT_TRANSCRIPT_READER_TOKEN = Symbol.for(
  'PtahBotTranscriptReader',
);

export interface BotTranscriptReaderPort {
  readTranscript(params: BotsTranscriptParams): Promise<BotsTranscriptResult>;
}

export interface BotTranscriptReaderDependencies {
  readonly workspaceAuthorization: Pick<
    BotWorkspaceAuthorizationPort,
    'authorize'
  >;
  readonly botRepository: Pick<BotRepository, 'get'> | null;
  readonly runRepository: Pick<
    BotRunRepository,
    'findConversation' | 'listRuns'
  > | null;
  readonly historyRead: Pick<ChatHistoryReadService, 'readForResume'> | null;
  readonly logger: Pick<Logger, 'warn'>;
}

const DEFAULT_TRANSCRIPT_RUNS_LIMIT = 25;
const MAX_TRANSCRIPT_ENTRIES = 200;
const MAX_SCAN_PAGES = 20;
const CURSOR_REGEX = /^[0-9]+$/;

interface ParsedMessage {
  readonly messageId: string;
  readonly role: BotTranscriptRole;
  readonly timestamp: number;
  readonly clientMessageId?: string;
  readonly blocks: Map<number, string[]>;
}

interface SessionTurn {
  readonly userText: string;
  readonly userTimestamp: number;
  readonly clientMessageId?: string;
  readonly assistantMessages: {
    readonly text: string;
    readonly timestamp: number;
  }[];
}

function toIntTimestamp(timestamp: number): number {
  if (!Number.isFinite(timestamp)) return 0;
  return Math.max(0, Math.trunc(timestamp));
}

function normalizePromptText(text: string): string {
  return text.trim();
}

function joinMessageBlocks(blocks: Map<number, string[]>): string {
  const ordered = [...blocks.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, chunks]) => chunks.join(''))
    .filter((block) => block.length > 0);
  if (ordered.length === 0) return '';
  let combined = ordered[0];
  for (let i = 1; i < ordered.length; i++) {
    const next = ordered[i];
    if (!combined.endsWith('\n') && !next.startsWith('\n')) {
      combined += '\n\n' + next;
    } else {
      combined += next;
    }
  }
  return combined;
}

/**
 * Extracts chronological root user/assistant turns from session history
 * events, excluding nested subagent messages and all tool payloads.
 */
export function extractSessionTurns(
  events: readonly FlatStreamEventUnion[],
): SessionTurn[] {
  const messages: ParsedMessage[] = [];
  const byId = new Map<string, ParsedMessage>();

  for (const event of events) {
    if (event.parentToolUseId) continue;

    if (event.eventType === 'message_start') {
      let msg = byId.get(event.messageId);
      if (!msg) {
        msg = {
          messageId: event.messageId,
          role: event.role,
          timestamp: event.timestamp,
          clientMessageId: event.clientMessageId,
          blocks: new Map<number, string[]>(),
        };
        byId.set(event.messageId, msg);
        messages.push(msg);
      }
      continue;
    }

    if (event.eventType === 'text_delta') {
      const msg = byId.get(event.messageId);
      if (!msg) continue;
      const idx = Number.isFinite(event.blockIndex) ? event.blockIndex : 0;
      let chunks = msg.blocks.get(idx);
      if (!chunks) {
        chunks = [];
        msg.blocks.set(idx, chunks);
      }
      chunks.push(event.delta);
    }
  }

  const turns: SessionTurn[] = [];
  let current: SessionTurn | null = null;

  for (const msg of messages) {
    const text = joinMessageBlocks(msg.blocks);
    if (msg.role === 'user') {
      current = {
        userText: text,
        userTimestamp: msg.timestamp,
        clientMessageId: msg.clientMessageId,
        assistantMessages: [],
      };
      turns.push(current);
      continue;
    }
    if (msg.role === 'assistant' && current && text.trim().length > 0) {
      current.assistantMessages.push({
        text,
        timestamp: msg.timestamp,
      });
    }
  }

  return turns;
}

/**
 * Aligns dispatched runs on a single session (ordered oldest-first) to the
 * chronological root turns replayed from that session's history.
 */
function alignSessionRunsToTurns(
  runsAsc: readonly StoredBotRun[],
  turns: readonly SessionTurn[],
): Map<string, SessionTurn> {
  const matched = new Map<string, SessionTurn>();
  const usedTurnIndices = new Set<number>();

  // 1. Exact clientMessageId correlation when available.
  for (const run of runsAsc) {
    if (run.startedAt === null) continue;
    const idx = turns.findIndex(
      (turn, i) => !usedTurnIndices.has(i) && turn.clientMessageId === run.id,
    );
    if (idx !== -1) {
      matched.set(run.id, turns[idx]);
      usedTurnIndices.add(idx);
    }
  }

  // 2. Chronological prompt matching for remaining runs, avoiding attributing
  //    a turn to an early-failed run when a later non-failed run shares the prompt.
  let searchFrom = 0;
  for (let runIdx = 0; runIdx < runsAsc.length; runIdx++) {
    const run = runsAsc[runIdx];
    if (run.startedAt === null || matched.has(run.id)) continue;
    const runPrompt = normalizePromptText(run.prompt);
    if (!runPrompt) continue;

    let candidateIdx = -1;
    for (let i = searchFrom; i < turns.length; i++) {
      if (usedTurnIndices.has(i)) continue;
      if (normalizePromptText(turns[i].userText) === runPrompt) {
        candidateIdx = i;
        break;
      }
    }
    if (candidateIdx === -1) continue;

    if (run.state === 'failed') {
      let matchingRemainingTurns = 0;
      for (let i = candidateIdx; i < turns.length; i++) {
        if (
          !usedTurnIndices.has(i) &&
          normalizePromptText(turns[i].userText) === runPrompt
        ) {
          matchingRemainingTurns++;
        }
      }
      let matchingLaterNonFailedRuns = 0;
      for (let j = runIdx + 1; j < runsAsc.length; j++) {
        const later = runsAsc[j];
        if (
          later.startedAt !== null &&
          !matched.has(later.id) &&
          later.state !== 'failed' &&
          normalizePromptText(later.prompt) === runPrompt
        ) {
          matchingLaterNonFailedRuns++;
        }
      }
      if (matchingLaterNonFailedRuns >= matchingRemainingTurns) {
        continue;
      }
    }

    matched.set(run.id, turns[candidateIdx]);
    usedTurnIndices.add(candidateIdx);
    searchFrom = candidateIdx + 1;
  }

  return matched;
}

function makeBoundedEntry(
  runId: string,
  role: BotTranscriptRole,
  text: string,
  timestamp: number,
): BotTranscriptEntry {
  const truncated = text.length > BOT_TRANSCRIPT_TEXT_MAX_LENGTH;
  return {
    runId,
    role,
    text: truncated ? text.slice(0, BOT_TRANSCRIPT_TEXT_MAX_LENGTH) : text,
    timestamp: toIntTimestamp(timestamp),
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Read-only bot transcript reader. Authorizes workspace + bot ownership via
 * the bot's own conversation links and reads linked session histories through
 * `ChatHistoryReadService.readForResume` without activation or writes.
 */
export class BotTranscriptReader implements BotTranscriptReaderPort {
  constructor(private readonly deps: BotTranscriptReaderDependencies) {}

  async readTranscript(
    params: BotsTranscriptParams,
  ): Promise<BotsTranscriptResult> {
    const authorizedRoot = await this.deps.workspaceAuthorization.authorize(
      params.workspaceRoot,
    );
    if (!this.deps.botRepository || !this.deps.runRepository) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot storage is unavailable.',
      );
    }

    this.assertBotExists(this.deps.botRepository, params.botId, authorizedRoot);

    if (params.cursor !== undefined && !CURSOR_REGEX.test(params.cursor)) {
      throw new BotDomainError('INVALID_PARAMS', 'Invalid transcript cursor.');
    }

    const snapshot = this.deps.runRepository.findConversation(
      params.botId,
      authorizedRoot,
    );
    if (!snapshot) {
      return { entries: [], nextCursor: null };
    }

    const { allRunsDesc, links } = this.loadConversationRunsAndLinks(
      this.deps.runRepository,
      snapshot.conversation.id,
    );
    const linkById = new Map<string, StoredBotSessionLink>(
      links.map((link) => [link.id, link]),
    );

    if (params.linkId !== undefined && !linkById.has(params.linkId)) {
      return { entries: [], nextCursor: null };
    }

    const { targetRunsDesc, nextCursor } = this.selectTargetRuns(
      allRunsDesc,
      params,
    );
    if (targetRunsDesc.length === 0) {
      return { entries: [], nextCursor: null };
    }

    const resolveSessionId = (run: StoredBotRun): string | null =>
      run.sessionId ??
      (run.linkId ? (linkById.get(run.linkId)?.sessionId ?? null) : null);

    const neededSessions = new Set<string>();
    for (const run of targetRunsDesc) {
      if (run.startedAt === null) continue;
      const sessionId = resolveSessionId(run);
      if (sessionId) neededSessions.add(sessionId);
    }

    const turnsBySession = await this.readTurnsBySession(
      params.botId,
      neededSessions,
    );

    const matchedTurnByRunId = new Map<string, SessionTurn>();
    for (const sessionId of neededSessions) {
      const turns = turnsBySession.get(sessionId);
      if (!turns || turns.length === 0) continue;
      const sessionRunsAsc = allRunsDesc
        .filter((run) => resolveSessionId(run) === sessionId)
        .reverse();
      for (const [runId, turn] of alignSessionRunsToTurns(
        sessionRunsAsc,
        turns,
      )) {
        matchedTurnByRunId.set(runId, turn);
      }
    }

    const entries: BotTranscriptEntry[] = [];
    const targetRunsAsc = [...targetRunsDesc].reverse();
    for (const run of targetRunsAsc) {
      const turn = matchedTurnByRunId.get(run.id);
      if (!turn) continue;
      const userText =
        turn.userText.trim().length > 0 ? turn.userText : run.prompt;
      if (userText.trim().length > 0) {
        entries.push(
          makeBoundedEntry(run.id, 'user', userText, turn.userTimestamp),
        );
      }
      for (const assistantMsg of turn.assistantMessages) {
        if (assistantMsg.text.trim().length === 0) continue;
        entries.push(
          makeBoundedEntry(
            run.id,
            'assistant',
            assistantMsg.text,
            assistantMsg.timestamp,
          ),
        );
      }
    }

    const bounded =
      entries.length > MAX_TRANSCRIPT_ENTRIES
        ? entries.slice(-MAX_TRANSCRIPT_ENTRIES)
        : entries;

    return { entries: bounded, nextCursor };
  }

  private assertBotExists(
    botRepository: Pick<BotRepository, 'get'>,
    botId: string,
    authorizedRoot: string,
  ): void {
    const scopes: readonly BotScope[] = [
      { kind: 'user' },
      { kind: 'workspace', workspaceRoot: authorizedRoot },
    ];
    let found = false;
    for (const scope of scopes) {
      try {
        if (botRepository.get(botId, scope)) {
          found = true;
        }
      } catch (error: unknown) {
        if (error instanceof BotDomainError) throw error;
        if (error instanceof BotRepositoryError) {
          const code =
            error.code === 'scope-denied'
              ? 'UNAUTHORIZED_WORKSPACE'
              : error.code === 'not-found'
                ? 'BOT_NOT_FOUND'
                : 'PERSISTENCE_UNAVAILABLE';
          throw new BotDomainError(code, 'Bot storage refused the operation.');
        }
        throw new BotDomainError(
          'PERSISTENCE_UNAVAILABLE',
          'Bot storage is unavailable.',
        );
      }
    }
    if (!found) {
      throw new BotDomainError('BOT_NOT_FOUND', 'Bot not found.');
    }
  }

  private loadConversationRunsAndLinks(
    runRepository: Pick<BotRunRepository, 'listRuns'>,
    conversationId: string,
  ): {
    allRunsDesc: StoredBotRun[];
    links: StoredBotSessionLink[];
  } {
    const allRunsDesc: StoredBotRun[] = [];
    let links: StoredBotSessionLink[] = [];
    let cursor: string | undefined;

    for (let pageIndex = 0; pageIndex < MAX_SCAN_PAGES; pageIndex++) {
      const page = runRepository.listRuns({
        conversationId,
        cursor,
        limit: BOT_RUNS_MAX_LIMIT,
      });
      if (pageIndex === 0) {
        links = page.links;
      }
      allRunsDesc.push(...page.runs);
      if (!page.nextCursor || page.runs.length === 0) break;
      cursor = page.nextCursor;
    }

    return { allRunsDesc, links };
  }

  private selectTargetRuns(
    allRunsDesc: readonly StoredBotRun[],
    params: BotsTranscriptParams,
  ): {
    targetRunsDesc: StoredBotRun[];
    nextCursor: string | null;
  } {
    if (params.runId !== undefined) {
      const match = allRunsDesc.find(
        (run) =>
          run.id === params.runId &&
          (params.linkId === undefined || run.linkId === params.linkId),
      );
      return {
        targetRunsDesc: match ? [match] : [],
        nextCursor: null,
      };
    }

    const cursorSeq =
      params.cursor !== undefined ? Number(params.cursor) : undefined;
    const filtered = allRunsDesc.filter(
      (run) =>
        (params.linkId === undefined || run.linkId === params.linkId) &&
        (cursorSeq === undefined || run.sequence < cursorSeq),
    );
    const limit = Math.min(
      params.limit ?? DEFAULT_TRANSCRIPT_RUNS_LIMIT,
      BOT_TRANSCRIPT_MAX_LIMIT,
    );
    const hasMore = filtered.length > limit;
    const targetRunsDesc = filtered.slice(0, limit);
    const nextCursor =
      hasMore && targetRunsDesc.length > 0
        ? String(targetRunsDesc[targetRunsDesc.length - 1].sequence)
        : null;

    return { targetRunsDesc, nextCursor };
  }

  private async readTurnsBySession(
    botId: string,
    sessionIds: ReadonlySet<string>,
  ): Promise<Map<string, SessionTurn[]>> {
    const turnsBySession = new Map<string, SessionTurn[]>();
    if (!this.deps.historyRead || sessionIds.size === 0) {
      return turnsBySession;
    }

    for (const sessionId of sessionIds) {
      try {
        const history = await this.deps.historyRead.readForResume(
          sessionId as SessionId,
          { includeCompactedEvents: true },
        );
        turnsBySession.set(sessionId, extractSessionTurns(history.events));
      } catch (error: unknown) {
        this.deps.logger.warn(
          '[BotTranscriptReader] Failed to read linked session history',
          {
            botId,
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      }
    }

    return turnsBySession;
  }
}
