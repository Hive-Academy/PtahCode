import 'reflect-metadata';
import { signalPid } from '../safe-pid';
import { waitForPidFile } from './pi-test-pids';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, completion } from './pi-worker.test-support';

// A busy CI runner starts the worker slowly.
jest.setTimeout(120000);

/** A zombie cannot write any more, so it counts as gone. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return (
      process.platform !== 'linux' ||
      !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))
    );
  } catch {
    return false;
  }
}

/**
 * A command that records the pid of the process that would write late.txt in
 * writer.pid, then creates up.txt.
 */
function delayedShellWrite(crash: boolean) {
  if (process.platform !== 'linux') {
    // Git Bash has its own pids; winpid is the one that Node can see. When it
    // cannot be read, writer.pid has no pid and the test fails.
    const pid =
      process.platform === 'win32' ? 'cat /proc/$p/winpid' : 'echo $p';
    return `(sleep 4; echo late > late.txt) & p=$!; ${pid} > writer.pid; echo up > up.txt; wait`;
  }
  if (!crash)
    return "timeout 10 sh -c 'echo $$ > writer.pid; echo up > up.txt; sleep 4; echo late > late.txt'; :";
  // Report readiness only after Bash exits. The orphaned group keeps the
  // SDK call active by continuing to write to the inherited output pipe.
  return `timeout 10 sh -c '
    while kill -0 "$1" 2>/dev/null; do echo waiting; sleep .02; done
    echo $$ > writer.pid
    echo up > up.txt
    i=0
    while [ $i -lt 100 ]; do echo tick; sleep .04; i=$((i+1)); done
    echo late > late.txt
  ' sh "$$" &`;
}
describe('pinned Pi worker', () => {
  it.each(['close', 'fault'] as const)(
    'allows Windows taskkill to finish on %s',
    async (action) => {
      const h = harness();
      try {
        await h.ready();
        h.simulateWindowsExit();
        const start = performance.now();
        if (action === 'close') h.send({ type: 'close' });
        else h.send({ type: 'cancel', turnId: 'unknown' });
        expect(await h.exited).toBe(action === 'close' ? 0 : 1);
        expect(performance.now() - start).toBeGreaterThanOrEqual(950);
      } finally {
        await h.dispose();
      }
    },
  );
  it("runs Pi's own tools after approval and uses only the cleaned output", async () => {
    const h = harness();
    try {
      await h.ready();
      const turnId = await h.admit('prompt');
      const file = join(h.project, 'nested', 'file.txt');
      const bash = (command: string) => ({ command });
      const steps = [
        ['write', { path: 'x', content: 'one\n' }, { path: file }, 'Success'],
        [
          'edit',
          { path: 'x', edits: [{ oldText: 'one', newText: 'two' }] },
          { path: file },
          'Success',
        ],
        ['read', { path: 'x' }, { path: file }, 'two'],
        [
          'bash',
          bash(
            'cat nested/file.txt; echo "offline=$PI_OFFLINE key=${ANTHROPIC_API_KEY:-none} agent=${PI_CODING_AGENT_DIR:-none} sent=${PTAH_PI_SHELL_HOME:-none} owner=${OWNER-unset}"; echo mine > "$HOME/home.txt"; echo temp > "$TMPDIR/temp.txt"',
          ),
          { cwd: h.project, timeout: 60 },
          'two\noffline=1 key=none agent=none sent=none owner=unset',
        ],
        [
          'bash',
          bash('echo broken; exit 3'),
          { cwd: h.project, timeout: 60 },
          'broken',
        ],
        ['bash', bash('sleep 60'), { cwd: h.project, timeout: 1 }, 'timed out'],
      ] as const;
      let request = await h.next('inference');
      for (const [index, [name, args, approved, expected]] of steps.entries()) {
        await h.stream(
          request,
          completion('', [{ name, args }], ['call_step_' + index]),
        );
        const { requestId } = await h.next('invoke');
        const ids = { turnId, requestId };
        h.send({
          type: 'toolResult',
          ...ids,
          result: JSON.stringify(approved),
        });
        const done = await h.next('toolDone');
        expect(done).toMatchObject({ requestId, isError: index > 3 });
        expect(done.output).toContain(expected);
        h.send({ type: 'toolResult', ...ids, result: 'cleaned-' + index });
        request = await h.next('inference');
        expect(JSON.stringify(request.body)).toContain('cleaned-' + index);
      }
      expect(JSON.stringify(request.body)).not.toContain('offline=1');
      expect(readFileSync(file, 'utf8')).toBe('two\n');
      // The command used the user's home, but not for its temporary files.
      expect(readdirSync(h.userHome)).toEqual(['home.txt']);
      await h.stream(request, completion('Done.'));
      expect(await h.next('settled')).toMatchObject({ status: 'completed' });
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it.each([
    'cancel',
    'refused',
    'timeout',
    'transport failure',
    // The Windows job module is built for x64 only, so other Windows hosts skip
    // this case. On x64 it always runs and fails when the module is missing.
    ...(process.platform === 'win32' && process.arch !== 'x64'
      ? []
      : (['crash'] as const)),
  ] as const)(
    'stops a running command and its children after %s',
    async (type) => {
      const h = harness(undefined, undefined, {}, type === 'crash');
      try {
        await h.ready();
        const turnId = await h.admit('prompt');
        await h.stream(
          await h.next('inference'),
          completion('', [
            {
              name: 'bash',
              args: {
                command: delayedShellWrite(type === 'crash'),
              },
            },
          ]),
        );
        const { requestId } = await h.next('invoke');
        h.send({
          type: 'toolResult',
          turnId,
          requestId,
          result: JSON.stringify({
            cwd: h.project,
            timeout: type === 'timeout' ? 2 : 60,
          }),
        });
        const limit = Date.now() + 10_000;
        while (!existsSync(join(h.project, 'up.txt')) && Date.now() < limit)
          await new Promise((resolve) => setTimeout(resolve, 20));
        expect(existsSync(join(h.project, 'up.txt'))).toBe(true);
        const writer = await waitForPidFile(join(h.project, 'writer.pid'));
        // A timeout can already have stopped the writer here.
        if (type !== 'timeout') expect(isRunning(writer)).toBe(true);
        if (type === 'timeout') {
          expect((await h.next('toolDone')).output).toContain('timed out');
        } else if (type === 'crash') {
          await h.crash();
        } else if (type === 'transport failure') {
          writeFileSync(join(h.project, 'closed-port'), '');
          h.send({ type: 'ping', requestId: 'heartbeat' });
          expect(await h.exited).toBe(1);
        } else if (type === 'cancel') {
          h.send({ type, turnId });
          expect(await h.next('settled')).toMatchObject({
            status: 'interrupted',
          });
        } else {
          h.send({
            type: 'refused',
            turnId,
            requestId,
            reason: 'The tool timed out',
          });
          await h.next('inference');
        }
        // late.txt is final when its writer is gone. A writer that was not
        // stopped creates the file before it exits.
        const gone = Date.now() + 10_000;
        while (isRunning(writer) && Date.now() < gone)
          await new Promise((resolve) => setTimeout(resolve, 20));
        expect(isRunning(writer)).toBe(false);
        expect(existsSync(join(h.project, 'late.txt'))).toBe(false);
      } finally {
        await h.dispose();
      }
    },
    30_000,
  );
  it('admits matching steer and aborts pending stream and tool requests', async () => {
    const h = harness();
    try {
      await h.ready();
      const first = await h.admit('prompt');
      const initial = await h.next('inference');
      h.send({
        type: 'steer',
        turnId: first,
        requestId: 'steering',
        text: 'steer',
      });
      expect(await h.next('admitted')).toMatchObject({
        requestId: 'steering',
        turnId: first,
      });
      await h.stream(initial, completion('First answer.'));
      const steered = await h.next('inference');
      expect(JSON.stringify(steered.body)).toContain('steer');
      const partial =
        'data: ' +
        JSON.stringify({
          choices: [
            {
              index: 0,
              delta: { content: 'Partial response' },
              finish_reason: null,
            },
          ],
        }) +
        '\n\n';
      h.send({
        type: 'inferenceReply',
        turnId: first,
        requestId: steered.requestId,
        index: 0,
        status: 200,
        data: partial,
        end: false,
      });
      await h.next('replyCredit');
      expect(await h.next('event')).toMatchObject({ text: 'First answer.' });
      expect(await h.next('event')).toMatchObject({ text: 'Partial response' });
      h.send({ type: 'cancel', turnId: first });
      expect(await h.next('settled')).toMatchObject({
        turnId: first,
        status: 'interrupted',
      });
      const second = await h.admit('prompt');
      await h.stream(
        await h.next('inference'),
        completion('', [{ name: 'read', args: { path: 'somewhere' } }]),
      );
      await h.next('invoke');
      h.send({ type: 'cancel', turnId: second });
      expect(await h.next('settled')).toMatchObject({
        turnId: second,
        status: 'interrupted',
      });
      h.send({ type: 'ping', requestId: 'after' });
      await h.next('pong');
      expect(
        h.messages.filter((m) =>
          ['invoke', 'inference', 'settled'].includes(m.type),
        ),
      ).toEqual([]);
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  (process.platform === 'linux' ? it : it.skip).each([
    ['completed background job', 'close', true],
    ['completed background job', 'crash', true],
    ['setsid detached daemon with lost parent', 'close', false],
    ['setsid detached daemon with lost parent', 'crash', false],
  ] as const)(
    '%s after %s (expectKilled=%s)',
    async (kind, ending, expectKilled) => {
      const h = harness(undefined, undefined, {}, true);
      let jobPid: number | undefined;
      try {
        await h.ready();
        const turnId = await h.admit('prompt');
        const pidFile = join(h.project, 'job.pid');
        const sleepJs = join(h.project, 'sleep.js');
        const detachedJs = join(h.project, 'detached.js');
        writeFileSync(
          sleepJs,
          `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setTimeout(() => {}, 30000);
`,
        );
        writeFileSync(
          detachedJs,
          `require('node:child_process').spawn(process.execPath, [${JSON.stringify(sleepJs)}], {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
}).unref();
`,
        );
        const quote = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
        const node = quote(process.execPath);
        const command =
          kind === 'completed background job'
            ? `(${node} ${quote(sleepJs)} </dev/null >/dev/null 2>&1 &)`
            : `${node} ${quote(detachedJs)}`;
        await h.stream(
          await h.next('inference'),
          completion('', [{ name: 'bash', args: { command } }]),
        );
        const { requestId } = await h.next('invoke');
        h.send({
          type: 'toolResult',
          turnId,
          requestId,
          result: JSON.stringify({ cwd: h.project, timeout: 30 }),
        });
        const done = await h.next('toolDone');
        expect(done.isError).toBe(false);
        h.send({
          type: 'toolResult',
          turnId,
          requestId: done.requestId,
          result: done.output,
        });
        await h.stream(await h.next('inference'), completion('Started.'));
        expect(await h.next('settled')).toMatchObject({ status: 'completed' });

        jobPid = await waitForPidFile(pidFile, {
          attempts: 250,
          intervalMs: 20,
        });
        const spawnedPid = jobPid;
        expect(() => process.kill(spawnedPid, 0)).not.toThrow();

        if (ending === 'crash') await h.crash();
        else await h.close();

        if (expectKilled) {
          const reapDeadline = Date.now() + 2_000;
          let alive = true;
          while (Date.now() < reapDeadline) {
            try {
              process.kill(jobPid, 0);
              await new Promise((resolve) => setTimeout(resolve, 20));
            } catch {
              alive = false;
              break;
            }
          }
          expect(alive).toBe(false);
          jobPid = undefined;
        } else {
          expect(() => process.kill(spawnedPid, 0)).not.toThrow();
        }
      } finally {
        if (jobPid !== undefined) {
          try {
            signalPid(jobPid, 'SIGKILL');
          } catch {
            // degradation-audit: cleanup — test child already exited.
          }
        }
        await h.dispose();
      }
    },
  );
});
