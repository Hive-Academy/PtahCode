import {
  BotDomainError,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import {
  BotRepositoryError,
  type BotRepository,
  type BotRunRepository,
  type StoredBotConversation,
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

/** One conversation that a chat session delegated to a bot. */
export interface BotDelegationTranscriptParams extends Pick<
  BotsTranscriptParams,
  'runId' | 'linkId' | 'cursor' | 'limit'
> {
  readonly conversationId: string;
  /** Session that delegated the task; no other session may read it. */
  readonly callerSessionId: string;
}

export interface BotDelegationTranscriptReaderPort {
  readDelegationTranscript(
    params: BotDelegationTranscriptParams,
  ): Promise<BotsTranscriptResult>;
}

export interface BotTranscriptReaderDependencies {
  readonly workspaceAuthorization: Pick<
    BotWorkspaceAuthorizationPort,
    'authorize'
  >;
  readonly botRepository: Pick<BotRepository, 'get'> | null;
  readonly runRepository: Pick<
    BotRunRepository,
    'findConversation' | 'findConversationById' | 'listRuns' | 'findRun'
  > | null;
  readonly historyRead: Pick<ChatHistoryReadService, 'readForResume'> | null;
  readonly logger: Pick<Logger, 'warn'>;
}

type TranscriptBotRepository = NonNullable<
  BotTranscriptReaderDependencies['botRepository']
>;
type TranscriptRunRepository = NonNullable<
  BotTranscriptReaderDependencies['runRepository']
>;

const DEFAULT_TRANSCRIPT_RUNS_LIMIT = 25;
const MAX_TRANSCRIPT_ENTRIES = 200;
// Scans up to 1,000 pages of 100 runs (100,000 runs) per link; older runs past this cap are omitted from alignment.
const MAX_LINK_SCAN_PAGES = 1000;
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

function assertCursor(cursor: string | undefined): void {
  if (cursor !== undefined && !CURSOR_REGEX.test(cursor)) {
    throw new BotDomainError('INVALID_PARAMS', 'Invalid transcript cursor.');
  }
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

  // 1. Exact clientMessageId correlation when available. Turn indices are
  //    grouped by id in history order, so each run reads only its own turns
  //    instead of scanning every turn of the session.
  const turnIndicesByClientId = new Map<string, number[]>();
  turns.forEach((turn, i) => {
    if (turn.clientMessageId === undefined) return;
    const indices = turnIndicesByClientId.get(turn.clientMessageId);
    if (indices) indices.push(i);
    else turnIndicesByClientId.set(turn.clientMessageId, [i]);
  });
  for (const run of runsAsc) {
    if (run.startedAt === null) continue;
    const idx = (turnIndicesByClientId.get(run.id) ?? []).find(
      (i) => !usedTurnIndices.has(i),
    );
    if (idx !== undefined) {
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
 * Builds bounded transcript entries for a single aligned run.
 */
function buildRunEntries(
  run: StoredBotRun,
  turn: SessionTurn | undefined,
): BotTranscriptEntry[] {
  if (!turn) return [];
  const runEntries: BotTranscriptEntry[] = [];
  const userText = turn.userText.trim().length > 0 ? turn.userText : run.prompt;
  if (userText.trim().length > 0) {
    runEntries.push(
      makeBoundedEntry(run.id, 'user', userText, turn.userTimestamp),
    );
  }
  for (const assistantMsg of turn.assistantMessages) {
    if (assistantMsg.text.trim().length === 0) continue;
    runEntries.push(
      makeBoundedEntry(
        run.id,
        'assistant',
        assistantMsg.text,
        assistantMsg.timestamp,
      ),
    );
  }
  return runEntries;
}

/**
 * Selects the newest whole runs from `targetRunsDesc` whose entries fit within
 * `MAX_TRANSCRIPT_ENTRIES`, returning chronological entries and a `nextCursor`
 * pointing to the first omitted older run. If a single non-empty run exceeds
 * `MAX_TRANSCRIPT_ENTRIES`, returns its newest entries, sets `truncated: true`,
 * and advances `nextCursor` past that run so paging always makes progress.
 */
function paginateRunsByEntryCap(
  targetRunsDesc: readonly StoredBotRun[],
  matchedTurnByRunId: ReadonlyMap<string, SessionTurn>,
  pageNextCursor: string | null,
): {
  readonly entries: BotTranscriptEntry[];
  readonly nextCursor: string | null;
  readonly truncated: boolean;
} {
  const keptSlicesDesc: BotTranscriptEntry[][] = [];
  let totalEntries = 0;
  let keptRunsCount = 0;
  let truncated = false;

  for (const run of targetRunsDesc) {
    const runEntries = buildRunEntries(run, matchedTurnByRunId.get(run.id));
    if (totalEntries + runEntries.length <= MAX_TRANSCRIPT_ENTRIES) {
      keptSlicesDesc.push(runEntries);
      totalEntries += runEntries.length;
      keptRunsCount++;
      continue;
    }

    if (totalEntries === 0) {
      keptSlicesDesc.push(runEntries.slice(-MAX_TRANSCRIPT_ENTRIES));
      keptRunsCount++;
      truncated = true;
    }
    break;
  }

  const hasOmittedRunsInPage = keptRunsCount < targetRunsDesc.length;
  const resultNextCursor = hasOmittedRunsInPage
    ? String(targetRunsDesc[keptRunsCount - 1].sequence)
    : pageNextCursor;

  const entries: BotTranscriptEntry[] = [];
  for (let i = keptSlicesDesc.length - 1; i >= 0; i--) {
    entries.push(...keptSlicesDesc[i]);
  }

  return { entries, nextCursor: resultNextCursor, truncated };
}

/**
 * Read-only bot transcript reader. Authorizes workspace + bot ownership via
 * the bot's own conversation links and reads linked session histories through
 * `ChatHistoryReadService.readForResume` without activation or writes.
 */
export class BotTranscriptReader
  implements BotTranscriptReaderPort, BotDelegationTranscriptReaderPort
{
  constructor(private readonly deps: BotTranscriptReaderDependencies) {}

  async readTranscript(
    params: BotsTranscriptParams,
  ): Promise<BotsTranscriptResult> {
    const authorizedRoot = await this.deps.workspaceAuthorization.authorize(
      params.workspaceRoot,
    );
    const { botRepository, runRepository } = this.requireStorage();
    this.assertBotExists(botRepository, params.botId, authorizedRoot);
    assertCursor(params.cursor);

    const snapshot = runRepository.findConversation(
      params.botId,
      authorizedRoot,
    );
    if (!snapshot) {
      return { entries: [], nextCursor: null };
    }
    return this.readConversation(snapshot.conversation, params, runRepository);
  }

  async readDelegationTranscript(
    params: BotDelegationTranscriptParams,
  ): Promise<BotsTranscriptResult> {
    const { botRepository, runRepository } = this.requireStorage();
    assertCursor(params.cursor);
    const conversation = runRepository.findConversationById(
      params.conversationId,
    )?.conversation;
    if (conversation?.kind !== 'delegation') {
      throw new BotDomainError('BOT_NOT_FOUND', 'Bot conversation not found.');
    }
    if (conversation.callerCap?.callerSessionId !== params.callerSessionId) {
      throw new BotDomainError(
        'BOT_SESSION_OWNED',
        'This bot task belongs to another session.',
      );
    }
    const authorizedRoot = await this.deps.workspaceAuthorization.authorize(
      conversation.workspaceRoot,
    );
    this.assertBotExists(botRepository, conversation.botId, authorizedRoot);
    return this.readConversation(conversation, params, runRepository);
  }

  private requireStorage(): {
    readonly botRepository: TranscriptBotRepository;
    readonly runRepository: TranscriptRunRepository;
  } {
    const { botRepository, runRepository } = this.deps;
    if (!botRepository || !runRepository) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot storage is unavailable.',
      );
    }
    return { botRepository, runRepository };
  }

  private async readConversation(
    conversation: Pick<StoredBotConversation, 'id' | 'botId'>,
    params: Pick<BotsTranscriptParams, 'runId' | 'linkId' | 'cursor' | 'limit'>,
    runRepository: TranscriptRunRepository,
  ): Promise<BotsTranscriptResult> {
    const conversationId = conversation.id;
    let targetRunsDesc: StoredBotRun[];
    let nextCursor: string | null = null;
    let links: StoredBotSessionLink[] = [];

    if (params.runId !== undefined) {
      const match = runRepository.findRun(conversationId, params.runId);
      if (
        !match ||
        (params.linkId !== undefined && match.linkId !== params.linkId)
      ) {
        return { entries: [], nextCursor: null };
      }
      targetRunsDesc = [match];
    } else {
      const limit = Math.min(
        params.limit ?? DEFAULT_TRANSCRIPT_RUNS_LIMIT,
        BOT_TRANSCRIPT_MAX_LIMIT,
      );
      const targetPage = runRepository.listRuns({
        conversationId,
        linkId: params.linkId,
        cursor: params.cursor,
        limit,
      });
      links = targetPage.links;
      if (
        params.linkId !== undefined &&
        !links.some((link) => link.id === params.linkId)
      ) {
        return { entries: [], nextCursor: null };
      }
      targetRunsDesc = targetPage.runs;
      nextCursor = targetPage.nextCursor;
      if (targetRunsDesc.length === 0) {
        return { entries: [], nextCursor: null };
      }
    }

    const neededLinkIds = new Set<string>();
    for (const run of targetRunsDesc) {
      if (run.startedAt !== null && run.linkId !== null) {
        neededLinkIds.add(run.linkId);
      }
    }

    const alignmentRuns: StoredBotRun[] = [];
    let alignmentTruncated = false;
    const loadedTargetLinkAlready =
      params.runId === undefined &&
      params.linkId !== undefined &&
      params.cursor === undefined &&
      nextCursor === null;

    if (loadedTargetLinkAlready) {
      alignmentRuns.push(...targetRunsDesc);
    } else {
      for (const linkId of neededLinkIds) {
        const linkPage = this.loadLinkRuns(
          runRepository,
          conversationId,
          linkId,
        );
        if (links.length === 0) {
          links = linkPage.links;
        }
        alignmentRuns.push(...linkPage.runsDesc);
        alignmentTruncated = alignmentTruncated || linkPage.truncated;
      }
    }

    for (const run of targetRunsDesc) {
      if (run.startedAt !== null && run.linkId === null) {
        alignmentRuns.push(run);
      }
    }

    const linkById = new Map<string, StoredBotSessionLink>(
      links.map((link) => [link.id, link]),
    );
    const resolveSessionId = (run: StoredBotRun): string | null =>
      run.sessionId ??
      (run.linkId ? (linkById.get(run.linkId)?.sessionId ?? null) : null);

    const neededSessions = new Set<string>();
    for (const run of targetRunsDesc) {
      if (run.startedAt === null) continue;
      const sessionId = resolveSessionId(run);
      if (sessionId) neededSessions.add(sessionId);
    }

    const { turnsBySession, incomplete } = await this.readTurnsBySession(
      conversation.botId,
      neededSessions,
    );

    const matchedTurnByRunId = new Map<string, SessionTurn>();
    for (const sessionId of neededSessions) {
      const turns = turnsBySession.get(sessionId);
      if (!turns || turns.length === 0) continue;
      // Align started runs in execution order (startedAt, sequence tie-breaker)
      // because steering can run a higher-sequence run ahead of queued runs.
      const sessionRunsAsc = alignmentRuns
        .filter(
          (run): run is StoredBotRun & { startedAt: number } =>
            run.startedAt !== null && resolveSessionId(run) === sessionId,
        )
        .sort((a, b) => a.startedAt - b.startedAt || a.sequence - b.sequence);
      for (const [runId, turn] of alignSessionRunsToTurns(
        sessionRunsAsc,
        turns,
      )) {
        matchedTurnByRunId.set(runId, turn);
      }
    }

    const paged = paginateRunsByEntryCap(
      targetRunsDesc,
      matchedTurnByRunId,
      nextCursor,
    );

    return {
      entries: paged.entries,
      nextCursor: paged.nextCursor,
      ...(incomplete || alignmentTruncated || paged.truncated
        ? { incomplete: true }
        : {}),
    };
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

  private loadLinkRuns(
    runRepository: Pick<BotRunRepository, 'listRuns'>,
    conversationId: string,
    linkId: string,
  ): {
    runsDesc: StoredBotRun[];
    links: StoredBotSessionLink[];
    truncated: boolean;
  } {
    const runsDesc: StoredBotRun[] = [];
    let links: StoredBotSessionLink[] = [];
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    // Stays true only when the scan ends at the page cap with more runs still available.
    let truncated = true;

    // Bounded to MAX_LINK_SCAN_PAGES * BOT_RUNS_MAX_LIMIT (100,000 runs per link);
    // runs older than the newest 100,000 on a single link are omitted from alignment,
    // and the caller marks the transcript incomplete when that happens.
    for (let pageIndex = 0; pageIndex < MAX_LINK_SCAN_PAGES; pageIndex++) {
      const page = runRepository.listRuns({
        conversationId,
        linkId,
        cursor,
        limit: BOT_RUNS_MAX_LIMIT,
      });
      if (pageIndex === 0) {
        links = page.links;
      }
      runsDesc.push(...page.runs);
      if (
        !page.nextCursor ||
        page.runs.length === 0 ||
        seenCursors.has(page.nextCursor)
      ) {
        truncated = false;
        break;
      }
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }

    return { runsDesc, links, truncated };
  }

  private async readTurnsBySession(
    botId: string,
    sessionIds: ReadonlySet<string>,
  ): Promise<{
    readonly turnsBySession: Map<string, SessionTurn[]>;
    readonly incomplete: boolean;
  }> {
    const turnsBySession = new Map<string, SessionTurn[]>();
    let incomplete = false;
    if (sessionIds.size === 0) {
      return { turnsBySession, incomplete };
    }
    if (!this.deps.historyRead) {
      // Without a history service the linked sessions cannot be read; mark the page
      // incomplete so the caller never shows an empty transcript as complete.
      this.deps.logger.warn(
        '[BotTranscriptReader] History service unavailable; linked session transcripts omitted',
        { botId, sessionCount: sessionIds.size },
      );
      return { turnsBySession, incomplete: true };
    }

    for (const sessionId of sessionIds) {
      try {
        const history = await this.deps.historyRead.readForResume(
          sessionId as SessionId,
          { includeCompactedEvents: true },
        );
        turnsBySession.set(sessionId, extractSessionTurns(history.events));
      } catch (error: unknown) {
        // degradation-audit: reported — logged and marked incomplete so callers can retry while preserving other sessions
        incomplete = true;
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

    return { turnsBySession, incomplete };
  }
}
