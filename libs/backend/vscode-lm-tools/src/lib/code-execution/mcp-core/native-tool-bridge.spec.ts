import 'reflect-metadata';
import { AgentSpawnEnvironment } from '@ptah-extension/cli-agent-runtime';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join, resolve, sep } from 'node:path';
import { buildAgentNamespace } from '../namespace-builders/agent-namespace.builder';
import { buildFilesNamespace } from '../namespace-builders/system-namespace.builders';
import { FileType, walkGlobMatches } from '@ptah-extension/platform-core';
import type { IStateStorage } from '@ptah-extension/platform-core';
import {
  startHttpServer,
  stopHttpServer,
} from '../mcp-http/http-server.handler';
import {
  createNativeSkillSource,
  NativeToolBridge,
  NativeToolFailure,
  type NativeToolSession,
} from './native-tool-bridge';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';
import * as dispatcher from './protocol-dispatcher';
import {
  getCallerBinding,
  getCallerSessionId,
  getCallerWorkspaceRoot,
} from './mcp-request-context';
import { nativeToolKind, MCP_REQUEST_BYTE_LIMIT } from './mcp-caller-policy';

const root = realpathSync(process.cwd());
function fixture(
  capability: NativeToolSession['capability'] = 'privileged',
  workspace = root,
) {
  const controller = new AbortController();
  const readSkill = jest.fn(async () => 'Use the fixture.');
  let session: NativeToolSession | undefined = {
    piChat: true,
    sessionId: 'owner',
    workspaceRoot: workspace,
    turnId: 'turn',
    chatMode: 'ask',
    port: {},
    generation: 1,
    capability,
    toolProfile: 'coding',
    signal: controller.signal,
    skills: { names: ['testing'], read: readSkill },
    permits: (_name, args) =>
      !args['workspaceRoot'] || args['workspaceRoot'] === workspace,
  };
  const getErrors = jest.fn(async () => ({
    status: 'available',
    source: 'typescript-compiler',
    diagnostics: [],
    requestedFiles: [],
  }));
  const deps = {
    workspaceProvider: { getWorkspaceFolders: () => [workspace] },
    ptahAPI: { diagnostics: { getErrors } },
    disabledMcpNamespaces: ['git'],
    onToolResult: jest.fn(),
    logger: {
      info: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
      error: jest.fn(),
    },
  } as unknown as ProtocolHandlerDependencies;
  const bridge = new NativeToolBridge(
    () => session,
    () => deps,
  );
  const call = (name: string, args: Record<string, unknown>) =>
    bridge.call('turn', name, args, controller.signal, () => undefined);
  return {
    call,
    bridge,
    deps,
    session,
    getErrors,
    describe: readSkill,
    controller,
    change: (s?: NativeToolSession) => {
      session = s;
    },
  };
}
describe('native Ptah bridge', () => {
  it('keeps browser and code out of other native callers', async () => {
    const f = fixture();
    const current = { ...f.session, piChat: undefined };
    const bridge = new NativeToolBridge(
      () => current,
      () => f.deps,
    );
    const names = (await bridge.list()).map((t) => t.name);
    for (const name of ['ptah_browser_status', 'execute_code']) {
      expect(names).not.toContain(name);
      expect(() => bridge.validate('turn', name, {})).toThrow(
        NativeToolFailure,
      );
    }
  });

  it('uses the bound browser and refuses caller overrides and other roots', async () => {
    const f = fixture();
    const screenshot = jest.fn(async () => {
      expect(getCallerBinding()).toMatchObject({
        kind: 'session',
        browserApproval: true,
      });
      expect(getCallerSessionId()).toBe('owner');
      expect(getCallerWorkspaceRoot()).toBe(root);
      return { data: 'YQ==', format: 'png' };
    });
    const navigate = jest.fn(async ({ url }: { url: string }) => ({
      url,
      title: 'Preview',
      success: true,
    }));
    Object.assign(f.deps.ptahAPI, { browser: { screenshot, navigate } });
    for (const key of ['sessionId', 'workspaceRoot', 'tabId', 'profileId']) {
      await expect(
        f.call('ptah_browser_screenshot', { [key]: 'other' }),
      ).rejects.toThrow();
    }
    await expect(
      f.call('ptah_browser_navigate', {
        url: pathToFileURL(join(root, '..', 'outside.html')).href,
      }),
    ).rejects.toThrow('inside this chat workspace');
    expect(navigate).not.toHaveBeenCalled();
    const url = pathToFileURL(join(root, 'package.json')).href;
    await f.call('ptah_browser_navigate', { url });
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ url }));
    expect(await f.call('ptah_browser_screenshot', {})).toMatchObject({
      content: [
        { type: 'image', mimeType: 'image/png', data: 'YQ==' },
        { type: 'text', text: expect.stringContaining('Screenshot captured') },
      ],
    });
    expect(screenshot).toHaveBeenCalledTimes(1);
    f.deps.disabledMcpNamespaces = ['browser'];
    await expect(f.call('ptah_browser_screenshot', {})).rejects.toThrow();
  });

  it('runs code with scoped reads and no control namespaces, including dynamic calls', async () => {
    const f = fixture();
    const read = jest.fn(async () =>
      [getCallerSessionId(), getCallerWorkspaceRoot()].join('|'),
    );
    const effect = jest.fn();
    Object.assign(f.deps.ptahAPI, {
      files: { read },
      agent: { spawn: effect },
      session: { start: effect },
      browser: { click: effect },
      route: { decide: effect },
      cron: { list: effect },
    });
    expect(
      await f.call('execute_code', {
        code: 'return await ptah.files.read("file.ts")',
      }),
    ).toMatchObject({
      content: [{ text: expect.stringContaining('owner|' + root) }],
    });
    expect(read).toHaveBeenCalledWith('file.ts');
    for (const code of [
      'return await ptah.files.read("../outside")',
      'return await ptah["ag"+"ent"].spawn({})',
      'return await ptah.session.start({})',
      'return await ptah.browser.click({})',
      'return await ptah.route.decide({})',
      'return await ptah.cron.list({})',
    ])
      await expect(f.call('execute_code', { code })).rejects.toThrow(
        NativeToolFailure,
      );
    expect(read).toHaveBeenCalledTimes(1);
    expect(effect).not.toHaveBeenCalled();
    f.change({ ...f.session, permits: (name) => name !== 'ptah_read_symbol' });
    await expect(
      f.call('execute_code', {
        code: 'return await ptah.files.read("file.ts")',
      }),
    ).rejects.toThrow(NativeToolFailure);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads and lists workspace files through the real files API', async () => {
    const f = fixture();
    const readFile = jest.fn(async () => '{"a":1}');
    const readDirectory = jest.fn(async () => []);
    Object.assign(f.deps.ptahAPI, {
      files: buildFilesNamespace({
        workspaceProvider: { getWorkspaceRoot: () => root },
        fileSystemProvider: {
          exists: async () => true,
          stat: async () => ({ type: FileType.Directory }),
          readFile,
          readDirectory,
        },
      } as unknown as Parameters<typeof buildFilesNamespace>[0]),
    });
    for (const file of ['file.ts', join(root, 'file.ts')])
      await f.call('execute_code', {
        code: `return await ptah.files.readJson(${JSON.stringify(file)})`,
      });
    expect(readFile.mock.calls).toEqual([
      [join(root, 'file.ts')],
      [join(root, 'file.ts')],
    ]);
    await f.call('execute_code', { code: 'return await ptah.files.list(".")' });
    expect(readDirectory).toHaveBeenCalled();
  });

  it('cancels an in-flight engine run on session abort', async () => {
    const f = fixture();
    const started = new Promise<void>((resolve) => {
      Object.assign(f.deps.ptahAPI, {
        files: {
          read: () => {
            resolve();
            return new Promise(() => undefined);
          },
        },
      });
    });
    const run = f.call('execute_code', {
      code: 'return await ptah.files.read("file.ts")',
    });
    await started;
    f.controller.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('binds route decisions and cancellations to the Pi parent and denies lane acknowledgments', async () => {
    const f = fixture();
    const decide = jest
      .fn()
      .mockResolvedValue({ taskType: 'FEATURE', depth: 'Full' });
    const cancel = jest.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const getStatus = jest.fn();
    const agent = buildAgentNamespace({
      agentProcessManager: {
        getStatus,
        cancelPendingAgentMessage: cancel,
        getAgentMessageStatus: () => ({
          status: 'failed',
          reason: 'cancelled',
        }),
      },
      getWorkspaceRoot: () => root,
      logger: f.deps.logger,
    } as unknown as Parameters<typeof buildAgentNamespace>[0]);
    Object.assign(f.deps.ptahAPI, { route: { decide }, agent });
    const args = { stage: 'pre-flight', request: 'fixture' };
    await f.call('ptah_route_decide', args);
    expect(decide).toHaveBeenCalledWith(
      args,
      expect.objectContaining({ sessionKey: 'owner' }),
    );
    const messageId = '00000000-0000-4000-8000-000000000001';
    const control = {
      agentId: '00000000-0000-4000-8000-000000000002',
      messageId,
      action: 'cancel',
    };
    await f.call('ptah_agent_message_control', control);
    expect(getStatus).toHaveBeenCalledWith(control.agentId);
    expect(cancel).toHaveBeenCalledWith(control.agentId, messageId);
    // The message left the queue.
    await expect(
      f.call('ptah_agent_message_control', control),
    ).rejects.toThrow();
    cancel.mockClear();
    await expect(
      f.call('ptah_agent_message_control', { ...control, action: 'retry' }),
    ).rejects.toThrow();
    await expect(
      f.call('ptah_agent_message_control', { ...control, sessionId: 'other' }),
    ).rejects.toThrow();
    await expect(
      f.call('ptah_agent_message_ack', { messageId, state: 'read' }),
    ).rejects.toThrow();
    expect(cancel).not.toHaveBeenCalled();
    if (!f.session) throw new Error('Missing fixture');
    f.change({ ...f.session, capability: 'read-only', chatMode: 'plan' });
    await expect(f.call('ptah_route_decide', args)).rejects.toThrow();
    await expect(
      f.call('ptah_agent_message_control', control),
    ).rejects.toThrow();
    expect(decide).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('keeps child preview behind the live tool catalog', async () => {
    const f = fixture('read-only');
    const host = { previewPiChild: jest.fn() };
    await expect(
      f.bridge.previewChild(
        'turn',
        'ptah_session_send',
        {
          sessionId: 'child',
          message: 'turn',
        },
        host,
      ),
    ).rejects.toThrow();
    expect(host.previewPiChild).not.toHaveBeenCalled();
  });

  it('binds validated child previews to the host caller and idle admission', async () => {
    const f = fixture();
    const host = {
      previewPiChild: jest
        .fn()
        .mockResolvedValueOnce({ action: 'start' })
        .mockResolvedValueOnce({ action: 'send' }),
    };
    const start = { task: 'task', branch: 'branch' };
    await f.bridge.previewChild('turn', 'ptah_session_start', start, host);
    expect(host.previewPiChild).toHaveBeenCalledWith({
      ...start,
      callerSessionId: 'owner',
    });
    const send = { sessionId: 'child', message: 'turn' };
    const card = await f.bridge.previewChild(
      'turn',
      'ptah_session_send',
      send,
      host,
    );
    const dispatch = (message: string) =>
      f.bridge.call(
        'turn',
        'ptah_session_send',
        { ...send, message },
        new AbortController().signal,
        () => undefined,
        card,
      );
    await expect(dispatch('changed')).rejects.toThrow(NativeToolFailure);
    await expect(dispatch(send.message)).rejects.toThrow(NativeToolFailure);
    expect(host.previewPiChild).toHaveBeenCalledWith({
      callerSessionId: 'owner',
      childSessionId: 'child',
      mode: 'if-idle',
      message: 'turn',
    });
    await expect(
      f.bridge.previewChild(
        'turn',
        'ptah_session_send',
        { ...send, mode: 'queue' },
        host,
      ),
    ).rejects.toThrow();
    await expect(
      f.bridge.previewChild(
        'turn',
        'ptah_session_start',
        { ...start, callerSessionId: 'other' },
        host,
      ),
    ).rejects.toThrow();
    expect(host.previewPiChild).toHaveBeenCalledTimes(2);
  });

  const temps: string[] = [];
  afterEach(() => {
    for (const dir of temps.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });
  it('explains argument and tool selection errors without exposing values', async () => {
    const f = fixture();
    await expect(
      f.call('ptah_get_diagnostics', { files: [false, false, false, false] }),
    ).rejects.toMatchObject({
      kind: 'refused',
      message:
        'arguments/files/0 must be string. arguments/files/1 must be string. arguments/files/2 must be string',
    });
    await expect(
      f.call('ptah_get_diagnostics', { files: ['../private'] }),
    ).rejects.toMatchObject({
      message: expect.stringContaining(
        'other open roots and external worktrees',
      ),
    });
    await expect(f.call('ptah_unknown', {})).rejects.toMatchObject({
      message: 'This tool is not available',
    });
    await expect(
      f.call('ptah_skill_read', { name: 'a'.repeat(MCP_REQUEST_BYTE_LIMIT) }),
    ).rejects.toMatchObject({
      message: `Native tool requests must fit within ${MCP_REQUEST_BYTE_LIMIT} bytes`,
    });
  });
  it('keeps authority refusals generic', async () => {
    const f = fixture();
    const generic = {
      kind: 'refused',
      message: 'Native tool unavailable for this session',
    };
    await expect(
      f.call('ptah_get_diagnostics', { files: [], ownerId: 'other' }),
    ).rejects.toMatchObject(generic);
    f.change(undefined);
    await expect(
      f.call('ptah_get_diagnostics', { files: [false] }),
    ).rejects.toMatchObject(generic);
  });
  it('forwards the fixed error texts of the artifact tool', async () => {
    const f = fixture();
    const handle = jest.spyOn(dispatcher, 'handleMCPRequest');
    const text =
      'Invalid artifact input: provide a title and exactly one of html or path (maximum 2 MiB).';
    try {
      for (const [sent, message] of [
        [text, text],
        [text + ' /private/file', expect.stringContaining('execution failed')],
      ]) {
        handle.mockResolvedValueOnce({
          jsonrpc: '2.0',
          id: 1,
          result: { isError: true, content: [{ type: 'text', text: sent }] },
        });
        await expect(
          f.call('ptah_skill_read', { name: 'testing' }),
        ).rejects.toMatchObject({ kind: 'failed', message });
      }
    } finally {
      handle.mockRestore();
    }
  });
  it('keeps dispatcher secrets out of tool and protocol errors', async () => {
    const f = fixture();
    const handle = jest.spyOn(dispatcher, 'handleMCPRequest');
    try {
      const long = 'https://private.invalid/?token=secret /private/file';
      handle.mockResolvedValueOnce({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: true,
          content: [
            { type: 'text', text: 'Check the file' },
            { type: 'image', data: 'hidden' },
            { type: 'text', text: long },
          ],
          structuredContent: { stack: 'private' },
        },
      });
      await expect(
        f.call('ptah_skill_read', { name: 'testing' }),
      ).rejects.toMatchObject({
        kind: 'failed',
        message:
          'Native tool execution failed. Check arguments and workspace state.',
      });
      handle.mockResolvedValueOnce({
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32602, message: long },
      });
      await expect(
        f.call('ptah_skill_read', { name: 'testing' }),
      ).rejects.toMatchObject({
        kind: 'protocol',
        message: 'Invalid tool arguments. Check the declared fields.',
      });
    } finally {
      handle.mockRestore();
    }
  });
  it('replays HTTP list and diagnostics after closing the listener', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-http-')));
    temps.push(root);
    const f = fixture('privileged', root);
    const workspaceState = { update: jest.fn() } as unknown as IStateStorage;
    const server = await startHttpServer({
      port: 0,
      logger: f.deps.logger,
      workspaceState,
      authenticate: () => ({
        ok: true,
        legacy: false,
        binding: {
          kind: 'session',
          capability: 'privileged',
          sessionId: 'owner',
          workspaceRoot: root,
          toolProfile: 'coding',
        },
      }),
      onMCPRequest: (request) => handleMCPRequest(request, f.deps),
    });
    async function http(method: string, params: Record<string, unknown>) {
      const response = await fetch(
        'http://localhost:' +
          server.port +
          '/session/owner/workspace/' +
          encodeURIComponent(root),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        },
      );
      expect(response.status).toBe(200);
      return (await response.json()).result;
    }
    const args = { severity: 'error', files: [root + '/index.ts'] };
    const large = {
      status: 'available',
      source: 'long finding '.repeat(24000),
      diagnostics: [],
      requestedFiles: [],
    };
    let list, diagnostics, budgetBaseline;
    try {
      list = await http('tools/list', {});
      diagnostics = await http('tools/call', {
        name: 'ptah_get_diagnostics',
        arguments: args,
      });
      f.getErrors.mockResolvedValueOnce(large);
      budgetBaseline = await http('tools/call', {
        name: 'ptah_get_diagnostics',
        arguments: args,
      });
    } finally {
      await stopHttpServer(server.server, workspaceState, f.deps.logger);
    }
    const nativeList = await f.bridge.list();
    const shared = (tool: { name: string }) =>
      ![
        'ptah_skill_read',
        'ptah_agent_spawn',
        'ptah_agent_message',
        'ptah_agent_message_status',
        'ptah_agent_message_control',
      ].includes(tool.name) &&
      nativeToolKind(tool.name) &&
      nativeToolKind(tool.name) !== 'session';
    expect(nativeList.filter(shared)).toEqual(list.tools.filter(shared));
    expect(
      JSON.stringify(nativeList.find((t) => t.name === 'ptah_agent_spawn')),
    ).not.toContain('pinReason');
    expect(
      JSON.stringify(
        list.tools.find((t: { name: string }) => t.name === 'ptah_agent_spawn'),
      ),
    ).toContain('pinReason');
    expect(
      nativeList.filter((t) => t.name !== 'ptah_skill_read').map((t) => t.name),
    ).toEqual(
      list.tools
        .filter((t: { name: string }) => nativeToolKind(t.name))
        .map((t: { name: string }) => t.name),
    );
    const native = await f.call('ptah_get_diagnostics', args);
    expect(native).toMatchObject(diagnostics);
    expect(native['structuredContent']).toMatchObject({ status: 'available' });
    f.getErrors.mockResolvedValueOnce(large);
    const budgetNative = await f.call('ptah_get_diagnostics', args);
    const saved = (reply: { content: { text: string }[] }) => {
      const text = reply.content[0].text;
      const match = /full output: (.+?)(?: under the workspace root)?\]$/.exec(
        text,
      );
      if (!match) throw new Error('Missing diagnostic spool');
      const path = resolve(root, match[1]);
      expect(path.startsWith(join(root, '.ptah', 'tmp', 'mcp-out') + sep)).toBe(
        true,
      );
      expect(text.length).toBeLessThan(large.source.length);
      return readFileSync(path, 'utf8');
    };
    expect(saved(budgetNative as { content: { text: string }[] })).toEqual(
      saved(budgetBaseline),
    );
    expect(budgetNative['structuredContent']).toBeUndefined();
    expect(f.getErrors).toHaveBeenCalledTimes(4);
    expect(f.deps.onToolResult).toHaveBeenCalledTimes(4);
  });
  it('hides denied names and rejects forced calls before service entry', async () => {
    const f = fixture('read-only');
    const names = (await f.bridge.list()).map((t) => t.name);
    for (const name of [
      'ptah_agent_spawn',
      'ptah_browser_status',
      'execute_code',
      'approval_prompt',
      'ptah_git_worktree_add',
      'third_party',
      'ptah_memory_write',
    ]) {
      expect(names).not.toContain(name);
      await expect(f.call(name, {})).rejects.toThrow();
    }
    expect(names).toContain('ptah_skill_read');
    expect(names).toContain('ptah_memory_search');
    f.describe.mockImplementation(async () => {
      await Promise.resolve();
      const call = AgentSpawnEnvironment.piCall;
      expect(call).toMatchObject({ ownerId: 'owner', chatMode: 'ask' });
      expect(call?.card).toBeUndefined();
      return getCallerSessionId() ?? 'missing';
    });
    expect(await f.call('ptah_skill_read', { name: 'testing' })).toMatchObject({
      content: [{ text: 'owner' }],
    });
    await expect(
      f.call('ptah_skill_read', { name: 'other' }),
    ).rejects.toThrow();
    await expect(
      f.call('ptah_get_diagnostics', { files: [{ _callerBinding: {} }] }),
    ).rejects.toThrow();
    expect(f.getErrors).not.toHaveBeenCalled();
  });
  it('requires child cards even in yolo and excludes handoff and bulk actions', async () => {
    const f = fixture();
    if (!f.session) throw new Error('Missing fixture');
    f.change({ ...f.session, chatMode: 'yolo' });
    const names = (await f.bridge.list()).map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['ptah_agent_spawn', 'ptah_agent_message']),
    );
    expect(nativeToolKind('ptah_session_status')).toBe('read');
    expect(nativeToolKind('ptah_session_read')).toBe('read');
    for (const name of [
      'ptah_session_start',
      'ptah_session_send',
      'ptah_session_stop',
      'ptah_session_close',
    ]) {
      expect(nativeToolKind(name)).toBe('session');
      expect(names).toContain(name);
      await expect(f.call(name, { sessionId: 'child' })).rejects.toThrow();
    }
    for (const name of [
      'ptah_session_clear_finished',
      'ptah_session_handoff',
      'ptah_session_handoff_ack',
      'ptah_session_link_task',
      'ptah_session_unlink_task',
    ]) {
      expect(nativeToolKind(name)).toBeUndefined();
      expect(names).not.toContain(name);
      await expect(f.call(name, {})).rejects.toThrow();
    }
  });
  it('only allows default queued delivery', async () => {
    const f = fixture();
    const tool = (await f.bridge.list()).find(
      (t) => t.name === 'ptah_agent_message',
    );
    expect(tool).toBeDefined();
    expect(tool?.inputSchema.properties).not.toHaveProperty('delivery');
    expect(tool?.inputSchema.properties).not.toHaveProperty('idempotencyKey');
    await expect(
      f.call('ptah_agent_message', {
        agentId: 'owned',
        message: 'text',
        idempotencyKey: 'again',
      }),
    ).rejects.toThrow();
    for (const delivery of ['now', 'steer', 'queue'])
      await expect(
        f.call('ptah_agent_message', {
          agentId: 'owned',
          message: 'text',
          delivery,
        }),
      ).rejects.toThrow(/queued/);
  });
  it('previews the owned spawn, resume or message with the lane manager', async () => {
    const f = fixture();
    const manager = {
      previewPiLane: jest.fn().mockResolvedValue({ folder: root }),
    };
    const options = {
      model: 'test',
      modelTier: 'sonnet',
      effort: 'high',
      role: 'review',
      files: ['in'],
      deliverables: ['out'],
      taskFolder: 'spec',
      timeout: 123,
    };
    const spawn = {
      cli: 'codex',
      task: 'inspect',
      permission: 'ask',
      network: 'deny',
      ...options,
    };
    await expect(
      f.bridge.previewLane(
        'turn',
        'ptah_agent_spawn',
        { task: 'inspect' },
        manager,
      ),
    ).rejects.toThrow(/Choose a cli or ptahCliId/);
    await f.bridge.previewLane('turn', 'ptah_agent_spawn', spawn, manager);
    expect(manager.previewPiLane).toHaveBeenLastCalledWith(
      'owner',
      expect.objectContaining({
        action: 'spawn',
        folder: root,
        cli: 'codex',
        permission: 'ask',
        ...options,
        network: 'deny',
        instruction: 'inspect',
      }),
    );
    await f.bridge.previewLane(
      'turn',
      'ptah_agent_spawn',
      { task: 'continue', resume_session_id: 'thread' },
      manager,
    );
    expect(manager.previewPiLane).toHaveBeenLastCalledWith(
      'owner',
      expect.objectContaining({
        action: 'resume',
        targetId: 'thread',
        folder: undefined,
        instruction: 'continue',
      }),
    );
    await f.bridge.previewLane(
      'turn',
      'ptah_agent_message',
      { agentId: 'lane', message: 'review' },
      manager,
    );
    expect(manager.previewPiLane).toHaveBeenLastCalledWith('owner', {
      action: 'message',
      targetId: 'lane',
      instruction: 'review',
    });
    await expect(
      f.bridge.previewLane('stale', 'ptah_agent_spawn', spawn, manager),
    ).rejects.toThrow();
    for (const field of [
      'force',
      'accountSelection',
      'phase',
      'pinReason',
      'route',
      'attachMcp',
      'options',
      'skills',
      'nativeConnectionId',
    ]) {
      await expect(
        f.bridge.previewLane(
          'turn',
          'ptah_agent_spawn',
          { ...spawn, [field]: 'forged' },
          manager,
        ),
      ).rejects.toMatchObject({
        kind: 'refused',
        message: `Pi cannot set ${field} on a lane`,
      });
    }
    expect(manager.previewPiLane).toHaveBeenCalledTimes(3);
  });
  it('previews the selected configured agent without an implicit CLI', async () => {
    const f = fixture();
    const manager = { previewPiLane: jest.fn() };
    await f.bridge.previewLane(
      'turn',
      'ptah_agent_spawn',
      {
        task: 'inspect',
        ptahCliId: 'configured',
        permission: 'ask',
        network: 'allow',
      },
      manager,
    );
    expect(manager.previewPiLane).toHaveBeenCalledWith(
      'owner',
      expect.objectContaining({
        ptahCliId: 'configured',
        cli: undefined,
        instruction: 'inspect',
        folder: root,
      }),
    );
    manager.previewPiLane.mockClear();
    await expect(
      f.bridge.previewLane(
        'turn',
        'ptah_agent_spawn',
        {
          task: 'inspect',
          ptahCliId: 'configured',
          effort: 'low',
        },
        manager,
      ),
    ).rejects.toThrow(/saved agent/i);
    await expect(
      f.bridge.previewLane(
        'turn',
        'ptah_agent_spawn',
        {
          task: 'inspect',
          ptahCliId: 'configured',
          files: ['a.ts'],
        },
        manager,
      ),
    ).rejects.toThrow(/task text/i);
    expect(manager.previewPiLane).not.toHaveBeenCalled();
  });
  it('binds enforce verification to the approved configured agent and options', async () => {
    const f = fixture();
    const spawn = jest.fn(async () => ({
      agentId: 'child',
      cli: 'ptah-cli',
      status: 'running',
    }));
    Object.assign(f.deps.ptahAPI, {
      agent: { spawn },
      route: { verifyUserPin: () => 'not-named' },
    });
    const options = {
      model: 'fixture',
      modelTier: 'sonnet',
      effort: 'high',
    } as const;
    const args = {
      task: 'inspect',
      ptahCliId: 'configured',
      permission: 'ask',
      ...options,
    };
    const card = {
      action: 'spawn',
      target: 'ptah-cli',
      targetId: 'configured',
      options,
      configuredAgent: {
        name: 'configured',
        providerId: 'fixture',
        model: options.model,
        modelTier: options.modelTier,
        credentialSource: 'instance',
        updatedAt: 1,
      },
      effectiveMode: 'ask',
      folder: root,
      network: false,
      instruction: args.task,
      separateLaneSpending: true,
    } as const;
    const dispatch = (input: Record<string, unknown>) =>
      f.bridge.call(
        'turn',
        'ptah_agent_spawn',
        input,
        f.controller.signal,
        jest.fn(),
        card,
      );
    await expect(
      dispatch({ ...args, ptahCliId: 'different' }),
    ).rejects.toThrow();
    await expect(dispatch({ ...args, model: 'different' })).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
    await dispatch(args);
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({ ptahCliId: 'configured', ...options }),
      undefined,
    );
  });

  it.each([true, false])(
    'dispatches a user-approved pin under enforce through the namespace (ranked %s)',
    async (ranked) => {
      const f = fixture();
      const alias = mkdtempSync(join(tmpdir(), 'pi-alias-'));
      temps.push(alias);
      const link = join(alias, 'workspace');
      symlinkSync(root, link);
      Object.assign(f.deps.workspaceProvider ?? {}, {
        getWorkspaceFolders: () => [link],
      });
      await f.call('ptah_skill_read', { name: 'testing' });
      expect(f.describe).toHaveBeenCalled();
      const lease = jest.fn();
      const options = {
        model: 'approved',
        modelTier: 'sonnet',
        effort: 'high',
      } as const;
      const card = {
        action: 'spawn',
        target: 'codex',
        folder: root,
        effectiveMode: 'plan',
        proposedMode: 'plan',
        options,
        network: false,
        instruction: 'inspect',
        separateLaneSpending: true,
      } as const;
      const beginSpawn = jest.fn((_request: object) => ({
        agentId: 'lane-42',
      }));
      let context: typeof AgentSpawnEnvironment.piCall;
      const executeSpawn = jest.fn(async () => {
        context = AgentSpawnEnvironment.piCall;
        return { agentId: 'lane-42', cli: 'codex', status: 'running' };
      });
      const agent = buildAgentNamespace({
        agentProcessManager: {
          beginSpawn,
          executeSpawn,
          failSpawn: jest.fn(),
          getStatus: () => [],
        },
        cliDetectionService: { detectAll: async () => [] },
        getWorkspaceRoot: () => link,
        readSpawnRoutingPolicy: () => 'enforce',
        getParentLevel: () => 'ask',
        logger: f.deps.logger,
      } as unknown as Parameters<typeof buildAgentNamespace>[0]);
      const readSpawnRoutingPolicy = jest.fn(() => 'enforce');
      const rankForSpawn = jest.fn(async () =>
        ranked
          ? {
              kind: 'chosen',
              executor: { cli: 'codex' },
              facts: {
                laneId: 'codex',
                routeId: 'r',
                phaseId: 'p',
                source: 'pin',
                model: 'unapproved',
              },
            }
          : { kind: 'unavailable' },
      );
      Object.assign(f.deps.ptahAPI, {
        agent,
        route: { readSpawnRoutingPolicy, rankForSpawn },
      });
      const args = {
        ...options,
        task: 'inspect',
        cli: 'codex',
        workingDirectory: '.',
        permission: 'plan',
        network: 'deny',
      };
      const http = await handleMCPRequest(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'ptah_agent_spawn', arguments: args },
          _callerSessionId: 'owner',
          _callerCapability: 'privileged',
          _callerWorkspaceRoot: root,
        },
        f.deps,
      );
      expect(http.result).toMatchObject({ isError: true });
      expect(JSON.stringify(http.result)).toContain('pinReason');
      expect(beginSpawn).not.toHaveBeenCalled();
      readSpawnRoutingPolicy.mockClear();
      rankForSpawn.mockClear();
      Object.assign(f.deps.ptahAPI.route ?? {}, {
        verifyUserPin: () => 'not-named',
      });
      const reply = await f.bridge.call(
        'turn',
        'ptah_agent_spawn',
        args,
        f.controller.signal,
        jest.fn(),
        card,
        lease,
      );
      expect(JSON.stringify(reply)).toContain('lane-42');
      expect(readSpawnRoutingPolicy).toHaveBeenCalledTimes(1);
      expect(rankForSpawn).toHaveBeenCalledTimes(1);
      expect(beginSpawn).toHaveBeenCalledWith(
        expect.objectContaining({ workingDirectory: root }),
      );
      expect(executeSpawn).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          workingDirectory: root,
          cli: 'codex',
          ...options,
          parentSessionId: 'owner',
        }),
      );
      for (const field of ['routingSource', 'route'])
        expect(
          Reflect.get(beginSpawn.mock.calls[0][0] as object, field),
        ).toBeUndefined();
      expect(context?.lease).toBe(lease);
      context?.check();
      expect(lease).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['cancel', 'mode', 'turn'])(
    'keeps the lane ID after a late %s',
    async (change) => {
      const f = fixture();
      const permits = jest.fn(() => true);
      f.change({ ...f.session, permits });
      const spawn = jest.fn(async () => {
        if (change === 'cancel') f.controller.abort();
        else
          f.change({
            ...f.session,
            permits,
            chatMode: change === 'mode' ? 'yolo' : 'ask',
            turnId: change === 'turn' ? 'next' : 'turn',
          });
        permits.mockClear();
        permits.mockImplementation(() => {
          throw new Error('too late');
        });
        return { agentId: 'kept-id', cli: 'codex', status: 'running' };
      });
      Object.assign(f.deps.ptahAPI, { agent: { spawn } });
      const result = await f.bridge.call(
        'turn',
        'ptah_agent_spawn',
        { task: 'inspect', cli: 'codex', permission: 'plan', network: 'deny' },
        f.controller.signal,
        jest.fn(),
        {
          action: 'spawn',
          target: 'codex',
          folder: root,
          effectiveMode: 'plan',
          network: false,
          instruction: 'inspect',
          separateLaneSpending: true,
        },
      );
      expect(permits).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).toMatch(/kept-id.*completed/i);
      expect(spawn).toHaveBeenCalledTimes(1);
    },
  );
  it('dispatches an approved privileged spawn and refuses the same tool without a card', async () => {
    const f = fixture();
    const card = {
      action: 'spawn',
      target: 'codex',
      folder: root,
      effectiveMode: 'plan',
      network: false,
      instruction: 'inspect',
      separateLaneSpending: true,
    } as const;
    const check = jest.fn();
    const spawn = jest.fn(async () => {
      await Promise.resolve();
      const call = AgentSpawnEnvironment.piCall;
      if (!call) throw new Error('Missing Pi dispatch context');
      expect(call.ownerId).toBe('owner');
      expect(call.chatMode).toBe('ask');
      expect(call.card).toStrictEqual(card);
      expect(Object.isFrozen(call.card)).toBe(true);
      check.mockClear();
      call.check();
      expect(check).toHaveBeenCalledTimes(1);
      return { agentId: 'a-9', cli: 'codex', status: 'running' };
    });
    Object.assign(f.deps.ptahAPI, { agent: { spawn } });
    const args = {
      task: 'inspect',
      cli: 'codex',
      permission: 'plan',
      network: 'deny',
    };
    await expect(f.call('ptah_agent_spawn', args)).rejects.toThrow();
    await expect(
      f.call('ptah_agent_spawn', { ...args, card }),
    ).rejects.toThrow();
    await expect(
      f.bridge.call(
        'turn',
        'ptah_agent_spawn',
        args,
        f.controller.signal,
        check,
        { ...card, folder: resolve(root, '..') },
      ),
    ).rejects.toThrow(/external worktrees/);
    expect(spawn).not.toHaveBeenCalled();
    await f.bridge.call(
      'turn',
      'ptah_agent_spawn',
      args,
      f.controller.signal,
      check,
      card,
    );
    expect(AgentSpawnEnvironment.piCall).toBeUndefined();
    expect(spawn).toHaveBeenCalledTimes(1);
  });
  it('surfaces tool failures and suppresses late results after cancellation', async () => {
    const f = fixture();
    f.getErrors.mockRejectedValueOnce(new Error('unavailable'));
    await expect(
      f.call('ptah_get_diagnostics', { severity: 'error' }),
    ).rejects.toThrow();
    f.describe.mockImplementationOnce(async () => {
      f.controller.abort();
      return 'late';
    });
    await expect(
      f.call('ptah_skill_read', { name: 'testing' }),
    ).rejects.toThrow();
  });
  it('refuses cross-root file reads and global memory before service entry', async () => {
    const f = fixture();
    await expect(
      f.call('ptah_get_diagnostics', {
        severity: 'error',
        files: ['/other/index.ts'],
      }),
    ).rejects.toThrow();
    await expect(
      f.call('ptah_memory_search', { query: 'private', global: true }),
    ).rejects.toThrow();
    expect(f.getErrors).not.toHaveBeenCalled();
  });
  it('invalidates cached definitions when live phase, skills or namespaces change', () => {
    const f = fixture();
    const validate = () =>
      f.bridge.validate('turn', 'ptah_skill_read', { name: 'testing' });
    validate();
    f.change({
      ...f.session,
      phaseKind: 'test',
      disallowedTools: ['ptah_skill_read'],
    });
    expect(validate).toThrow(/phase/);
    f.change({ ...f.session, skills: { names: [], read: f.describe } });
    expect(validate).toThrow();
    f.change(f.session);
    validate();
    Object.assign(f.deps, { disabledMcpNamespaces: ['skill'] });
    expect(validate).toThrow();
  });
  it('contains native glob walks in a real root including braces and symlinks', async () => {
    const outer = realpathSync(mkdtempSync(join(tmpdir(), 'pi-glob-')));
    temps.push(outer);
    const workspace = join(outer, 'inside');
    mkdirSync(workspace);
    writeFileSync(join(workspace, 'ok.txt'), 'safe');
    mkdirSync(join(workspace, '[id]'));
    writeFileSync(join(workspace, '[id]', 'found.md'), 'safe');
    symlinkSync(join(workspace, 'gone'), join(workspace, 'deleted.txt'));
    writeFileSync(join(outer, 'private.txt'), 'outside');
    symlinkSync(outer, join(workspace, 'link'));
    symlinkSync(join(outer, 'private.txt'), join(workspace, 'alias.txt'));
    const f = fixture('read-only', workspace);
    const escaped = await f.call('ptah_search_files', {
      pattern: '\\[id\\]/**',
      workspaceRoot: workspace + '/',
    });
    expect(JSON.stringify(escaped)).toContain('found.md');
    const findFiles = jest.fn(async (pattern: string) => {
      const files = [];
      for await (const path of walkGlobMatches(pattern, {
        cwd: workspace,
        dot: false,
        onFailure: jest.fn(),
      }))
        files.push(path);
      return files;
    });
    Object.assign(f.deps.ptahAPI, { search: { findFiles } });
    const http = await handleMCPRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'ptah_search_files',
          arguments: { pattern: join(outer, '*.txt') },
        },
        _callerCapability: 'read-only',
        _callerSessionId: 'owner',
        _callerWorkspaceRoot: workspace,
      },
      f.deps,
    );
    // The HTTP path takes the same glob rule: only a relative glob inside
    // the workspace root is searched.
    expect(JSON.stringify(http.result)).toContain(
      'pattern must be a relative glob inside the workspace root',
    );
    expect(JSON.stringify(http.result)).not.toContain('private.txt');
    expect(findFiles).not.toHaveBeenCalled();
    findFiles.mockClear();
    for (const pattern of [
      join(outer, '*.txt'),
      '../*.txt',
      'C:/other/*',
      '~/secret',
      '!../x',
      '{src,~/x}/*',
      '{src,../other}/*',
      '{src,/tmp}/*',
      'src/{ok,{..,x}}/*',
      '{~,ok}/*',
      '..\\*',
      '\\.\\./*',
    ]) {
      for (const [name, args] of [
        ['ptah_search_files', { pattern }],
        ['ptah_grep', { pattern: 'x', glob: pattern }],
        ['ptah_inspect', { ops: [{ op: 'list', pattern }] }],
        [
          'ptah_inspect',
          { ops: [{ op: 'grep', pattern: 'x', glob: pattern }] },
        ],
      ] as const)
        expect(() => f.bridge.validate('turn', name, args)).toThrow(/glob/);
    }
    await expect(
      f.call('ptah_search_files', { pattern: 'link/*.txt' }),
    ).rejects.toThrow();
    for (const reply of [
      await f.call('ptah_search_files', { pattern: '**/*.{txt,md}' }),
      await f.call('ptah_inspect', {
        ops: [{ op: 'list', pattern: '**/*.txt' }],
      }),
    ]) {
      expect(JSON.stringify(reply)).toContain('ok.txt');
      expect(JSON.stringify(reply)).not.toMatch(/private|alias|link\//);
    }
    expect(findFiles).not.toHaveBeenCalled();
  });
  it('explains plan, ownership, capability and invalid path refusals', async () => {
    const f = fixture('read-only');
    await expect(f.call('ptah_agent_spawn', {})).rejects.toThrow(/read-only/);
    f.change({ ...f.session, chatMode: 'plan' });
    await expect(f.call('ptah_agent_spawn', {})).rejects.toThrow(/plan mode/);
    f.change({ ...f.session, permits: () => false });
    await expect(f.call('ptah_agent_read', { agentId: 'x' })).rejects.toThrow(
      /owned/,
    );
    await expect(
      f.call('ptah_grep', { pattern: 'x', workspaceRoot: '.' }),
    ).rejects.toThrow(/absolute/);
    await expect(
      f.call('ptah_grep', { pattern: 'x', path: 'package.json/child' }),
    ).rejects.toThrow(/directory/);
  });
  it('skips bad skill directories and duplicates while keeping the first enabled skill', () => {
    const source = createNativeSkillSource([
      { name: 'first', directory: root },
      { name: 'first', directory: root },
      { name: 'odd name', directory: root },
      { name: 'gone', directory: join(root, 'missing-dir') },
    ]);
    expect(source.names).toEqual(['first']);
    expect(source.skipped).toHaveLength(3);
  });
  it('reads only a complete regular skill file under an enabled directory', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-skill-'));
    const enabled = createNativeSkillSource([{ name: 'test', directory }]);
    const signal = new AbortController().signal;
    try {
      writeFileSync(join(directory, 'SKILL.md'), 'in scope');
      expect(await enabled.read('test', signal)).toBe('in scope');
      await expect(enabled.read('../other', signal)).rejects.toThrow();
      rmSync(join(directory, 'SKILL.md'));
      writeFileSync(join(directory, 'local.md'), 'linked');
      symlinkSync('local.md', join(directory, 'SKILL.md'));
      expect(await enabled.read('test', signal)).toBe('linked');
      rmSync(join(directory, 'SKILL.md'));
      symlinkSync('/etc/hosts', join(directory, 'SKILL.md'));
      await expect(enabled.read('test', signal)).rejects.toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it('counts the UTF-8 wire envelope including its 36-byte host ID', () => {
    const f = fixture();
    const name = 'ptah_grep';
    const size = Buffer.byteLength(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'x'.repeat(36),
        method: 'tools/call',
        params: { name, arguments: { pattern: 'é' } },
      }),
    );
    for (const delta of [-1, 0, 1]) {
      const args = { pattern: 'é' + 'x'.repeat(1048576 - size + delta) };
      const check = () => f.bridge.validate('turn', name, args);
      if (delta > 0) expect(check).toThrow();
      else expect(check).not.toThrow();
    }
  });
  it('fails closed on missing authority, a replaced binding, stale turn or cancellation', async () => {
    const f = fixture();
    expect(() => f.bridge.validate('old', 'ptah_agent_list', {})).toThrow();
    for (const patch of [
      { port: {} },
      { generation: 2 },
      { sessionId: 'other' },
      { workspaceRoot: '/' },
      { capability: undefined },
    ]) {
      f.change({ ...f.session, ...patch } as NativeToolSession);
      await expect(f.bridge.list()).rejects.toThrow();
    }
    f.change(undefined);
    await expect(f.bridge.list()).rejects.toThrow();
    f.change(f.session);
    f.controller.abort();
    await expect(
      f.call('ptah_skill_read', { name: 'testing' }),
    ).rejects.toThrow();
    expect(f.describe).not.toHaveBeenCalled();
  });

  it.each(['resume', 'message'] as const)(
    'accepts an owned %s in an external worktree but rejects worker-supplied paths',
    async (action) => {
      const f = fixture();
      const folder = realpathSync(mkdtempSync(join(tmpdir(), 'pi-owned-')));
      temps.push(folder);
      const spawn = jest.fn(async () => ({
        agentId: 'owned',
        cli: 'codex',
        status: 'running',
      }));
      const message = jest.fn(async () => ({
        mode: 'queued',
        messageId: 'sent',
      }));
      Object.assign(f.deps.ptahAPI, {
        agent: { spawn, message, resumeRecord: async () => ({ cli: 'codex' }) },
      });
      const manager = {
        previewPiLane: jest.fn().mockResolvedValue({
          action,
          target: 'codex',
          targetId: 'owned',
          folder,
          effectiveMode: 'plan',
          network: false,
          instruction: 'continue',
          separateLaneSpending: true,
        }),
      };
      const name =
        action === 'resume' ? 'ptah_agent_spawn' : 'ptah_agent_message';
      const args =
        action === 'resume'
          ? { task: 'continue', resume_session_id: 'owned' }
          : { agentId: 'owned', message: 'continue' };
      const card = await f.bridge.previewLane('turn', name, args, manager);
      expect(manager.previewPiLane).toHaveBeenCalledWith(
        'owner',
        expect.objectContaining({ action, targetId: 'owned' }),
      );
      const execute = (input: Record<string, unknown>) =>
        f.bridge.call(
          'turn',
          name,
          input,
          f.controller.signal,
          jest.fn(),
          card,
        );
      await expect(
        execute({ ...args, workingDirectory: folder }),
      ).rejects.toThrow(
        action === 'resume' ? /external worktrees/ : /workingDirectory/,
      );
      expect(spawn).not.toHaveBeenCalled();
      expect(message).not.toHaveBeenCalled();
      await execute(args);
      if (action === 'resume')
        expect(spawn).toHaveBeenCalledWith(
          expect.objectContaining({
            workingDirectory: folder,
            resumeSessionId: 'owned',
          }),
          undefined,
        );
      else expect(message).toHaveBeenCalledTimes(1);
    },
  );
});
