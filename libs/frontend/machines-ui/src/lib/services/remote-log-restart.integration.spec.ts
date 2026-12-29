/**
 * @jest-environment node
 */
import 'reflect-metadata';
jest.mock('@ptah-extension/rpc-handlers', () => ({
  capabilities: (value: unknown) => value,
  RPC_CAPABILITIES: [],
}));
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
// This test joins the real worker log and the main-process connection to the
// renderer reducer, so it reaches across the scope tags on purpose. Nx must not
// see these imports as dependencies: the renderer build would then build the
// backend libs too. The `test` inputs in project.json name these libs instead.
/* eslint-disable @nx/enforce-module-boundaries */
// nx-ignore-next-line
import { NullSessionDriverLock } from '@ptah-extension/platform-core';
import type { EventFrame, WorkerClient } from '@ptah-extension/worker-protocol';
// nx-ignore-next-line
import {
  SessionEventLog,
  SessionFanOut,
  SessionLogWriter,
  Transcript,
  workerPaths,
} from '@ptah-extension/worker-runtime';
// nx-ignore-next-line
import { MachineConnection } from '../../../../../backend/remote-machines/src/lib/machine-connection';
/* eslint-enable @nx/enforce-module-boundaries */
import { parseMachinesEvent } from './machines-feed';
import {
  initialSessionEventState,
  reduceSessionEvent,
  type SessionEventState,
} from './session-event-reducer';

let directory: string | undefined;
let connection: MachineConnection | undefined;
afterEach(async () => {
  connection?.dispose();
  connection = undefined;
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

// A socket read can hold the answer and the replay frames after it: ws emits
// them in one loop, before the awaiting caller of the answer continues.
// A row can also reach the first subscription between the two answers: the
// worker unsubscribes it only when it handles the restart attach, and the
// replay of that attach sends the same row again.
it.each([
  ['after the answer', false, 'none'],
  ['in the same read as the answer', true, 'none'],
  ['after a live row between the two answers', false, 'row'],
  ['after a new baseline between the two answers', false, 'baseline'],
] as const)(
  'shows new output in the renderer reducer after the worker lost its log tail and kept its epoch (replay %s)',
  async (_label, sameRead, liveBetween) => {
    directory = await mkdtemp(join(tmpdir(), 'ptah-machine-reducer-'));
    const paths = workerPaths(directory);
    const owner = {
      kind: 'worker' as const,
      hostname: 'host',
      pid: 1,
      label: 'worker',
      acquiredAt: '',
      responding: true,
    };
    const delta = (n: number) => ({
      tabId: 't',
      sessionId: 's',
      event: {
        id: `d${n}`,
        eventType: 'text_delta',
        timestamp: n,
        messageId: `m${n}`,
        delta: `t${n}`,
        blockIndex: 0,
        source: 'stream',
      },
    });
    const openWorker = async () => {
      const log = await SessionEventLog.open(paths, 's');
      const writer = new SessionLogWriter(log, new SessionFanOut(), {
        onAppendFailed: jest.fn(),
      });
      const transcript = new Transcript(
        { readForResume: async () => ({ events: [] }) },
        new NullSessionDriverLock(),
        owner,
      );
      return { log, writer, transcript };
    };
    let worker = await openWorker();
    await worker.transcript.baseline('s', worker.writer);
    for (let n = 2; n <= 6; n += 1)
      await worker.writer.enqueue('chat:chunk', delta(n));
    const epoch = worker.log.epoch;

    const wires: Array<{
      onEvent(frame: EventFrame): void;
      onClose(code: number): void;
    }> = [];
    let state: SessionEventState = initialSessionEventState('s');
    let restarting = false;
    const replays: unknown[] = [];
    const flush = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    };
    connection = new MachineConnection({
      machineId: 'local',
      alias: 'host',
      token: 'secret',
      workerMachineId: 'worker',
      ptahVersion: '1',
      random: () => 0.5,
      setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>,
      clearTimer: () => undefined,
      onEvent: (forwarded) => {
        // The push crosses IPC and `MachinesFeed` before the store sees it.
        const event = parseMachinesEvent(JSON.parse(JSON.stringify(forwarded)));
        if (event === null) throw new Error('machines:event was rejected');
        const step = reduceSessionEvent(state, { kind: 'event', event });
        state = step.state;
        if (step.replay) replays.push(step.replay);
      },
      createClient: (callbacks) => {
        wires.push(callbacks);
        return {
          connect: async () => undefined,
          close: () => callbacks.onClose(1000),
          call: async (method: string, params: unknown) => {
            if (method === 'hello')
              return {
                protocol: 1,
                worker: {
                  machineId: 'worker',
                  displayName: 'host',
                  ptahVersion: '1',
                },
              };
            if (method === 'auth')
              return {
                role: 'client',
                tokenId: 't',
                grant: { machineId: 'worker', workspaceIds: [] },
              };
            const { afterSeq } = params as { afterSeq: number };
            if (restarting && liveBetween !== 'none' && afterSeq === 0) {
              // A live row of the first subscription, before the answer. The
              // baseline is the refresh that another client caused.
              if (liveBetween === 'row')
                await worker.writer.enqueue('chat:chunk', delta(30));
              else await worker.transcript.baseline('s', worker.writer);
              for (const frame of worker.log.replay(worker.log.head - 1))
                callbacks.onEvent(frame);
            }
            const result = await worker.transcript.attach(
              's',
              worker.log,
              worker.writer,
              afterSeq,
              true,
            );
            // The worker pushes the replay frames after it answers.
            const push = () => {
              if (result.mode === 'log')
                for (const frame of worker.log.replay(result.fromSeq))
                  callbacks.onEvent(frame);
            };
            if (restarting && sameRead) push();
            else setImmediate(push);
            return result;
          },
        } as unknown as WorkerClient;
      },
    });
    await connection.connect();
    const first = await connection.attach('s');
    state = reduceSessionEvent(state, { kind: 'attach-started' }).state;
    state = reduceSessionEvent(state, {
      kind: 'attach-succeeded',
      result: first as never,
    }).state;
    await flush();
    expect(state.last).toBe(6);

    // The worker loses the tail of its log (rows 4 to 6) and keeps its epoch.
    await worker.log.close();
    for (const file of [
      join(paths.events, 's.jsonl'),
      join(dirname(paths.events), 'events-v2', 's.jsonl'),
    ]) {
      const rows = (await readFile(file, 'utf8')).split('\n');
      await writeFile(file, rows.slice(0, 1 + 3).join('\n') + '\n');
    }
    worker = await openWorker();
    expect(worker.log.head).toBe(3);
    expect(worker.log.epoch).toBe(epoch);

    // Main re-attaches on its own, with the cursor 6 past the head 3.
    restarting = true;
    wires[0].onClose(1006);
    await connection.retry();
    await flush();
    // New output after the restart: sequence numbers 4 and 5 of the same epoch.
    for (const n of [40, 50]) {
      await worker.writer.enqueue('chat:chunk', delta(n));
      for (const frame of worker.log.replay(worker.log.head - 1))
        wires[wires.length - 1].onEvent(frame);
    }
    await flush();
    expect(state.epoch).toBe(epoch);
    expect(state.last).toBe(liveBetween === 'none' ? 5 : 6);
    // The replayed rows 2 and 3 and the new rows, with no gap. A new baseline
    // replaces the older rows.
    expect(state.events.map((event) => event.id)).toEqual([
      ...(liveBetween === 'baseline' ? [] : ['d2', 'd3']),
      ...(liveBetween === 'row' ? ['d30'] : []),
      'd40',
      'd50',
    ]);
    // The view needs no replay request of its own.
    expect(replays).toEqual([]);
    await worker.log.close();
  },
  15000,
);
