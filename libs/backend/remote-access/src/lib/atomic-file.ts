import * as fs from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
export type AtomicWriteResult =
  { ok: true } | { ok: false; stage: 'before-rename' | 'after-rename' };
export type AtomicWriter = (
  path: string,
  content: string,
) => Promise<AtomicWriteResult>;
interface AtomicFs {
  open(
    path: string,
    flags: string,
    mode?: number,
  ): Promise<Pick<fs.FileHandle, 'writeFile' | 'sync' | 'close'>>;
  rename: typeof fs.rename;
  unlink: typeof fs.unlink;
}
export async function atomicWrite(
  path: string,
  content: string,
  io: AtomicFs = fs,
  platform: NodeJS.Platform = process.platform,
): Promise<AtomicWriteResult> {
  const tmp = path + '.' + randomBytes(16).toString('hex') + '.tmp';
  let created = false;
  let renamed = false;
  try {
    const file = await io.open(tmp, 'wx', 0o600);
    created = true;
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    await io.rename(tmp, path);
    renamed = true;
    if (platform !== 'win32') {
      const dir = await io.open(dirname(path), 'r');
      try {
        await dir.sync();
      } finally {
        await dir.close();
      }
    }
    return { ok: true };
  } catch {
    // degradation-audit: reported - temp cleanup is best effort; the caller gets ok:false and the stage.
    if (created && !renamed) await io.unlink(tmp).catch(() => undefined);
    return { ok: false, stage: renamed ? 'after-rename' : 'before-rename' };
  }
}

export type LoadStatus = 'ok' | 'missing' | 'unreadable';
export async function readPrivateJson<T>(
  path: string,
  schema: { parse(data: unknown): T },
): Promise<{ status: 'ok'; data: T } | { status: 'missing' | 'unreadable' }> {
  try {
    const stat = await fs.lstat(path);
    if (
      !stat.isFile() ||
      (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
    )
      return { status: 'unreadable' };
    const file = await fs.open(path, 'r');
    try {
      const current = await file.stat();
      if (
        stat.dev !== current.dev ||
        stat.ino !== current.ino ||
        (process.platform !== 'win32' && (current.mode & 0o077) !== 0)
      )
        return { status: 'unreadable' };
      return {
        status: 'ok',
        data: schema.parse(JSON.parse(await file.readFile('utf8'))),
      };
    } finally {
      await file.close();
    }
  } catch (error) {
    return {
      status:
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
          ? 'missing'
          : 'unreadable',
    };
  }
}
export class StoreQueue {
  private tail = Promise.resolve();
  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
export async function savePrivateJson(
  path: string,
  data: unknown,
  write: AtomicWriter,
): Promise<AtomicWriteResult> {
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  return write(path, JSON.stringify(data));
}
