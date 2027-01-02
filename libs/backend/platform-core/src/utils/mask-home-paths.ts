import * as os from 'os';
import * as path from 'path';

/** One folder name: the user name in a home path. */
const NAME = '[^\\s/\\\\\'"`)\\]]+';
/** Also matches the doubled backslashes of a path inside JSON text. */
const SEP = '[\\\\/]+';
/** A literal `\n`, `\r` or `\t` escape in JSON text ends before the path. */
const AFTER_ESCAPE = '(?<=\\\\[nrt])';
/** The path starts here and is not the tail of a longer path or word. */
const START = `(?:${AFTER_ESCAPE}|(?<![\\p{L}\\p{N}_.~%/\\\\-]))`;
/** The folder name ends here: `/root` is not the start of `/rootfs`. */
const END = '(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])';

const POSIX_HOME = `/(?:(?:(?:var/+)?home|Users|mnt/+[A-Za-z]/+[Uu]sers)/+${NAME}|root${END})`;
const DRIVE_HOME = `[A-Z](?::|%3A)${SEP}Users${SEP}${NAME}`;

/** Ordered: a URL or UNC path holds text that the later rules also match. */
const HOME_RULES: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly replace: string;
}> = [
  // `file:///home/<name>`, `file:///C:/Users/<name>`, `file://host/home/<name>`.
  {
    pattern: new RegExp(
      `(file://)(?:${NAME})?(?:/${DRIVE_HOME}|${POSIX_HOME})`,
      'giu',
    ),
    replace: '$1~',
  },
  // `\\server\share\Users\<name>`, `\\server\Users\<name>` and a home folder in
  // a `\\wsl$\<distro>` share. A drive before the backslashes means a local
  // path with doubled backslashes, not a server.
  {
    pattern: new RegExp(
      `${START}(?<!(?<![A-Z])[A-Z]:)\\\\{2,}${NAME}${SEP}(?:${NAME}${SEP})?(?:Users|home)${SEP}${NAME}`,
      'giu',
    ),
    replace: '~',
  },
  // `C:\Users\<name>`, with any separator and after any other prefix.
  {
    pattern: new RegExp(
      `(?:${AFTER_ESCAPE}|(?<![\\p{L}\\p{N}_]))${DRIVE_HOME}`,
      'giu',
    ),
    replace: '~',
  },
  // `/home/<name>`, `/Users/<name>`, `/var/home/<name>`, `/root` and
  // `/mnt/<drive>/Users/<name>`. Case-sensitive: a lowercase users route is a web route.
  { pattern: new RegExp(`${START}${POSIX_HOME}`, 'gu'), replace: '~' },
];

/** A pattern for the given home folder, or null when it is not usable. */
function homeDirPattern(homeDir: string): RegExp | null {
  // A relative or empty folder, or a bare root such as `/` or `C:\`, is not a
  // home folder: to replace it would change every separator in the text.
  if (
    !homeDir ||
    !path.isAbsolute(homeDir) ||
    path.dirname(homeDir) === homeDir
  ) {
    return null;
  }
  const parts = homeDir.split(/[\\/]+/).filter((part) => part !== '');
  if (parts.length === 0) return null;
  // One leading separator only, so `file://` keeps its slashes.
  const lead = /^[\\/]/.test(homeDir) ? '[\\\\/]' : '';
  const folder = parts
    .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
    .join(SEP);
  return new RegExp(
    `(?:${AFTER_ESCAPE}|(?<![\\p{L}\\p{N}_.~%-]))${lead}${folder}${END}`,
    'gu',
  );
}

/**
 * `text` with the home part of each path replaced by `~`; the rest of the path
 * stays. It masks `homeDir` and the usual home folders of every user and
 * platform, because the text can come from another machine.
 */
export function maskHomePaths(
  text: string,
  homeDir: string = os.homedir(),
): string {
  let result = text;
  for (const rule of HOME_RULES) {
    result = result.replace(rule.pattern, rule.replace);
  }
  // Last: a usual home folder is masked already, so this only adds a home in
  // an unusual place.
  const own = homeDirPattern(homeDir);
  return own === null ? result : result.replace(own, '~');
}
