const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/;
const NAME_PATTERN = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;
const WINDOWS_RESERVED_NAME_PATTERN =
  /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

export interface RepositoryTarget {
  readonly owner: string;
  readonly name: string;
  readonly httpsUrl: string;
  readonly cloneUrl: string;
}

export function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isValidOwnerSegment(owner: string): boolean {
  return !hasControlCharacters(owner) && OWNER_PATTERN.test(owner);
}

export function isValidLocalDirectoryName(
  name: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (name === '.' || name === '..' || hasControlCharacters(name)) {
    return false;
  }
  if (platform === 'win32') {
    if (WINDOWS_RESERVED_NAME_PATTERN.test(name) || /[. ]$/.test(name)) {
      return false;
    }
  }
  return true;
}

export function isValidRepositoryName(
  name: string,
  options?: { allowGitSuffix?: boolean; platform?: NodeJS.Platform },
): boolean {
  if (!NAME_PATTERN.test(name)) return false;
  if (!options?.allowGitSuffix && /\.git$/i.test(name)) return false;
  return isValidLocalDirectoryName(name, options?.platform);
}

export function canonicalRepositoryTarget(
  owner: string,
  name: string,
  platform: NodeJS.Platform = process.platform,
): RepositoryTarget | null {
  if (
    !isValidOwnerSegment(owner) ||
    !isValidRepositoryName(name, { allowGitSuffix: false, platform })
  ) {
    return null;
  }
  const httpsUrl = `https://github.com/${owner}/${name}`;
  return {
    owner,
    name,
    httpsUrl,
    cloneUrl: `${httpsUrl}.git`,
  };
}

function stripSingleTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

function parseTwoSegments(
  rawPath: string,
  platform: NodeJS.Platform,
): RepositoryTarget | null {
  const pathPart = stripSingleTrailingSlash(rawPath);
  const segments = pathPart.split('/');
  if (segments.length !== 2) return null;
  const [owner, rawName] = segments;
  if (!owner || !rawName) return null;
  // Reject explicit dot segments before any normalization.
  if (owner === '.' || owner === '..' || rawName === '.' || rawName === '..') {
    return null;
  }
  const name = rawName.endsWith('.git') ? rawName.slice(0, -4) : rawName;
  return canonicalRepositoryTarget(owner, name, platform);
}

export function parseRepositoryTarget(
  raw: string,
  options?: { platform?: NodeJS.Platform },
): RepositoryTarget | null {
  if (typeof raw !== 'string' || hasControlCharacters(raw)) return null;
  if (!raw || /[%\\?#\s@]/.test(raw)) return null;
  const platform = options?.platform ?? process.platform;

  if (raw.includes('://') || raw.includes(':')) {
    if (!/^https:\/\//i.test(raw)) return null;
    const afterScheme = raw.slice('https://'.length);
    // Reject any colon after scheme (ports like :443 or colon in path).
    if (afterScheme.includes(':')) return null;
    const slashIndex = afterScheme.indexOf('/');
    if (slashIndex <= 0) return null;
    const host = afterScheme.slice(0, slashIndex);
    if (host.toLowerCase() !== 'github.com') return null;
    const rawPath = afterScheme.slice(slashIndex + 1);
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(raw);
    } catch {
      // degradation-audit: reported - null means that the text is not a repository
      // address, and the form tells the user.
      return null;
    }
    if (
      parsedUrl.protocol !== 'https:' ||
      parsedUrl.hostname !== 'github.com' ||
      parsedUrl.port !== '' ||
      parsedUrl.username !== '' ||
      parsedUrl.password !== '' ||
      parsedUrl.search !== '' ||
      parsedUrl.hash !== ''
    ) {
      return null;
    }
    return parseTwoSegments(rawPath, platform);
  }

  if (raw.startsWith('/')) return null;
  return parseTwoSegments(raw, platform);
}

export function validateCreateTarget(
  input: {
    owner: string;
    name: string;
    description?: string;
    visibility: string;
  },
  options?: { platform?: NodeJS.Platform },
):
  | {
      ok: true;
      target: RepositoryTarget;
      description?: string;
      visibility: 'private' | 'public';
    }
  | { ok: false; code: 'invalid-name' | 'invalid-target' } {
  const platform = options?.platform ?? process.platform;
  if (!isValidOwnerSegment(input.owner)) {
    return { ok: false, code: 'invalid-target' };
  }
  const target = canonicalRepositoryTarget(input.owner, input.name, platform);
  if (!target) {
    return { ok: false, code: 'invalid-name' };
  }
  if (input.visibility !== 'private' && input.visibility !== 'public') {
    return { ok: false, code: 'invalid-target' };
  }
  if (
    input.description !== undefined &&
    (hasControlCharacters(input.description) || input.description.length > 350)
  ) {
    return { ok: false, code: 'invalid-target' };
  }
  return {
    ok: true,
    target,
    description: input.description,
    visibility: input.visibility,
  };
}
