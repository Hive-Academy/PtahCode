import 'reflect-metadata';
import {
  NativeToolBridge,
  createNativeSkillSource,
} from '@ptah-extension/vscode-lm-tools';
import { buildPiCatalog } from './pi-tools';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { preProcessFile } from 'typescript';
import { join } from 'node:path';
import {
  PI_INFERENCE_REQUEST_BYTES,
  trimPiToolImages,
  PI_SMALL_EDIT_SCHEMA,
  PiChannel,
  type PiHostMessage,
} from './pi-protocol';
import {
  entry,
  loaderEnv,
  harness,
  completion,
  anthropicCall,
  lookupTool,
} from './pi-worker.test-support';

// A busy CI runner starts the worker slowly.
jest.setTimeout(120000);

describe('pinned Pi worker', () => {
  it('clamps output and context together on the open channel', () => {
    const address = { generation: 1, nonce: randomUUID() };
    const worker = new PiChannel('worker', address, () => undefined);
    let received: PiHostMessage | undefined;
    const host = new PiChannel('host', address, (frame) => {
      received = worker.receive(frame);
    });
    host.send({
      type: 'open',
      nativeId: randomUUID(),
      cwd: __dirname,
      instructions: '',
      history: [],
      toolProfile: 'disabled',
      promptProfile: 'full',
      catalog: [],
      model: {
        id: 'fixture',
        api: 'anthropic-messages',
        contextWindow: 1000000,
        maxTokens: 500000,
      },
    });
    expect(received).toMatchObject({
      model: { contextWindow: 262144, maxTokens: 262144 },
    });
  });
  for (const toolProfile of ['coding', 'apps', 'disabled'] as const)
    it.each(['small', 'full'] as const)(
      'opens the complete ' +
        toolProfile +
        ' production catalog with %s prompts',
      async (promptProfile) => {
        const port = {};
        const bridge =
          toolProfile === 'disabled'
            ? undefined
            : new NativeToolBridge(
                () => ({
                  toolProfile,
                  sessionId: 'fixture',
                  port,
                  generation: 1,
                  workspaceRoot: __dirname,
                  chatMode: 'ask',
                  capability: 'privileged',
                  skills: createNativeSkillSource([
                    { name: 'fixture', directory: __dirname },
                  ]),
                  signal: new AbortController().signal,
                  permits: () => true,
                }),
                () =>
                  ({
                    workspaceProvider: {
                      getWorkspaceFolders: () => [__dirname],
                    },
                    logger: {
                      debug: jest.fn(),
                      warn: jest.fn(),
                      error: jest.fn(),
                      info: jest.fn(),
                    },
                    onToolResult: jest.fn(),
                    hasIDECapabilities: true,
                  }) as unknown as ReturnType<
                    ConstructorParameters<typeof NativeToolBridge>[1]
                  >,
              );
        const definitions = (await bridge?.list()) ?? [];
        const { entries, skipped } = buildPiCatalog(
          definitions,
          promptProfile,
          !!bridge,
        );
        expect(skipped).toEqual([]);
        expect(entries.map((t) => t.name)).toEqual([
          ...definitions.map((t) => t.name),
          ...(bridge
            ? ['AskUserQuestion', 'TodoWrite', 'WebFetch', 'ExitPlanMode']
            : []),
        ]);
        if (bridge)
          expect(entries.map((t) => t.name)).toContain('ptah_skill_read');
        const h = harness(undefined, 128000, {
          toolProfile,
          promptProfile,
          catalog: entries,
        });
        try {
          await h.ready();
          await h.close();
        } finally {
          await h.dispose();
        }
      },
      90_000,
    );
  it('fails duplicate Anthropic tool ids before forwarding mixed arguments', async () => {
    const h = harness('anthropic-messages');
    try {
      await h.ready();
      await h.admit('prompt');
      const first = anthropicCall('read', { path: 'one' }, 'same');
      const second = first
        .slice(
          first.indexOf('event: content_block_start'),
          first.indexOf('event: message_delta'),
        )
        .replaceAll('"index":0', '"index":1')
        .replace('one', 'two');
      await h.stream(
        await h.next('inference'),
        first.replace('event: message_delta', second + 'event: message_delta'),
      );
      expect(await h.next('settled')).toMatchObject({
        status: 'failed',
        error: 'duplicate-tool-id',
      });
      expect(h.messages.some((m) => m.type === 'invoke')).toBe(false);
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it.each(['openai-completions', 'anthropic-messages'] as const)(
    'gates deferred discovery and preserves aliases on %s',
    async (api) => {
      const h = harness(api, 16384, {
        toolProfile: 'apps',
        catalog: [
          lookupTool,
          { ...lookupTool, name: 'ptah_grep', deferred: false },
        ],
      });
      const call = (name: string, args: object, id: string) =>
        api === 'anthropic-messages'
          ? anthropicCall(name, args, id)
          : completion('', [{ name, args }], [id]);
      try {
        await h.ready();
        const turnId = await h.admit('prompt');
        const initial = await h.next('inference');
        const tools = JSON.stringify(initial.body['tools']);
        expect(tools).toContain('ptah_grep');
        expect(tools).toContain('tool_search');
        expect(tools).not.toMatch(
          /ptah_lookup|"name":"(read|edit|bash|write)"/,
        );
        const query = { query: lookupTool.name, limit: 1 };
        await h.stream(initial, call('tool_search', query, 'search1'));
        const denied = await h.next('invoke');
        expect(denied).toMatchObject({ name: 'tool_search', args: query });
        h.send({
          type: 'refused',
          turnId,
          requestId: denied.requestId,
          reason: 'Try a narrower query',
        });
        const retry = await h.next('inference');
        expect(JSON.stringify(retry.body['tools'])).not.toContain(
          lookupTool.name,
        );
        expect(JSON.stringify(retry.body['messages'])).toContain(
          'Try a narrower query',
        );
        await h.stream(retry, call('tool_search', query, 'search2'));
        const approved = await h.next('invoke');
        h.send({
          type: 'toolResult',
          turnId,
          requestId: approved.requestId,
          result: JSON.stringify(query),
        });
        const loaded = await h.next('inference');
        expect(JSON.stringify(loaded.body['tools'])).toContain(lookupTool.name);
        const args = { alias: ['3', 4] };
        await h.stream(loaded, call(lookupTool.name, args, 'lookup'));
        const invoked = await h.next('invoke');
        expect(invoked).toMatchObject({ name: lookupTool.name, args });
        h.send({
          type: 'toolResult',
          turnId,
          requestId: invoked.requestId,
          result: 'done',
        });
        const next = await h.next('inference');
        expect(JSON.stringify(next.body['messages'])).toContain('lookup');
        h.send({ type: 'refused', turnId, requestId: next.requestId });
        await h.next('settled');
        await h.close();
      } finally {
        await h.dispose();
      }
    },
  );
  it('declares a newly approved tool to the next model step in the same worker turn', async () => {
    const approval = { ...lookupTool, name: 'ExitPlanMode', deferred: false };
    const admitted = {
      ...lookupTool,
      name: 'ptah_after_plan',
      deferred: false,
    };
    const deferred = { ...lookupTool, name: 'ptah_after_plan_search' };
    const h = harness(undefined, 16384, {
      toolProfile: 'apps',
      catalog: [approval],
    });
    try {
      await h.ready();
      const turnId = await h.admit('prompt');
      const first = await h.next('inference');
      expect(JSON.stringify(first.body['tools'])).not.toContain(admitted.name);
      await h.stream(
        first,
        completion(
          '',
          [{ name: approval.name, args: { alias: [1] } }],
          ['approve'],
        ),
      );
      const call = await h.next('invoke');
      expect(call.name).toBe(approval.name);
      h.send({ type: 'catalog', catalog: [approval, admitted, deferred] });
      h.send({
        type: 'toolResult',
        turnId,
        requestId: call.requestId,
        result: 'Plan approved',
      });
      const next = await h.next('inference');
      expect(JSON.stringify(next.body['tools'])).toContain(admitted.name);
      expect(JSON.stringify(next.body['tools'])).not.toContain(deferred.name);
      const query = { query: deferred.name, limit: 1 };
      await h.stream(
        next,
        completion('', [{ name: 'tool_search', args: query }], ['search']),
      );
      const searched = await h.next('invoke');
      expect(searched.name).toBe('tool_search');
      h.send({
        type: 'toolResult',
        turnId,
        requestId: searched.requestId,
        result: JSON.stringify(query),
      });
      const loaded = await h.next('inference');
      expect(JSON.stringify(loaded.body['tools'])).toContain(deferred.name);
      // Mid-turn catalog update (e.g. from m4 retry) preserves tools activated by tool_search
      const extra = {
        ...lookupTool,
        name: 'ptah_extra_after_retry',
        deferred: false,
      };
      h.send({
        type: 'catalog',
        catalog: [approval, admitted, deferred, extra],
      });
      h.send({ type: 'refused', turnId, requestId: loaded.requestId });
      await h.next('settled');

      const nextTurn = await h.admit('prompt');
      const afterCatalog = await h.next('inference');
      expect(JSON.stringify(afterCatalog.body['tools'])).toContain(
        deferred.name,
      );
      expect(JSON.stringify(afterCatalog.body['tools'])).toContain(extra.name);
      h.send({
        type: 'refused',
        turnId: nextTurn,
        requestId: afterCatalog.requestId,
      });
      await h.next('settled');
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it('offers flat small edits and forwards their original arguments', async () => {
    const h = harness(undefined, 16384, {
      promptProfile: 'small',
      catalog: [{ ...lookupTool, deferred: false }],
    });
    try {
      await h.ready();
      h.answerTools('ok');
      const turnId = await h.admit('prompt');
      const req = await h.next('inference');
      expect(req.body['tools']).toContainEqual(
        expect.objectContaining({
          function: expect.objectContaining({
            name: 'edit',
            parameters: PI_SMALL_EDIT_SCHEMA,
          }),
        }),
      );
      expect(JSON.stringify(req.body['tools'])).toContain(lookupTool.name);
      const args = { path: 'a', oldText: 'one', newText: 'two' };
      await h.stream(req, completion('', [{ name: 'edit', args }]));
      const edit = await h.next('invoke');
      expect(edit.args).toEqual(args);
      h.send({
        type: 'toolResult',
        turnId,
        requestId: edit.requestId,
        result: 'ok',
      });
      await h.stream(await h.next('inference'), completion('done'));
      await h.next('settled');
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it('declares no tools when disabled', async () => {
    const h = harness(undefined, 16384, {
      toolProfile: 'disabled',
      catalog: [{ ...lookupTool, name: 'bad name', deferred: false }],
    });
    try {
      await h.ready();
      await h.admit('prompt');
      const req = await h.next('inference');
      expect(req.body['tools'] ?? []).toEqual([]);
      await h.stream(req, completion('done'));
      await h.next('settled');
      await h.close();
    } finally {
      await h.dispose();
    }
  });
  it.each([
    [lookupTool, lookupTool],
    [{ ...lookupTool, name: 'bash' }],
    [{ ...lookupTool, name: 'tool_search' }],
    [{ ...lookupTool, name: 'bad name' }],
    [{ ...lookupTool, parameters: { type: 'array' } }],
    [
      {
        ...lookupTool,
        parameters: {
          type: 'object',
          properties: { bad: { type: 'unknown' } },
        },
      },
    ],
    [
      {
        ...lookupTool,
        parameters: {
          type: 'object',
          properties: { 'bad key': { type: 'string' } },
        },
      },
    ],
  ])('refuses an invalid catalog %#', async (...catalog) => {
    const h = harness(undefined, 16384, { catalog });
    try {
      await h.next('fault');
      expect(h.messages.some((msg) => msg.type === 'ready')).toBe(false);
    } finally {
      await h.dispose();
    }
  });
  it.each(['pi-worker.ts', 'pi-protocol.ts', 'pi-worker-shells.ts'])(
    'keeps %s within the worker dependency boundary',
    (file) => {
      const source = readFileSync(join(__dirname, file), 'utf8');
      const imports = preProcessFile(source, true, true).importedFiles.map(
        (ref) => ref.fileName,
      );
      const allowed = new Set([
        'zod',
        '@earendil-works/pi-coding-agent',
        '@earendil-works/pi-ai/compat',
        '@earendil-works/pi-mcp',
      ]);
      if (file === 'pi-worker.ts') {
        allowed.add('./pi-protocol');
        allowed.add('./pi-worker-shells');
      }
      // The pid guard has no imports, so the worker bundle stays small.
      if (file === 'pi-worker-shells.ts') allowed.add('../safe-pid');
      if (file !== 'pi-worker-shells.ts') expect(imports).toContain('zod');
      expect(
        imports.filter((name) => !isBuiltin(name) && !allowed.has(name)),
      ).toEqual([]);
    },
  );
  it('fails before resolving Pi when started without a parent port', () => {
    const trap = `
     require('node:module').registerHooks({resolve(name,ctx,next){
       if(name.startsWith('@earendil-works/'))throw Error('Pi import before parent port');
       return next(name,ctx);
     }});
     require(process.argv[1]);
   `;
    const child = spawnSync(
      process.execPath,
      [
        '-r',
        require.resolve('ts-node/register/transpile-only'),
        '-e',
        trap,
        entry,
      ],
      { encoding: 'utf8', env: loaderEnv, timeout: 10000, windowsHide: true },
    );
    expect(child.status).toBe(1);
    expect(child.stderr).toContain(
      'Pi worker requires an Electron parent port',
    );
    expect(child.stderr).not.toContain('Error: Pi import before parent port');
  });
  it('fits the IPC limit by omitting only the oldest tool images across steps', () => {
    const image = { type: 'image', source: { data: 'A'.repeat(512 * 1024) } };
    const result = () => ({ type: 'tool_result', content: [image] });
    const messages = Array.from({ length: 8 }, () => ({
      role: 'user',
      content: [result()],
    }));
    const request = {
      messages: [{ role: 'user', content: [image] }, ...messages],
    };
    const bytes = trimPiToolImages(
      request,
      Buffer.byteLength(JSON.stringify(request)),
      (size) => size <= PI_INFERENCE_REQUEST_BYTES,
    );
    expect(bytes).toBe(Buffer.byteLength(JSON.stringify(request)));
    expect(bytes).toBeLessThanOrEqual(PI_INFERENCE_REQUEST_BYTES);
    expect(request.messages[0].content[0]).toBe(image);
    expect(messages[1].content[0].content[0]).toMatchObject({ type: 'text' });
    expect(messages[2].content[0].content[0]).toBe(image);
  });
});
