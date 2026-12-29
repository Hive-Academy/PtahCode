/**
 * What the host knows about the old session's folder, for the first prompt of
 * a provider carry-over. Every fact is optional: one that is missing, slow or
 * failing is left out and never delays or stops the switch.
 */
import type { SessionOrganizationService } from '@ptah-extension/session-organization';
import type { SessionId } from '@ptah-extension/shared';
import type { GitInfoService } from '@ptah-extension/vscode-core';

import { withCarryOverDeadline } from './chat-carry-over-deadline';

/** Longest wait for git; the switch goes on without the git facts after it. */
export const CARRY_OVER_GIT_FACTS_TIMEOUT_MS = 2_500;
/** Most changed files the prompt names; the rest is a count. */
export const CARRY_OVER_CHANGED_FILES_MAX = 20;

export interface CarryOverHostFacts {
  readonly folder: string;
  readonly branch?: string;
  readonly changedFiles?: { readonly total: number; readonly paths: readonly string[] };
  readonly linkedTask?: string;
}

export interface CarryOverHostFactSources {
  readonly git?: Pick<GitInfoService, 'getGitInfo'>;
  readonly organization?: Pick<SessionOrganizationService, 'queryWorkspace'>;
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
  return {
    folder,
    ...(await readGitFacts(sources, folder)),
    ...(linkedTask ? { linkedTask } : {}),
  };
}

async function readGitFacts(
  { git, onFailure }: CarryOverHostFactSources,
  folder: string,
): Promise<Pick<CarryOverHostFacts, 'branch' | 'changedFiles'>> {
  if (!git) return {};
  try {
    const info = await withCarryOverDeadline(CARRY_OVER_GIT_FACTS_TIMEOUT_MS, () =>
      git.getGitInfo(folder),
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
    return (tasks?.find(({ role }) => role === 'primary') ?? tasks?.[0])?.taskId;
  } catch (error: unknown) {
    // degradation-audit: reported - logged by class name; the prompt goes out without the linked task.
    onFailure('linked task', error);
    return undefined;
  }
}
