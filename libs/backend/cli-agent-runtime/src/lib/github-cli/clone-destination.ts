import { randomUUID } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { access, lstat } from 'node:fs/promises';
import { pathRules } from './gh-paths';
import type {
  DestinationGrant,
  FolderIdentity,
  FolderPickerPort,
  OwnerWindowId,
} from './github-ports';

export type DestinationFailure =
  | { readonly code: 'destination-expired' }
  | { readonly code: 'destination-not-writable' }
  | { readonly code: 'target-exists'; readonly childPath: string }
  | {
      readonly code: 'target-changed';
      readonly repository: { readonly owner: string; readonly name: string };
      readonly childPath: string;
    }
  | { readonly code: 'path-too-long' };

export type ChooseDestinationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly destinationId: string;
        readonly parentPath: string;
      } | null;
    }
  | { readonly ok: false; readonly failure: DestinationFailure };

export type VerifyDestinationResult =
  | {
      readonly ok: true;
      readonly parent: FolderIdentity;
      readonly childPath: string;
    }
  | { readonly ok: false; readonly failure: DestinationFailure };

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}

export function sameRealPath(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'win32') {
    return pathRules(platform).relative(a, b) === '';
  }
  return a === b;
}

export function sameFolderIdentity(
  a: FolderIdentity,
  b: FolderIdentity,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    sameRealPath(a.realPath, b.realPath, platform)
  );
}

export async function readFolderIdentity(
  targetPath: string,
): Promise<FolderIdentity> {
  const realPath = realpathSync.native(targetPath);
  const stat = await lstat(realPath, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw Object.assign(new Error('Expected real directory'), {
      code: 'ENOTDIR',
    });
  }
  return {
    realPath,
    dev: stat.dev,
    ino: stat.ino,
  };
}

export async function verifyFolderIdentity(
  targetPath: string,
  expected: FolderIdentity,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  try {
    const stat = await lstat(targetPath, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    const realPath = realpathSync.native(targetPath);
    return sameFolderIdentity(
      { realPath, dev: stat.dev, ino: stat.ino },
      expected,
      platform,
    );
  } catch {
    // degradation-audit: reported - a folder that cannot be read is not the chosen
    // folder; the caller returns destination-expired.
    return false;
  }
}

export async function isDirectoryWritable(
  dirPath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  try {
    await access(
      dirPath,
      platform === 'win32'
        ? constants.W_OK
        : constants.W_OK | constants.X_OK,
    );
    return true;
  } catch {
    // degradation-audit: reported - the caller returns destination-not-writable to the
    // user.
    return false;
  }
}

export async function checkTargetAbsent(
  childPath: string,
): Promise<'absent' | 'exists' | 'path-too-long' | 'not-writable'> {
  try {
    await lstat(childPath, { bigint: true });
    return 'exists';
  } catch (error) {
    // degradation-audit: reported - each code maps to a failure that the user sees; an
    // unknown error counts as exists, so nothing is overwritten.
    const code = errorCode(error);
    if (code === 'ENOENT') return 'absent';
    if (code === 'ENAMETOOLONG') return 'path-too-long';
    if (code === 'EACCES' || code === 'EPERM' || code === 'ENOTDIR') {
      return 'not-writable';
    }
    return 'exists';
  }
}

export class CloneDestinationStore {
  private readonly grants = new Map<OwnerWindowId, DestinationGrant>();

  constructor(private readonly platform: NodeJS.Platform = process.platform) {}

  async chooseDestination(
    ownerWindowId: OwnerWindowId,
    picker: Pick<FolderPickerPort, 'chooseDirectory'>,
  ): Promise<ChooseDestinationResult> {
    const chosen = await picker.chooseDirectory(ownerWindowId);
    if (chosen === null) return { ok: true, value: null };
    let parent: FolderIdentity;
    try {
      parent = await readFolderIdentity(chosen);
    } catch (error) {
      return {
        ok: false,
        failure: {
          code:
            errorCode(error) === 'ENAMETOOLONG'
              ? 'path-too-long'
              : 'destination-not-writable',
        },
      };
    }
    if (!(await isDirectoryWritable(parent.realPath, this.platform))) {
      return { ok: false, failure: { code: 'destination-not-writable' } };
    }
    const grant: DestinationGrant = {
      destinationId: randomUUID(),
      ownerWindowId,
      parent,
    };
    this.grants.set(ownerWindowId, grant);
    return {
      ok: true,
      value: {
        destinationId: grant.destinationId,
        parentPath: parent.realPath,
      },
    };
  }

  invalidateWindow(ownerWindowId: OwnerWindowId): void {
    this.grants.delete(ownerWindowId);
  }

  invalidateAll(): void {
    this.grants.clear();
  }

  async verifyDestination(input: {
    destinationId: string;
    ownerWindowId: OwnerWindowId;
    expectedChildPath: string;
    repository: { readonly owner: string; readonly name: string };
  }): Promise<VerifyDestinationResult> {
    const grant = this.grants.get(input.ownerWindowId);
    if (!grant || grant.destinationId !== input.destinationId) {
      return { ok: false, failure: { code: 'destination-expired' } };
    }
    if (
      !(await verifyFolderIdentity(
        grant.parent.realPath,
        grant.parent,
        this.platform,
      ))
    ) {
      return { ok: false, failure: { code: 'destination-expired' } };
    }
    if (!(await isDirectoryWritable(grant.parent.realPath, this.platform))) {
      return { ok: false, failure: { code: 'destination-not-writable' } };
    }
    const childPath = pathRules(this.platform).join(
      grant.parent.realPath,
      input.repository.name,
    );
    // Compare against the renderer's displayed path without trusting it as input.
    if (childPath !== input.expectedChildPath) {
      return {
        ok: false,
        failure: {
          code: 'target-changed',
          repository: input.repository,
          childPath,
        },
      };
    }
    const status = await checkTargetAbsent(childPath);
    if (status === 'exists') {
      return { ok: false, failure: { code: 'target-exists', childPath } };
    }
    if (status === 'path-too-long') {
      return { ok: false, failure: { code: 'path-too-long' } };
    }
    if (status === 'not-writable') {
      return { ok: false, failure: { code: 'destination-not-writable' } };
    }
    if (this.grants.get(input.ownerWindowId) !== grant) {
      return { ok: false, failure: { code: 'destination-expired' } };
    }
    return {
      ok: true,
      parent: grant.parent,
      childPath,
    };
  }
}
