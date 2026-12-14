import { buildCodexAccountProbeProfile } from './codex-account-probe';
import {
  CodexAppServerProcess,
  CodexHomeMismatchError,
  type CodexAppServerHandlers,
} from './codex-app-server-process';
import { normalizeCodexHomeKey } from './codex-home-path';
import type {
  CodexExecutableSource,
  CodexRuntimeLogger,
  IProcessSpawner,
} from './codex-runtime-ports';
import type { CodexExecutionProfile } from './codex-runtime.types';

/** Bounds App Server start-up and the single login/logout request of one call. */
export const CODEX_ACCOUNT_LOGIN_TIMEOUT_MS = 15_000;

function homeKey(home: string | undefined): string | undefined {
  try {
    return home && normalizeCodexHomeKey(home, process.platform);
  } catch {
    // degradation-audit: reported - invalid paths fail at the home stage.
    return undefined;
  }
}

export type CodexAccountLoginResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly stage: 'start' | 'home' | 'request' };

/** The part of one App Server generation the login client drives. */
export type CodexAccountLoginProcess = Pick<
  CodexAppServerProcess,
  'start' | 'request' | 'close' | 'verifiedCodexHome'
>;

/**
 * Pushes an API key into one Codex home, or clears its credential, over a
 * short-lived App Server JSON-RPC connection (`account/login/start` /
 * `account/logout`). Mirrors {@link CodexAccountProbe}'s process lifecycle and
 * its home-mismatch guard: a process that opens a different `CODEX_HOME` than
 * requested never receives the request. Never logs the key; a caller that
 * logs this result must not also log the key it passed in.
 */
export class CodexAccountLoginClient {
  static forHost(host: {
    readonly spawner: IProcessSpawner;
    readonly executable: () => Promise<CodexExecutableSource>;
    readonly profileForHome?: (home: string) => CodexExecutionProfile;
    readonly logger?: CodexRuntimeLogger;
  }): CodexAccountLoginClient {
    return new CodexAccountLoginClient(
      (home, handlers) =>
        new CodexAppServerProcess(
          host.spawner,
          host.executable,
          (host.profileForHome ?? buildCodexAccountProbeProfile)(home),
          handlers,
          host.logger,
        ),
      CODEX_ACCOUNT_LOGIN_TIMEOUT_MS,
    );
  }

  constructor(
    private readonly createProcess: (
      home: string,
      handlers: CodexAppServerHandlers,
    ) => CodexAccountLoginProcess,
    private readonly timeoutMs = CODEX_ACCOUNT_LOGIN_TIMEOUT_MS,
  ) {}

  loginWithApiKey(home: string, apiKey: string): Promise<CodexAccountLoginResult> {
    if (!apiKey?.trim())
      return Promise.resolve({ ok: false, stage: 'request' });
    return this.perform(home, (child) =>
      child.request(
        'account/login/start',
        { type: 'apiKey', apiKey },
        this.timeoutMs,
      ),
    );
  }

  logout(home: string): Promise<CodexAccountLoginResult> {
    return this.perform(home, (child) =>
      child.request('account/logout', undefined, this.timeoutMs),
    );
  }

  /** Never rejects: every failure becomes a `{ ok: false }` result. */
  private async perform(
    home: string,
    send: (child: CodexAccountLoginProcess) => Promise<unknown>,
  ): Promise<CodexAccountLoginResult> {
    const key = homeKey(home);
    if (!key) return { ok: false, stage: 'home' };
    let child: CodexAccountLoginProcess;
    try {
      child = this.createProcess(home, {
        onNotification: () => undefined,
        onRequest: async () => {
          throw new Error('Unexpected Codex login App Server request');
        },
      });
    } catch {
      // degradation-audit: reported - a profile or process that cannot be built is the `start` stage of the result.
      return { ok: false, stage: 'start' };
    }
    try {
      try {
        await child.start();
      } catch (error) {
        // degradation-audit: reported - start failures are the `start` or `home` stage of the result.
        return {
          ok: false,
          stage: error instanceof CodexHomeMismatchError ? 'home' : 'start',
        };
      }
      if (homeKey(child.verifiedCodexHome) !== key)
        return { ok: false, stage: 'home' };
      try {
        await send(child);
      } catch {
        // degradation-audit: reported - a failed request is the `request` stage of the result.
        return { ok: false, stage: 'request' };
      }
      return { ok: true };
    } finally {
      try {
        await child.close();
      } catch {
        // degradation-audit: optional-capability - close is best-effort cleanup; the call already has its answer.
      }
    }
  }
}
