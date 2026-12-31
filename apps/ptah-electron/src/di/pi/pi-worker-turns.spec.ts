import 'reflect-metadata';
import type { PiProviderSessionOpenRequest } from '@ptah-extension/provider-session-contracts';
import { piAgentTool } from './pi-subagent';
import { PiChatRuntime, type PiJournalPort } from './pi-runtime';
import { PiHistory } from './pi-history';
import { randomUUID } from 'node:crypto';
import { realpathSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preparePiRequest } from './pi-inference';
import { PI_INFERENCE_REQUEST_BYTES } from './pi-protocol';
import {
  launch,
  harness,
  completion,
  anthropicCall,
  lookupTool,
} from './pi-worker.test-support';

// One test flushes the journal 69 times. A full disk flush can be slow on the
// macOS runner in CI.
jest.setTimeout(120000);

describe('pinned Pi worker', () => {
  it('journals fresh, resumed and cancelled parallel turns with the same SDK leaf', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pi-join-')));
    const cwd = join(dir, 'project');
    mkdirSync(cwd);
    const history = new PiHistory(join(dir, 'history'), {
      workspaceId: () => 'ws',
      modelRevision: () => 'rev',
      redactText: (text) => text,
    });
    const journal: PiJournalPort = history;
    const request: PiProviderSessionOpenRequest = {
      consumer: 'chat',
      profile: 'pi',
      runId: 'test',
      model: 'fixture-model',
      source: {
        sourceId: 'unsloth-local',
        connectionId: 'saved',
        keyRevision: 1,
        consentRevision: 1,
      },
      policy: { permission: 'ask', cwd },
      toolProfile: 'coding',
      approvals: { request: jest.fn() },
    };
    const workers: ReturnType<typeof launch>[] = [];
    let failSpawn = true;
    const responses: string[] = [];
    let batch = false;
    let calls = 0;
    const bodies: string[] = [];
    const runtime = new PiChatRuntime({
      journal,
      generation: () => 1,
      selection: () => request,
      // The worker answers the cancel over IPC. Give a slow runner the time to
      // acknowledge it: this test proves that an acknowledged cancel leaves the
      // session reusable, so the stop deadline must not decide the outcome.
      cancelAckMs: 30_000,
      describe: async () => ({
        instructions: request.instructions ?? '',
        toolProfile: request.toolProfile,
        promptProfile: 'full',
        model: {
          api: 'openai-completions',
          id: request.model,
          contextWindow: 1_000_000,
          maxTokens: 512,
        },
        catalog: [piAgentTool],
      }),
      spawn: () => {
        if (failSpawn) throw Error('fork failed');
        const w = launch();
        workers.push(w);
        const { child } = w;
        return {
          pid: child.pid,
          exited: new Promise<void>((resolve) =>
            child.once('exit', () => resolve()),
          ),
          // Like the utility process channel: a frame for an ended worker is lost
          // and the runtime learns it from `exited`, not from a write error.
          post: (frame) => child.send(frame as object, () => undefined),
          kill: () => child.kill(),
          listen: (receive) => {
            const route = (frame: object) => {
              if ('bootstrap' in frame) w.mark();
              else if ('forbidden' in frame)
                w.forbidden.push(String(frame.forbidden));
              else receive(frame);
            };
            child.on('message', route);
            return () => child.off('message', route);
          },
        };
      },
      gate: async (op, name, input, agent) => {
        if (name === 'Agent' && agent) {
          const task = await agent.prepare(input, () =>
            op.signal.throwIfAborted(),
          );
          return {
            outcome: 'completed',
            output: await task.execute(
              () => op.signal.throwIfAborted(),
              op.signal,
            ),
          };
        }
        calls++;
        return new Promise((_resolve, reject) =>
          op.signal.addEventListener('abort', () => reject(Error()), {
            once: true,
          }),
        );
      },
      inference: async (_op, body, chunk) => {
        bodies.push(JSON.stringify(body));
        await chunk(
          responses.shift() ??
            (batch
              ? completion(
                  '',
                  Array.from({ length: 4 }, (_, i) => ({
                    name: 'read',
                    args: { path: 'file' + i },
                  })),
                  [undefined, undefined, 'x'.repeat(200), 'kept'],
                )
              : completion('Remember juniper.')),
        );
        return { input: 22, output: 3, cacheRead: 0, cacheWrite: 0 };
      },
    });
    try {
      await expect(runtime.open(request)).rejects.toThrow('fork failed');
      failSpawn = false;
      let session = await runtime.open(request);
      const nativeSessionId = session.nativeSessionId;
      const resume: PiProviderSessionOpenRequest = {
        ...request,
        attach: { method: 'resume', onFailure: 'error', nativeSessionId },
      };
      async function run(text: string, cancel = false) {
        const events = session.events(new AbortController().signal);
        batch = cancel;
        const { turnId } = await session.prompt({ text });
        for await (const event of events) {
          if (cancel && event.type === 'toolStarted' && calls === 4 && batch) {
            batch = false;
            expect(await session.interrupt(turnId)).toBe(true);
          }
          if (event.type === 'terminal') {
            expect(event).toMatchObject({
              status: cancel ? 'interrupted' : 'completed',
              disposition: 'reusable',
            });
            return;
          }
        }
        throw Error('No terminal');
      }
      await run('first');
      await session.close();
      session = await runtime.open(resume);
      await run('parallel', true);
      expect(calls).toBe(4);
      await run('next');
      await session.close();
      session = await runtime.open(resume);
      calls = 0;
      await run('repeated ids', true);
      await run('after restart');
      await session.close();
      expect(bodies[1]).toContain('juniper');
      expect(bodies[3]).toContain('next');
      const callsIn = (body: string) =>
        (
          JSON.parse(body).messages as { tool_calls?: { id: string }[] }[]
        ).flatMap((m) => m.tool_calls?.map((c) => c.id) ?? []);
      expect(callsIn(bodies[2])).toHaveLength(4);
      expect(callsIn(bodies[3])).toEqual(callsIn(bodies[2]));
      expect(callsIn(bodies[3])).toContain('kept');
      expect(new Set(callsIn(bodies[4])).size).toBe(8);
      const results = (
        JSON.parse(bodies[4]).messages as { tool_call_id?: string }[]
      ).flatMap((m) => (m.tool_call_id ? [m.tool_call_id] : []));
      expect(results.sort()).toEqual(callsIn(bodies[4]).sort());
      const snapshot = history.read(history.binding(request, nativeSessionId));
      expect(
        snapshot.receipts.map((r) => [r.purpose, r.counts?.input]),
      ).toEqual(Array(5).fill(['prompt', 22]));
      const [, ...rows] = history.restore(resume);
      expect(rows[0]['type']).toBe('model_change');
      expect(
        rows.filter((row) =>
          JSON.stringify(row).includes('"role":"toolResult"'),
        ),
      ).toHaveLength(8);
      rows.forEach((row, i) =>
        expect(row['parentId']).toBe(rows[i - 1]?.['id'] ?? null),
      );
      history.close(nativeSessionId);
      // Drive both real worker loops through the same host journal and resume.
      session = await runtime.open(resume);
      responses.push(
        completion(
          '',
          [
            {
              name: 'Agent',
              args: { description: 'fixture', prompt: 'isolated' },
            },
          ],
          ['agent_call'],
        ),
        completion('child answer'),
        completion('parent answer'),
      );
      await run('delegate');
      expect(bodies[6]).toContain('isolated');
      expect(bodies[6]).not.toContain('juniper');
      expect(bodies[6]).not.toContain('"name":"Agent"');
      expect(bodies[7]).toContain('child answer');
      await session.close();
      session = await runtime.open(resume);
      await run('resume');
      expect(bodies[8]).toContain('child answer');
      expect(bodies[8]).toContain('parent answer');
      await session.close();
    } finally {
      await runtime.dispose();
      rmSync(dir, { recursive: true, force: true });
      for (const w of workers) {
        rmSync(w.scratch, { recursive: true, force: true });
        w.check();
      }
    }
  });
  it.each([128_000, 200_000, 1_000_000])(
    'automatically compacts a %i window within the relay budget',
    async (loaded) => {
      const h = harness('openai-completions', loaded);
      const working = Math.min(loaded, 262144);
      try {
        await h.ready();
        await h.admit(
          'prompt',
          'earlier fact: juniper. ' + 'data '.repeat(30000),
        );
        await h.stream(await h.next('inference'), completion('first'));
        await h.next('settled');
        await h.admit('prompt', 'next ' + 'text '.repeat(30000));
        const request = await h.next('inference');
        expect(Buffer.byteLength(JSON.stringify(request.body))).toBeLessThan(
          PI_INFERENCE_REQUEST_BYTES,
        );
        await h.stream(
          request,
          completion('second').replace(
            'data: [DONE]',
            'data: ' +
              JSON.stringify({
                choices: [],
                usage: {
                  prompt_tokens: working - 2000,
                  completion_tokens: 1,
                  total_tokens: working - 1999,
                },
              }) +
              '\n\ndata: [DONE]',
          ),
        );
        const summary = await h.next('inference');
        expect(summary.compaction).toBe(true);
        expect(JSON.stringify(summary.body)).toContain('juniper');
        expect(Buffer.byteLength(JSON.stringify(summary.body))).toBeLessThan(
          PI_INFERENCE_REQUEST_BYTES,
        );
        await h.stream(summary, completion('summary juniper'));
        expect(await h.next('settled')).toMatchObject({ status: 'completed' });
        expect(
          h.messages.some(
            (m) => m.type === 'entry' && m.entry['type'] === 'compaction',
          ),
        ).toBe(true);
        await h.close();
      } finally {
        await h.dispose();
      }
    },
  );
  it('reports length, preserves surrogate pairs and ignores late refusals', async () => {
    const h = harness();
    try {
      await h.ready();
      const turnId = await h.admit('prompt');
      const req = await h.next('inference');
      const prefix = 'a'.repeat(16383);
      await h.stream(
        req,
        completion(prefix + '😀').replace('"stop"', '"length"'),
      );
      expect((await h.next('event')).text).toBe(prefix);
      expect((await h.next('event')).text).toBe('😀');
      expect(await h.next('settled')).toMatchObject({
        status: 'failed',
        error: 'length',
      });
      h.send({ type: 'refused', turnId, requestId: req.requestId });
      h.send({ type: 'ping', requestId: 'alive' });
      await h.next('pong');
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it('groups many small text updates and keeps them before the tool call', async () => {
    const h = harness();
    try {
      await h.ready();
      h.answerTools('ok');
      const turnId = await h.admit('prompt');
      const words = Array.from({ length: 400 }, (_, i) => `w${i} `);
      const chunk = (delta: object) =>
        `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`;
      await h.stream(
        await h.next('inference'),
        words.map((content) => chunk({ content })).join('') +
          completion('', [{ name: 'read', args: { path: 'one' } }]),
      );
      const call = await h.next('invoke');
      const texts = h.messages.filter((m) => m.type === 'event');
      expect(texts.map((m) => m.text).join('')).toBe(words.join(''));
      expect(texts.length).toBeLessThan(100);
      h.send({
        type: 'toolResult',
        turnId,
        requestId: call.requestId,
        result: 'ok',
      });
      await h.stream(await h.next('inference'), completion('Done.'));
      expect(await h.next('settled')).toMatchObject({ status: 'completed' });
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it('groups text that arrives one model chunk at a time', async () => {
    const h = harness();
    try {
      await h.ready();
      const turnId = await h.admit('prompt');
      const { requestId } = await h.next('inference');
      const words = Array.from({ length: 200 }, (_, i) => `w${i} `);
      const chunks = [
        ...words.map(
          (content) =>
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`,
        ),
        completion(''),
      ];
      for (const [index, data] of chunks.entries()) {
        h.send({
          type: 'inferenceReply',
          turnId,
          requestId,
          status: 200,
          index,
          data,
          end: index === chunks.length - 1,
        });
        await h.next('replyCredit');
      }
      expect(await h.next('settled')).toMatchObject({ status: 'completed' });
      const texts = h.messages.filter((m) => m.type === 'event');
      expect(texts.map((m) => m.text).join('')).toBe(words.join(''));
      expect(texts.length).toBeLessThan(100);
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it('reports an oversized relay request as over-capacity before inference', async () => {
    const h = harness();
    try {
      await h.ready();
      const turnId = await h.admit(
        'prompt',
        'x'.repeat(PI_INFERENCE_REQUEST_BYTES),
      );
      expect(await h.next('settled')).toEqual({
        type: 'settled',
        turnId,
        status: 'failed',
        error: 'over-capacity',
      });
      expect(h.messages.some((message) => message.type === 'inference')).toBe(
        false,
      );
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it('pairs parallel missing, long, empty, control and duplicate ids across SDK requests', async () => {
    const h = harness();
    try {
      await h.ready();
      h.answerTools('ok');
      const turnId = await h.admit('prompt');
      const ids = [
        undefined,
        undefined,
        'x'.repeat(200),
        '',
        'a\\b\n',
        'keep',
        'keep',
        '😀'.repeat(65),
      ];
      await h.stream(
        await h.next('inference'),
        completion(
          '',
          ids.map((_, i) => ({ name: 'read', args: { path: String(i) } })),
          ids,
        ),
      );
      for (let i = 0; i < ids.length; i++) {
        const { requestId } = await h.next('invoke');
        h.send({ type: 'toolResult', turnId, requestId, result: 'ok' });
      }
      const follow = await h.next('inference');
      const messages = follow.body['messages'] as {
        tool_calls?: { id: string }[];
        tool_call_id?: string;
      }[];
      const assigned = messages.flatMap(
        (m) => m.tool_calls?.map((c) => c.id) ?? [],
      );
      expect(assigned).toHaveLength(ids.length);
      expect(new Set(assigned).size).toBe(ids.length);
      expect(assigned[5]).toBe('keep');
      expect(assigned.every((id) => id.length <= 128)).toBe(true);
      expect(
        messages
          .flatMap((m) => (m.tool_call_id ? [m.tool_call_id] : []))
          .sort(),
      ).toEqual([...assigned].sort());
      await h.stream(follow, completion('done'));
      expect(await h.next('settled')).toMatchObject({ status: 'completed' });
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it('runs streamed text, validates parallel tool calls, relays refusal, and compacts through the same host', async () => {
    const h = harness();
    try {
      await h.ready();
      const turnId = await h.admit(
        'prompt',
        'Remember juniper. ' + 'fixture '.repeat(30),
      );
      const first = await h.next('inference');
      expect(JSON.stringify(first.body)).toContain('/project');
      expect(first.body['model']).toBe('fixture-model');
      expect(JSON.stringify(first.body)).not.toMatch(
        /ptah-inert-marker|authorization|POISONED_/i,
      );
      await h.stream(
        first,
        completion('', [
          { name: 'read', args: {} },
          { name: 'read', args: { path: 'one' } },
          { name: 'bash', args: { command: 'fake' } },
          {
            name: 'edit',
            args: {
              path: 'two',
              edits: [{ oldText: 'before', newText: 'after' }],
            },
          },
          {
            name: 'write',
            args: { path: 'three', content: 'local effects forbidden' },
          },
        ]),
      );
      const calls = [];
      for (let index = 0; index < 4; index++)
        calls.push(await h.next('invoke'));
      expect(new Set(calls.map((c) => c.requestId)).size).toBe(4);
      expect(calls.map((c) => c.args)).toEqual(
        expect.arrayContaining([{ path: 'one' }, { command: 'fake' }]),
      );
      expect(calls.map((call) => call.name).sort()).toEqual([
        'bash',
        'edit',
        'read',
        'write',
      ]);
      const errors = {
        edit: 'The selected text occurs twice. Include another line.',
        bash: 'Command exited with code 1\nfixture: missing input',
        write: 'The user denied this action',
      };
      for (const call of calls) {
        const ids = { turnId, requestId: call.requestId };
        if (
          call.name === 'edit' ||
          call.name === 'bash' ||
          call.name === 'write'
        )
          h.send({ type: 'refused', ...ids, reason: errors[call.name] });
        else {
          h.send({
            type: 'toolResult',
            ...ids,
            result: JSON.stringify({ path: join(h.project, 'absent') }),
          });
          expect(await h.next('toolDone')).toMatchObject({ isError: true });
          h.send({ type: 'toolResult', ...ids, result: 'host-result' });
        }
      }
      const follow = await h.next('inference');
      expect(JSON.stringify(follow.body)).toContain('host-result');
      for (const reason of Object.values(errors))
        expect(follow.body['messages']).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ role: 'tool', content: reason }),
          ]),
        );
      expect(JSON.stringify(follow.body)).toContain('Validation failed');
      await h.stream(follow, completion('Juniper remembered.'));
      expect(await h.next('event')).toMatchObject({
        turnId,
        event: 'text',
        text: 'Juniper remembered.',
      });
      expect(await h.next('settled')).toEqual({
        type: 'settled',
        turnId,
        status: 'completed',
      });
      await h.admit('prompt', 'continue ' + 'fixture '.repeat(1070));
      await h.stream(await h.next('inference'), completion('Still juniper.'));
      await h.next('settled');
      const compact = await h.admit('compact');
      const summary = await h.next('inference');
      expect(summary.turnId).toBe(compact);
      expect(JSON.stringify(summary.body)).toContain('juniper');
      expect(JSON.stringify(summary.body)).not.toMatch(
        /ptah-inert-marker|authorization/i,
      );
      await h.stream(summary, completion('Summary: juniper.'));
      expect(await h.next('settled')).toMatchObject({
        turnId: compact,
        status: 'completed',
      });
      h.send({ type: 'cancel', turnId: compact });
      h.send({ type: 'ping', requestId: 'heartbeat' });
      expect(await h.next('pong')).toEqual({
        type: 'pong',
        requestId: 'heartbeat',
      });
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it('preserves signed reasoning across a tool continuation', async () => {
    const api = 'anthropic-messages';
    const h = harness(api, 16384, {
      model: {
        api,
        id: 'claude-sonnet-4-6',
        contextWindow: 16384,
        maxTokens: 512,
      },
      catalog: [lookupTool],
    });
    try {
      await h.ready();
      const turnId = await h.admit('prompt');
      const frames = [
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '' },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'fixture' },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'signature_delta', signature: 'signature-fixture' },
        },
        { type: 'content_block_stop', index: 0 },
      ]
        .map(
          (frame) =>
            'event: ' +
            frame.type +
            '\ndata: ' +
            JSON.stringify(frame) +
            '\n\n',
        )
        .join('');
      const call = anthropicCall(
        'tool_search',
        { query: lookupTool.name },
        'lookup',
      )
        .replaceAll('"index":0', '"index":1')
        .replace(
          'event: content_block_start',
          frames + 'event: content_block_start',
        );
      await h.stream(await h.next('inference'), call);
      const invoke = await h.next('invoke');
      h.send({ type: 'refused', turnId, requestId: invoke.requestId });
      const retry = await h.next('inference');
      const body = preparePiRequest(
        h.binding,
        JSON.stringify(retry.body),
        undefined,
        'high',
      );
      expect(body).toContain('signature-fixture');
      expect(body).toContain('"effort":"high"');
    } finally {
      await h.dispose();
    }
  });
  it('relays tool images in the live continuation', async () => {
    const api = 'anthropic-messages';
    const h = harness(api, 16384, {
      model: {
        api,
        id: 'claude-sonnet-4-6',
        contextWindow: 16384,
        maxTokens: 512,
        images: true,
      },
      catalog: [{ ...lookupTool, deferred: false }],
    });
    try {
      await h.ready();
      const turnId = await h.admit('prompt');
      await h.stream(
        await h.next('inference'),
        anthropicCall(lookupTool.name, { alias: [1] }, 'lookup'),
      );
      const { requestId } = await h.next('invoke');
      const data =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      h.send({
        type: 'toolResult',
        turnId,
        requestId,
        result: 'fixture',
        images: [{ mimeType: 'image/png', data }],
      });
      const retry = await h.next('inference');
      expect(preparePiRequest(h.binding, JSON.stringify(retry.body))).toContain(
        data,
      );
    } finally {
      await h.dispose();
    }
  });
  it('sends the SDK image through the host validator', async () => {
    const api = 'anthropic-messages';
    const h = harness(api, 16384, {
      model: {
        api,
        id: 'claude-sonnet-4-6',
        contextWindow: 16384,
        maxTokens: 512,
        images: true,
      },
    });
    try {
      await h.ready();
      const data =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      h.send({
        type: 'prompt',
        turnId: randomUUID(),
        text: 'fixture',
        images: [{ type: 'image', mimeType: 'image/png', data }],
      });
      const request = await h.next('inference');
      expect(
        preparePiRequest(h.binding, JSON.stringify(request.body)),
      ).toContain(data);
    } finally {
      await h.dispose();
    }
  });
  it('routes the Anthropic request through the host and settles a refusal once', async () => {
    const h = harness('anthropic-messages');
    try {
      await h.ready();
      const turnId = await h.admit('prompt');
      const request = await h.next('inference');
      preparePiRequest(h.binding, JSON.stringify(request.body));
      expect(request.body).toMatchObject({
        stream: true,
        model: 'fixture-model',
      });
      expect(JSON.stringify(request.body)).not.toMatch(
        /ptah-inert-marker|authorization/i,
      );
      h.send({ type: 'refused', turnId, requestId: request.requestId });
      expect(await h.next('settled')).toMatchObject({
        turnId,
        status: 'failed',
      });
      await h.close();
    } finally {
      await h.dispose();
    }
  });
});
