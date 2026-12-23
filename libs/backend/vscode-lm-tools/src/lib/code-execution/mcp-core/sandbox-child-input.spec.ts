/**
 * Input limit of the execution process (child side). The limit counts UTF-8
 * bytes of a line without its line break, also for the last part of a line.
 * The test uses a small limit. A line within the limit reaches the start
 * handler (the process then answers, because it runs here without the
 * permission flags); a longer line ends the process by a kill signal.
 */
import { spawn } from 'node:child_process';

import {
  buildSandboxMainSource,
  WORKER_PRELUDE_SOURCE,
  SANDBOX_WORKER_SOURCE,
} from './sandbox-child-source';

const LIMIT = 2000;

/** A start frame (without line break) whose size is exactly `bytes`. */
function frameOfBytes(bytes: number, filler: string): string {
  const head = '{"src":"';
  const tail = '","shape":"{}","timeoutMs":1000}';
  const fixed = Buffer.byteLength('X\t' + head + tail, 'utf8');
  const room = bytes - fixed;
  const unit = Buffer.byteLength(filler, 'utf8');
  if (room % unit !== 0) throw new Error('size does not fit the filler');
  return 'X\t' + head + filler.repeat(room / unit) + tail;
}

interface Outcome {
  answered: boolean;
  signal: string | null;
}

function runChild(chunks: string[]): Promise<Outcome> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['-e', buildSandboxMainSource(LIMIT)],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')));
    child.on('close', (_code, signal) =>
      resolve({ answered: out.startsWith('D\t'), signal }),
    );
    void (async () => {
      for (const chunk of chunks) {
        child.stdin.write(chunk);
        await new Promise((r) => setTimeout(r, 80));
      }
    })();
  });
}

describe('execution process input limit', () => {
  it('accepts a line of exactly the limit', async () => {
    const frame = frameOfBytes(LIMIT, 'a');
    expect(await runChild([frame + '\n'])).toMatchObject({ answered: true });
  }, 20000);

  it('ends the process for a line one byte over the limit', async () => {
    const frame = frameOfBytes(LIMIT + 1, 'a');
    expect(await runChild([frame + '\n'])).toEqual({
      answered: false,
      signal: 'SIGKILL',
    });
  }, 20000);

  it('counts bytes, not characters, of a multi-byte line', async () => {
    // 2-byte characters: fewer characters than the limit, more bytes.
    const frame = frameOfBytes(LIMIT + 2, 'é');
    expect(frame.length).toBeLessThan(LIMIT);
    expect(await runChild([frame + '\n'])).toEqual({
      answered: false,
      signal: 'SIGKILL',
    });
  }, 20000);

  it('counts the last part of a line that arrives in two chunks', async () => {
    const frame = frameOfBytes(LIMIT + 1, 'a');
    const cut = Math.floor(LIMIT / 2);
    expect(
      await runChild([frame.slice(0, cut), frame.slice(cut) + '\n']),
    ).toEqual({ answered: false, signal: 'SIGKILL' });
  }, 20000);

  it('ends the process for a part of a line that is over the limit without a line break', async () => {
    const part = 'a'.repeat(LIMIT + 1);
    expect(await runChild([part])).toEqual({
      answered: false,
      signal: 'SIGKILL',
    });
  }, 20000);

  it('accepts a line of exactly the limit that arrives in two chunks', async () => {
    const frame = frameOfBytes(LIMIT, 'a');
    const cut = Math.floor(LIMIT / 2);
    expect(
      await runChild([frame.slice(0, cut), frame.slice(cut) + '\n']),
    ).toMatchObject({ answered: true });
  }, 20000);
});

describe('worker that finds a limit not set', () => {
  /** Run the worker source with a prefix, collect its messages. */
  function runWorker(prefix: string): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const script = `var wt = require('node:worker_threads');
var out = [];
var w = new wt.Worker(${JSON.stringify(prefix + SANDBOX_WORKER_SOURCE)}, {
  eval: true, env: {}, workerData: { src: 'return "ran"', shape: '{}' } });
w.on('message', function (m) { out.push(m); });
w.on('exit', function () { console.log(JSON.stringify(out)); process.exit(0); });
setTimeout(function () { console.log(JSON.stringify(out)); process.exit(0); }, 8000);`;
      const child = spawn(process.execPath, ['-e', script]);
      let text = '';
      child.stdout.on('data', (c: Buffer) => (text += c.toString('utf8')));
      child.on('close', () => {
        try {
          resolve(JSON.parse(text) as string[]);
        } catch (error) {
          reject(error);
        }
      });
    });
  }

  it('sends an error frame and does not run the code', async () => {
    const messages = await runWorker(
      `Object.defineProperty(require('node:os'), 'homedir', { value: function () {}, writable: false, configurable: false });`,
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(
      'a limit of the execution process could not be set',
    );
    expect(messages.join('')).not.toContain('ran');
  }, 20000);

  it('does not refuse when every limit is set', async () => {
    const messages = await runWorker('');
    expect(messages.join('')).not.toContain('could not be set');
  }, 20000);

  it('refuses when a built-in object cannot be frozen', async () => {
    const messages = await runWorker(
      `var original = Object.freeze; Object.freeze = function (o) { return o === Map ? o : original(o); };`,
    );
    expect(messages[0]).toContain('could not be set');
  }, 20000);

  it('starts with the collect, lock and freeze text', () => {
    expect(SANDBOX_WORKER_SOURCE).toContain(
      WORKER_PRELUDE_SOURCE.trim().slice(0, 40),
    );
  });
});
