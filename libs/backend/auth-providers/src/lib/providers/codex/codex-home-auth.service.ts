import { homedir } from 'node:os';
import { readFile } from 'node:fs/promises';
import { watch, existsSync, type FSWatcher } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { z } from 'zod';
import { Logger } from '@ptah-extension/vscode-core';
import type { IDisposable } from '@ptah-extension/platform-core';
import { normalizeCodexHomeKey } from '@ptah-extension/codex-runtime';
import type {
  CodexHomeAuthReader,
  CodexHomeAuthEvent,
  CodexUsageEligibility,
} from '@ptah-extension/codex-runtime';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { CodexSignInOutcome } from '@ptah-extension/shared';
import { isCodexAccessTokenStale } from '@ptah-extension/shared';
import type { ICodexAuthService } from './codex-provider.types';

const authFileSchema = z
  .object({
    openai_api_key: z.string().nullable().optional(),
    OPENAI_API_KEY: z.string().nullable().optional(),
    tokens: z
      .object({
        access_token: z.string().nullable().optional(),
        refresh_token: z.string().nullable().optional(),
        id_token: z.string().nullable().optional(),
        account_id: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    last_refresh: z.string().nullable().optional(),
  })
  .passthrough();

type CodexAuthFile = z.infer<typeof authFileSchema>;

/**
 * Captures CODEX_HOME relative to the host cwd, trimmed and absolute; otherwise
 * uses the OS profile, never HOME || USERPROFILE. Evidence: TASK_2026_714_c8a2
 * code-logic-review-batch-2c.md findings 1-3 (Codex OS-profile behavior) and
 * harness-sync targets/mcp/codex-home.ts codexHomeDir's trim/homedir convention.
 * Keep filesystem spelling intact; normalize only the owner identity key.
 */
export function resolveCodexHome(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  homeDirectory: () => string = homedir,
): string {
  return resolve(
    environment['CODEX_HOME']?.trim() || join(homeDirectory(), '.codex'),
  );
}

/** Whether the host explicitly supplied an empty Codex home. */
export function isCodexHomeExplicitlyEmpty(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    environment['CODEX_HOME'] === '' ||
    (environment['CODEX_HOME'] === undefined &&
      environment['HOME'] === '' &&
      !environment['USERPROFILE'])
  );
}

interface HomeEntry {
  readonly state: HomeAuthState;
  readonly listeners: Set<(event: CodexHomeAuthEvent) => void>;
  generation: number;
}

/** One credential owner per host workspace-provider instance, until DI registration in 5c. */
export class CodexHomeAuthService implements CodexHomeAuthReader {
  private static readonly owners = new WeakMap<
    IWorkspaceProvider,
    CodexHomeAuthService
  >();
  private hostLoggers = new Set<
    Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
  >();
  private readonly homes = new Map<string, HomeEntry>();

  static forHost(
    logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>,
    workspaceProvider: IWorkspaceProvider,
  ): CodexHomeAuthService {
    let owner = this.owners.get(workspaceProvider);
    if (!owner) {
      // Host diagnostics fan out to registered sinks, never an arbitrary first facade.
      const loggers = new Set<
        Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
      >();
      owner = new CodexHomeAuthService({
        debug: (message) => {
          for (const sink of loggers) sink.debug(message);
        },
        info: (message) => {
          for (const sink of loggers) sink.info(message);
        },
        warn: (message) => {
          for (const sink of loggers) sink.warn(message);
        },
        error: (message) => {
          for (const sink of loggers) sink.error(message);
        },
      });
      owner.hostLoggers = loggers;
      this.owners.set(workspaceProvider, owner);
    }
    owner.hostLoggers.add(logger);
    return owner;
  }

  constructor(
    private readonly logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>,
  ) {}

  /** Backend compatibility surface only; the runtime port never exposes credentials. */
  forHome(home: string): ICodexAuthService {
    return this.entry(home).state;
  }
  isAuthenticated(home: string): Promise<boolean> {
    return this.forHome(home).isAuthenticated();
  }
  getUsageEligibility(home: string): Promise<CodexUsageEligibility> {
    return this.forHome(home).getAccountUsageEligibility();
  }
  watch(
    home: string,
    listener: (event: CodexHomeAuthEvent) => void,
  ): IDisposable {
    const entry = this.entry(home);
    const subscription = (event: CodexHomeAuthEvent) => listener(event);
    entry.listeners.add(subscription);
    entry.state.startWatchingAuthFile();
    return {
      dispose: () => {
        entry.listeners.delete(subscription);
        if (!entry.listeners.size) entry.state.stopWatchingAuthFile();
      },
    };
  }
  private entry(home: string): HomeEntry {
    const homePath = resolve(home);
    const key = normalizeCodexHomeKey(homePath, process.platform);
    let entry = this.homes.get(key);
    if (!entry) {
      const listeners = new Set<(event: CodexHomeAuthEvent) => void>();
      const created: HomeEntry = {
        listeners,
        generation: 0,
        state: new HomeAuthState(this.logger, homePath, (kind) => {
          created.generation += 1;
          for (const listener of listeners) {
            try {
              listener({ home: key, generation: created.generation, kind });
            } catch {
              this.logger.warn('[CodexAuth] Auth change listener failed.');
            }
          }
        }),
      };
      entry = created;
      this.homes.set(key, entry);
    }
    return entry;
  }
}

/** Debounce window (ms) to coalesce the burst of fs events a single write emits. */
const WATCH_DEBOUNCE_MS = 250;

class HomeAuthState implements ICodexAuthService {
  /** Cached auth file content to avoid repeated disk reads within short windows */
  private cachedAuth: CodexAuthFile | null = null;
  private cacheTimestamp = 0;

  /** Cache TTL: re-read auth file at most every 5 seconds */
  private static readonly CACHE_TTL_MS = 5_000;

  /** Active fs watcher on ~/.codex (null when not watching). */
  private watcher: FSWatcher | null = null;
  private watchDebounce: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>,
    private readonly home: string,
    private readonly notify: (kind: CodexHomeAuthEvent['kind']) => void,
  ) {}

  private get authFilePath(): string {
    return join(this.home, 'auth.json');
  }

  async getAccountUsageEligibility(): Promise<CodexUsageEligibility> {
    let config: string;
    try {
      config = await readFile(join(this.home, 'config.toml'), 'utf-8');
    } catch {
      // degradation-audit: optional-capability - let App Server decide when
      // the local config is absent or unreadable.
      return 'supported';
    }
    // Only the root provider settings apply here. App Server resolves the
    // effective configuration, including profiles and overrides.
    for (const line of config.split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break;
      const setting =
        /^\s*["']?(model_provider|openai_base_url|chatgpt_base_url)["']?\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(
          line,
        );
      if (!setting) continue;
      const [, key, basic, literal] = setting;
      const value = basic ?? literal;
      if (!value) continue;
      if (key === 'model_provider' && value === 'openai') continue;
      if (
        key === 'openai_base_url' &&
        value.replace(/\/$/, '') === 'https://api.openai.com/v1'
      )
        continue;
      return 'unsupported-config';
    }
    return 'supported';
  }

  /**
   * Begin watching ~/.codex/auth.json for external changes (e.g. the user
   * running `codex login` in a terminal). On change, the cache is invalidated
   * and an `authFileChanged` event is broadcast so the adapter can re-init.
   *
   * Idempotent. No-ops when ~/.codex does not exist yet.
   */
  startWatchingAuthFile(): void {
    if (this.watcher) return;

    const dir = dirname(this.authFilePath);
    const file = basename(this.authFilePath);
    if (!existsSync(dir)) {
      this.logger.debug(
        '[CodexAuth] ~/.codex not present yet — auth file watch skipped.',
      );
      return;
    }

    try {
      this.watcher = watch(dir, (_eventType, changedName) => {
        // Some platforms omit the filename; treat null as "maybe ours".
        if (changedName && changedName !== file) return;
        this.handleAuthFileEvent();
      });
      this.watcher.on('error', () => {
        this.stopWatchingAuthFile();
        this.logger.warn(`[CodexAuth] Auth file watcher error: unavailable`);
      });
      this.logger.info('[CodexAuth] Watching ~/.codex/auth.json for changes.');
    } catch {
      this.logger.warn(
        `[CodexAuth] Failed to start auth file watcher: unavailable`,
      );
    }
  }

  /** Stop watching the auth file and clear any pending debounce. */
  stopWatchingAuthFile(): void {
    if (this.watchDebounce) {
      clearTimeout(this.watchDebounce);
      this.watchDebounce = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }

  /**
   * Debounced auth-file change handler. Invalidates the cache, then
   * broadcasts the change. Ptah never writes this file; every change comes
   * from the Codex CLI itself (for example `codex login` or its own refresh).
   */
  private handleAuthFileEvent(): void {
    if (this.watchDebounce) clearTimeout(this.watchDebounce);
    this.watchDebounce = setTimeout(() => {
      this.watchDebounce = null;
      this.clearCache();
      this.notify(existsSync(this.authFilePath) ? 'changed' : 'removed');
    }, WATCH_DEBOUNCE_MS);
    this.watchDebounce.unref?.();
  }

  /**
   * Get the API key from the auth file, checking both snake_case and
   * SCREAMING_CASE field names for compatibility.
   */
  private getApiKey(auth: CodexAuthFile): string | null {
    return auth.openai_api_key || auth.OPENAI_API_KEY || null;
  }

  /**
   * Check whether valid Codex credentials are available.
   * Returns true if an API key or access token is present in ~/.codex/auth.json.
   */
  async isAuthenticated(): Promise<boolean> {
    try {
      const auth = await this.readAuthFile();
      if (!auth) return false;
      if (this.getApiKey(auth)) return true;
      return !!auth.tokens?.access_token;
    } catch {
      // degradation-audit: optional-capability - the status probe fails closed;
      // callers receive unauthenticated instead of an exception or credentials.
      return false;
    }
  }

  /**
   * Get the current Codex token status for auth UI display.
   * Used by auth status RPC to show warning badges in the UI.
   *
   * When `stale` is true, the OAuth token has expired and the user
   * must run `codex login` to re-authenticate.
   */
  async getTokenStatus(): Promise<{ authenticated: boolean; stale: boolean }> {
    const auth = await this.readAuthFile();
    if (!auth) {
      return { authenticated: false, stale: false };
    }
    if (auth.openai_api_key || auth.OPENAI_API_KEY) {
      return { authenticated: true, stale: false };
    }
    if (!auth.tokens?.access_token) {
      return { authenticated: false, stale: false };
    }

    const stale = this.isTokenStale(auth);
    return { authenticated: true, stale };
  }

  /** Read a fresh snapshot without changing the regular auth cache. */
  async getSignInOutcome(): Promise<Exclude<CodexSignInOutcome, 'timeout'>> {
    let auth: CodexAuthFile;
    try {
      const raw = await readFile(this.authFilePath, 'utf-8');
      auth = authFileSchema.parse(JSON.parse(raw));
    } catch (error) {
      // degradation-audit: optional-capability - a missing auth file is the
      // designed 'signed-out' answer; other read failures are logged at warn
      // and return 'unreadable'.
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? error.code
          : undefined;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return 'signed-out';
      }
      const errorClass =
        code !== undefined
          ? 'SystemError'
          : error instanceof SyntaxError
            ? 'SyntaxError'
            : 'Unknown';
      this.logger.warn(
        `[CodexAuth] Sign-in outcome unavailable (${errorClass}).`,
      );
      return 'unreadable';
    }
    return this.classifySignInAuth(auth);
  }

  private classifySignInAuth(
    auth: CodexAuthFile,
  ): Exclude<CodexSignInOutcome, 'timeout'> {
    if (this.getApiKey(auth)) return 'signed-in';
    if (!auth.tokens?.access_token) return 'signed-out';
    return this.isTokenStale(auth) ? 'stale' : 'signed-in';
  }

  /**
   * Invalidate the in-memory auth file cache.
   * Forces the next readAuthFile() call to read from disk.
   * Called during clearAuthentication() to prevent stale data after provider switch.
   */
  clearCache(): void {
    this.cachedAuth = null;
    this.cacheTimestamp = 0;
  }

  /**
   * Read and parse the Codex auth file.
   * Uses a short-lived cache to avoid excessive disk I/O.
   */
  private async readAuthFile(): Promise<CodexAuthFile | null> {
    const now = Date.now();
    if (
      this.cachedAuth &&
      now - this.cacheTimestamp < HomeAuthState.CACHE_TTL_MS
    ) {
      return this.cachedAuth;
    }

    try {
      const raw = await readFile(this.authFilePath, 'utf-8');
      const auth = authFileSchema.parse(JSON.parse(raw));
      this.cachedAuth = auth;
      this.cacheTimestamp = now;
      return auth;
    } catch (error) {
      // degradation-audit: reported - missing files are debug-logged and invalid or
      // unreadable files warn below; omit raw parser errors that can contain tokens.
      this.cachedAuth = null;
      this.cacheTimestamp = 0;

      if (
        error instanceof Error &&
        'code' in error &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
      ) {
        this.logger.debug(
          '[CodexAuth] Auth file not found at ~/.codex/auth.json',
        );
      } else {
        this.logger.warn(`[CodexAuth] Failed to read auth file: unavailable`);
      }
      return null;
    }
  }

  /**
   * Whether the stored OAuth token should be treated as expired.
   *
   * The token's JWT expiration takes precedence over the last_refresh age
   * heuristic, which is used for opaque tokens.
   */
  private isTokenStale(auth: CodexAuthFile): boolean {
    return isCodexAccessTokenStale({
      accessToken: auth.tokens?.access_token ?? undefined,
      lastRefresh: auth.last_refresh ?? undefined,
    });
  }
}
