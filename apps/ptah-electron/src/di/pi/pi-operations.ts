import {
  accessSync,
  constants as fs,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { z } from 'zod';
import type { PiCheckpoint } from './pi-checkpoints';
import type { PiHostOperation, PiPreparedOperation } from './pi-gate';

const FILE_BYTES = 1024 * 1024;
const pathField = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes('\0'));
const text = z.string().max(FILE_BYTES);
const line = z.number().int().positive().max(FILE_BYTES);
const readSchema = z
  .object({ path: pathField, offset: line.optional(), limit: line.optional() })
  .strict();
const writeSchema = z.object({ path: pathField, content: text }).strict();
const editSchema = z
  .object({
    path: pathField,
    edits: z
      .array(z.object({ oldText: text.min(1), newText: text }).strict())
      .min(1)
      .max(256),
  })
  .strict();
const bashSchema = z
  .object({
    command: z
      .string()
      .min(1)
      .max(65536)
      .refine((value) => !value.includes('\0')),
    timeout: z.number().int().positive().max(600).default(120),
  })
  .strict();

/** What the worker may run after approval. Pi's own tool does the work. */
export type PiApprovedTool =
  { path: string } | { cwd: string; timeout: number };
type NativeOperation = PiHostOperation<PiApprovedTool>;

function changed(): never {
  throw new Error('Pi workspace target changed or is outside scope');
}
function inside(root: string, target: string) {
  const rel = relative(root, target);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}
function stat(path: string) {
  return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

/** Follow links in the part of the path that exists. */
function canonical(path: string): string {
  let existing = path;
  while (!stat(existing)) {
    const parent = dirname(existing);
    if (parent === existing) changed();
    existing = parent;
  }
  return resolve(realpathSync(existing), relative(existing, path));
}

/** Detects a target that changed while the user read the permission card. */
function snapshot(path: string): string | null {
  const now = stat(path);
  if (!now) return null;
  if (!now.isFile()) throw new Error('Pi target is not a file');
  return [now.dev, now.ino, now.mtimeNs, now.size].join(':');
}

function contents(path: string): string {
  if (statSync(path).size > FILE_BYTES)
    throw new Error('Pi file exceeds byte limit');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    readFileSync(path),
  );
}

// Pi matches edits without a byte order mark and with LF line endings, then
// keeps the line endings of the file. The card shows the same LF text.
function lines(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function applyEdits(
  before: string,
  edits: z.infer<typeof editSchema>['edits'],
) {
  const matches = edits
    .map((edit) => {
      const oldText = lines(edit.oldText);
      const newText = lines(edit.newText);
      const start = before.indexOf(oldText);
      if (start < 0 || before.indexOf(oldText, start + 1) !== -1)
        throw new Error('Pi edit requires exactly one match');
      return { start, end: start + oldText.length, newText };
    })
    .sort((a, b) => a.start - b.start);
  let pos = 0;
  const parts: string[] = [];
  for (const { start, end, newText } of matches) {
    if (start < pos) throw new Error('Overlapping Pi edits');
    parts.push(before.slice(pos, start), newText);
    pos = end;
  }
  return parts.join('') + before.slice(pos);
}

/**
 * Files that can start programs: Git settings and hooks, editor tasks, agent
 * hooks, MCP servers, npm settings and shell start files. Windows also accepts
 * a short name such as `GIT~1`, and a trailing dot, space or stream.
 */
const RUNS_CODE =
  /(?:^|[\\/])(?:\.(?:git|gitmodules|gitattributes|githooks|npmrc|husky|vscode|vs|idea|fleet|zed|claude|claude\.json|pi|antigravity|cursor|codex|gemini|opencode|agents|copilot|grok|kimi|kiro|windsurf|devcontainer|mcp\.json|devcontainer\.json|envrc|bashrc|bash_(?:profile|login|logout|aliases)|profile|zshrc|zshenv|zprofile|zlogin|zlogout)|opencode\.jsonc?|mcp-installed\.json|[^\\/]*~\d[^\\/]*|[^\\/]*\.code-workspace)[ .]*(?::[^\\/]*)?(?=[\\/]|$)/i;

function runsCode(root: string, path: string): boolean {
  // macOS ignores some characters and treats look-alike letters as equal.
  const name = relative(root, path)
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  return inside(root, path) && RUNS_CODE.test(name);
}

/** The workspace itself can be opened inside a protected folder. */
const INSIDE_PROTECTED =
  /[\\/]\.(?:(?:git|githooks|husky|vscode|idea)(?:[\\/]|$)|(?:claude|pi|antigravity|cursor|codex|gemini|opencode|devcontainer)$)/i;

/**
 * Git accepts a folder with any name that holds a `HEAD` file, and that folder
 * has settings and hooks. So ask for a `HEAD` file and for each file below a
 * folder that has one.
 */
function inGitFolder(path: string): boolean {
  if (/^head[ .]*(?::.*)?$/i.test(basename(path))) return true;
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    const head = stat(join(folder, 'HEAD'));
    if (head && !head.isDirectory()) return true;
    if (folder === dirname(folder)) return false;
  }
}

function fileOperation(
  tool: 'read' | 'write' | 'edit',
  roots: readonly string[],
  input: unknown,
  check: () => void,
  checkpoint?: (change: PiCheckpoint) => void,
): PiPreparedOperation<PiApprovedTool> {
  const args =
    tool === 'read'
      ? readSchema.parse(input)
      : tool === 'write'
        ? writeSchema.parse(input)
        : editSchema.parse(input);
  const requested = resolve(roots[0], args.path);
  // Windows contacts the host of a network path at the first file system call.
  if (
    /^[\\/]{2}/.test(args.path) &&
    !roots.some((root) => inside(root, requested))
  )
    changed();
  const target = canonical(requested);
  if (!roots.some((root) => root !== target && inside(root, target))) changed();
  // Pi turns these into plain spaces, which can name a different file.
  if (/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/.test(target))
    throw new Error('Pi cannot use a path with special space characters');
  const revision = snapshot(target);
  if (revision === null && tool !== 'write')
    throw new Error('Pi target does not exist');
  const original = revision === null ? '' : contents(target);
  const before = tool === 'edit' ? lines(original) : original;
  const execute = async (recheck: () => void) => {
    recheck();
    if (canonical(requested) !== target || snapshot(target) !== revision)
      changed();
    if (revision !== null && tool !== 'read') accessSync(target, fs.W_OK);
    if (tool !== 'read') {
      if (revision !== null && contents(target) !== original) changed();
      checkpoint?.({
        tool,
        target,
        original: revision === null ? null : original,
        after,
      });
    }
    return { path: target };
  };
  check();
  if (tool === 'read') {
    const { offset = 1, limit } = readSchema.parse(args);
    return { card: { target, offset, limit }, execute };
  }
  const after =
    'edits' in args
      ? applyEdits(before, args.edits)
      : writeSchema.parse(args).content;
  if (Buffer.byteLength(after) > FILE_BYTES)
    throw new Error('Pi file exceeds byte limit');
  // A protected folder can be a link, so test the requested name too.
  const git = inGitFolder(target) || inGitFolder(requested);
  const confirm =
    git ||
    roots.some(
      (root) =>
        INSIDE_PROTECTED.test(root) ||
        runsCode(root, target) ||
        runsCode(root, requested),
    );
  const card = {
    target,
    diff: { before, after },
    ...(git
      ? {
          rights:
            'Git can use this folder as a repository and start programs that its files name.',
        }
      : {}),
  };
  return { card, confirm, execute };
}

/** Check scope and build the permission card. Relative paths and bash use the first root. */
export function createPiNativeOperations(
  workspaceRoots: readonly string[],
  checkpoint?: (change: PiCheckpoint) => void,
): (tool: string) => NativeOperation | undefined {
  if (!workspaceRoots.length || !workspaceRoots.every(isAbsolute)) changed();
  const roots = workspaceRoots.map((root) => realpathSync(root));
  return (tool) => {
    if (tool === 'bash')
      return {
        kind: 'shell',
        async prepare(input) {
          const { command, timeout } = bashSchema.parse(input);
          const cwd = roots[0];
          return {
            card: {
              command,
              timeout,
              cwd,
              rights:
                'Runs with your user rights. It can read your files, use your saved logins and open local ports.',
            },
            async execute(check) {
              check();
              return { cwd, timeout };
            },
          };
        },
      };
    if (tool === 'read' || tool === 'edit' || tool === 'write')
      return {
        kind: tool === 'read' ? 'read' : 'file',
        prepare: async (input, check) =>
          fileOperation(tool, roots, input, check, checkpoint),
      };
    return undefined;
  };
}
