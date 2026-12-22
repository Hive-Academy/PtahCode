import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  openSync,
  statSync,
  constants as fs,
  lstatSync,
  realpathSync,
  renameSync,
  linkSync,
  mkdirSync,
  rmdirSync,
  type BigIntStats,
} from 'node:fs';
import { open, mkdtemp, rm, unlink, type FileHandle } from 'node:fs/promises';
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
import type { PiHostOperation, PiPreparedOperation } from './pi-gate';

const python = '/usr/bin/python3';
const bash = '/bin/bash';

export type PiHostSupport =
  | { supported: true }
  | {
      supported: false;
      reason:
        | 'platform'
        | 'python3-unavailable'
        | 'bash-unavailable'
        | 'proc-unavailable';
    };

export interface PiHostProbes {
  platform: NodeJS.Platform;
  executable(path: string): boolean;
  procAvailable(): boolean;
}

function executable(path: string): boolean {
  try {
    accessSync(path, fs.X_OK);
    return statSync(path).isFile();
  } catch {
    // degradation-audit: optional-capability — A missing or inaccessible executable fails the host support probe.
    return false;
  }
}

function procAvailable(): boolean {
  try {
    const fd = openSync('/', fs.O_RDONLY | fs.O_DIRECTORY | fs.O_NOFOLLOW);
    try {
      const children = openSync('/proc/thread-self/children', fs.O_RDONLY);
      closeSync(children);
      return realpathSync('/proc/self/fd/' + fd) === '/';
    } finally {
      closeSync(fd);
    }
  } catch {
    // degradation-audit: optional-capability — Unreadable procfs entries make process tracking unavailable.
    return false;
  }
}

/** Read-only preflight for advertisement and open. Each call probes the live host. */
export function checkPiHostSupport(
  probes: PiHostProbes = {
    platform: process.platform,
    executable,
    procAvailable,
  },
): PiHostSupport {
  if (probes.platform !== 'linux')
    return { supported: false, reason: 'platform' };
  if (!probes.executable(python))
    return { supported: false, reason: 'python3-unavailable' };
  if (!probes.executable(bash))
    return { supported: false, reason: 'bash-unavailable' };
  if (!probes.procAvailable())
    return { supported: false, reason: 'proc-unavailable' };
  return { supported: true };
}

const FILE_BYTES = 1024 * 1024;
const OUTPUT_BYTES = 64 * 1024;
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

export type PiNativeResult =
  string | { output: string; truncated: boolean; exitCode: number };
type NativeOperation = PiHostOperation<PiNativeResult>;

// All sessions share the commit lock for each canonical target.
const writing = new Set<string>();
function changed(): never {
  throw new Error('Pi workspace target changed or is outside scope');
}
function version(s: BigIntStats) {
  return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size, s.mode].join(':');
}
function identity(s: BigIntStats) {
  return [s.dev, s.ino].join(':');
}
function stat(path: string) {
  return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}
function inside(root: string, target: string) {
  const rel = relative(root, target);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

async function directory(path: string, entry = path) {
  // Anchor all child lookups (including rename) to the open directory inode.
  if (process.platform !== 'linux' || realpathSync(path) !== path) changed();
  const handle = await open(
    entry,
    fs.O_RDONLY | fs.O_DIRECTORY | fs.O_NOFOLLOW,
  );
  try {
    const pinned = '/proc/self/fd/' + handle.fd;
    const id = identity(await handle.stat({ bigint: true }));
    const check = () => {
      const current = stat(path);
      if (
        !current?.isDirectory() ||
        identity(current) !== id ||
        realpathSync(path) !== path ||
        realpathSync(pinned) !== path
      )
        changed();
    };
    check();
    return { handle, pinned, check, id };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** Keep the approved ancestor open until publication or rollback. */
async function planParent(
  target: string,
  root: string,
  allowCreate: boolean,
  check: () => void,
) {
  let ancestor = root;
  const folders: string[] = [];
  for (const part of relative(root, dirname(target))
    .split(sep)
    .filter(Boolean)) {
    const folder = join(folders.at(-1) ?? ancestor, part);
    if (!folders.length) {
      const existing = stat(folder);
      if (existing) {
        if (!existing.isDirectory()) changed();
        ancestor = folder;
        continue;
      }
    }
    if (!allowCreate) changed();
    folders.push(folder);
  }
  const anchor = await directory(ancestor);
  const pins = [anchor];
  const created: { entry: string; id: string }[] = [];
  const last = () => pins[pins.length - 1];
  const ready = () => pins.length === folders.length + 1;
  const verify = () => {
    check();
    for (const pin of pins) pin.check();
    if (
      !ready() &&
      stat(join(last().pinned, basename(folders[pins.length - 1])))
    )
      changed();
  };
  return {
    folders,
    ready,
    verify,
    entry: (name: string) => join(last().pinned, name),
    async create() {
      for (const folder of folders) {
        verify();
        const entry = join(last().pinned, basename(folder));
        mkdirSync(entry); // EEXIST invalidates the approved missing-directory snapshot.
        const made = lstatSync(entry, { bigint: true });
        if (!made.isDirectory()) changed();
        const id = identity(made);
        created.push({ entry, id });
        const child = await directory(folder, entry);
        pins.push(child);
        if (child.id !== id) changed();
      }
      verify();
    },
    async dispose(published: boolean) {
      try {
        if (!published) {
          for (const { entry, id } of created.reverse()) {
            const now = stat(entry);
            if (now?.isDirectory() && identity(now) === id) {
              try {
                rmdirSync(entry);
              } catch (error) {
                if (
                  !['ENOTEMPTY', 'ENOENT', 'EEXIST'].includes(
                    (error as NodeJS.ErrnoException).code ?? '',
                  )
                )
                  throw error;
              }
            }
          }
        }
      } finally {
        await Promise.all(pins.map((pin) => pin.handle.close()));
      }
    },
  };
}

async function contents(handle: FileHandle, size: number) {
  if (size > FILE_BYTES) throw new Error('Pi file exceeds byte limit');
  const buffer = Buffer.alloc(size + 1);
  let used = 0;
  while (used < buffer.length) {
    const { bytesRead } = await handle.read(
      buffer,
      used,
      buffer.length - used,
      used,
    );
    if (!bytesRead) break;
    used += bytesRead;
  }
  if (used !== size) changed();
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    buffer.subarray(0, used),
  );
}

function applyEdits(
  before: string,
  edits: z.infer<typeof editSchema>['edits'],
) {
  const matches = edits
    .map(({ oldText, newText }) => {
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

async function fileOperation(
  tool: 'read' | 'write' | 'edit',
  roots: readonly string[],
  input: unknown,
  check: () => void,
): Promise<PiPreparedOperation<PiNativeResult>> {
  const args =
    tool === 'read'
      ? readSchema.parse(input)
      : tool === 'write'
        ? writeSchema.parse(input)
        : editSchema.parse(input);
  const target = resolve(roots[0], args.path);
  const root =
    roots.find((root) => inside(root, target) && target !== root) ?? changed();
  const parent = await planParent(target, root, tool === 'write', check);
  const targetEntry = () => parent.entry(basename(target));
  let published = false;
  let handle: FileHandle | undefined;
  const dispose = async () => {
    try {
      await handle?.close();
    } finally {
      await parent.dispose(published);
    }
  };
  try {
    check();
    parent.verify();
    const original = parent.ready() ? stat(targetEntry()) : undefined;
    if (original && (!original.isFile() || original.nlink !== 1n)) changed();
    if (!original && tool !== 'write') changed();
    const revision = original ? version(original) : null;
    const recheck = () => {
      parent.verify();
      const now = parent.ready() ? stat(targetEntry()) : undefined;
      if ((now ? version(now) : null) !== revision) changed();
      if (now && tool !== 'read') accessSync(targetEntry(), fs.W_OK);
    };
    recheck();
    let before = '';
    if (original) {
      handle = await open(
        targetEntry(),
        fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK,
      );
      const opened = await handle.stat({ bigint: true });
      if (version(opened) !== revision) changed();
      before = await contents(handle, Number(opened.size));
      recheck();
    }
    if (tool === 'read') {
      const { offset = 1, limit = FILE_BYTES } = readSchema.parse(args);
      return {
        card: { target, offset, limit, revision },
        dispose,
        execute: async () => {
          recheck();
          return before
            .split('\n')
            .slice(offset - 1, offset - 1 + limit)
            .join('\n');
        },
      };
    }
    const after =
      'edits' in args
        ? applyEdits(before, args.edits)
        : writeSchema.parse(args).content;
    if (Buffer.byteLength(after) > FILE_BYTES)
      throw new Error('Pi file exceeds byte limit');
    return {
      card: {
        target,
        revision,
        foldersToCreate: parent.folders,
        diff: { before, after },
      },
      dispose,
      execute: async () => {
        recheck();
        if (writing.has(target)) changed();
        writing.add(target);
        let tmp = '';
        let staged: FileHandle | undefined;
        try {
          await parent.create();
          recheck();
          const path = targetEntry();
          tmp = parent.entry('.ptah-pi-' + randomUUID());
          staged = await open(tmp, 'wx', 0o600);
          await staged.writeFile(after);
          // The staged copy is private. Publish with the former or the normal rights.
          await staged.chmod(
            original
              ? Number(original.mode & 0o777n)
              : 0o666 & ~process.umask(),
          );
          await staged.sync();
          const ready = version(await staged.stat({ bigint: true }));
          recheck();
          const stagedStat = stat(tmp);
          if (!stagedStat || version(stagedStat) !== ready) changed();
          // An independent same-user writer can race the version check and rename.
          if (original) renameSync(tmp, path);
          else linkSync(tmp, path); // Exclusive publication if the approved target was absent.
          published = true;
          return target;
        } finally {
          try {
            if (staged) {
              try {
                await unlink(tmp).catch((err: NodeJS.ErrnoException) => {
                  if (err.code !== 'ENOENT') throw err;
                });
              } finally {
                await staged.close();
              }
            }
          } finally {
            writing.delete(target);
          }
        }
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// A Linux subreaper adopts even detached grandchildren when their parent dies.
// The control pipe closes on abort, timeout or host death. Bash cannot inherit it.
const bashSupervisor = `
import ctypes, os, select, signal, subprocess, sys, time

def reap_tree():
    children_path = '/proc/thread-self/children'
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid:
            continue
        with open(children_path, 'r', encoding='ascii') as children:
            pids = children.read().split()
        for child in pids:
            try:
                os.kill(int(child), signal.SIGKILL)
            except ProcessLookupError:
                pass
        time.sleep(0.005)

def enable_subreaper():
    # PR_SET_CHILD_SUBREAPER is per-process and is cleared across fork.
    if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:
        raise RuntimeError('process supervision unavailable')
    with open('/proc/thread-self/children', 'r', encoding='ascii'):
        pass

def supervise_shell(guard):
    enable_subreaper()
    inputs = [0, guard]
    ready = select.select(inputs, [], [])[0]
    if guard in ready or os.read(0, 1) != b'1' or select.select(inputs, [], [], 0)[0]:
        return 125
    try:
        child = subprocess.Popen([sys.argv[1], '--noprofile', '--norc', '-c', sys.argv[2]],
                                 stdin=subprocess.DEVNULL, close_fds=True)
        while child.poll() is None:
            if select.select(inputs, [], [], 0.025)[0]:
                return 125
        return child.returncode if child.returncode >= 0 else 128 - child.returncode
    finally:
        reap_tree()

def run():
    # If the inner supervisor dies, this guard adopts its descendants.
    # If the guard dies, the inner supervisor observes EOF on its private pipe.
    enable_subreaper()
    reader, writer = os.pipe()
    supervisor = os.fork()
    if supervisor == 0:
        os.close(writer)
        return supervise_shell(reader)
    os.close(reader)
    try:
        _, status = os.waitpid(supervisor, 0)
        return os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)
    finally:
        os.close(writer)
        reap_tree()

sys.exit(run())
`;

// Keep a fixed prefix and a circular suffix shared by both output streams.
class BashOutput {
  private readonly head = Buffer.alloc(OUTPUT_BYTES / 2);
  private readonly tail = Buffer.alloc(OUTPUT_BYTES / 2);
  private total = 0;

  readonly collect = (chunk: Buffer) => {
    const offset = Math.max(0, this.total - this.head.length);
    const copied = chunk.copy(
      this.head,
      Math.min(this.total, this.head.length),
    );
    this.total += chunk.length;
    const start = Math.max(copied, chunk.length - this.tail.length);
    const position = (offset + start - copied) % this.tail.length;
    const written = chunk.copy(this.tail, position, start);
    chunk.copy(this.tail, 0, start + written);
  };

  result(status: string, exitCode: number) {
    const offset =
      this.total <= OUTPUT_BYTES ? 0 : this.total % this.tail.length;
    const bytes = Buffer.concat([
      this.head,
      this.tail.subarray(offset),
      this.tail.subarray(0, offset),
    ]);
    const used = Math.min(this.total, OUTPUT_BYTES);
    const full = status + bytes.toString('utf8', 0, used);
    if (used === this.total && Buffer.byteLength(full) <= OUTPUT_BYTES)
      return { output: full, truncated: false, exitCode };

    // Count omitted source bytes, including any partial code points at the cuts.
    let end = Math.floor(used / 2),
      start = end;
    for (;;) {
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
      while (start < used && (bytes[start] & 0xc0) === 0x80) start++;
      const omitted = this.total - end - (used - start);
      const output =
        status +
        bytes.toString('utf8', 0, end) +
        '\n[' +
        omitted +
        ' bytes omitted]\n' +
        bytes.toString('utf8', start, used);
      const excess = Buffer.byteLength(output) - OUTPUT_BYTES;
      if (excess <= 0) return { output, truncated: true, exitCode };
      // Invalid UTF-8 can expand to three bytes per replacement character.
      const trim = Math.ceil(excess / 6);
      end = Math.max(0, end - trim);
      start = Math.min(used, start + trim);
    }
  }
}

async function runBash(
  command: string,
  timeout: number,
  cwd: string,
  searchPath: string,
  check: () => void,
  signal: AbortSignal,
) {
  const home = await mkdtemp('/tmp/ptah-pi-home-');
  try {
    check();
    return await new Promise<{
      output: string;
      truncated: boolean;
      exitCode: number;
    }>((done, fail) => {
      const child = spawn(
        python,
        ['-I', '-S', '-c', bashSupervisor, bash, command],
        {
          cwd,
          env: { PATH: searchPath, HOME: home, LANG: 'C.UTF-8' },
          detached: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      const output = new BashOutput();
      let cancellation: 'aborted' | 'timed out' | undefined;
      let fallback: ReturnType<typeof setTimeout> | undefined;
      let launchError: unknown;
      const timer = setTimeout(() => cancel('timed out'), timeout * 1000);
      function abort() {
        cancel('aborted');
      }
      function cancel(reason: 'aborted' | 'timed out') {
        if (cancellation) return;
        cancellation = reason;
        clearTimeout(timer);
        fallback = setTimeout(() => {
          try {
            if (child.pid && child.pid > 1) process.kill(-child.pid, 'SIGKILL');
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
              launchError = error;
          }
          finish(null);
          child.stdin.destroy();
          child.stdout.destroy();
          child.stderr.destroy();
          child.unref();
        }, 5000);
        child.stdin.end();
      }
      function onInputError(error: Error) {
        if (!cancellation) {
          launchError = error;
          cancel('aborted');
        }
      }
      function onSpawn() {
        if (cancellation) return;
        try {
          check();
          child.stdin.write('1');
        } catch (error) {
          launchError = error;
          abort();
        }
      }
      function onError(error: Error) {
        launchError = error;
        finish(null);
      }
      function finish(code: number | null) {
        clearTimeout(timer);
        clearTimeout(fallback);
        signal.removeEventListener('abort', abort);
        child.off('spawn', onSpawn);
        child.off('error', onError);
        child.off('close', finish);
        child.stdin.off('error', onInputError);
        child.stdout.off('data', output.collect);
        child.stderr.off('data', output.collect);
        if (launchError) fail(launchError);
        else if (cancellation)
          done(
            output.result(
              '[Pi bash ' + cancellation + ']\n',
              cancellation === 'timed out' ? 124 : 130,
            ),
          );
        else if (code === null) fail(new Error('Pi bash supervisor stopped'));
        else done(output.result('', code));
      }
      signal.addEventListener('abort', abort, { once: true });
      child.stdin.on('error', onInputError);
      child.once('spawn', onSpawn);
      child.stdout.on('data', output.collect);
      child.stderr.on('data', output.collect);
      child.once('error', onError);
      child.once('close', finish);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export interface PiNativeOperationOptions {
  readonly extraExecutableDirectories?: readonly string[];
}

interface DirectoryInfo {
  readonly canonicalPath: string;
  readonly mode: number;
}

function readDirectoryInfo(path: string): DirectoryInfo | undefined {
  try {
    return { mode: lstatSync(path).mode, canonicalPath: realpathSync(path) };
  } catch {
    // degradation-audit: optional-capability — Only PATH directories with verifiable mode and canonical path qualify.
    return undefined;
  }
}

/** Supply a directory metadata snapshot for pure selection, or use fresh host metadata. */
export function derivePiExecutableDirectories(
  hostPath: string,
  workspaceRoots: readonly string[],
  inspect: (path: string) => DirectoryInfo | undefined = readDirectoryInfo,
): string[] {
  return [...new Set(hostPath.split(':'))].filter((path) => {
    if (
      !isAbsolute(path) ||
      path === '/usr/bin' ||
      path === '/bin' ||
      workspaceRoots.some((root) => inside(root, path))
    )
      return false;
    const info = inspect(path);
    return (
      info?.canonicalPath === path &&
      (info.mode & fs.S_IFMT) === fs.S_IFDIR &&
      (info.mode & 0o022) === 0
    );
  });
}

/** Supply canonical, host-authorized roots. Relative paths and bash use the primary root. */
export function createPiNativeOperations(
  workspaceRoots: readonly string[],
  options: PiNativeOperationOptions = {},
): (tool: string) => NativeOperation | undefined {
  const roots = [...workspaceRoots];
  const extraPath = (options.extraExecutableDirectories ?? [])
    .filter((path) => !path.includes(':'))
    .join(':');
  if (
    !roots.length ||
    roots.some(
      (root) =>
        !isAbsolute(root) ||
        resolve(root) !== root ||
        realpathSync(root) !== root,
    )
  )
    changed();
  const rootIds = roots.map((root) =>
    identity(lstatSync(root, { bigint: true })),
  );
  const checkRoots = () =>
    roots.forEach((root, i) => {
      const now = stat(root);
      if (
        !now?.isDirectory() ||
        identity(now) !== rootIds[i] ||
        realpathSync(root) !== root
      )
        changed();
    });
  return (tool) => {
    if (tool === 'bash')
      return {
        kind: 'shell',
        prepare: async (input, check) => {
          checkRoots();
          const { command, timeout } = bashSchema.parse(input);
          const cwd = roots[0];
          const searchPath = () =>
            [
              '/usr/bin',
              '/bin',
              ...derivePiExecutableDirectories(extraPath, roots),
            ].join(':');
          const approvedPath = searchPath();
          const dir = await directory(cwd);
          return {
            card: {
              command,
              timeout,
              cwd,
              rights:
                'Runs with your user rights and can read your files and open local ports.',
            },
            dispose: () => dir.handle.close(),
            execute: (_, signal) =>
              runBash(
                command,
                timeout,
                dir.pinned,
                approvedPath,
                () => {
                  check();
                  checkRoots();
                  dir.check();
                  if (searchPath() !== approvedPath) changed();
                },
                signal,
              ),
          };
        },
      };
    if (tool === 'read' || tool === 'edit' || tool === 'write')
      return {
        kind: tool === 'read' ? 'read' : 'file',
        prepare: (input, check) => {
          checkRoots();
          return fileOperation(tool, roots, input, () => {
            check();
            checkRoots();
          });
        },
      };
    return undefined;
  };
}
