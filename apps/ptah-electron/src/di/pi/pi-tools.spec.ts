import 'reflect-metadata';
import {
  realpathSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PiGate, type PiGateAuthority } from './pi-gate';
import {
  NativeToolFailure,
  composeEffectiveToolList,
} from '@ptah-extension/vscode-lm-tools';
import {
  buildPiCatalog,
  createPiToolResolver,
  piToolRefusalReason,
} from './pi-tools';
describe('Pi native catalog', () => {
  const defs = composeEffectiveToolList(
    { kind: 'session', sessionId: 'chat' },
    'coding',
    'privileged',
    undefined,
    {},
  );
  const catalog = buildPiCatalog(defs, 'small');
  it('exposes exactly the five direct Ptah tools and refuses excluded names', () => {
    expect(
      catalog.entries
        .filter((t) => !t.deferred)
        .map((t) => t.name)
        .sort(),
    ).toEqual([
      'AskUserQuestion',
      'ExitPlanMode',
      'TodoWrite',
      'ptah_agent_list',
      'ptah_agent_read',
      'ptah_grep',
      'ptah_read_symbol',
      'ptah_workspace_analyze',
    ]);
    expect(
      catalog.entries.some((t) => t.name === 'ptah_agent_spawn' && t.deferred),
    ).toBe(true);
    const names = defs
      .map((t) => t.name)
      .filter((n) => n.startsWith('ptah_browser_') || n === 'execute_code');
    expect(names).toContain('execute_code');
    expect(names).toContain('ptah_browser_screenshot');
    for (const name of names)
      expect(catalog.entries.find((t) => t.name === name)?.deferred).toBe(true);
  });

  function host(mode: PiGateAuthority['mode'], acceptsImages = false) {
    const call = jest
      .fn()
      .mockResolvedValue({ content: [{ type: 'text', text: 'done' }] });
    const request = jest.fn().mockResolvedValue('accept');
    const resolve = createPiToolResolver({
      bridge: { validate: jest.fn(), call, previewLane: jest.fn() },
      catalog,
      turnId: 'turn',
      workspaceRoots: [process.cwd()],
      toolProfile: 'coding',
      agentProcessManager: { previewPiLane: jest.fn() },
      acceptsImages,
    });
    const gate = new PiGate(
      () => ({
        mode,
        sessionId: 'chat',
        threadId: 'thread',
        generation: 1,
        revision: 1,
        turnId: 'turn',
        capability: mode === 'plan' ? 'read-only' : 'privileged',
      }),
      new AbortController().signal,
      { request },
      () => 'valid',
    );
    const policy = new AbortController();
    const invoke = (name: string, args: Record<string, unknown>) =>
      gate.call(
        name,
        name,
        args,
        new AbortController().signal,
        resolve,
        undefined,
        policy.signal,
      );
    return { call, request, invoke, policy };
  }

  it.each(['plan', 'ask', 'auto-edit', 'yolo'] as const)(
    'gates code and browser effects in %s',
    async (mode) => {
      const { call, request, invoke } = host(mode);
      const code = 'return "' + 'x'.repeat(10000) + '";';
      const run = invoke('execute_code', { code });
      const click = invoke('ptah_browser_click', { selector: 'button' });
      if (mode === 'plan') {
        await expect(run).rejects.toThrow('plan');
        await expect(click).rejects.toThrow('plan');
        expect(call).not.toHaveBeenCalled();
        return;
      }
      await expect(run).resolves.toBe('done');
      await expect(click).resolves.toBe('done');
      if (mode === 'yolo') expect(request).not.toHaveBeenCalled();
      else {
        expect(request).toHaveBeenCalledTimes(2);
        expect(request.mock.calls[0][0]).toMatchObject({
          kind: 'shell',
          input: { code },
        });
        expect(request.mock.calls[1][0]).toMatchObject({
          kind: 'ordinary',
          input: { arguments: { selector: 'button' } },
        });
      }
    },
  );

  it('asks before a Ptah tool rewrites a file in auto-edit mode', async () => {
    const { request, invoke } = host('auto-edit');
    await invoke('ptah_json_validate', { file: '.vscode/tasks.json' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not run refused code', async () => {
    const { call, request, invoke } = host('ask');
    request.mockResolvedValue('decline');
    await expect(invoke('execute_code', { code: 'return 1' })).rejects.toThrow(
      'Permission denied',
    );
    expect(call).not.toHaveBeenCalled();
  });

  it('carries a mode change through the gate to the engine signal', async () => {
    const { call, invoke, policy } = host('ask');
    call.mockImplementation(
      async (
        _turn: string,
        _name: string,
        _args: unknown,
        signal: AbortSignal,
      ) => {
        policy.abort(new Error('mode changed'));
        signal.throwIfAborted();
      },
    );
    await expect(invoke('execute_code', { code: 'return 1' })).rejects.toThrow(
      'mode changed',
    );
  });

  it.each([true, false])(
    'returns a caption with model image support %s',
    async (accepts) => {
      const { call, invoke } = host('yolo', accepts);
      const image = { data: 'YQ==', mimeType: 'image/jpeg' };
      call.mockResolvedValue({
        content: [
          { type: 'image', ...image },
          { type: 'text', text: 'Captured' },
        ],
      });
      const result = await invoke('ptah_browser_screenshot', {});
      expect(result).toEqual(
        accepts
          ? { output: 'Captured', images: [image] }
          : { output: expect.stringMatching(/Captured.*cannot view/s) },
      );
    },
  );
  it('shows only supported spawn choices and explains message limits', () => {
    const spawn = catalog.entries.find((t) => t.name === 'ptah_agent_spawn');
    expect(catalog.skipped).toEqual([]);
    expect(spawn?.description).toMatch(/cli.*permission.*network/);
    expect(spawn?.parameters).toHaveProperty('properties.ptahCliId');
    expect(JSON.stringify(spawn)).not.toMatch(
      /accountSelection|nativeConnectionId|pinReason|route|attachMcp|phase|skills|force|"ptah-cli"|routingSource/,
    );
    expect(
      catalog.entries.find((t) => t.name === 'ptah_agent_message_status')
        ?.description,
    ).toMatch(/cancel.*retry.*acknowledge/);
    expect(
      catalog.entries.some((t) => t.name === 'ptah_agent_message_ack'),
    ).toBe(false);
    expect(
      catalog.entries.find((t) => t.name === 'ptah_agent_message_control')
        ?.description,
    ).toContain('Cancel');
  });
  it('skips schemas with undeclared required keys, invalid types or boolean nodes', () => {
    for (const schema of [
      { required: ['missing'] },
      { properties: { x: { type: 'other' } } },
      { properties: { x: false } },
    ]) {
      const invalid = {
        ...defs.find((t) => t.name === 'ptah_grep'),
        name: 'ptah_grep',
        description: 'test',
        inputSchema: { type: 'object', properties: {}, ...schema },
      };
      expect(
        buildPiCatalog([invalid as (typeof defs)[number]], 'full').skipped,
      ).toEqual(['ptah_grep']);
    }
  });
  it('accepts message tools without properties', () => {
    const def = defs.find((t) => t.name === 'ptah_agent_message');
    if (!def) throw Error();
    const tool = structuredClone(def);
    Reflect.deleteProperty(tool.inputSchema, 'properties');
    Reflect.deleteProperty(tool.inputSchema, 'required');
    expect(buildPiCatalog([tool], 'full').skipped).toEqual([]);
  });
  it('skips an unmappable branch and keeps abbreviations and field constraints', () => {
    const tools = buildPiCatalog(
      [
        {
          name: 'ptah_agent_read',
          description: 'ref',
          inputSchema: {
            type: 'object',
            properties: { x: { $ref: '#/missing' } },
          },
        },
        {
          name: 'ptah_grep',
          description: 'bad',
          inputSchema: {
            type: 'object',
            properties: {
              x: { anyOf: [{ properties: { 'bad/key': { type: 'string' } } }] },
            },
          },
        },
        {
          name: 'ptah_search_files',
          description: 'Find files, e.g. src, i.e. source. Next.',
          inputSchema: {
            type: 'object',
            properties: {
              pattern: { type: 'string', description: 'Must not be blank.' },
            },
          },
        },
      ],
      'small',
      false,
    );
    expect(tools.entries).toHaveLength(1);
    expect(tools.entries[0].description).toBe(
      'Find files, e.g. src, i.e. source.',
    );
    expect(JSON.stringify(tools.entries)).toContain('Must not be blank');
    expect(() => tools.decode('ptah_grep', {})).toThrow();
    expect(tools.skipped).toEqual(['ptah_agent_read', 'ptah_grep']);
  });
  it('round trips nested nondeclarable names and avoids a literal alias collision', () => {
    const mapped = buildPiCatalog(
      [
        {
          name: 'ptah_grep',
          description: '',
          inputSchema: {
            type: 'object',
            properties: {
              rows: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    'bad/key': { type: 'string' },
                    pi_field_0: { type: 'number' },
                  },
                  required: ['bad/key'],
                },
              },
            },
          },
        },
      ],
      'small',
    );
    expect(
      mapped.decode('ptah_grep', {
        rows: [{ pi_field_1: 'hi', pi_field_0: 7 }],
      }),
    ).toEqual({ rows: [{ 'bad/key': 'hi', pi_field_0: 7 }] });
    expect(JSON.stringify(mapped.entries)).not.toContain('bad/key');
    expect(() =>
      mapped.decode('ptah_grep', { rows: [{ 'bad/key': true }] }),
    ).toThrow();
  });
  it('previews the real diff of a flat small edit and rejects ambiguous matches', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-flat-edit-')));
    const path = join(root, 'file');
    try {
      const edit = createPiToolResolver({
        catalog,
        bridge: {
          validate: jest.fn(),
          call: jest.fn(),
          previewLane: jest.fn(),
        },
        turnId: 't',
        toolProfile: 'coding',
        workspaceRoots: [root],
        agentProcessManager: { previewPiLane: jest.fn() },
      })('edit');
      if (!edit) throw new Error('Missing edit operation');
      const apply = async (oldText: string, newText: string) => {
        const prepared = await edit.prepare(
          { path: 'file', oldText, newText },
          jest.fn(),
        );
        try {
          expect(prepared.card).toMatchObject({
            target: path,
            diff: { before: oldText, after: newText },
          });
          expect(readFileSync(path, 'utf8')).toBe(oldText);
          return await prepared.execute(
            jest.fn(),
            new AbortController().signal,
            jest.fn(),
          );
        } finally {
          await prepared.dispose?.();
        }
      };
      const long = 'repeat '.repeat(4000);
      writeFileSync(path, 'two');
      await expect(apply('two', long)).resolves.toEqual({ path });
      writeFileSync(path, long);
      await expect(apply('repeat', 'other')).rejects.toThrow();
      expect(readFileSync(path, 'utf8')).toBe(long);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('uses the Gate kind of the final target and carries the card to dispatch', async () => {
    const card = {
      action: 'spawn' as const,
      target: 'codex',
      folder: process.cwd(),
      instruction: 'inspect',
      effectiveMode: 'plan' as const,
      proposedMode: 'plan' as const,
      network: false,
      separateLaneSpending: true,
    };
    const bridge = {
      validate: jest.fn(),
      call: jest.fn(),
      previewLane: jest.fn(),
    };
    const resolve = createPiToolResolver({
      bridge,
      catalog,
      turnId: 't',
      workspaceRoots: [process.cwd()],
      toolProfile: 'coding',
      agentProcessManager: { previewPiLane: jest.fn() },
    });
    expect(resolve('read')?.kind).toBe('read');
    expect(resolve('bash')?.kind).toBe('shell');
    expect(resolve('edit')?.kind).toBe('file');
    expect(() => resolve('ptah_session_handoff')).toThrow('Use tool_search');
    expect(resolve('ptah_agent_spawn')?.kind).toBe('lane');
    expect(() => resolve('ptah_unknown')).toThrow('Use tool_search');
    expect(resolve('ptah_browser_click')?.kind).toBe('ordinary');
    const discovery = resolve('tool_search');
    if (!discovery) throw new Error('Missing tool_search');
    await expect(
      discovery.prepare({ query: '', limit: 17 }, jest.fn()),
    ).rejects.toThrow('1 to 16');
    const publicError = new NativeToolFailure(
      'protocol',
      'Choose a declared field',
    );
    expect(piToolRefusalReason(publicError)).toBe(publicError.message);
    expect(piToolRefusalReason(new Error('private service detail'))).toBe(
      'The tool failed. Check its arguments and the current workspace state before retrying.',
    );
    const spawn = resolve('ptah_agent_spawn');
    if (!spawn) throw new Error('Missing lane operation');
    bridge.previewLane.mockRejectedValueOnce(new Error('preview failed'));
    await expect(
      spawn.prepare({ task: 'inspect' }, jest.fn()).catch(piToolRefusalReason),
    ).resolves.toContain('supply cli or ptahCliId');
    bridge.previewLane.mockResolvedValue(card);
    const prepared = await spawn.prepare({ task: 'inspect' }, jest.fn());
    expect(prepared.card).toEqual(card);
    const check = jest.fn(),
      signal = new AbortController().signal;
    const lease = jest.fn();
    bridge.call.mockResolvedValueOnce({
      content: [
        { type: 'text', text: '{"id":"one"}' },
        { type: 'text', text: 'Note' },
      ],
    });
    await expect(prepared.execute(check, signal, lease)).resolves.toBe(
      '{"id":"one"}\nNote',
    );
    await expect(prepared.execute(check, signal, lease)).rejects.toThrow();
    expect(bridge.call).toHaveBeenCalledTimes(1);
    expect(bridge.call).toHaveBeenCalledWith(
      't',
      'ptah_agent_spawn',
      { task: 'inspect' },
      signal,
      check,
      card,
      lease,
    );
  });
});
