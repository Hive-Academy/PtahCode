import { GithubSignIn, terminalSignInCommand } from './github-sign-in';
import { GithubAccount } from './github-readiness';
import type { CommandOptions, CommandResult } from './github-readiness';
import {
  signInStderrParts,
  signInTerminalPaths,
} from './__fixtures__/gh-sign-in.fixtures';

type Parse<T> = (stdout: string, stderr: string, code: number | null) => T;

function harness(
  config: {
    parts?: readonly string[];
    result?: CommandResult<{ stderr: string }>;
    exitCode?: number | null;
    identity?: string | null;
    onRun?: (options: CommandOptions) => void;
  } = {},
) {
  const run = jest.fn<void, [CommandOptions]>();
  const execute = async <T>(
    _tool: 'gh' | 'git',
    args: readonly string[],
    options: CommandOptions,
    parse: Parse<T>,
  ): Promise<CommandResult<T>> => {
    expect(args).toEqual([
      'auth',
      'login',
      '--hostname',
      'github.com',
      '--web',
    ]);
    expect(options.stdin).toBe('');
    run(options);
    config.onRun?.(options);
    for (const part of config.parts ?? signInStderrParts.recognized)
      options.onStderr?.(part);
    const result = config.result ?? {
      kind: 'ok' as const,
      value: { stderr: '' },
    };
    if (result.kind !== 'ok') return result;
    return {
      kind: 'ok',
      value: parse(
        '',
        result.value.stderr || (config.parts ?? []).join(''),
        config.exitCode ?? 0,
      ),
    };
  };
  const identity = jest.fn(async () =>
    config.identity === null
      ? { kind: 'network' as const }
      : {
          kind: 'ok' as const,
          value: { login: config.identity ?? 'octocat', nodeId: 'actor' },
        },
  );
  const commands = { run: execute, retryStop: jest.fn(async () => true) };
  return {
    service: new GithubSignIn(commands, { identity }, new GithubAccount()),
    run,
    identity,
    commands,
  };
}

describe('GithubSignIn', () => {
  it('stops an unrecognized prompt at 30 seconds and returns the manual command', async () => {
    jest.useFakeTimers();
    try {
      const h = harness({
        parts: [],
        onRun: () => jest.advanceTimersByTime(30_000),
      });
      const prompt = jest.fn();
      expect(await h.service.start('/usr/bin/gh', prompt)).toMatchObject({
        kind: 'prompt-not-recognized',
        command: terminalSignInCommand('/usr/bin/gh'),
      });
      expect(h.run.mock.calls[0][0].signal.aborted).toBe(true);
      expect(prompt).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
  it('assembles split stderr prompts and sends only the transient code/address', async () => {
    const h = harness({ parts: signInStderrParts.recognized });
    const prompts: Array<{ code: string; address: string }> = [];

    const result = await h.service.start('/usr/bin/gh', (prompt) =>
      prompts.push(prompt),
    );

    expect(result).toEqual({ kind: 'signed-in', login: 'octocat' });
    expect(prompts).toEqual([
      { code: 'AB12-CD34', address: 'https://github.com/login/device' },
    ]);
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.identity).toHaveBeenCalledTimes(1);
    expect(h.run.mock.calls[0][0].timeoutMs).toBe(16 * 60_000);
  });

  it('rejects changed prompt text and a different address without exposing a code', async () => {
    for (const parts of [
      signInStderrParts.alternatePrompt,
      signInStderrParts.alternateAddress,
      ['one-time code: AB12-CD34\nhttps://github.com/login/device', '?other\n'],
    ]) {
      const h = harness({ parts });
      const prompt = jest.fn();
      const result = await h.service.start('/usr/bin/gh', prompt);
      expect(result.kind).toBe('prompt-not-recognized');
      expect(prompt).not.toHaveBeenCalled();
      expect(h.identity).not.toHaveBeenCalled();
    }
  });

  it('quotes paths with spaces and apostrophes for manual sign-in', () => {
    expect(terminalSignInCommand(signInTerminalPaths.posix, 'linux')).toBe(
      "'/opt/Ptah'\\''s Tools/gh' auth login --hostname github.com --web",
    );
    expect(
      terminalSignInCommand(signInTerminalPaths.windows, 'win32'),
    ).toContain("Ptah''s Tools");
  });

  it('classifies an unconfirmed stop as stop-failed and never reads identity', async () => {
    const h = harness({ result: { kind: 'stop-failed' } });
    await expect(h.service.start('/usr/bin/gh', jest.fn())).resolves.toEqual({
      kind: 'stop-failed',
    });
    h.commands.retryStop.mockResolvedValueOnce(false);
    expect(await h.service.retryStop()).toBe(false);
    expect(await h.service.start('/usr/bin/gh', jest.fn())).toEqual({
      kind: 'stop-failed',
    });
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(await h.service.retryStop()).toBe(true);
    expect(h.identity).not.toHaveBeenCalled();
  });

  it('clears a delivered code on cancellation, including a late approval result', async () => {
    let options: CommandOptions | undefined;
    const h = harness({ onRun: (value) => (options = value) });
    const prompt = jest.fn(() => h.service.cancel());
    const result = await h.service.start('/usr/bin/gh', prompt);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ kind: 'cancelled' });
    expect(options?.signal.aborted).toBe(true);
    expect(h.identity).not.toHaveBeenCalled();
  });

  it.each([
    [signInStderrParts.expired, 'expired'],
    [signInStderrParts.denied, 'denied'],
    [signInStderrParts.network, 'network'],
  ] as const)('classifies provider end signals', async (parts, expected) => {
    const h = harness({ parts, exitCode: 1 });
    await expect(h.service.start('/usr/bin/gh', jest.fn())).resolves.toEqual({
      kind: expected,
    });
    expect(h.identity).not.toHaveBeenCalled();
  });

  it('does not treat a prior account as a successful login after a failed exit', async () => {
    const h = harness({ exitCode: 1, identity: 'earlier-account' });
    await expect(h.service.start('/usr/bin/gh', jest.fn())).resolves.toEqual({
      kind: 'failed',
    });
    expect(h.identity).not.toHaveBeenCalled();
  });

  it('requires a new identity after exit code zero', async () => {
    const h = harness({ identity: null });
    await expect(h.service.start('/usr/bin/gh', jest.fn())).resolves.toEqual({
      kind: 'failed',
    });
    expect(h.identity).toHaveBeenCalledTimes(1);
  });
});
