/**
 * Containment for the `saveTo` argument of `ptah_browser_screenshot`.
 *
 * The argument comes from an agent, so a screenshot may be written only below
 * `<workspace>/.ptah/screenshots`. Every folder on the way is created one at a
 * time and must be a real directory, because a symlink (which a cloned
 * repository can contain) would move the write somewhere else.
 */

import { constants as fsConstants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { canonicalPathInsideRoot } from '../namespace-builders/browser-file-url';

export type ScreenshotSaveResult =
  { ok: true; filePath: string } | { ok: false; reason: string };

const SCREENSHOT_FOLDER = ['.ptah', 'screenshots'] as const;
const IMAGE_EXTENSIONS: readonly string[] = ['.png', '.jpg', '.jpeg', '.webp'];

const OUTSIDE_REASON = 'the path is outside .ptah/screenshots';
const LINK_REASON = 'the path goes through a link or a file';

/**
 * Resolve `saveTo` to a path inside `<workspaceRoot>/.ptah/screenshots` and
 * create its folder. A name without an extension gets `.<format>`.
 */
export async function resolveContainedScreenshotPath(
  saveTo: unknown,
  format: string,
  workspaceRoot: string | undefined,
): Promise<ScreenshotSaveResult> {
  if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) {
    return refuse('no workspace folder is open');
  }
  const requested = typeof saveTo === 'string' ? saveTo.trim() : '';
  if (!requested) {
    return refuse('the file name is empty');
  }
  if (requested.includes('\0')) {
    return refuse('the file name is not valid');
  }
  const name = path.extname(requested) ? requested : `${requested}.${format}`;
  if (!IMAGE_EXTENSIONS.includes(path.extname(name).toLowerCase())) {
    return refuse('the extension must be .png, .jpg, .jpeg or .webp');
  }

  const folder = path.join(workspaceRoot, ...SCREENSHOT_FOLDER);
  const filePath = path.resolve(folder, name);
  if (filePath === folder || !canonicalPathInsideRoot(filePath, folder)) {
    return refuse(OUTSIDE_REASON);
  }

  try {
    const parent = path.dirname(filePath);
    if (!(await ensureRealFolders(workspaceRoot, parent))) {
      return refuse(LINK_REASON);
    }
    const [parentReal, folderReal] = await Promise.all([
      realpath(parent),
      realpath(folder),
    ]);
    if (!canonicalPathInsideRoot(parentReal, folderReal)) {
      return refuse(OUTSIDE_REASON);
    }
    if (!(await isFreeOrRegularFile(filePath))) {
      return refuse(LINK_REASON);
    }
    return { ok: true, filePath };
  } catch (error: unknown) {
    return refuse(writeFailure(error));
  }
}

/** Write image bytes to `saveTo` after {@link resolveContainedScreenshotPath}. */
export async function writeContainedScreenshot(
  saveTo: unknown,
  format: string,
  workspaceRoot: string | undefined,
  image: Buffer,
): Promise<ScreenshotSaveResult> {
  const target = await resolveContainedScreenshotPath(
    saveTo,
    format,
    workspaceRoot,
  );
  if (!target.ok) {
    return target;
  }
  try {
    const handle = await open(target.filePath, writeFlags());
    try {
      await handle.writeFile(image);
    } finally {
      await handle.close();
    }
    return target;
  } catch (error: unknown) {
    return refuse(writeFailure(error));
  }
}

function refuse(reason: string): ScreenshotSaveResult {
  return { ok: false, reason };
}

/** Create each missing folder below `root`. False when one is not a real folder. */
async function ensureRealFolders(
  root: string,
  target: string,
): Promise<boolean> {
  let current = root;
  for (const segment of path.relative(root, target).split(path.sep)) {
    current = path.join(current, segment);
    try {
      await mkdir(current);
    } catch (error: unknown) {
      if (errorCode(error) !== 'EEXIST') {
        throw error;
      }
    }
    // lstat reports a symlink (and a Windows junction) as not a directory.
    if (!(await lstat(current)).isDirectory()) {
      return false;
    }
  }
  return true;
}

async function isFreeOrRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await lstat(filePath)).isFile();
  } catch (error: unknown) {
    if (errorCode(error) === 'ENOENT') {
      return true;
    }
    throw error;
  }
}

/** Create or replace, and do not follow a link that appeared after the check. */
function writeFlags(): number {
  // O_NOFOLLOW does not exist on Windows.
  const noFollow = fsConstants.O_NOFOLLOW ?? 0;
  return (
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | noFollow
  );
}

function writeFailure(error: unknown): string {
  return `the file could not be written (${errorCode(error) ?? 'unknown error'})`;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  return typeof error.code === 'string' ? error.code : undefined;
}
