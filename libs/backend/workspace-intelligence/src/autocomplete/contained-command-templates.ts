import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import matter from 'gray-matter';
import { injectable } from 'tsyringe';
import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import { RpcUserError } from '@ptah-extension/vscode-core';
import {
  isValidProviderSlashCommandName,
  type AntigravitySlashTemplateRef,
  type AntigravityTemplateLookup,
  type ProviderSlashTemplateScan,
} from '@ptah-extension/provider-session-contracts';
import {
  containedFile,
  readContainedText,
  realpathWithin,
  resolveProjectRoot,
  type ContainedFile,
  type ContainedRoot,
  type ContainmentDeps,
} from './contained-read';

export interface ContainedCommandTemplateScope {
  readonly workspaceRoot: string;
  readonly providerId?: string;
  readonly sessionId?: string;
}

export interface ContainedCommandTemplatesOptions {
  readonly homeDir?: () => string;
  readonly containment?: ContainmentDeps;
  /** Test hook invoked right before walking each commands directory. */
  readonly onBeforeScanDir?: (dir: string) => Promise<void>;
}

interface RefTarget {
  readonly file: ContainedFile;
  readonly root: ContainedRoot;
  readonly name: string;
}

interface ListedWinner {
  readonly scope: 'project' | 'user';
  readonly dev: number;
  readonly ino: number;
}

interface ScannedScopeResult {
  readonly entries: Map<
    string,
    { ref: AntigravitySlashTemplateRef; target: RefTarget }
  >;
  readonly errored: Set<string>;
  readonly scanFailed: boolean;
  /** A linked folder outside the root was not read. */
  readonly skippedDir?: boolean;
}

interface ParsedFrontmatter {
  readonly data: Record<string, string>;
  readonly content: string;
}

/** `---\n...\n---\n<body>`, tolerating a BOM and CRLF line endings. */
const FRONTMATTER_BLOCK =
  /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/;

const FRONTMATTER_ENTRY = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/;

/** The format name after the opening delimiter, for example `---yaml`. */
const FRONTMATTER_LANGUAGE = /^\uFEFF?---([^\r\n]*)/;

const refuseEngine = {
  parse: (): never => {
    throw new Error('Only YAML frontmatter is supported');
  },
};

/**
 * Only YAML frontmatter is accepted: the files come from the opened folder.
 * Any options object also opts out of the gray-matter cache of failed parses.
 */
const MATTER_OPTIONS = {
  language: 'yaml',
  engines: {
    js: refuseEngine,
    javascript: refuseEngine,
    json: refuseEngine,
    coffee: refuseEngine,
  },
};

function hasYamlFrontmatter(raw: string): boolean {
  const language = FRONTMATTER_LANGUAGE.exec(raw)?.[1].trim().toLowerCase();
  return !language || language === 'yaml' || language === 'yml';
}

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length < 2) return trimmed;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if ((first === '"' || first === "'") && first === last) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseFrontmatterTolerant(raw: string): ParsedFrontmatter {
  const match = FRONTMATTER_BLOCK.exec(raw);
  if (!match) return { data: {}, content: raw };

  const [, block, body = ''] = match;
  const data: Record<string, string> = {};
  let currentKey: string | null = null;

  for (const line of block.split(/\r?\n/)) {
    if (line.trim().length === 0 || line.trimStart().startsWith('#')) continue;

    const entry = FRONTMATTER_ENTRY.exec(line);
    if (entry) {
      currentKey = entry[1];
      data[currentKey] = stripWrappingQuotes(entry[2]);
      continue;
    }
    if (currentKey !== null && /^[ \t]/.test(line)) {
      data[currentKey] = `${data[currentKey]} ${line.trim()}`.trim();
    }
  }

  return { data, content: body };
}

function parseFrontmatterLenient(raw: string): ParsedFrontmatter {
  // The tolerant reader only splits text, so any other format stays text.
  if (!hasYamlFrontmatter(raw)) return parseFrontmatterTolerant(raw);
  try {
    const parsed = matter(raw, MATTER_OPTIONS);
    const data: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed.data)) {
      if (typeof value === 'string') {
        data[key] = value;
      }
    }
    return {
      data,
      content: parsed.content,
    };
  } catch {
    return parseFrontmatterTolerant(raw);
  }
}

function extractDescriptionFromMarkdown(
  markdownContent: string,
): string | null {
  const lines = markdownContent.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('```') ||
      trimmed.startsWith('- ') ||
      trimmed.startsWith('* ')
    ) {
      continue;
    }
    return trimmed.length > 120 ? `${trimmed.substring(0, 117)}...` : trimmed;
  }
  return null;
}

function isAbsentError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Classifies a path that did not resolve inside its root. A link to nothing, or
 * to a file outside the root, is not part of the command tree. A link to a
 * folder outside the root is not read, but it can hold commands.
 */
async function classifyUncontained(
  target: string,
): Promise<'none' | 'outside-dir' | 'failed'> {
  try {
    return (await fs.stat(target)).isDirectory() ? 'outside-dir' : 'none';
  } catch (error) {
    return isAbsentError(error) ? 'none' : 'failed';
  }
}

/**
 * A failed scan can hide a higher-priority file or a duplicate. Only a project
 * winner is certain when just the user scan failed. The menu and the dispatch
 * use the same rule, so the menu shows no command that dispatch refuses.
 */
function dropUncertainWinners(
  entries: Map<string, AntigravitySlashTemplateRef>,
  failedScopes: ReadonlySet<'project' | 'user'>,
): void {
  for (const [folded, ref] of entries) {
    if (failedScopes.has('project') || failedScopes.has(ref.scope)) {
      entries.delete(folded);
    }
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Aborted');
  }
}

/**
 * Contained, uncached, command-only `.claude/commands` template scanner and reader
 * shared by Antigravity `autocomplete:commands` listing and turn dispatch.
 */
@injectable()
export class ContainedCommandTemplates {
  private readonly homeDir: () => string;
  private readonly containment: ContainmentDeps;
  private readonly onBeforeScanDir?: (dir: string) => Promise<void>;

  /** Private ref -> contained file/root mapping; never looks up again by name. */
  private readonly refTargets = new WeakMap<
    AntigravitySlashTemplateRef,
    RefTarget
  >();

  /** Listed winner ledger per `(normalizedRoot, providerId, sessionId|draft)`. */
  private readonly ledgers = new Map<string, Map<string, ListedWinner>>();

  /** Monotonic list generation per scope key to drop stale list completions. */
  private readonly listGenerations = new Map<string, number>();

  constructor(options: ContainedCommandTemplatesOptions = {}) {
    this.homeDir = options.homeDir ?? (() => os.homedir());
    this.containment = options.containment ?? {
      platform: process.platform,
      realpath: (target) => fs.realpath(target),
      stat: (target) => fs.stat(target),
    };
    this.onBeforeScanDir = options.onBeforeScanDir;
  }

  /** Create a session-scoped lookup adapter for `AcpProviderSessionOpenRequest.antigravityTemplates`. */
  forScope(scope: ContainedCommandTemplateScope): AntigravityTemplateLookup {
    return {
      scanForDispatch: (signal?: AbortSignal) =>
        this.scanForDispatch(scope, signal),
      read: (ref: AntigravitySlashTemplateRef, signal?: AbortSignal) =>
        this.read(ref, signal),
    };
  }

  /**
   * Copy the draft-scope listed-winner ledger for `(workspaceRoot, providerId)`
   * to `scope.sessionId` so a first send sees deletions or swaps made after the
   * draft menu opened. No-op when `sessionId` is absent, the session already
   * has a ledger, or no draft ledger exists for that workspace/provider.
   */
  adoptDraft(scope: ContainedCommandTemplateScope): void {
    const sessionId =
      typeof scope.sessionId === 'string' && scope.sessionId.trim().length > 0
        ? scope.sessionId.trim()
        : undefined;
    if (!sessionId) {
      return;
    }
    const sessionKey = this.scopeKey({
      workspaceRoot: scope.workspaceRoot,
      providerId: scope.providerId,
      sessionId,
    });
    if (this.ledgers.has(sessionKey)) {
      return;
    }
    const draftKey = this.scopeKey({
      workspaceRoot: scope.workspaceRoot,
      providerId: scope.providerId,
      sessionId: undefined,
    });
    const draftLedger = this.ledgers.get(draftKey);
    if (!draftLedger) {
      return;
    }
    this.ledgers.set(sessionKey, new Map(draftLedger));
  }

  /**
   * Scan project and user `.claude/commands` directories and record the winning
   * entries for this scope in the internal ledger (dropping stale completions).
   */
  async list(
    scope: ContainedCommandTemplateScope,
    signal?: AbortSignal,
  ): Promise<readonly AntigravitySlashTemplateRef[]> {
    const key = this.scopeKey(scope);
    const generation = (this.listGenerations.get(key) ?? 0) + 1;
    this.listGenerations.set(key, generation);

    const { entries, targets, failedScopes } = await this.scanCombined(
      scope,
      signal,
    );
    throwIfAborted(signal);
    dropUncertainWinners(entries, failedScopes);

    if (this.listGenerations.get(key) !== generation) {
      return [];
    }

    const ledger = new Map<string, ListedWinner>();
    const refs: AntigravitySlashTemplateRef[] = [];
    for (const [folded, ref] of entries) {
      const target = targets.get(folded);
      if (!target) continue;
      this.refTargets.set(ref, target);
      ledger.set(folded, {
        scope: ref.scope,
        dev: target.file.dev,
        ino: target.file.ino,
      });
      refs.push(ref);
    }
    this.ledgers.set(key, ledger);
    return refs;
  }

  /**
   * Perform a fresh contained scan for dispatch and verify winners against any
   * previously listed winner for the same `(workspaceRoot, providerId, sessionId)` scope.
   */
  async scanForDispatch(
    scope: ContainedCommandTemplateScope,
    signal?: AbortSignal,
  ): Promise<ProviderSlashTemplateScan> {
    const key = this.scopeKey(scope);
    const { entries, targets, errored, failedScopes } = await this.scanCombined(
      scope,
      signal,
    );
    throwIfAborted(signal);

    const ledger = this.ledgers.get(key);
    if (ledger) {
      for (const [folded, listed] of ledger) {
        const current = entries.get(folded);
        const target = current ? targets.get(folded) : undefined;
        if (
          !current ||
          !target ||
          current.scope !== listed.scope ||
          target.file.dev !== listed.dev ||
          target.file.ino !== listed.ino
        ) {
          entries.delete(folded);
          targets.delete(folded);
          errored.add(folded);
        }
      }
    }

    dropUncertainWinners(entries, failedScopes);
    for (const [folded, ref] of entries) {
      const target = targets.get(folded);
      if (target) {
        this.refTargets.set(ref, target);
      }
    }

    return {
      entries,
      errored,
      scanFailed: failedScopes.size > 0,
    };
  }

  /**
   * Read a previously returned template reference via its private contained file
   * and root, stripping Markdown frontmatter and rejecting blank bodies.
   */
  async read(
    ref: AntigravitySlashTemplateRef,
    signal?: AbortSignal,
  ): Promise<string> {
    throwIfAborted(signal);
    const target = this.refTargets.get(ref);
    if (!target) {
      throw new RpcUserError(
        `Command /${ref.name} is unavailable.`,
        'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      );
    }

    let raw: string;
    try {
      raw = await readContainedText(target.file, target.root, this.containment);
    } catch {
      throw new RpcUserError(
        `Command /${ref.name} could not be read.`,
        'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      );
    }
    throwIfAborted(signal);

    const { content } = parseFrontmatterLenient(raw);
    if (content.trim().length === 0) {
      throw new RpcUserError(
        `Command /${ref.name} is empty.`,
        'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      );
    }
    return content;
  }

  private scopeKey(scope: ContainedCommandTemplateScope): string {
    const normalizedRoot = normalizeWorkspaceRoot(scope.workspaceRoot);
    const sessionId =
      typeof scope.sessionId === 'string' && scope.sessionId.trim().length > 0
        ? scope.sessionId.trim()
        : '__draft__';
    return JSON.stringify([normalizedRoot, scope.providerId ?? '', sessionId]);
  }

  private async scanCombined(
    scope: ContainedCommandTemplateScope,
    signal?: AbortSignal,
  ): Promise<{
    entries: Map<string, AntigravitySlashTemplateRef>;
    targets: Map<string, RefTarget>;
    errored: Set<string>;
    /** The scopes whose scan could not read everything. */
    failedScopes: ReadonlySet<'project' | 'user'>;
  }> {
    throwIfAborted(signal);
    const projectResult = await this.scanRootScope(
      scope.workspaceRoot,
      'project',
      true,
      signal,
    );
    const userResult = await this.scanRootScope(
      this.homeDir(),
      'user',
      false,
      signal,
    );

    const entries = new Map<string, AntigravitySlashTemplateRef>();
    const targets = new Map<string, RefTarget>();
    const errored = new Set<string>(projectResult.errored);

    for (const [folded, item] of projectResult.entries) {
      if (projectResult.errored.has(folded)) continue;
      entries.set(folded, item.ref);
      targets.set(folded, item.target);
    }

    for (const [folded, item] of userResult.entries) {
      if (
        projectResult.errored.has(folded) ||
        projectResult.entries.has(folded) ||
        userResult.errored.has(folded)
      ) {
        continue;
      }
      // The unread project folder can hold this name, and a user command must
      // not run in place of a project command.
      if (projectResult.skippedDir) {
        errored.add(folded);
        continue;
      }
      entries.set(folded, item.ref);
      targets.set(folded, item.target);
    }

    for (const folded of userResult.errored) {
      if (!projectResult.entries.has(folded)) {
        errored.add(folded);
      }
    }

    return {
      entries,
      targets,
      errored,
      failedScopes: new Set([
        ...(projectResult.scanFailed ? (['project'] as const) : []),
        ...(userResult.scanFailed ? (['user'] as const) : []),
      ]),
    };
  }

  private async scanRootScope(
    baseDir: string,
    scope: 'project' | 'user',
    requireBaseDir: boolean,
    signal?: AbortSignal,
  ): Promise<ScannedScopeResult> {
    throwIfAborted(signal);
    const entries = new Map<
      string,
      { ref: AntigravitySlashTemplateRef; target: RefTarget }
    >();
    const errored = new Set<string>();

    const baseRoot = await resolveProjectRoot(baseDir, this.containment);
    if (baseRoot === null) {
      if (requireBaseDir) {
        return { entries, errored, scanFailed: true };
      }
      try {
        await fs.lstat(baseDir);
        return { entries, errored, scanFailed: true };
      } catch (error) {
        return {
          entries,
          errored,
          scanFailed: !isAbsentError(error),
        };
      }
    }

    const dotClaudeDir = path.join(baseDir, '.claude');
    const realDotClaude = await realpathWithin(
      dotClaudeDir,
      baseRoot,
      this.containment,
    );
    if (realDotClaude === null) {
      const kind = await classifyUncontained(dotClaudeDir);
      return {
        entries,
        errored,
        scanFailed: kind === 'failed',
        skippedDir: kind === 'outside-dir',
      };
    }

    const commandsDir = path.join(realDotClaude, 'commands');
    const realCommandsDir = await realpathWithin(
      commandsDir,
      baseRoot,
      this.containment,
    );
    if (realCommandsDir === null) {
      const kind = await classifyUncontained(commandsDir);
      return {
        entries,
        errored,
        scanFailed: kind === 'failed',
        skippedDir: kind === 'outside-dir',
      };
    }

    const commandsRoot = await resolveProjectRoot(
      realCommandsDir,
      this.containment,
    );
    if (commandsRoot === null) {
      return { entries, errored, scanFailed: true };
    }

    if (this.onBeforeScanDir) {
      await this.onBeforeScanDir(realCommandsDir);
      throwIfAborted(signal);
    }

    const visitedDirs = new Set<string>();
    const skipped = { dir: false };
    const scanFailed = await this.walkCommandsDir(
      realCommandsDir,
      commandsRoot,
      scope,
      visitedDirs,
      entries,
      errored,
      skipped,
      signal,
    );

    return { entries, errored, scanFailed, skippedDir: skipped.dir };
  }

  private async walkCommandsDir(
    realDir: string,
    commandsRoot: ContainedRoot,
    scope: 'project' | 'user',
    visitedDirs: Set<string>,
    entries: Map<
      string,
      { ref: AntigravitySlashTemplateRef; target: RefTarget }
    >,
    errored: Set<string>,
    skipped: { dir: boolean },
    signal?: AbortSignal,
  ): Promise<boolean> {
    throwIfAborted(signal);

    let dirStat: { dev: number; ino: number; isDirectory(): boolean };
    try {
      dirStat = await fs.stat(realDir);
    } catch (error) {
      return !isAbsentError(error);
    }

    const dirKey = `${dirStat.dev}:${dirStat.ino}`;
    if (visitedDirs.has(dirKey)) {
      return false;
    }
    visitedDirs.add(dirKey);

    let dirEntries;
    try {
      dirEntries = await fs.readdir(realDir, { withFileTypes: true });
    } catch {
      // degradation-audit: reported - true marks the scan as failed, and the
      // dispatch then refuses every command that this folder could hide.
      return true;
    }

    dirEntries.sort((a, b) => a.name.localeCompare(b.name));

    let scanFailed = false;
    for (const entry of dirEntries) {
      throwIfAborted(signal);
      const entryPath = path.join(realDir, entry.name);

      if (entry.isDirectory()) {
        const subReal = await realpathWithin(
          entryPath,
          commandsRoot,
          this.containment,
        );
        if (subReal === null) {
          scanFailed = true;
          continue;
        }
        const subFailed = await this.walkCommandsDir(
          subReal,
          commandsRoot,
          scope,
          visitedDirs,
          entries,
          errored,
          skipped,
          signal,
        );
        if (subFailed) scanFailed = true;
        continue;
      }

      if (entry.isSymbolicLink()) {
        const targetReal = await realpathWithin(
          entryPath,
          commandsRoot,
          this.containment,
        );
        if (targetReal === null) {
          const kind = await classifyUncontained(entryPath);
          if (kind === 'outside-dir') skipped.dir = true;
          const base = entry.name.endsWith('.md')
            ? entry.name.slice(0, -3)
            : '';
          if (isValidProviderSlashCommandName(base)) {
            const folded = base.toLowerCase();
            entries.delete(folded);
            errored.add(folded);
          } else if (kind === 'failed') {
            scanFailed = true;
          }
          continue;
        }

        let targetStat;
        try {
          targetStat = await this.containment.stat(targetReal);
        } catch {
          if (entry.name.endsWith('.md')) {
            const base = entry.name.slice(0, -3);
            if (isValidProviderSlashCommandName(base)) {
              const folded = base.toLowerCase();
              entries.delete(folded);
              errored.add(folded);
            } else {
              scanFailed = true;
            }
          } else {
            scanFailed = true;
          }
          continue;
        }

        const maybeDir = targetStat as { readonly isDirectory?: () => boolean };
        if (
          typeof maybeDir.isDirectory === 'function' &&
          maybeDir.isDirectory()
        ) {
          const subFailed = await this.walkCommandsDir(
            targetReal,
            commandsRoot,
            scope,
            visitedDirs,
            entries,
            errored,
            skipped,
            signal,
          );
          if (subFailed) scanFailed = true;
          continue;
        }

        if (!entry.name.endsWith('.md')) {
          continue;
        }
      } else if (!entry.isFile() || !entry.name.endsWith('.md')) {
        continue;
      }

      await this.recordCommandFile(
        entryPath,
        entry.name,
        commandsRoot,
        scope,
        entries,
        errored,
        signal,
      );
    }

    return scanFailed;
  }

  private async recordCommandFile(
    entryPath: string,
    fileName: string,
    commandsRoot: ContainedRoot,
    scope: 'project' | 'user',
    entries: Map<
      string,
      { ref: AntigravitySlashTemplateRef; target: RefTarget }
    >,
    errored: Set<string>,
    signal?: AbortSignal,
  ): Promise<void> {
    throwIfAborted(signal);
    const baseName = fileName.slice(0, -3);
    if (!isValidProviderSlashCommandName(baseName)) {
      return;
    }

    const folded = baseName.toLowerCase();
    if (errored.has(folded)) {
      return;
    }
    if (entries.has(folded)) {
      entries.delete(folded);
      errored.add(folded);
      return;
    }

    const file = await containedFile(entryPath, commandsRoot, this.containment);
    if (file === null) {
      errored.add(folded);
      return;
    }

    let description = 'No description';
    try {
      const raw = await readContainedText(file, commandsRoot, this.containment);
      throwIfAborted(signal);
      const { data, content } = parseFrontmatterLenient(raw);
      const parsedDesc =
        data['description']?.trim() || extractDescriptionFromMarkdown(content);
      if (parsedDesc) {
        description = parsedDesc;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      errored.add(folded);
      return;
    }

    const ref: AntigravitySlashTemplateRef = {
      name: baseName,
      folded,
      scope,
      description,
    };
    entries.set(folded, {
      ref,
      target: {
        file,
        root: commandsRoot,
        name: baseName,
      },
    });
  }
}
