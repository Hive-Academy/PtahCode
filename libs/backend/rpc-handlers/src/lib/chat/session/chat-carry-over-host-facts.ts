/**
 * What the host knows about the old session's folder, for the first prompt of
 * a provider carry-over. Every fact is optional: one that is missing, slow or
 * failing is left out and never delays or stops the switch.
 */
import type {
  SessionMetadata,
  SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import type { SessionOrganizationService } from '@ptah-extension/session-organization';
import type { SessionId } from '@ptah-extension/shared';
import type { GitInfoService } from '@ptah-extension/vscode-core';

import { withCarryOverDeadline } from './chat-carry-over-deadline';

/** Longest wait for git; the switch goes on without the git facts after it. */
export const CARRY_OVER_GIT_FACTS_TIMEOUT_MS = 2_500;
/** Longest wait for the chat activity; the switch then goes on without it. */
export const CARRY_OVER_ACTIVITY_TIMEOUT_MS = 2_500;
/** Most changed files the prompt names; the rest is a count. */
export const CARRY_OVER_CHANGED_FILES_MAX = 20;

export interface CarryOverHostFacts {
  readonly folder: string;
  readonly branch?: string;
  readonly changedFiles?: {
    readonly total: number;
    readonly paths: readonly string[];
  };
  readonly linkedTask?: string;
  readonly activity?: CarryOverActivity;
}

/** How old the earlier chat is, and whether other chats worked after it. */
export interface CarryOverActivity {
  /** When the facts were read, epoch ms. */
  readonly readAt: number;
  /** Last recorded activity of the earlier chat, epoch ms. */
  readonly lastActiveAt: number;
  /**
   * Chats of the same folder with later activity. A count and a time only: the
   * names of other chats must not reach the new provider. `unknown` when the
   * list could not be read, absent when there is none.
   */
  readonly newerChats?:
    { readonly total: number; readonly lastActiveAt: number } | 'unknown';
}

export interface CarryOverHostFactSources {
  readonly git?: Pick<GitInfoService, 'getGitInfo'>;
  readonly organization?: Pick<SessionOrganizationService, 'queryWorkspace'>;
  readonly sessions?: Pick<SessionMetadataStore, 'get' | 'getForWorkspace'>;
  /** Called with the name of a fact that could not be read. */
  readonly onFailure: (fact: string, error: unknown) => void;
}

/** Never rejects. */
export async function readCarryOverHostFacts(
  sources: CarryOverHostFactSources,
  sessionId: SessionId,
  folder: string,
): Promise<CarryOverHostFacts> {
  const linkedTask = readLinkedTask(sources, sessionId, folder);
  const [gitFacts, activity] = await Promise.all([
    readGitFacts(sources, folder),
    readActivity(sources, sessionId, folder),
  ]);
  return {
    folder,
    ...gitFacts,
    ...(linkedTask ? { linkedTask } : {}),
    ...(activity ? { activity } : {}),
  };
}

async function readActivity(
  { sessions, onFailure }: CarryOverHostFactSources,
  sessionId: SessionId,
  folder: string,
): Promise<CarryOverActivity | undefined> {
  if (!sessions) return undefined;
  const readAt = Date.now();
  let lastActiveAt: number | undefined;
  try {
    return await withCarryOverDeadline(
      CARRY_OVER_ACTIVITY_TIMEOUT_MS,
      async () => {
        lastActiveAt = (await sessions.get(sessionId))?.lastActiveAt;
        if (!isTime(lastActiveAt)) return undefined;
        const since = lastActiveAt;
        // Children too: the successor of a handoff can be stored as one.
        const newer = (await sessions.getForWorkspace(folder, true))
          .filter((chat) => chat.sessionId !== sessionId && !isBotChat(chat))
          .map((chat) => chat.lastActiveAt)
          .filter((at) => isTime(at) && at > since);
        return {
          readAt,
          lastActiveAt: since,
          ...(newer.length > 0
            ? {
                newerChats: {
                  total: newer.length,
                  lastActiveAt: newer.reduce((a, b) => Math.max(a, b)),
                },
              }
            : {}),
        };
      },
    );
  } catch (error: unknown) {
    // degradation-audit: reported - logged by class name; the prompt keeps the age when it is known, and says the rest is unknown.
    onFailure('chat activity', error);
    return isTime(lastActiveAt)
      ? { readAt, lastActiveAt, newerChats: 'unknown' }
      : undefined;
  }
}

/** Bot conversations have their own page; no chat of the user continues in one. */
function isBotChat(chat: Pick<SessionMetadata, 'botId' | 'sessionKind'>) {
  return chat.botId !== undefined || chat.sessionKind === 'bot';
}

/** A time that `Date` can print. */
function isTime(value: number | undefined): value is number {
  return (
    value !== undefined && value > 0 && !Number.isNaN(new Date(value).getTime())
  );
}

async function readGitFacts(
  { git, onFailure }: CarryOverHostFactSources,
  folder: string,
): Promise<Pick<CarryOverHostFacts, 'branch' | 'changedFiles'>> {
  if (!git) return {};
  try {
    const info = await withCarryOverDeadline(
      CARRY_OVER_GIT_FACTS_TIMEOUT_MS,
      () => git.getGitInfo(folder),
    );
    // An unreadable status has an empty file list that does not mean "clean".
    if (!info.isGitRepo || info.statusUnavailable) return {};
    // A file with staged and unstaged changes has one entry for each.
    const paths = [...new Set(info.files.map((file) => file.path))];
    return {
      ...(info.branch.branch ? { branch: info.branch.branch } : {}),
      changedFiles: {
        total: paths.length,
        paths: paths.slice(0, CARRY_OVER_CHANGED_FILES_MAX),
      },
    };
  } catch (error: unknown) {
    // degradation-audit: reported - logged by class name; the prompt goes out without git facts.
    onFailure('git facts', error);
    return {};
  }
}

function readLinkedTask(
  { organization, onFailure }: CarryOverHostFactSources,
  sessionId: SessionId,
  folder: string,
): string | undefined {
  try {
    const tasks = organization?.queryWorkspace(folder).get(sessionId)?.tasks;
    return (tasks?.find(({ role }) => role === 'primary') ?? tasks?.[0])
      ?.taskId;
  } catch (error: unknown) {
    // degradation-audit: reported - logged by class name; the prompt goes out without the linked task.
    onFailure('linked task', error);
    return undefined;
  }
}
