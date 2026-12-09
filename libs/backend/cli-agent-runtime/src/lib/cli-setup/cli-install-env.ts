/**
 * The environment a native CLI installer runs with (TASK_2026_2421).
 *
 * The installer is a remote vendor script, and Ptah writes the user's provider
 * secrets into `process.env` at runtime (`ANTHROPIC_API_KEY`,
 * `ANTHROPIC_AUTH_TOKEN`, ...). So the installer gets an allowlist — what a
 * shell, curl, PowerShell or winget needs to find the system, the user's
 * folders, the network proxy and the locale — and nothing else. Same approach
 * as `buildSafeEnv` in agent-sdk, without its provider auth variables.
 */

type Env = Readonly<Record<string, string | undefined>>;

/** Upper-case names; Windows env names are matched case-insensitively. */
const ALLOWED_NAMES = new Set([
  // Shared
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TERM',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LANGUAGE',
  // Network proxy and TLS trust, so a corporate network still downloads.
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
  'NODE_EXTRA_CA_CERTS',
  // Windows system and user folders
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'PSMODULEPATH',
  'USERPROFILE',
  'USERNAME',
  'USERDOMAIN',
  'COMPUTERNAME',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'ALLUSERSPROFILE',
  'PUBLIC',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'COMMONPROGRAMFILES',
  'COMMONPROGRAMFILES(X86)',
  'COMMONPROGRAMW6432',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_ARCHITEW6432',
  'NUMBER_OF_PROCESSORS',
]);

/** Name prefixes that carry locale and XDG base folders only. */
const ALLOWED_PREFIXES = ['LC_', 'XDG_'];

function isAllowed(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    ALLOWED_NAMES.has(upper) ||
    ALLOWED_PREFIXES.some((prefix) => upper.startsWith(prefix))
  );
}

/** The allowlisted subset of `env`, names kept in their original case. */
export function installerEnvironment(env: Env): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && isAllowed(name)) result[name] = value;
  }
  return result;
}
