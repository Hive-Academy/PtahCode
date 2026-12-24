import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import type { FolderIdentity, OperationRecord } from './github-ports';
import type { GithubCommands } from './github-readiness';

export type GitAccessState = OperationRecord['access'];
export interface GitAccessContext {
  readonly checkout: string;
  readonly expectedRemote: string;
  readonly storedIdentity: FolderIdentity;
  readonly activePath: () => string | null;
  readonly identity: (signal: AbortSignal) => Promise<string | null>;
  readonly ownerWindowId: number;
  readonly currentWindowId: () => number | null;
  readonly login: string;
  readonly accountGeneration: number;
  readonly currentAccount: () => {
    readonly login: string;
    readonly generation: number;
  };
  readonly operationOpen: () => boolean;
  readonly previousAccess: () => GitAccessState;
  readonly permissions: { readonly push: boolean };
  readonly ghPath?: string;
}

const TOTAL_LIMIT = 60_000;
const credentialHosts = ['github.com', 'gist.github.com'];
type Scope = { path: string; user: string };
type Helper = { scope: string; value: string };
type Chain = { permitted: boolean; fingerprint: string };

function checkoutMatches(context: GitAccessContext) {
  try {
    if (
      context.currentWindowId() !== context.ownerWindowId ||
      context.activePath() !== context.checkout
    )
      return false;
    const path = realpathSync.native(context.checkout);
    const info = statSync(path, { bigint: true });
    return (
      path === context.storedIdentity.realPath &&
      info.isDirectory() &&
      info.dev === context.storedIdentity.dev &&
      info.ino === context.storedIdentity.ino
    );
  } catch {
    // degradation-audit: reported - an unreadable checkout is not the cloned one, so
    // the check ends without a change of the Git settings.
    return false;
  }
}

function sameAccount(context: GitAccessContext) {
  const account = context.currentAccount();
  return (
    account.login === context.login &&
    account.generation === context.accountGeneration
  );
}

function validRemote(url: string) {
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9_-]{0,38})\/([A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}?)(?:\.git)?$/.exec(
      url,
    );
  return !!match && !['.', '..', '.git'].includes(match[2]);
}

function parseHelpers(bytes: string): Helper[] | null {
  if (!bytes) return [];
  const fields = bytes.split('\0');
  if (fields.pop() !== '' || fields.length % 2 !== 0) return null;
  const helpers: Helper[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const entry = fields[i + 1];
    const newline = entry.indexOf('\n');
    if (!fields[i] || newline < 0) return null;
    const key = entry.slice(0, newline);
    if (key === 'credential.helper')
      helpers.push({ scope: '', value: entry.slice(newline + 1) });
    else if (key.startsWith('credential.') && key.endsWith('.helper')) {
      helpers.push({
        scope: key.slice('credential.'.length, -'.helper'.length),
        value: entry.slice(newline + 1),
      });
    }
  }
  return helpers;
}

// null is disjoint, undefined is ambiguous. Treat ambiguity conservatively before a global edit.
function scopeFor(raw: string, host: string): Scope | null | undefined {
  if (!raw) return { path: '/', user: '' };
  try {
    const scope = new URL(raw);
    if (scope.protocol !== 'https:' || scope.port) return null;
    if (scope.hostname !== host && !scope.hostname.includes('*')) return null;
    if (
      scope.hostname.includes('*') ||
      /[%\\?#\s]/.test(raw) ||
      scope.password ||
      /(?:^|\/)\.\.?(?:\/|$)/.test(raw)
    )
      return undefined;
    return {
      path: scope.pathname.replace(/\/+$/, '') || '/',
      user: scope.username,
    };
  } catch {
    // degradation-audit: reported - undefined means ambiguous, and the caller then
    // refuses to change the Git settings.
    return undefined;
  }
}

function covers(reset: Scope, scope: Scope) {
  return (
    (!reset.user || reset.user === scope.user) &&
    (reset.path === '/' ||
      reset.path === scope.path ||
      scope.path.startsWith(reset.path + '/'))
  );
}

function knownGhHelper(value: string, path?: string) {
  if (value === '!gh auth git-credential') return true;
  if (!path) return false;
  const executable =
    process.platform === 'win32' ? path.replace(/\\/g, '/') : path;
  const quoted = "'" + executable.replace(/'/g, "'\\''") + "'";
  return (
    value === '!' + quoted + ' auth git-credential' ||
    (/^[a-zA-Z0-9_./:-]+$/.test(executable) &&
      value === '!' + executable + ' auth git-credential')
  );
}

function permitsSetup(records: Helper[], host: string, ghPath?: string) {
  const resets: Scope[] = [];
  // A later empty helper clears only the portion of the chain to which its URL applies.
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    const scope = scopeFor(record.scope, host);
    if (scope === null) continue;
    if (scope === undefined) return false;
    if (resets.some((reset) => covers(reset, scope))) continue;
    if (record.value === '') resets.push(scope);
    else if (!record.scope || !knownGhHelper(record.value, ghPath))
      return false;
  }
  return true;
}

function parseChain(
  stdout: string,
  stderr: string,
  code: number | null,
  path?: string,
): Chain | null {
  // Exit 1 without diagnostics means that the expression matched no entries.
  if (code !== 0 && !(code === 1 && !stdout && !stderr.trim())) return null;
  const records = parseHelpers(stdout);
  if (!records) return null;
  return {
    permitted: credentialHosts.every((host) =>
      permitsSetup(records, host, path),
    ),
    fingerprint: createHash('sha256').update(stdout).digest('hex'),
  };
}

function classifyContact(stdout: string, stderr: string, code: number | null) {
  if (code === 0) return stdout.trim() ? 'refs' : 'empty';
  return /authentication failed|could not read username|terminal prompts disabled|repository not found|permission to .+ denied|returned error: (401|403)/i.test(
    stderr,
  )
    ? 'authentication'
    : 'inconclusive';
}

/** Why an allowed change of the Git settings did not help. It has no command output. */
export interface GitSetupOutcome {
  readonly result: string;
  readonly settings: 'unchanged' | 'changed' | 'unknown';
}

export class GitAccess {
  private readonly pending = new Set<string>();
  constructor(
    private readonly commands: Pick<GithubCommands, 'run'>,
    private readonly report?: (outcome: GitSetupOutcome) => void,
  ) {}

  private run<T>(
    args: readonly string[],
    context: GitAccessContext,
    signal: AbortSignal,
    parse: (stdout: string, stderr: string, code: number | null) => T,
    options?: { allowStdoutOverflow?: boolean },
  ) {
    return this.commands.run(
      'git',
      ['-C', context.checkout, ...args],
      {
        signal,
        limit: 1024 * 1024,
        allowStdoutOverflow: options?.allowStdoutOverflow,
        beforeStart: () => checkoutMatches(context),
      },
      parse,
    );
  }

  private async chain(
    context: GitAccessContext,
    signal: AbortSignal,
  ): Promise<Chain | null> {
    const read = (flags: string[]) =>
      this.run(
        [
          'config',
          ...flags,
          '--includes',
          '--show-origin',
          '--null',
          '--get-regexp',
          '^credential\\.',
        ],
        context,
        signal,
        (out, err, code) => parseChain(out, err, code, context.ghPath),
      );
    const [global, checkout] = await Promise.all([
      read(['--global']),
      read([]),
    ]);
    if (
      global.kind !== 'ok' ||
      checkout.kind !== 'ok' ||
      !global.value ||
      !checkout.value
    )
      return null;
    return {
      permitted: global.value.permitted && checkout.value.permitted,
      fingerprint: global.value.fingerprint + checkout.value.fingerprint,
    };
  }

  private async afterFailure(
    context: GitAccessContext,
    signal: AbortSignal,
  ): Promise<GitAccessState> {
    const chain = await this.chain(context, signal);
    if (!chain) return 'inconclusive';
    if (!chain.permitted) return 'foreign-helper';
    return context.previousAccess() === 'declined' ? 'declined' : 'needs-setup';
  }

  async check(
    context: GitAccessContext,
    signal: AbortSignal,
  ): Promise<GitAccessState> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(TOTAL_LIMIT)]);
    if (!checkoutMatches(context) || !validRemote(context.expectedRemote))
      return 'inconclusive';
    // The record has the web address. Ptah clones from the same address with ".git".
    const bare = (url: string) => url.replace(/\.git$/, '');
    const expected = (out: string, _err: string, code: number | null) =>
      code === 0 &&
      bare(out.replace(/\r?\n$/, '')) === bare(context.expectedRemote);
    const [fetch, push] = await Promise.all([
      this.run(
        ['remote', 'get-url', '--all', 'origin'],
        context,
        bounded,
        expected,
      ),
      this.run(
        ['remote', 'get-url', '--push', '--all', 'origin'],
        context,
        bounded,
        expected,
      ),
    ]);
    if (
      fetch.kind !== 'ok' ||
      !fetch.value ||
      push.kind !== 'ok' ||
      !push.value
    )
      return 'inconclusive';
    const read = await this.run(
      ['ls-remote', '--heads', 'origin'],
      context,
      bounded,
      classifyContact,
      { allowStdoutOverflow: true },
    );
    if (read.kind !== 'ok') return 'inconclusive';
    if (read.value === 'authentication')
      return this.afterFailure(context, bounded);
    if (read.value !== 'refs') return read.value;
    if (!context.permissions.push) return 'read-only';
    const trial = await this.run(
      [
        'push',
        '--dry-run',
        '--no-verify',
        'origin',
        'HEAD:refs/heads/ptah-access-check-' + randomUUID(),
      ],
      context,
      bounded,
      classifyContact,
    );
    if (trial.kind !== 'ok') return 'inconclusive';
    if (trial.value === 'authentication')
      return this.afterFailure(context, bounded);
    return trial.value === 'inconclusive' ? 'inconclusive' : 'verified';
  }

  async answer(
    context: GitAccessContext,
    choice: 'allow' | 'decline' | 'check-again',
    signal: AbortSignal,
  ): Promise<GitAccessState> {
    if (choice === 'decline') {
      return context.currentWindowId() === context.ownerWindowId &&
        context.operationOpen()
        ? 'declined'
        : 'inconclusive';
    }
    if (!checkoutMatches(context)) return 'inconclusive';
    if (choice === 'check-again') return this.check(context, signal);
    if (!context.operationOpen() || !sameAccount(context))
      return 'inconclusive';
    const key = context.checkout;
    if (this.pending.has(key)) return 'inconclusive';
    this.pending.add(key);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(TOTAL_LIMIT)]);
    try {
      const current = await this.check(context, bounded);
      if (current !== 'needs-setup') return current;
      if ((await context.identity(bounded)) !== context.login)
        return 'inconclusive';
      const initial = await this.chain(context, bounded);
      if (!initial) return 'inconclusive';
      if (!initial.permitted) return 'foreign-helper';
      const setup = await this.commands.run(
        'gh',
        ['auth', 'setup-git', '--hostname', 'github.com'],
        {
          signal: bounded,
          cwd: context.checkout,
          beforeStart: () =>
            context.operationOpen() &&
            sameAccount(context) &&
            checkoutMatches(context),
        },
        (_out, _err, code) => code === 0,
      );
      // The checkout or the account changed before gh started, so nothing ran.
      if (setup.kind === 'stale') return 'inconclusive';
      if (setup.kind !== 'ok' || !setup.value) {
        const after = await this.chain(context, bounded);
        const unchanged = after?.fingerprint === initial.fingerprint;
        this.report?.({
          result: setup.kind === 'ok' ? 'refused' : setup.kind,
          settings: unchanged ? 'unchanged' : after ? 'changed' : 'unknown',
        });
        return unchanged ? 'setup-failed' : 'setup-incomplete';
      }
      const access = await this.check(context, bounded);
      if (access !== 'needs-setup' && access !== 'foreign-helper')
        return access;
      // gh changed the settings, but Git still does not get the sign-in.
      this.report?.({ result: 'ok', settings: 'changed' });
      return 'setup-incomplete';
    } finally {
      this.pending.delete(key);
    }
  }
}
