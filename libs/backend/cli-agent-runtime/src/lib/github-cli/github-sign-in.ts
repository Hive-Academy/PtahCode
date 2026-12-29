import { stripVTControlCharacters } from 'node:util';
import {
  manualSignIn,
  type GithubCommands,
  type GithubAccount,
} from './github-readiness';
import type { GithubApiPort } from './github-ports';

export type SignInEnd =
  | { kind: 'signed-in'; login: string }
  | {
      kind:
        | 'busy'
        | 'cancelled'
        | 'stop-failed'
        | 'expired'
        | 'denied'
        | 'network'
        | 'failed';
    }
  | { kind: 'prompt-not-recognized'; command: string };

export interface SignInPrompt {
  code: string;
  address: 'https://github.com/login/device';
}

const OUTPUT_LIMIT = 64 * 1024;
const DEVICE_ADDRESS = 'https://github.com/login/device';
export function terminalSignInCommand(
  path: string,
  platform = process.platform,
) {
  const commands = manualSignIn(path);
  return platform === 'win32' ? commands.powershell : commands.posix;
}

function failure(text: string): 'expired' | 'denied' | 'network' | 'failed' {
  if (/expired_token/i.test(text)) return 'expired';
  if (/access_denied/i.test(text)) return 'denied';
  if (
    /connection (?:refused|reset)|no such host|unable to access|network|i\/o timeout|error connecting/i.test(
      text,
    )
  )
    return 'network';
  return 'failed';
}

export class GithubSignIn {
  private current?: AbortController;
  private stopFailed = false;

  constructor(
    private readonly commands: Pick<GithubCommands, 'run' | 'retryStop'>,
    private readonly api: Pick<GithubApiPort, 'identity'>,
    private readonly account: GithubAccount,
  ) {}

  cancel() {
    this.current?.abort();
  }

  async retryStop() {
    if (!this.stopFailed) return !this.current;
    if (!(await this.commands.retryStop())) return false;
    this.stopFailed = false;
    this.current = undefined;
    return true;
  }

  async start(
    ghPath: string,
    onPrompt: (prompt: SignInPrompt) => void,
    signal?: AbortSignal,
  ): Promise<SignInEnd> {
    if (this.current) return { kind: this.stopFailed ? 'stop-failed' : 'busy' };
    const controller = new AbortController();
    this.current = controller;
    this.account.transition();
    const generation = this.account.generation;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    let promptExpired = false;
    let delivered = false;
    let unfinished = '';
    let code: string | undefined;
    let sawAddress = false;
    const timer = setTimeout(() => {
      promptExpired = true;
      abort();
    }, 30_000);
    const manual = (): SignInEnd => ({
      kind: 'prompt-not-recognized',
      command: terminalSignInCommand(ghPath),
    });
    const onStderr = (part: string) => {
      if (delivered || controller.signal.aborted) return;
      unfinished += part;
      const lines = unfinished.split('\n');
      unfinished = lines.pop() ?? '';
      for (const raw of lines) {
        const line = stripVTControlCharacters(raw);
        code ??= line.match(
          /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/,
        )?.[1];
        sawAddress ||= line.split(/\s+/).includes(DEVICE_ADDRESS);
      }
      if (code && sawAddress) {
        clearTimeout(timer);
        delivered = true;
        onPrompt({ code, address: DEVICE_ADDRESS });
        code = undefined;
        unfinished = '';
      }
    };
    try {
      const result = await this.commands.run(
        'gh',
        ['auth', 'login', '--hostname', 'github.com', '--web'],
        {
          signal: controller.signal,
          stdin: '',
          limit: OUTPUT_LIMIT,
          timeoutMs: 16 * 60_000,
          onStderr,
        },
        (_out, err, exit) => ({
          exit,
          reason: failure(stripVTControlCharacters(err)),
        }),
      );
      if (result.kind === 'stop-failed') {
        this.stopFailed = true;
        return { kind: 'stop-failed' };
      }
      if (promptExpired) return manual();
      if (controller.signal.aborted || result.kind === 'cancelled')
        return { kind: 'cancelled' };
      if (result.kind === 'timeout') return { kind: 'expired' };
      if (result.kind !== 'ok') return { kind: 'failed' };
      const { exit, reason } = result.value;
      if (exit !== 0 && reason !== 'failed') return { kind: reason };
      if (!delivered) return manual();
      if (exit !== 0) return { kind: 'failed' };
      const identity = await this.api.identity(controller.signal);
      if (controller.signal.aborted) return { kind: 'cancelled' };
      if (identity.kind !== 'ok' || generation !== this.account.generation)
        return { kind: 'failed' };
      this.account.observe(identity.value);
      return { kind: 'signed-in', login: identity.value.login };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (!this.stopFailed) this.current = undefined;
      code = undefined;
      unfinished = '';
    }
  }
}
