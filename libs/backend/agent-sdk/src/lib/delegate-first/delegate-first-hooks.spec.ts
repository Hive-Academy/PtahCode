import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  CanUseTool,
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
  PermissionResult,
} from '../types/sdk-types/claude-sdk.types';
import { createDelegateFirstHooks, isSpawnTool } from './delegate-first-hooks';
import type { GateEvent } from './delegate-first-state';
import { noticeText, refusalText } from './delegate-first-text';
import { DelegateFirstService } from './delegate-first.service';
import type {
  LaneAvailabilitySnapshot,
  LaneEndedEvent,
  SessionRef,
} from './delegate-first.types';

const TAB = 'tab-1';
const SESSION = 'session-1';
const MINUTE = 60_000;
const CONFLICT = '<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n';

const text = (lines: number): string => 'x\n'.repeat(lines);

interface CallOptions {
  readonly id?: string;
  readonly agentId?: string;
  readonly cwd?: string;
  readonly interrupt?: boolean;
}

describe('delegate-first hooks', () => {
  let repo: string;
  let outside: string;
  let nextId: number;

  beforeEach(async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'df-hooks-')),
    );
    repo = path.join(root, 'repo');
    outside = path.join(root, 'outside');
    nextId = 0;
    await fs.mkdir(path.join(repo, '.git'), { recursive: true });
    await fs.mkdir(path.join(repo, 'src'), { recursive: true });
    await fs.mkdir(outside, { recursive: true });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(path.dirname(repo), { recursive: true, force: true });
  });

  function setup(options: { ref?: () => SessionRef; root?: string } = {}) {
    const setting = { active: true };
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const workspace = {
      getConfiguration: () => setting.active,
    } as unknown as IWorkspaceProvider;
    const service = new DelegateFirstService(
      { register: () => () => undefined },
      logger as unknown as Logger,
      undefined,
      workspace,
    );
    const source = {
      read: jest.fn((): LaneAvailabilitySnapshot => ({
        status: 'available',
        checkedAt: Date.now(),
      })),
      whenFresh: jest.fn(
        async (_maxWaitMs: number): Promise<LaneAvailabilitySnapshot> => ({
          status: 'available',
          checkedAt: Date.now(),
        }),
      ),
      refresh: jest.fn(),
    };
    service.begin(TAB, 'child');
    service.connectAvailability(source);
    const apply = jest.spyOn(service, 'apply');
    const request = jest.spyOn(service, 'request');
    const hooks = createDelegateFirstHooks({
      service,
      ref: options.ref ?? (() => ({ tabId: TAB })),
      sessionRoot: options.root ?? repo,
      logger,
    });

    const base = (o: CallOptions) => ({
      session_id: SESSION,
      transcript_path: '',
      cwd: o.cwd ?? repo,
      ...(o.agentId ? { agent_id: o.agentId } : {}),
    });
    const tool = (name: string, input: unknown, o: CallOptions) => ({
      ...base(o),
      tool_name: name,
      tool_input: input,
      tool_use_id: o.id ?? `call-${++nextId}`,
    });
    const pre = (name: string, input: unknown, o: CallOptions = {}) =>
      fire(hooks.preToolUse, {
        ...tool(name, input, o),
        hook_event_name: 'PreToolUse',
      });
    const post = (name: string, input: unknown, o: CallOptions = {}) =>
      fire(hooks.postToolUse, {
        ...tool(name, input, o),
        hook_event_name: 'PostToolUse',
        tool_response: {},
      });
    const fail = (name: string, input: unknown, o: CallOptions = {}) =>
      fire(hooks.postToolUseFailure, {
        ...tool(name, input, o),
        hook_event_name: 'PostToolUseFailure',
        error: 'Exit code 1',
        ...(o.interrupt === undefined ? {} : { is_interrupt: o.interrupt }),
      });
    const stop = (o: CallOptions = {}) =>
      fire(hooks.stop, {
        ...base(o),
        hook_event_name: 'Stop',
        stop_hook_active: false,
      });
    /** An allowed call from start to success. */
    const run = async (name: string, input: unknown, o: CallOptions = {}) => {
      const withId = { ...o, id: o.id ?? `call-${++nextId}` };
      const output = await pre(name, input, withId);
      if (!isDenied(output)) await post(name, input, withId);
      return output;
    };
    const events = (): GateEvent['type'][] =>
      apply.mock.calls.map(([, event]) => event.type);

    return {
      setting,
      logger,
      service,
      source,
      request,
      apply,
      hooks,
      pre,
      post,
      fail,
      stop,
      run,
      events,
    };
  }

  function fire(
    matcher: HookCallbackMatcher,
    input: HookInput,
  ): Promise<HookJSONOutput> {
    return matcher.hooks[0](input, undefined, {
      signal: new AbortController().signal,
    });
  }

  function isDenied(output: HookJSONOutput): boolean {
    return denyReason(output) !== undefined;
  }

  function denyReason(output: HookJSONOutput): string | undefined {
    if (!('hookSpecificOutput' in output)) return undefined;
    const specific = output.hookSpecificOutput;
    return specific?.hookEventName === 'PreToolUse' &&
      specific.permissionDecision === 'deny'
      ? specific.permissionDecisionReason
      : undefined;
  }

  const noticeOf = (reason: Parameters<typeof noticeText>[0]) => ({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: noticeText(reason),
    },
  });

  const file = (name: string): string => path.join(repo, 'src', name);
  const write = (name: string, lines: number) => ({
    file_path: file(name),
    content: text(lines),
  });
  const bash = (command: string, extra: Record<string, unknown> = {}) => ({
    command,
    ...extra,
  });

  const laneEnded = (over: Partial<LaneEndedEvent> = {}): LaneEndedEvent => ({
    runKey: 'lane:1',
    parentId: TAB,
    verdict: 'delivered',
    textLane: false,
    startedAt: 1,
    failureClass: null,
    toolCalls: 3,
    ...over,
  });

  describe('texts', () => {
    const rest =
      '\nGive this work to a lane. Call ptah_agent_spawn with the task and its deliverables, and do not name a lane (no cli, no ptahCliId). Ptah ranks the lanes and starts one. If you have a current route card, pass its route instead.' +
      '\nIf that run fails, call ptah_agent_spawn with the same route, the fallback lane of the card and a pinReason. Ptah accepts this fallback only after the first lane of the card was started. Ptah ignores any other lane that the user did not name.' +
      '\nStill direct: reads, checks, commits, pushes, pull requests, files under .ptah/specs and .ptah/tmp, HANDOFF.md, files outside the repository, and files with conflict markers. A built-in subagent (Agent or Task) is not a replacement for a lane.' +
      '\nAfter a lane ends you can fix up to 3 files and 120 lines directly. If a lane ends without a result, direct edits open.';

    it.each([
      ['second-file', 'it changes a second file'],
      ['lines', 'it adds about 600 lines and passes the line limit'],
      ['calls', 'it is a third edit call'],
      ['repair-used', 'the repair window is used'],
    ] as const)('refuses with the exact text for %s', (refusal, detail) => {
      expect(refusalText(refusal, 600)).toBe(
        `Delegate-first: this edit was not made, because ${detail}. The direct limit is 1 file, 2 edit calls and 40 lines.${rest}`,
      );
    });

    it.each([
      [null, 'no lane can take work now'],
      [
        { kind: 'lane-no-result' },
        'the last lane of this session ended without a result',
      ],
      [
        { kind: 'spawn-failed', cause: 'at-limit' },
        'Ptah could not start a lane (at-limit)',
      ],
    ] as const)('gives the exact notice for %j', (reason, expected) => {
      expect(noticeText(reason)).toBe(
        `Delegate-first: direct edits are open, because ${expected}. Prefer a lane for the next larger change.`,
      );
    });
  });

  describe('order of checks', () => {
    it('allows everything when the mode is off, and reads the mode on each call', async () => {
      const t = setup();
      t.setting.active = false;
      expect(await t.pre('Write', write('a.ts', 600))).toEqual({});
      expect(t.source.read).not.toHaveBeenCalled();

      t.setting.active = true;
      expect(isDenied(await t.pre('Write', write('a.ts', 600)))).toBe(true);

      t.setting.active = false;
      expect(await t.pre('Write', write('a.ts', 600))).toEqual({});
    });

    it('reads the availability for reads and exempt writes too', async () => {
      const t = setup();
      expect(await t.pre('Read', { file_path: file('a.ts') })).toEqual({});
      expect(
        await t.pre('Write', {
          file_path: path.join(repo, '.ptah/specs/T/plan.md'),
          content: text(600),
        }),
      ).toEqual({});
      expect(t.source.read).toHaveBeenCalledTimes(2);
      expect(t.source.whenFresh).not.toHaveBeenCalled();
      expect(t.request).not.toHaveBeenCalled();
    });

    it.each([
      ['.ptah/tmp/log.txt', () => repo],
      ['HANDOFF.md', () => repo],
      ['scratch.txt', () => outside],
    ])('does not count %s', async (name, folder) => {
      const t = setup();
      const file_path = path.join(folder(), name);
      expect(await t.pre('Write', { file_path, content: text(600) })).toEqual(
        {},
      );
      expect(t.request).not.toHaveBeenCalled();
    });

    it.each(['git apply fix.patch', 'npx prettier --write src'])(
      'allows the uncounted write "%s" and records the direct edit',
      async (command) => {
        const t = setup();
        expect(await t.run('Bash', bash(command))).toEqual({});
        expect(t.request).not.toHaveBeenCalled();
        expect(t.events()).toEqual(['edit-done']);
      },
    );

    it('allows with a notice in OPEN, once per user message', async () => {
      const t = setup();
      await t.pre('ptah_agent_spawn', {});
      t.service.noteSpawnFailure(TAB, 'at-limit');
      const reason = { kind: 'spawn-failed', cause: 'at-limit' } as const;

      expect(await t.pre('Write', write('a.ts', 600))).toEqual(
        noticeOf(reason),
      );
      expect(await t.pre('Write', write('b.ts', 600))).toEqual({});
      t.service.noteUserMessage({ tabId: TAB });
      expect(await t.pre('Write', write('c.ts', 600))).toEqual(
        noticeOf(reason),
      );
      expect(t.request).not.toHaveBeenCalled();
    });

    it('allows with one notice when no lane is available', async () => {
      const t = setup();
      t.source.read.mockReturnValue({ status: 'none', checkedAt: Date.now() });
      expect(await t.pre('Write', write('a.ts', 600))).toEqual(noticeOf(null));
      expect(await t.pre('Write', write('a.ts', 600))).toEqual({});
    });

    it('allows and logs when the availability is unknown', async () => {
      const t = setup();
      const unknown = { status: 'unknown', checkedAt: Date.now() } as const;
      t.source.read.mockReturnValue(unknown);
      expect(await t.pre('Write', write('a.ts', 600))).toEqual({});
      expect(t.logger.debug).toHaveBeenCalledTimes(1);
      expect(t.logger.warn).not.toHaveBeenCalled();
    });

    it('waits for a refresh after 20 idle minutes and then refuses', async () => {
      const t = setup();
      t.source.read.mockReturnValue({
        status: 'available',
        checkedAt: Date.now() - 20 * MINUTE,
      });
      const output = await t.pre('Write', write('a.ts', 600));
      expect(t.source.whenFresh).toHaveBeenCalledWith(2000);
      expect(denyReason(output)).toBe(refusalText('lines', 600));
    });

    it.each(['unknown', 'available'] as const)(
      'allows when the refresh is late and the value is still old (%s)',
      async (status) => {
        const t = setup();
        const old = { status, checkedAt: Date.now() - 20 * MINUTE };
        t.source.read.mockReturnValue({ ...old, status: 'available' });
        t.source.whenFresh.mockResolvedValue(old);
        expect(await t.pre('Write', write('a.ts', 600))).toEqual({});
        expect(t.request).not.toHaveBeenCalled();
      },
    );

    it('does not wait for a snapshot of 14 minutes', async () => {
      const t = setup();
      t.source.read.mockReturnValue({
        status: 'available',
        checkedAt: Date.now() - 14 * MINUTE,
      });
      await t.pre('Write', write('a.ts', 600));
      expect(t.source.whenFresh).not.toHaveBeenCalled();
    });

    it('uses the small edit, then the repair window, then refuses', async () => {
      const t = setup();
      expect(await t.run('Write', write('a.ts', 20))).toEqual({});
      expect(await t.run('Write', write('a.ts', 20))).toEqual({});
      expect(denyReason(await t.run('Write', write('a.ts', 1)))).toBe(
        refusalText('calls', 1),
      );
      expect(denyReason(await t.run('Write', write('b.ts', 1)))).toBe(
        refusalText('second-file', 1),
      );

      t.service.noteLaneEnded(laneEnded());
      expect(await t.run('Write', write('a.ts', 100))).toEqual({});
      expect(denyReason(await t.run('Write', write('b.ts', 60)))).toBe(
        refusalText('repair-used', 60),
      );
    });

    it('gives the budget once to parallel calls', async () => {
      const t = setup();
      const outputs = await Promise.all(
        ['a.ts', 'b.ts', 'c.ts'].map((name) => t.pre('Write', write(name, 30))),
      );
      expect(outputs.filter(isDenied)).toHaveLength(2);
    });
  });

  describe('counted tools', () => {
    const requested = (t: ReturnType<typeof setup>) =>
      t.request.mock.calls.map(([, , edit]) => edit);

    it.each([
      ['Edit', { old_string: 'a\nb\nc', new_string: 'a' }, 3],
      ['Edit', { old_string: 'a', new_string: 'a\nb\n' }, 2],
      [
        'MultiEdit',
        {
          edits: [
            { old_string: 'a\nb', new_string: 'a' },
            { old_string: 'a', new_string: 'a\nb\nc' },
          ],
        },
        5,
      ],
      ['Write', { content: 'a\nb' }, 2],
    ])('counts the lines of %s %j', async (name, input, lines) => {
      const t = setup();
      await t.pre(name, { file_path: file('a.ts'), ...input });
      expect(requested(t)).toEqual([{ files: [file('a.ts')], lines }]);
    });

    it('counts NotebookEdit and resolves its path from the hook folder', async () => {
      const t = setup();
      await t.pre(
        'NotebookEdit',
        { notebook_path: 'n.ipynb', new_source: 'a\nb' },
        { cwd: path.join(repo, 'src') },
      );
      expect(requested(t)).toEqual([{ files: [file('n.ipynb')], lines: 2 }]);
    });

    it('counts ptah_json_validate as one line, from the session root', async () => {
      const t = setup();
      await t.pre(
        'mcp__ptah__ptah_json_validate',
        { file: ' src/a.json ' },
        { cwd: outside },
      );
      expect(requested(t)).toEqual([{ files: [file('a.json')], lines: 1 }]);
    });

    it('counts the source file of a shell copy, or 20 lines when it is missing', async () => {
      const t = setup();
      await fs.writeFile(path.join(outside, 'new.ts'), text(33));
      await t.pre('Bash', bash(`cp ${outside}/new.ts src/a.ts`));
      await t.pre('Bash', bash(`cp ${outside}/missing.ts src/a.ts`));
      expect(requested(t)).toEqual([
        { files: [file('a.ts')], lines: 33 },
        { files: [file('a.ts')], lines: 20 },
      ]);
    });

    it('resolves shell targets from the hook folder', async () => {
      const t = setup();
      await t.pre('Bash', bash('touch a.ts'), { cwd: path.join(repo, 'src') });
      expect(requested(t)).toEqual([{ files: [file('a.ts')], lines: 1 }]);
    });

    it('reads a PowerShell command with the PowerShell rules', async () => {
      const t = setup();
      // The backtick continues the line only in PowerShell.
      const command = 'Set-Content `\n  -Path src/a.ts -Value x';
      await t.pre('PowerShell', bash(command));
      expect(requested(t)).toHaveLength(1);
      expect(requested(t)[0].files).toEqual([file('a.ts')]);
    });

    it('counts only the targets of a command that are not exempt', async () => {
      const t = setup();
      await t.pre('Bash', bash('touch src/a.ts .ptah/tmp/x /dev/null'));
      expect(requested(t)).toEqual([{ files: [file('a.ts')], lines: 1 }]);
    });

    it.each([
      ['Write', { file_path: `/${'a/../'.repeat(52_428)}b`, content: 'a' }],
      ['Bash', bash(`python3 -c "open('${'a/../'.repeat(52_428)}b', 'w')"`)],
    ])('allows a %s path of 262,142 characters at once', async (name, input) => {
      const t = setup();
      await t.run('Write', write('a.ts', 1));
      expect(isDenied(await t.pre('Write', write('b.ts', 600)))).toBe(true);
      t.request.mockClear();

      const start = Date.now();
      expect(await t.run(name, input, { id: 'long' })).toEqual({});
      // Square time needs about 4 s for each resolve.
      expect(Date.now() - start).toBeLessThan(1000);
      expect(t.request).not.toHaveBeenCalled();
      expect(t.apply).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ type: 'edit-done', toolUseId: 'long' }),
      );
    });

    it('still counts a path at the length limit', async () => {
      const t = setup();
      const target = `${'./'.repeat(2_044)}src/a.ts`;
      expect(target).toHaveLength(4_096);
      await t.pre('Write', { file_path: target, content: 'a' });
      await t.pre('Write', { file_path: `./${target}`, content: 'a' });
      expect(requested(t)).toEqual([{ files: [file('a.ts')], lines: 1 }]);
    });

    it.each([
      ['Edit', {}],
      ['Write', null],
      ['Bash', { command: 5 }],
    ])('allows a malformed %s call', async (name, input) => {
      const t = setup();
      expect(await t.pre(name, input)).toEqual({});
      expect(t.logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('edit results', () => {
    it('sends edit-done for a write in OPEN, with the time', async () => {
      const t = setup();
      await t.pre('ptah_agent_spawn', {});
      t.service.noteSpawnFailure(TAB, 'at-limit');
      jest.spyOn(Date, 'now').mockReturnValue(5_000);
      await t.run('Write', write('a.ts', 600), { id: 'w1' });
      expect(t.apply).toHaveBeenCalledWith(
        { tabId: TAB, sessionId: SESSION },
        { type: 'edit-done', toolUseId: 'w1', at: 5_000 },
      );
    });

    it('sends no edit-done for .ptah, outside files, reads or refused writes', async () => {
      const t = setup();
      await t.pre('ptah_agent_spawn', {});
      t.service.noteSpawnFailure(TAB, 'at-limit');
      for (const target of [
        path.join(repo, '.ptah/specs/T/plan.md'),
        path.join(repo, '.ptah/settings.json'),
        path.join(outside, 'a.txt'),
      ]) {
        await t.run('Write', { file_path: target, content: 'a' });
      }
      await t.run('Read', { file_path: file('a.ts') });
      expect(t.events()).toEqual([]);
    });

    it('settles a counted write below .ptah', async () => {
      const t = setup();
      const input = {
        file_path: path.join(repo, '.ptah/settings.json'),
        content: text(30),
      };
      await t.run('Write', input);
      await t.stop();
      expect(isDenied(await t.pre('Write', input))).toBe(true);
    });

    it('sends edit-done in a repository that is itself below a .ptah folder', async () => {
      const nested = path.join(outside, '.ptah', 'worktrees', 'w');
      await fs.mkdir(path.join(nested, '.git'), { recursive: true });
      const t = setup({ root: nested });
      await t.pre('ptah_agent_spawn', {});
      t.service.noteSpawnFailure(TAB, 'at-limit');
      const input = { file_path: path.join(nested, 'a.ts'), content: 'a' };
      await t.run('Write', input);
      expect(t.events()).toEqual(['edit-done']);
    });

    it('keeps the decision from before a command that changed the folder', async () => {
      const t = setup();
      const input = bash('cd src && touch ../.ptah/tmp/x');
      await t.pre('Bash', input, { id: 'c' });
      await t.post('Bash', input, { id: 'c', cwd: path.join(repo, 'src') });
      expect(t.events()).toEqual([]);
    });

    it('decides after the call when the gate started during it', async () => {
      const t = setup();
      t.setting.active = false;
      await t.pre('Write', write('a.ts', 1), { id: 'w' });
      t.setting.active = true;
      await t.post('Write', write('a.ts', 1), { id: 'w' });
      expect(t.events()).toEqual(['edit-done']);
    });

    it('releases the budget of a failed edit and of a failed shell write', async () => {
      const t = setup();
      for (const [name, input] of [
        ['Write', write('a.ts', 40)],
        ['Bash', bash(`cat > src/a.ts <<'E'\n${text(40)}E`)],
      ] as const) {
        expect(await t.pre(name, input, { id: name })).toEqual({});
        await t.fail(name, input, { id: name });
      }
      expect(t.events()).toEqual(['edit-failed', 'edit-failed']);
      expect(await t.pre('Write', write('b.ts', 40))).toEqual({});
    });

    it('releases an edit without a result at the main-thread Stop only', async () => {
      const t = setup();
      await t.pre('Write', write('a.ts', 40));
      await t.stop({ agentId: 'sub' });
      expect(isDenied(await t.pre('Write', write('b.ts', 1)))).toBe(true);
      await t.stop();
      expect(await t.pre('Write', write('b.ts', 1))).toEqual({});
    });
  });

  describe('commits', () => {
    const useSmallEdit = async (t: ReturnType<typeof setup>) => {
      await t.run('Write', write('a.ts', 40));
      expect(isDenied(await t.pre('Write', write('a.ts', 1)))).toBe(true);
      t.apply.mockClear();
    };

    it('resets the small edit after a foreground commit, without a window', async () => {
      const t = setup();
      await useSmallEdit(t);
      await t.run('Bash', bash('git commit -m x'));
      expect(t.events()).toEqual(['commit-ok']);
      expect(await t.run('Write', write('b.ts', 40))).toEqual({});
      expect(isDenied(await t.pre('Write', write('c.ts', 40)))).toBe(true);
    });

    it.each([
      [
        'in the background',
        bash('git commit -m x', { run_in_background: true }),
      ],
      ['behind a pipe', bash('git commit -m x | tail -1')],
    ])('does not accept a commit %s', async (_name, input) => {
      const t = setup();
      await t.run('Bash', input);
      expect(t.events()).toEqual([]);
    });

    it.each(['git commit -m x', 'git commit -m x | tail -1'])(
      'opens one window after the failure of "%s"',
      async (command) => {
        const t = setup();
        await useSmallEdit(t);
        await t.fail('Bash', bash(command));
        await t.fail('Bash', bash(command));
        expect(await t.run('Write', write('b.ts', 120))).toEqual({});
        expect(isDenied(await t.pre('Write', write('b.ts', 60)))).toBe(true);
      },
    );

    it('ignores an interrupted commit', async () => {
      const t = setup();
      await t.fail('Bash', bash('git commit -m x'), { interrupt: true });
      expect(t.events()).toEqual([]);
    });

    it('applies both rules to a command that writes and commits', async () => {
      const t = setup();
      const input = bash('touch src/a.ts && git commit -am x');
      await t.run('Bash', input);
      expect(t.events()).toEqual(['edit-done', 'commit-ok']);
      t.apply.mockClear();
      await t.fail('Bash', input);
      expect(t.events()).toEqual(['edit-failed', 'commit-failed']);
    });
  });

  describe('conflict files', () => {
    const startConflict = async (t: ReturnType<typeof setup>) => {
      await fs.writeFile(file('a.ts'), CONFLICT);
      expect(await t.run('Write', write('a.ts', 600))).toEqual({});
      await fs.writeFile(file('a.ts'), text(600));
      expect(await t.run('Write', write('a.ts', 600))).toEqual({});
      expect(t.request).not.toHaveBeenCalled();
      expect(t.events()).toEqual(['edit-done', 'edit-done']);
    };

    it.each([
      'git commit --no-edit',
      'git rebase --continue',
      'git merge --abort',
    ])('keeps a file exempt until "%s"', async (command) => {
      const t = setup();
      await startConflict(t);
      await t.run('Bash', bash(command));
      expect(isDenied(await t.pre('Write', write('a.ts', 600)))).toBe(true);
    });

    it('keeps a file exempt after a failed or background --continue', async () => {
      const t = setup();
      await startConflict(t);
      await t.fail('Bash', bash('git rebase --continue'));
      await t.run(
        'Bash',
        bash('git rebase --continue', { run_in_background: true }),
      );
      expect(await t.pre('Write', write('a.ts', 600))).toEqual({});
    });
  });

  it('never counts the calls of a subagent', async () => {
    const t = setup();
    const o = { agentId: 'sub' };
    expect(await t.run('Write', write('a.ts', 600), o)).toEqual({});
    await t.run('Bash', bash('git commit -m x'), o);
    await t.fail('Bash', bash('git commit -m x'), o);
    await t.fail('Write', write('a.ts', 600), o);
    await t.stop(o);
    expect(t.source.read).not.toHaveBeenCalled();
    expect(t.events()).toEqual([]);
  });

  it.each(['available', 'none'] as const)(
    'allows a large write when the gate turns off during a refresh returning %s',
    async (status) => {
      const t = setup();
      t.source.read.mockReturnValue({ status: 'available', checkedAt: null });
      t.source.whenFresh.mockImplementation(async () => {
        t.setting.active = false;
        return { status, checkedAt: Date.now() };
      });

      expect(await t.pre('Write', write('a.ts', 600))).toEqual({});
      expect(t.source.whenFresh).toHaveBeenCalledTimes(1);
      expect(t.request).not.toHaveBeenCalled();
      expect(t.service.takeNotice({ tabId: TAB })).toBe(true);
    },
  );

  it('ignores spawn failures from a subagent sharing the session', async () => {
    const t = setup();
    await t.pre('mcp__ptah__ptah_agent_spawn', {}, { agentId: 'sub' });
    t.service.noteSpawnFailure(TAB, 'at-limit');

    expect(t.service.openReason({ tabId: TAB })).toBeNull();
    expect(t.logger.debug).toHaveBeenCalled();
  });

  it.each(['post', 'fail', 'stop'] as const)(
    'forgets the pending main-thread spawn after %s',
    async (end) => {
      const t = setup();
      const spawn = 'mcp__ptah__ptah_agent_spawn';
      const call = { id: 'spawn' };
      await t.pre(spawn, {}, call);
      if (end === 'stop') await t.stop();
      else await t[end](spawn, {}, call);
      t.service.noteSpawnFailure(TAB, 'at-limit');

      expect(t.service.openReason({ tabId: TAB })).toBeNull();
    },
  );

  it('opens the gate for a failure while a main-thread spawn is pending', async () => {
    const t = setup();
    await t.pre('ptah_agent_spawn', {}, { id: 'pending' });
    await t.post('ptah_agent_spawn', {}, { id: 'different' });
    t.service.noteSpawnFailure(TAB, 'at-limit');

    expect(t.service.openReason({ tabId: TAB })).toEqual({
      kind: 'spawn-failed',
      cause: 'at-limit',
    });
  });

  it('allows the next large write after a lane started and then failed', async () => {
    const t = setup();
    expect(isDenied(await t.pre('Write', write('a.ts', 300)))).toBe(true);
    await t.run('mcp__ptah__ptah_agent_spawn', { task: 'x' });
    await t.stop();
    t.service.noteLaneEnded(laneEnded({ verdict: 'failed', toolCalls: 0 }));
    expect(await t.pre('Write', write('a.ts', 300))).toEqual(
      noticeOf({ kind: 'lane-no-result' }),
    );
  });

  it('allows the call and logs only the error name after an exception', async () => {
    const t = setup();
    const secret = new TypeError(`failed for ${file('a.ts')}`);
    t.request.mockImplementation(() => {
      throw secret;
    });
    t.apply.mockImplementation(() => {
      throw secret;
    });
    expect(await t.pre('Write', write('a.ts', 1), { id: 'w' })).toEqual({});
    expect(await t.post('Write', write('a.ts', 1), { id: 'w' })).toEqual({});
    expect(await t.fail('Write', write('a.ts', 1))).toEqual({});
    expect(await t.stop()).toEqual({});
    expect(t.logger.warn).toHaveBeenCalledTimes(4);
    for (const [, meta] of t.logger.warn.mock.calls) {
      expect(meta).toEqual({ error: 'TypeError' });
    }
    expect(JSON.stringify(t.logger.warn.mock.calls)).not.toContain(repo);
  });

  it('keeps a session id from ref and fills a missing one', async () => {
    const own = setup({ ref: () => ({ tabId: TAB, sessionId: 'own' }) });
    await own.stop();
    expect(own.apply.mock.calls[0][0]).toEqual({
      tabId: TAB,
      sessionId: 'own',
    });
    const filled = setup();
    await filled.stop();
    expect(filled.apply.mock.calls[0][0].sessionId).toBe(SESSION);
  });

  describe('watchPermission', () => {
    const DENY: PermissionResult = { behavior: 'deny', message: 'no' };
    const SPAWN = 'mcp__ptah__ptah_agent_spawn';

    const ask = (
      t: ReturnType<typeof setup>,
      callback: CanUseTool,
      name = SPAWN,
      agentID?: string,
    ) =>
      t.hooks.watchPermission(callback)(
        name,
        {},
        {
          signal: new AbortController().signal,
          toolUseID: 'p1',
          requestId: 'r1',
          ...(agentID ? { agentID } : {}),
        },
      );

    it('opens the gate after a denied spawn and returns the same object', async () => {
      const t = setup();
      expect(await ask(t, async () => DENY)).toBe(DENY);
      expect(t.service.openReason({ tabId: TAB })).toEqual({
        kind: 'spawn-failed',
        cause: 'permission-denied',
      });
    });

    it.each<[string, PermissionResult, string, string | undefined]>([
      ['an interrupted spawn', { ...DENY, interrupt: true }, SPAWN, undefined],
      ['an allowed spawn', { behavior: 'allow' }, SPAWN, undefined],
      ['another tool', DENY, 'Bash', undefined],
      ['a subagent', DENY, SPAWN, 'sub'],
    ])('does not open the gate for %s', async (_name, result, tool, agent) => {
      const t = setup();
      expect(await ask(t, async () => result, tool, agent)).toBe(result);
      expect(t.service.openReason({ tabId: TAB })).toBeNull();
    });

    it('rethrows an exception of the callback', async () => {
      const t = setup();
      const error = new Error('closed');
      await expect(
        ask(t, async () => {
          throw error;
        }),
      ).rejects.toBe(error);
      expect(t.service.openReason({ tabId: TAB })).toBeNull();
    });

    it('returns the result when the report throws', async () => {
      const t = setup();
      t.apply.mockImplementation(() => {
        throw new RangeError('x');
      });
      expect(await ask(t, async () => DENY)).toBe(DENY);
      expect(t.logger.warn).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ['ptah_agent_spawn', true],
    ['mcp__ptah__ptah_agent_spawn', true],
    ['mcp__other__ptah_agent_spawn', false],
    ['ptah_agent_status', false],
  ])('isSpawnTool(%s) is %s', (name, expected) => {
    expect(isSpawnTool(name)).toBe(expected);
  });
});
