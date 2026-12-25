/**
 * Real process start of the resolver helper, on each operating system of the
 * CI job that runs real-process specs. It uses the start options of the
 * product. The executable here is the Node executable of the test run.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import {
  buildResolverHelperSpawnOptions,
  RESOLVER_HELPER_SOURCE,
} from './host-resolver-process';

function nextMessage(child: ChildProcess): Promise<unknown> {
  return new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
    child.once('exit', (code) =>
      reject(new Error(`The helper ended first, code ${code}`)),
    );
  });
}

describe('resolver helper, real process', () => {
  let child: ChildProcess | undefined;

  afterEach(() => {
    child?.kill();
    child = undefined;
  });

  it('starts, resolves localhost, and ends on disconnect', async () => {
    const helper = spawn(
      process.execPath,
      ['--no-warnings', '-e', RESOLVER_HELPER_SOURCE],
      buildResolverHelperSpawnOptions(),
    );
    child = helper;
    const answer = nextMessage(helper);
    helper.send({ id: 1, host: 'localhost' });

    const message = (await answer) as { id: number; addresses: string[] };
    expect(message.id).toBe(1);
    expect(message.addresses).toEqual(
      expect.arrayContaining([expect.stringMatching(/^(127\.0\.0\.1|::1)$/)]),
    );

    const ended = new Promise((resolve) => helper.once('exit', resolve));
    helper.disconnect();
    await expect(ended).resolves.toBe(0);
  }, 30_000);
});
