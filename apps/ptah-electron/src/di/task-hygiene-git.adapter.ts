/**
 * Electron adapter of the task-specs hygiene git port (TASK_2026_2412 plan
 * Comp 7, decisions 15 and D6).
 *
 * A doctor batch is written into a new worktree on a new branch
 * `chore/task-hygiene-<stamp>` under `<mainRoot>/.claude-worktrees/`, never
 * into the open checkout. Every git call is an argument array. The only
 * destructive paths are:
 * - `abortPrepared`: internal rollback of a worktree this process prepared and
 *   never committed (token, tip == base, HEAD on the branch, canonical path);
 * - `discardCommitted`: the user's Undo, only after guards 1-5 pass.
 * Both delete the branch with compare-and-delete `update-ref -d <ref> <sha>`,
 * never `branch -D`.
 *
 * Refusal and failure messages reach the renderer, so they never carry an
 * absolute path or raw git output; the logger keeps the detail.
 */

import * as path from 'node:path';
import { tmpdir } from 'node:os';
import {
  copyFile,
  lstat,
  mkdtemp,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import {
  HYGIENE_BRANCH_PREFIX,
  HYGIENE_STAMP_RE,
  HYGIENE_TRAILER_KEY,
  HygieneError,
  hygieneBranchName,
  hygieneCommitSubject,
  hygieneWorktreePath,
  type HygieneBaseTarget,
  type HygieneBatchDescription,
  type HygieneBatchTarget,
  type HygieneCloseOutPolicy,
  type HygieneCommitPatch,
  type PreparedHygieneWorktree,
  type TaskHygieneGitPort,
} from '@ptah-extension/task-specs';
import {
  GitOutputLimitError,
  WORKTREE_GIT_TIMEOUT_MS,
  addManagedWorktree,
  readManagedWorktrees,
  readPatchSectionPaths,
  removeManagedWorktree,
  splitPatchSections,
  worktreePathKey,
  type Logger,
} from '@ptah-extension/vscode-core';
import {
  isSingleTaskPathSegment,
  type GitWorktreeInfo,
} from '@ptah-extension/shared';

type GitRunner = Parameters<typeof readManagedWorktrees>[1];

/** "View changes" output cap (plan Comp 7). */
export const HYGIENE_SHOW_MAX_BYTES = 256 * 1024;
const COMMIT_OUTPUT_TAIL_BYTES = 64 * 1024;
const MAX_TRAILER_LOG_HITS = 50;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const TASK_ID_RE = /^[A-Za-z0-9._-]+$/;
const TRAILER_STATUS_RE = /^[A-Za-z0-9_-]+$/;
const GIT_TRAILER_LINE_RE = /^[A-Za-z][A-Za-z0-9-]*:[ \t]+\S/;
const CHERRY_PICK_LINE_RE = /^\(cherry picked from commit [0-9a-f]{7,64}\)$/;
/**
 * Trailing trailer paragraphs appended by squash-merge / cherry-pick workflows
 * (separated from the hygiene trailer block by a blank line).
 */
const SQUASH_SUFFIX_LINE_RE =
  /^(?:(?:Co-authored-by|Signed-off-by|Reviewed-by|Acked-by|Tested-by|Reported-by|Helped-by|Change-Id):[ \t]+\S|\(cherry picked from commit [0-9a-f]{7,64}\)$)/i;
/** Permitted retirement kinds for `parseHygieneTrailer` / restore status lookup. */
export const RETIREMENT_TRAILER_KINDS: ReadonlySet<string> = new Set([
  'merged',
  'superseded',
  'artifacts',
]);
const SPECS_PREFIX = '.ptah/specs/';

export interface TaskHygieneGitAdapterDeps {
  readonly run: GitRunner;
  /** Fresh `ptah.taskEndHook.*` snapshot (TaskEndHookSettingsReader.read). */
  readonly readSettings: () => { enabled: boolean; queueCap: number };
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Worktree helpers; the real ones by default, replaced only in unit specs. */
  readonly addWorktree?: typeof addManagedWorktree;
  readonly removeWorktree?: typeof removeManagedWorktree;
}

/** Guard names reported with `DISCARD_REFUSED` (plan Comp 7, D6). */
export const HYGIENE_GUARDS = {
  identity: 'identity',
  tip: 'tip',
  hostCommit: 'host-commit',
  unpublished: 'unpublished',
  clean: 'clean-worktree',
  branchMoved: 'branch-moved',
  token: 'token',
} as const;

function refused(guard: string, message: string): HygieneError {
  return new HygieneError('DISCARD_REFUSED', message, guard);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

async function canonicalKey(value: string): Promise<string> {
  const resolved = path.resolve(value);
  // A missing path keeps its spelling; the comparison then falls back to it.
  const real = await realpath(resolved).catch(() => resolved);
  return worktreePathKey(real);
}

/**
 * Splits `git show --format= --patch` output into one entry per file. The path
 * is empty when the section header cannot be read.
 */
export function splitPatch(
  output: string,
): Array<{ path: string; patch: string }> {
  return splitPatchSections(output).map((patch) => ({
    path: readPatchSectionPaths(patch)?.path ?? '',
    patch,
  }));
}

function isTrailerBlock(paragraph: string): boolean {
  const lines = paragraph.split('\n').filter((line) => line.length > 0);
  if (lines.length === 0) return false;
  return lines.every(
    (line) => GIT_TRAILER_LINE_RE.test(line) || CHERRY_PICK_LINE_RE.test(line),
  );
}

function isSquashSuffixParagraph(paragraph: string): boolean {
  const lines = paragraph.split('\n').filter((line) => line.length > 0);
  if (lines.length === 0) return false;
  return lines.every((line) => SQUASH_SUFFIX_LINE_RE.test(line));
}

/**
 * Raw `Ptah-Hygiene:` values from the commit's final trailer block.
 *
 * Rejects the subject line and prose paragraphs. Supports trailing squash-merge
 * or cherry-pick trailer suffix paragraphs (e.g. `Co-authored-by:`,
 * `Signed-off-by:`, `(cherry picked from commit ...)`).
 */
export function parseHygieneMessage(body: string): {
  subject: string;
  trailers: string[];
} {
  const normalized = body.replace(/\r\n/g, '\n').trim();
  const subject = normalized.split('\n', 1)[0] ?? '';
  const paragraphs = normalized.split(/\n[ \t]*\n/);
  if (paragraphs.length <= 1) {
    return { subject, trailers: [] };
  }
  const prefix = `${HYGIENE_TRAILER_KEY}:`;
  let idx = paragraphs.length - 1;
  while (
    idx > 1 &&
    !paragraphs[idx].split('\n').some((line) => line.startsWith(prefix)) &&
    isSquashSuffixParagraph(paragraphs[idx])
  ) {
    idx -= 1;
  }
  const footer = paragraphs[idx];
  if (!isTrailerBlock(footer)) {
    return { subject, trailers: [] };
  }
  const trailers = footer
    .split('\n')
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length).trim());
  return { subject, trailers };
}

/**
 * Parse one retirement `Ptah-Hygiene:` trailer value
 * (`<taskId> <kind> from=<status>`).
 *
 * Accepts only permitted retirement kinds (`merged`, `superseded`, `artifacts`).
 */
export function parseHygieneTrailer(
  value: string,
): { taskId: string; kind: string; fromStatus: string } | null {
  const match = /^(\S+)\s+(\S+)\s+from=(\S+)$/.exec(value.trim());
  if (!match) return null;
  const [, taskId, kind, fromStatus] = match;
  if (!TASK_ID_RE.test(taskId) || taskId === '.' || taskId === '..')
    return null;
  if (!RETIREMENT_TRAILER_KINDS.has(kind)) return null;
  if (!TRAILER_STATUS_RE.test(fromStatus)) return null;
  return { taskId, kind, fromStatus };
}

function isSingleTaskRestoreCommit(
  trailers: readonly string[],
  taskId: string,
): boolean {
  if (trailers.length !== 1) return false;
  const tokens = trailers[0].trim().split(/\s+/);
  return (
    tokens.length === 3 &&
    tokens[0] === taskId &&
    tokens[1] === 'restore' &&
    tokens[2].startsWith('from=') &&
    TRAILER_STATUS_RE.test(tokens[2].slice(5))
  );
}

export class TaskHygieneGitAdapter implements TaskHygieneGitPort {
  /** Tokens of worktrees `prepare` created in this process and not yet settled. */
  private readonly liveTokens = new Set<symbol>();
  private readonly run: GitRunner;
  private readonly addWorktree: typeof addManagedWorktree;
  private readonly removeWorktree: typeof removeManagedWorktree;

  constructor(private readonly deps: TaskHygieneGitAdapterDeps) {
    this.run = deps.run;
    this.addWorktree = deps.addWorktree ?? addManagedWorktree;
    this.removeWorktree = deps.removeWorktree ?? removeManagedWorktree;
  }

  // -------------------------------------------------------------------------
  // read-only
  // -------------------------------------------------------------------------

  async resolveBase(openRoot: string): Promise<HygieneBaseTarget> {
    const entries = await this.listWorktrees(openRoot, 'PREPARE_FAILED');
    const main = entries[0];
    if (!main || main.isBare) {
      throw new HygieneError(
        'PREPARE_FAILED',
        'The repository has no main checkout.',
      );
    }
    const mainRoot = path.resolve(main.path);
    const { base, baseSha } = await this.resolveBaseRef(mainRoot);
    return { mainRoot, base, baseSha };
  }

  async describeBatch(
    mainRoot: string,
    stamp: string,
  ): Promise<HygieneBatchDescription | null> {
    if (!HYGIENE_STAMP_RE.test(stamp)) return null;
    const branch = hygieneBranchName(stamp);
    const tip = await this.git(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
      mainRoot,
    );
    if (tip.exitCode === 1) return null;
    const commitSha = tip.stdout.trim();
    if (tip.exitCode !== 0 || !SHA_RE.test(commitSha)) {
      throw this.failure(
        'PREPARE_FAILED',
        'Could not read the batch branch.',
        tip.stderr,
      );
    }
    const parents = await this.parentsOf(mainRoot, commitSha);
    const message = await this.git(
      ['log', '-1', '--format=%B', commitSha],
      mainRoot,
    );
    if (message.exitCode !== 0) {
      throw this.failure(
        'PREPARE_FAILED',
        'Could not read the batch commit.',
        message.stderr,
      );
    }
    const { subject, trailers } = parseHygieneMessage(message.stdout);
    const entry = await this.findHygieneWorktree(mainRoot, stamp);
    const published =
      (await this.unpublishedProblem(mainRoot, branch, commitSha)) !== null;
    return {
      commitSha,
      baseSha: parents.length === 1 ? parents[0] : '',
      worktreePath: entry ? path.resolve(entry.path) : null,
      published,
      subject,
      trailers,
    };
  }

  async showCommit(target: HygieneBatchTarget): Promise<HygieneCommitPatch> {
    await this.checkIdentity(target);
    await this.checkTip(target);
    const paths = await this.checkHostCommit(target);
    try {
      const shown = await this.run(
        [
          '-c',
          'core.quotePath=false',
          'show',
          '--no-color',
          // The section names are read with these prefixes, whatever the
          // user's diff configuration says.
          '--src-prefix=a/',
          '--dst-prefix=b/',
          '--format=',
          '--patch',
          target.commitSha,
        ],
        target.mainRoot,
        { maxOutputBytes: HYGIENE_SHOW_MAX_BYTES },
      );
      if (shown.exitCode !== 0) {
        throw this.failure(
          'PREPARE_FAILED',
          'Could not read the batch commit.',
          shown.stderr,
        );
      }
      return { files: splitPatch(shown.stdout), truncated: false };
    } catch (error: unknown) {
      if (!(error instanceof GitOutputLimitError)) throw error;
      // Over the cap: list the files without patches.
      return {
        files: paths.map((p) => ({ path: p, patch: '' })),
        truncated: true,
      };
    }
  }

  closeOutPolicy(): HygieneCloseOutPolicy {
    const settings = this.deps.readSettings();
    return { queueCap: settings.queueCap, hookEnabled: settings.enabled };
  }

  async latestHygieneTrailer(
    mainRoot: string,
    taskId: string,
    baseSha: string,
  ): Promise<{ commitSha: string; kind: string; fromStatus: string } | null> {
    if (!TASK_ID_RE.test(taskId) || taskId === '.' || taskId === '..')
      return null;
    if (!SHA_RE.test(baseSha)) return null;
    const logged = await this.git(
      [
        'log',
        '-z',
        '-n',
        String(MAX_TRAILER_LOG_HITS),
        '--fixed-strings',
        `--grep=${HYGIENE_TRAILER_KEY}: ${taskId} `,
        '--format=%H%n%B',
        baseSha,
      ],
      mainRoot,
    );
    if (logged.exitCode !== 0) {
      throw this.failure(
        'PREPARE_FAILED',
        'Could not read git history.',
        logged.stderr,
      );
    }
    const records = logged.stdout
      .split('\0')
      .filter((entry) => entry.length > 0);
    for (const record of records) {
      const normalized = record.replace(/\r\n/g, '\n').replace(/^\n+/, '');
      const newline = normalized.indexOf('\n');
      if (newline === -1) continue;
      const commitSha = normalized.slice(0, newline).trim();
      if (!SHA_RE.test(commitSha)) continue;
      const body = normalized.slice(newline + 1);
      const { trailers } = parseHygieneMessage(body);
      for (const raw of trailers) {
        const tokens = raw.trim().split(/\s+/);
        if (tokens[0] !== taskId) continue;
        const parsed = parseHygieneTrailer(raw);
        if (parsed) {
          return {
            commitSha,
            kind: parsed.kind,
            fromStatus: parsed.fromStatus,
          };
        }
        // Non-retirement maintenance trailers (`repair`/`adopt`) do not end a
        // prior retirement episode; keep scanning earlier history.
        const maybeKind = tokens[1];
        if (
          tokens.length === 3 &&
          (maybeKind === 'repair' || maybeKind === 'adopt') &&
          tokens[2].startsWith('from=') &&
          TRAILER_STATUS_RE.test(tokens[2].slice(5))
        ) {
          continue;
        }
        // A `restore` trailer (prior episode already ended) or a malformed
        // trailer for this task in the final trailer block: stop and return
        // null so restore infers `backlog`.
        return null;
      }
    }
    return null;
  }

  async findExistingRestoreBranch(
    mainRoot: string,
    taskId: string,
    baseSha: string,
  ): ReturnType<TaskHygieneGitPort['findExistingRestoreBranch']> {
    if (!TASK_ID_RE.test(taskId) || taskId === '.' || taskId === '..')
      return null;
    if (!SHA_RE.test(baseSha)) return null;
    const refs = await this.git(
      [
        'for-each-ref',
        '--sort=-committerdate',
        '--format=%(refname:short)%09%(objectname)%09%(parent)',
        `refs/heads/${HYGIENE_BRANCH_PREFIX}*`,
      ],
      mainRoot,
    );
    if (refs.exitCode !== 0) {
      throw this.failure(
        'PREPARE_FAILED',
        'Could not read hygiene branches.',
        refs.stderr,
      );
    }
    const lines = refs.stdout.split(/\r?\n/).filter((line) => line.length > 0);
    for (const line of lines) {
      const [branch, commitSha, parentsRaw = ''] = line.split('\t');
      if (!branch || !branch.startsWith(HYGIENE_BRANCH_PREFIX)) continue;
      const stamp = branch.slice(HYGIENE_BRANCH_PREFIX.length);
      if (!HYGIENE_STAMP_RE.test(stamp) || !SHA_RE.test(commitSha ?? ''))
        continue;
      const parents = parentsRaw.trim().split(/\s+/).filter(Boolean);
      if (parents.length !== 1 || !SHA_RE.test(parents[0])) continue;
      const parentSha = parents[0];
      // A pending restore stays the live one after the base advances: its
      // parent only has to be on the current base's history, and the commit
      // itself must not have landed there yet (r4 Serious, no duplicate branch).
      // `--is-ancestor` exits 0 (yes) or 1 (no); anything else is a history
      // read error and surfaces as one instead of a silent match or skip.
      const isAncestor = async (ancestor: string): Promise<boolean> => {
        const res = await this.git(
          ['merge-base', '--is-ancestor', ancestor, baseSha],
          mainRoot,
        );
        if (res.exitCode === 0) return true;
        if (res.exitCode === 1) return false;
        throw this.failure(
          'PREPARE_FAILED',
          'Could not read hygiene branch history.',
          res.stderr,
        );
      };
      if (parentSha !== baseSha && !(await isAncestor(parentSha))) continue;
      if (await isAncestor(commitSha)) continue;

      const message = await this.git(
        ['log', '-1', '--format=%B', commitSha],
        mainRoot,
      );
      if (message.exitCode !== 0) continue;
      const { subject, trailers } = parseHygieneMessage(message.stdout);
      if (subject !== hygieneCommitSubject(stamp)) continue;
      if (!isSingleTaskRestoreCommit(trailers, taskId)) continue;

      const entry = await this.findHygieneWorktree(mainRoot, stamp);
      const relPath = `${SPECS_PREFIX}${taskId}/task.md`;
      // degradation-audit: optional-capability - the carrier snapshot is display
      // detail for an existing restore receipt; the receipt stays valid without it.
      const shown = await this.run(
        ['show', `${commitSha}:${relPath}`],
        mainRoot,
        {
          maxOutputBytes: HYGIENE_SHOW_MAX_BYTES,
        },
      ).catch(() => null);
      const carrierText =
        shown !== null && shown.exitCode === 0 ? shown.stdout : null;
      return {
        stamp,
        branch,
        commitSha,
        baseSha: parentSha,
        worktreePath: entry
          ? path.resolve(entry.path)
          : hygieneWorktreePath(mainRoot, stamp),
        carrierText,
      };
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // prepare / commit / internal rollback
  // -------------------------------------------------------------------------

  async prepare(
    openRoot: string,
    stamp: string,
  ): Promise<PreparedHygieneWorktree> {
    if (!HYGIENE_STAMP_RE.test(stamp)) {
      throw new HygieneError('PREPARE_FAILED', 'Invalid batch stamp.');
    }
    const { mainRoot, base, baseSha } = await this.resolveBase(openRoot);
    const branch = hygieneBranchName(stamp);
    const worktreePath = hygieneWorktreePath(mainRoot, stamp);
    const existing = await this.git(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
      mainRoot,
    );
    if (existing.exitCode === 0) {
      throw new HygieneError(
        'PREPARE_FAILED',
        `The branch ${branch} already exists.`,
      );
    }
    try {
      await this.addWorktree(mainRoot, worktreePath, branch, true, this.run, {
        startPoint: baseSha,
      });
    } catch (error: unknown) {
      this.deps.logger.error(
        '[task-hygiene-git] worktree add failed',
        toError(error),
      );
      throw new HygieneError(
        'PREPARE_FAILED',
        'Could not create the hygiene worktree.',
      );
    }
    const token = Symbol(`task-hygiene-${stamp}`);
    this.liveTokens.add(token);
    this.deps.logger.info('[task-hygiene-git] hygiene worktree prepared', {
      branch,
      baseSha,
    });
    return { mainRoot, base, baseSha, branch, worktreePath, stamp, token };
  }

  async readBaseCarrier(
    prepared: PreparedHygieneWorktree,
    folder: string,
  ): Promise<string | null> {
    if (!isSingleTaskPathSegment(folder) || !SHA_RE.test(prepared.baseSha))
      return null;
    const blob = await this.git(
      [
        'cat-file',
        'blob',
        `${prepared.baseSha}:${SPECS_PREFIX}${folder}/task.md`,
      ],
      prepared.mainRoot,
    );
    return blob.exitCode === 0 ? blob.stdout : null;
  }

  async commit(
    prepared: PreparedHygieneWorktree,
    carriers: ReadonlyMap<string, string>,
    message: string,
  ): Promise<{ commitSha: string }> {
    if (!this.liveTokens.has(prepared.token)) {
      throw new HygieneError(
        'COMMIT_FAILED',
        'This hygiene worktree was not prepared by this session.',
      );
    }
    const paths = [...carriers.keys()];
    if (
      paths.length === 0 ||
      paths.some((file) => {
        const folder = file.split('/')[2] ?? '';
        return (
          !isSingleTaskPathSegment(folder) ||
          file !== `${SPECS_PREFIX}${folder}/task.md`
        );
      })
    ) {
      throw new HygieneError(
        'COMMIT_FAILED',
        'Only task files under .ptah/specs/ can be committed.',
      );
    }
    const cwd = prepared.worktreePath;
    const temporary = await mkdtemp(path.join(tmpdir(), 'ptah-hygiene-index-'));
    // A detached private HEAD shares objects, configuration and hooks with the
    // repository. Hooks see the prepared working files and the private index.
    const env = {
      GIT_DIR: temporary,
      GIT_WORK_TREE: cwd,
      GIT_INDEX_FILE: path.join(temporary, 'index'),
    };
    let commitSha: string;
    try {
      const common = await this.git(
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        cwd,
      );
      const admin = await this.git(['rev-parse', '--absolute-git-dir'], cwd);
      if (common.exitCode || admin.exitCode)
        throw new HygieneError(
          'COMMIT_FAILED',
          'Could not identify the prepared worktree.',
        );
      await writeFile(
        path.join(temporary, 'commondir'),
        common.stdout.trim() + '\n',
      );
      await writeFile(path.join(temporary, 'HEAD'), prepared.baseSha + '\n');
      const base = await this.run(['read-tree', prepared.baseSha], cwd, {
        env,
      });
      if (base.exitCode !== 0)
        throw this.failure(
          'COMMIT_FAILED',
          'Could not read the base tree.',
          base.stderr,
        );
      const entries = await this.run(
        ['ls-files', '-z', '--stage', '--', ...paths],
        cwd,
        { env },
      );
      if (entries.exitCode !== 0)
        throw this.failure(
          'COMMIT_FAILED',
          'Could not read carrier modes.',
          entries.stderr,
        );
      const modes = new Map(
        entries.stdout
          .split('\0')
          .filter(Boolean)
          .map((entry) => {
            return [entry.slice(entry.indexOf('\t') + 1), entry.split(' ')[0]];
          }),
      );
      const updates: string[] = [];
      for (const [file, content] of carriers) {
        const blob = await this.run(
          ['hash-object', '-w', '--stdin', `--path=${file}`],
          cwd,
          { stdin: content },
        );
        const sha = blob.stdout.trim();
        if (blob.exitCode !== 0 || !SHA_RE.test(sha)) {
          throw this.failure(
            'COMMIT_FAILED',
            'Could not store the written carrier.',
            blob.stderr,
          );
        }
        updates.push(`${modes.get(file) ?? '100644'} ${sha}\t${file}\0`);
      }
      const indexInput = { stdin: updates.join('') };
      const stage = ['update-index', '-z', '--index-info'];
      const staged = await this.run(stage, cwd, { env, ...indexInput });
      if (staged.exitCode !== 0)
        throw this.failure(
          'COMMIT_FAILED',
          'Could not stage the task files.',
          staged.stderr,
        );
      const intendedTree = await this.run(['write-tree'], cwd, { env });
      if (
        intendedTree.exitCode !== 0 ||
        !SHA_RE.test(intendedTree.stdout.trim())
      ) {
        throw this.failure(
          'COMMIT_FAILED',
          'Could not verify the staged carriers.',
          intendedTree.stderr,
        );
      }
      const committed = await this.run(['commit', '-m', message], cwd, {
        env,
        timeoutMs: WORKTREE_GIT_TIMEOUT_MS,
        keepOutputTailBytes: COMMIT_OUTPUT_TAIL_BYTES,
      });
      if (committed.exitCode !== 0) {
        throw this.failure(
          'COMMIT_FAILED',
          'git commit failed; a commit hook may have refused it.',
          committed.stderr,
        );
      }
      const head = await this.run(['rev-parse', 'HEAD'], cwd, { env });
      commitSha = head.stdout.trim();
      if (
        head.exitCode !== 0 ||
        !SHA_RE.test(commitSha) ||
        commitSha === prepared.baseSha
      ) {
        throw this.failure(
          'COMMIT_FAILED',
          'The commit was not recorded.',
          head.stderr,
        );
      }
      // Hooks can restage files. Refuse delivery if they changed the intended tree.
      const recordedTree = await this.git(
        ['rev-parse', `${commitSha}^{tree}`],
        cwd,
      );
      if (
        recordedTree.exitCode !== 0 ||
        recordedTree.stdout.trim() !== intendedTree.stdout.trim()
      ) {
        throw new HygieneError(
          'COMMIT_FAILED',
          'A hook changed the recorded carrier tree. The candidate was refused.',
        );
      }
      const parents = await this.git(
        ['rev-list', '--parents', '-n', '1', commitSha],
        cwd,
      );
      const recorded = await this.git(
        ['log', '-1', '--format=%B', commitSha],
        cwd,
      );
      if (
        parents.exitCode ||
        parents.stdout.trim() !== `${commitSha} ${prepared.baseSha}` ||
        recorded.exitCode ||
        recorded.stdout.trimEnd() !== message.trimEnd()
      ) {
        throw new HygieneError(
          'COMMIT_FAILED',
          'The candidate parent or commit message changed.',
        );
      }

      // Lock the checkout index while syncing just the requested entries. Git
      // cannot switch this checkout during publication and index synchronization.
      const index = path.join(admin.stdout.trim(), 'index');
      const lock = index + '.lock';
      await writeFile(lock, '', { flag: 'wx' });
      let ownsIndexLock = true;
      try {
        await copyFile(index, lock);
        const stagedCheckout = await this.run(stage, cwd, {
          env: { GIT_INDEX_FILE: lock },
          ...indexInput,
        });
        if (stagedCheckout.exitCode)
          throw this.failure(
            'COMMIT_FAILED',
            'Could not sync carrier entries.',
            stagedCheckout.stderr,
          );
        const ref = `refs/heads/${prepared.branch}`;
        // Lock the linked worktree HEAD across the identity check and ref CAS.
        // Run the CAS from the main checkout so it need not relock this HEAD.
        const headLock = path.join(admin.stdout.trim(), 'HEAD.lock');
        await writeFile(headLock, '', { flag: 'wx' });
        try {
          const symbolic = await this.git(
            ['symbolic-ref', '--quiet', 'HEAD'],
            cwd,
          );
          if (symbolic.exitCode || symbolic.stdout.trim() !== ref) {
            throw new HygieneError(
              'COMMIT_FAILED',
              'The prepared worktree switched branches.',
            );
          }
          const publish = await this.git(
            ['update-ref', ref, commitSha, prepared.baseSha],
            prepared.mainRoot,
          );
          if (publish.exitCode)
            throw this.failure(
              'COMMIT_FAILED',
              'The prepared branch moved or Git refused publication.',
              publish.stderr,
            );
          this.liveTokens.delete(prepared.token);
        } finally {
          await this.cleanup(headLock);
        }
        try {
          await rename(lock, index);
          ownsIndexLock = false;
        } catch (error) {
          // Publication succeeded. Preserve its receipt even if index sync failed.
          this.deps.logger.warn(
            '[task-hygiene-git] committed but could not sync the checkout index',
            { error: toError(error).message },
          );
        }
      } finally {
        if (ownsIndexLock) await this.cleanup(lock);
      }
    } finally {
      await this.cleanup(temporary, true);
    }
    this.deps.logger.info('[task-hygiene-git] hygiene batch committed', {
      branch: prepared.branch,
      commitSha,
    });
    return { commitSha };
  }

  private async cleanup(target: string, recursive = false): Promise<void> {
    try {
      await rm(target, { recursive, force: true });
    } catch (error) {
      this.deps.logger.warn(
        '[task-hygiene-git] could not remove temporary commit files',
        { target, error: toError(error).message },
      );
    }
  }

  async abortPrepared(prepared: PreparedHygieneWorktree): Promise<void> {
    const { token, stamp, branch, mainRoot, worktreePath, baseSha } = prepared;
    if (!this.liveTokens.has(token)) {
      throw refused(
        HYGIENE_GUARDS.token,
        'This hygiene worktree was not prepared by this session.',
      );
    }
    if (
      !HYGIENE_STAMP_RE.test(stamp) ||
      branch !== hygieneBranchName(stamp) ||
      !SHA_RE.test(baseSha) ||
      worktreePathKey(worktreePath) !==
        worktreePathKey(hygieneWorktreePath(mainRoot, stamp))
    ) {
      throw refused(
        HYGIENE_GUARDS.identity,
        'The hygiene worktree does not match its batch.',
      );
    }
    const tip = await this.git(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
      mainRoot,
    );
    if (tip.exitCode !== 0 || tip.stdout.trim() !== baseSha) {
      throw refused(
        HYGIENE_GUARDS.tip,
        'The hygiene branch has commits; it was kept.',
      );
    }
    const head = await this.git(
      ['rev-parse', '--symbolic-full-name', 'HEAD'],
      worktreePath,
    );
    if (head.exitCode !== 0 || head.stdout.trim() !== `refs/heads/${branch}`) {
      throw refused(
        HYGIENE_GUARDS.identity,
        'The hygiene worktree is not on its branch; it was kept.',
      );
    }
    const changes = await this.git(
      [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--ignored=matching',
        '--ignore-submodules=none',
      ],
      worktreePath,
    );
    if (changes.exitCode)
      throw refused(
        HYGIENE_GUARDS.clean,
        'Could not verify local changes; the worktree was kept.',
      );
    const entries = changes.stdout.split('\0').filter(Boolean);
    for (const entry of entries) {
      if (/^(?:!!|\?\?) node_modules\/?$/.test(entry)) {
        const link = path.join(worktreePath, 'node_modules');
        if (
          (await lstat(link)).isSymbolicLink() &&
          worktreePathKey(await realpath(link)) ===
            worktreePathKey(await realpath(path.join(mainRoot, 'node_modules')))
        )
          continue;
      }
      throw refused(
        HYGIENE_GUARDS.clean,
        'The hygiene worktree has local changes; it was kept.',
      );
    }
    try {
      await this.removeWorktree(
        mainRoot,
        worktreePath,
        false,
        async (args, cwd, options) => {
          if (args[0] === 'worktree' && args[1] === 'remove') {
            // The helper has unlinked the dependency junction. Git's own removal
            // check omits ignored files, so check again before invoking removal.
            const ignored = await this.git(
              ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
              worktreePath,
            );
            if (ignored.exitCode !== 0 || ignored.stdout.length > 0) {
              throw refused(
                HYGIENE_GUARDS.clean,
                'The hygiene worktree could not be verified clean; it was kept.',
              );
            }
          }
          return this.run(args, cwd, options);
        },
      );
    } catch (error: unknown) {
      this.deps.logger.error(
        '[task-hygiene-git] rollback worktree removal failed',
        toError(error),
      );
      throw refused(
        HYGIENE_GUARDS.clean,
        'The hygiene worktree could not be removed safely.',
      );
    }
    await this.deleteBranch(mainRoot, branch, baseSha);
    this.liveTokens.delete(token);
  }

  // -------------------------------------------------------------------------
  // user Undo (guards 1-5)
  // -------------------------------------------------------------------------

  async discardCommitted(target: HygieneBatchTarget): Promise<void> {
    const entry = await this.checkIdentity(target);
    await this.checkTip(target);
    await this.checkHostCommit(target);
    const branch = hygieneBranchName(target.stamp);
    const problem = await this.unpublishedProblem(
      target.mainRoot,
      branch,
      target.commitSha,
    );
    if (problem !== null) throw refused(HYGIENE_GUARDS.unpublished, problem);
    try {
      // Guard 5 lives in the helper: lease, lock refusal, dirty refusal,
      // junction unlinked before `git worktree remove`.
      await this.removeWorktree(
        target.mainRoot,
        path.resolve(entry.path),
        false,
        this.run,
      );
    } catch (error: unknown) {
      this.deps.logger.warn(
        '[task-hygiene-git] undo refused: worktree not removable',
        {
          error: toError(error).message,
        },
      );
      throw refused(
        HYGIENE_GUARDS.clean,
        'The hygiene worktree is locked or has local changes; nothing was removed.',
      );
    }
    await this.deleteBranch(target.mainRoot, branch, target.commitSha);
    this.deps.logger.info(
      '[task-hygiene-git] hygiene batch discarded; commit recoverable until gc',
      {
        branch,
        commitSha: target.commitSha,
      },
    );
  }

  /** Guard 1: stamp, sha, main root, registered worktree on its branch. */
  private async checkIdentity(
    target: HygieneBatchTarget,
  ): Promise<GitWorktreeInfo> {
    const { mainRoot, stamp, commitSha } = target;
    if (!HYGIENE_STAMP_RE.test(stamp) || !SHA_RE.test(commitSha)) {
      throw refused(HYGIENE_GUARDS.identity, 'Unknown batch.');
    }
    const entries = await this.listWorktrees(mainRoot, 'DISCARD_REFUSED');
    const main = entries[0];
    if (
      !main ||
      (await canonicalKey(main.path)) !== (await canonicalKey(mainRoot))
    ) {
      throw refused(
        HYGIENE_GUARDS.identity,
        'The batch does not belong to this repository.',
      );
    }
    const entry = await this.findHygieneWorktree(
      mainRoot,
      target.stamp,
      entries,
    );
    if (!entry) {
      throw refused(
        HYGIENE_GUARDS.identity,
        'The hygiene worktree is not registered.',
      );
    }
    const head = await this.git(
      ['rev-parse', '--symbolic-full-name', 'HEAD'],
      path.resolve(entry.path),
    );
    if (
      head.exitCode !== 0 ||
      head.stdout.trim() !== `refs/heads/${hygieneBranchName(stamp)}`
    ) {
      throw refused(
        HYGIENE_GUARDS.identity,
        'The hygiene worktree is not on its batch branch.',
      );
    }
    return entry;
  }

  /** Guard 2: branch tip and worktree HEAD are the batch commit. */
  private async checkTip(target: HygieneBatchTarget): Promise<void> {
    const branch = hygieneBranchName(target.stamp);
    const tip = await this.git(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
      target.mainRoot,
    );
    if (tip.exitCode !== 0 || tip.stdout.trim() !== target.commitSha) {
      throw refused(
        HYGIENE_GUARDS.tip,
        'The batch branch has moved since the batch was committed.',
      );
    }
    const worktree = hygieneWorktreePath(target.mainRoot, target.stamp);
    const head = await this.git(['rev-parse', 'HEAD'], worktree);
    if (head.exitCode !== 0 || head.stdout.trim() !== target.commitSha) {
      throw refused(
        HYGIENE_GUARDS.tip,
        'The hygiene worktree has moved since the batch was committed.',
      );
    }
  }

  /** Guard 3: one parent, host subject, only `.ptah/specs/` paths. Returns the paths. */
  private async checkHostCommit(target: HygieneBatchTarget): Promise<string[]> {
    const { mainRoot, commitSha, stamp } = target;
    const parents = await this.parentsOf(mainRoot, commitSha);
    if (parents.length !== 1) {
      throw refused(
        HYGIENE_GUARDS.hostCommit,
        'The batch commit is not a single-parent commit.',
      );
    }
    const subject = await this.git(
      ['log', '-1', '--format=%s', commitSha],
      mainRoot,
    );
    if (
      subject.exitCode !== 0 ||
      subject.stdout.trim() !== hygieneCommitSubject(stamp)
    ) {
      throw refused(
        HYGIENE_GUARDS.hostCommit,
        'The batch commit was not made by the host.',
      );
    }
    const names = await this.git(
      ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', commitSha],
      mainRoot,
    );
    const paths = names.stdout.split('\0').filter(Boolean);
    if (
      names.exitCode !== 0 ||
      paths.length === 0 ||
      paths.some((p) => !p.startsWith(SPECS_PREFIX))
    ) {
      throw refused(
        HYGIENE_GUARDS.hostCommit,
        'The batch commit changes files outside .ptah/specs/.',
      );
    }
    return paths;
  }

  /**
   * Guard 4: null when the commit was never published or merged, else the
   * user-facing reason. Any git failure counts as published (fail closed).
   */
  private async unpublishedProblem(
    mainRoot: string,
    branch: string,
    commitSha: string,
  ): Promise<string | null> {
    const remotes = await this.git(
      [
        'for-each-ref',
        '--format=%(refname)',
        '--contains',
        commitSha,
        'refs/remotes/',
      ],
      mainRoot,
    );
    if (remotes.exitCode !== 0 || remotes.stdout.trim() !== '') {
      return 'The batch commit was pushed to a remote.';
    }
    const upstream = await this.git(
      ['rev-parse', '--abbrev-ref', `${branch}@{upstream}`],
      mainRoot,
    );
    if (upstream.exitCode === 0) {
      return 'The batch branch tracks an upstream branch.';
    }
    const branches = await this.git(
      ['branch', '--format=%(refname)', '--contains', commitSha],
      mainRoot,
    );
    const listed = branches.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (
      branches.exitCode !== 0 ||
      listed.length !== 1 ||
      listed[0] !== `refs/heads/${branch}`
    ) {
      return 'Another branch contains the batch commit.';
    }
    let base: string;
    try {
      base = (await this.resolveBaseRef(mainRoot)).base;
    } catch (error: unknown) {
      // degradation-audit: reported - no base branch means "merged" cannot be
      // ruled out; logged, and the guard fails closed with a user-facing reason.
      this.deps.logger.warn('[task-hygiene-git] base branch unreadable', {
        error: toError(error).message,
      });
      return 'The base branch could not be read.';
    }
    const ancestor = await this.git(
      ['merge-base', '--is-ancestor', commitSha, base],
      mainRoot,
    );
    if (ancestor.exitCode !== 1) {
      return 'The batch commit is already on the base branch.';
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // helpers
  // -------------------------------------------------------------------------

  private async deleteBranch(
    mainRoot: string,
    branch: string,
    expectedSha: string,
  ): Promise<void> {
    // Compare-and-delete: refuses when the ref moved after the guards ran.
    const deleted = await this.git(
      ['update-ref', '-d', `refs/heads/${branch}`, expectedSha],
      mainRoot,
    );
    if (deleted.exitCode !== 0) {
      this.deps.logger.warn('[task-hygiene-git] branch kept: ref moved', {
        branch,
        expectedSha,
        stderr: deleted.stderr.trim(),
      });
      throw refused(
        HYGIENE_GUARDS.branchMoved,
        'The worktree was removed, but the branch moved and was kept.',
      );
    }
  }

  private async resolveBaseRef(
    mainRoot: string,
  ): Promise<{ base: string; baseSha: string }> {
    const remoteHead = await this.git(
      ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
      mainRoot,
    );
    const candidates: Array<{ base: string; ref: string }> = [];
    const remoteBase = remoteHead.stdout.trim();
    if (remoteHead.exitCode === 0 && remoteBase) {
      candidates.push({ base: remoteBase, ref: `refs/remotes/${remoteBase}` });
    }
    candidates.push(
      { base: 'main', ref: 'refs/heads/main' },
      { base: 'master', ref: 'refs/heads/master' },
    );
    for (const { base, ref } of candidates) {
      const sha = await this.git(
        ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
        mainRoot,
      );
      const baseSha = sha.stdout.trim();
      if (sha.exitCode === 0 && SHA_RE.test(baseSha)) return { base, baseSha };
    }
    throw new HygieneError(
      'PREPARE_FAILED',
      'No base branch (origin/HEAD, main or master) was found.',
    );
  }

  private async parentsOf(
    mainRoot: string,
    commitSha: string,
  ): Promise<string[]> {
    const listed = await this.git(
      ['rev-list', '--parents', '-n', '1', commitSha],
      mainRoot,
    );
    const [self, ...parents] = listed.stdout.trim().split(/\s+/);
    if (listed.exitCode !== 0 || self !== commitSha) {
      throw refused(
        HYGIENE_GUARDS.hostCommit,
        'The batch commit could not be read.',
      );
    }
    return parents;
  }

  private async findHygieneWorktree(
    mainRoot: string,
    stamp: string,
    known?: GitWorktreeInfo[],
  ): Promise<GitWorktreeInfo | undefined> {
    const entries =
      known ?? (await this.listWorktrees(mainRoot, 'PREPARE_FAILED'));
    const expected = await canonicalKey(hygieneWorktreePath(mainRoot, stamp));
    for (const entry of entries.slice(1)) {
      if (entry.prunable) continue;
      if ((await canonicalKey(entry.path)) === expected) return entry;
    }
    return undefined;
  }

  private async listWorktrees(
    root: string,
    code: 'PREPARE_FAILED' | 'DISCARD_REFUSED',
  ): Promise<GitWorktreeInfo[]> {
    try {
      return await readManagedWorktrees(root, this.run);
    } catch (error: unknown) {
      this.deps.logger.error(
        '[task-hygiene-git] worktree list failed',
        toError(error),
      );
      if (code === 'DISCARD_REFUSED') {
        throw refused(
          HYGIENE_GUARDS.identity,
          'Could not read the repository worktrees.',
        );
      }
      throw new HygieneError(code, 'Could not read the repository worktrees.');
    }
  }

  private git(args: string[], cwd: string) {
    return this.run(args, cwd);
  }

  private failure(
    code: 'PREPARE_FAILED' | 'COMMIT_FAILED',
    message: string,
    stderr: string,
  ): HygieneError {
    this.deps.logger.warn(`[task-hygiene-git] ${message}`, {
      stderr: stderr.trim(),
    });
    return new HygieneError(code, message);
  }
}
