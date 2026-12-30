import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  CARRIER_FILE,
  deriveCrossFileIssues,
  type ExcludedTaskFolder,
  type TaskSpecSummary,
  type TaskValidationIssue,
} from '@ptah-extension/shared';
import {
  checkRemoteReadableFiles,
  type RemoteFileCandidate,
} from './remote-readable-files';

/** A row whose `task.md` the remote file access policy refuses. */
type HiddenTaskRow = TaskSpecSummary & { readonly contentHidden: true };

export function isHiddenTaskRow(row: TaskSpecSummary): row is HiddenTaskRow {
  return row.contentHidden === true;
}

/** The `task.md` of a task folder as a policy candidate. */
export function taskCarrierCandidate(
  root: string,
  folderName: string,
): RemoteFileCandidate {
  return { root, file: `.ptah/specs/${folderName}/${CARRIER_FILE}` };
}

/**
 * Rows for a remote caller. A row whose `task.md` is refused keeps the folder
 * id and the worktree it lives in; every parsed field gets a neutral value.
 * The status is `backlog` because the row type requires one.
 *
 * Pass the complete row set: warnings about a parent chain can quote another
 * file, so they are derived again from the rows that stay visible. The given
 * rows are shared with the index and are never changed.
 */
export async function hideRestrictedTaskRows<T extends TaskSpecSummary>(
  root: string,
  rows: readonly T[],
  registeredFolders: readonly string[],
): Promise<(T | HiddenTaskRow)[]> {
  const readable = await checkRemoteReadableFiles(
    rows.map((row) =>
      taskCarrierCandidate(row.worktree?.path ?? root, row.folderName),
    ),
    registeredFolders,
  );
  if (readable.every(Boolean)) return [...rows];
  const visible = rows.map((row, index) =>
    readable[index] ? row : hiddenRow(row),
  );
  const derived = deriveCrossFileIssues(visible);
  return visible.map((row) => {
    if (!row.validationIssues.some((issue) => quotesOtherFile(row, issue)))
      return row;
    const validationIssues = [
      ...row.validationIssues.filter((issue) => !quotesOtherFile(row, issue)),
      ...(derived.get(row.id) ?? []).filter((issue) =>
        quotesOtherFile(row, issue),
      ),
    ];
    return {
      ...row,
      validationIssues,
      frontmatterValid: validationIssues.length === 0,
    };
  });
}

/**
 * Excluded folders for a remote caller, without a reason read from a refused
 * file. A folder that holds no `task.md` keeps that reason.
 */
export async function hideRestrictedExclusions(
  root: string,
  excluded: readonly ExcludedTaskFolder[],
  registeredFolders: readonly string[],
): Promise<ExcludedTaskFolder[]> {
  const readable = await checkRemoteReadableFiles(
    excluded.map((entry) => taskCarrierCandidate(root, entry.folderName)),
    registeredFolders,
  );
  return Promise.all(
    excluded.map(async (entry, index) => {
      if (readable[index]) return entry;
      const { file } = taskCarrierCandidate(root, entry.folderName);
      const absent =
        entry.reason === 'no_carrier' &&
        (await linkState(path.join(root, file))) === 'absent';
      return absent ? entry : { ...entry, reason: 'unreadable' as const };
    }),
  );
}

/** Whether a write to `file` creates it or changes only this one name. */
export async function isUnlinkedOrAbsent(
  root: string,
  file: string,
): Promise<boolean> {
  return (await linkState(path.join(root, file))) !== 'linked';
}

/** `linked` also covers a link to nothing and a path that cannot be read. */
async function linkState(file: string): Promise<'absent' | 'plain' | 'linked'> {
  try {
    const stat = await fs.lstat(file);
    return stat.isFile() && stat.nlink === 1 ? 'plain' : 'linked';
  } catch (error: unknown) {
    // degradation-audit: reported - any other failure counts as linked, so the
    // caller refuses the write or hides the reason.
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : 'linked';
  }
}

function quotesOtherFile(
  row: TaskSpecSummary,
  issue: TaskValidationIssue,
): boolean {
  return (
    issue.code === 'parent_depth_exceeded' ||
    (issue.code === 'parent_cycle' && issue.ref !== row.id)
  );
}

function hiddenRow(row: TaskSpecSummary): HiddenTaskRow {
  return {
    id: row.id,
    folderName: row.folderName,
    status: 'backlog',
    type: null,
    title: row.folderName,
    dependsOn: [],
    labels: [],
    duplicates: [],
    relatesTo: [],
    created: null,
    updated: null,
    frontmatterValid: true,
    validationIssues: [],
    contentHidden: true,
    ...(row.worktree ? { worktree: row.worktree } : {}),
    ...(row.siblingCopies ? { siblingCopies: row.siblingCopies } : {}),
  };
}
