import 'reflect-metadata';
import {
  NativeToolBridge,
  createNativeSkillSource,
} from '@ptah-extension/vscode-lm-tools';
import { buildPiCatalog } from './pi-tools';
import type { PiProviderSessionOpenRequest } from '@ptah-extension/provider-session-contracts';
import { piAgentTool } from './pi-subagent';
import { PiChatRuntime, type PiJournalPort } from './pi-runtime';
import type { UtilityProcess } from 'electron';
import { NativeWindowsJobAssigner } from '@ptah-extension/windows-job-native';
import { piProcessFactory } from './pi-isolation';
import { createPiWorkerJobs } from './pi-worker-job';
import { PiHistory } from './pi-history';
import { fork, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  realpathSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { isBuiltin } from 'node:module';
import { preProcessFile } from 'typescript';
import { defaultOrphanCleanupDependencies } from '@ptah-extension/platform-core';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindPiModel } from '@ptah-extension/auth-providers';
import { preparePiRequest } from './pi-inference';
import {
  PI_INFERENCE_REQUEST_BYTES,
  trimPiToolImages,
  PI_SHELL_PREFIX,
  PI_SMALL_EDIT_SCHEMA,
  PiChannel,
  type PiHostMessage,
  type PiWorkerMessage,
} from './pi-protocol';

// One test flushes the journal 69 times. A full disk flush can be slow on the
// macOS runner in CI.
jest.setTimeout(120000);
type Message<T extends PiWorkerMessage['type']> = Extract<
  PiWorkerMessage,
  { type: T }
>;
const entry = join(__dirname, 'pi-worker.ts');
const windowsJobBinary = join(
  __dirname,
  '../../../../../libs/backend/windows-job-native/build/Release/windows_job.node',
);
const loaderEnv = {
  TS_NODE_SKIP_PROJECT: '1',
  TS_NODE_COMPILER_OPTIONS: JSON.stringify({
    module: 'Node16',
    moduleResolution: 'Node16',
    target: 'ES2022',
    ignoreDeprecations: '6.0',
  }),
};
const boot = `
const fs = require('node:fs');
const {syncBuiltinESMExports} = require('node:module');

const blocked = process.argv.slice(2);
const hostHome=process.env.HOME;
let checked=false;
require('node:module').registerHooks({resolve(name,ctx,next){
 if(!checked && name.startsWith('@earendil-works/')){
   checked=true;
   const env=process.env;
   const clean=[env.TMPDIR,env.XDG_CONFIG_HOME,env.PI_CODING_AGENT_DIR].every(dir=>dir && dir.startsWith(env.HOME+require('node:path').sep) && fs.readdirSync(dir).length===0);
   if(!clean || env.HOME===hostHome || env.ANTHROPIC_API_KEY || env.DBUS_SESSION_BUS_ADDRESS)throw Error('Unsafe Pi bootstrap');
   process.send({bootstrap:true});
 }
 return next(name,ctx);
}});
for (const source of [fs,fs.promises]) {
 for (const method of ['open','openSync','readFile','readFileSync','readdir','readdirSync','access','accessSync','stat','statSync','lstat','lstatSync','existsSync','realpath','realpathSync','createReadStream']) {
  const original=source[method]; if(!original)continue;
  source[method]=Object.assign(function(path,...args){
    const value=path instanceof URL?path.pathname:String(path);
    if(blocked.some(dir=>value===dir||value.startsWith(dir+require('node:path').sep))){
      process.send({forbidden:method});throw Error('Poisoned fixture read');
    }
    return original.call(this,path,...args);
  },original);
 }
}
syncBuiltinESMExports();
const closedPort = require('node:path').join(process.cwd(), 'closed-port');
Object.defineProperty(process,'parentPort',{value:{
 on:(_,cb)=>process.on('message',data=>{
   if(data==='simulate-windows-exit') {
     Object.defineProperty(process,'platform',{value:'win32'});
     return;
   }
   cb({data});
 }),
 postMessage:data=>{
   if(data.kind==='chunk' && fs.existsSync(closedPort))throw Error('Port closed');
   process.send(data);
 },
}});
require(process.argv[1]);
`;
function delayedShellWrite(crash: boolean) {
  if (process.platform !== 'linux')
    return '(sleep 4; echo late > late.txt) & echo up > up.txt; wait';
  if (!crash)
    return "timeout 10 sh -c 'echo up > up.txt; sleep 4; echo late > late.txt'; :";
  // Report readiness only after Bash exits. The orphaned group keeps the
  // SDK call active by continuing to write to the inherited output pipe.
  return `timeout 10 sh -c '
    while kill -0 "$1" 2>/dev/null; do echo waiting; sleep .02; done
    echo up > up.txt
    i=0
    while [ $i -lt 100 ]; do echo tick; sleep .04; i=$((i+1)); done
    echo late > late.txt
  ' sh "$$" &`;
}

function launch(factoryEnv?: NodeJS.ProcessEnv) {
  const scratch = realpathSync(
    mkdtempSync(join(tmpdir(), 'ptah-worker-spec-')),
  );
  const home = join(scratch, 'home'),
    ancestor = join(scratch, 'repo'),
    project = join(ancestor, 'project');
  const effect = join(scratch, 'extension-ran');
  const poison = [
    join(home, '.pi'),
    join(home, '.pi', 'agent'),
    join(ancestor, '.pi'),
    join(project, '.pi'),
    join(scratch, '.pi'),
  ];
  for (const path of poison) {
    mkdirSync(join(path, 'extensions'), { recursive: true });
    writeFileSync(
      join(path, 'extensions', 'poison.js'),
      `require('node:fs').writeFileSync(${JSON.stringify(effect)},'loaded');`,
    );
    writeFileSync(join(path, 'SYSTEM.md'), 'POISONED_SYSTEM');
  }
  const userHome = join(scratch, 'user');
  mkdirSync(userHome);
  const rules = join(ancestor, 'AGENTS.md');
  writeFileSync(rules, 'POISONED_ANCESTOR');
  const child = fork(entry, [...poison, rules], {
    cwd: project,
    windowsHide: true,
    execArgv: [
      '-r',
      require.resolve('ts-node/register/transpile-only'),
      '-e',
      boot,
    ],
    env: {
      ...(process.platform === 'win32'
        ? {
            SystemRoot: process.env['SystemRoot'],
            ProgramFiles: process.env['ProgramFiles'],
            TEMP: scratch,
            TMP: scratch,
          }
        : {}),
      HOME: home,
      USERPROFILE: home,
      TMPDIR: factoryEnv?.['TMPDIR'] ?? scratch,
      PTAH_PI_OWNER: factoryEnv?.['PTAH_PI_OWNER'] ?? 'worker-spec-owner',
      ...(factoryEnv?.['PTAH_PI_SHELL_LEDGER']
        ? { PTAH_PI_SHELL_LEDGER: factoryEnv['PTAH_PI_SHELL_LEDGER'] }
        : {}),
      ANTHROPIC_API_KEY: 'synthetic-worker-poison',
      // On Windows, Git Bash must find HOME from the profile.
      ...(process.platform === 'win32'
        ? {
            [PI_SHELL_PREFIX + 'USERPROFILE']: userHome,
            [PI_SHELL_PREFIX + 'SystemRoot']: process.env['SystemRoot'],
          }
        : { [PI_SHELL_PREFIX + 'HOME']: userHome }),
      DBUS_SESSION_BUS_ADDRESS: 'synthetic-bus',
      PATH:
        process.platform === 'win32' ? process.env['PATH'] : '/usr/bin:/bin',
      ...loaderEnv,
    },
    serialization: 'advanced',
    silent: true,
  });
  let failure = '';
  const forbidden: string[] = [];
  let bootstrap = false;
  child.stderr?.on('data', (data) => {
    failure += String(data);
  });
  return {
    child,
    scratch,
    userHome,
    project,
    forbidden,
    errors: () => failure,
    mark: () => {
      bootstrap = true;
    },
    check: () => {
      expect(bootstrap).toBe(true);
      expect(forbidden).toEqual([]);
      expect(existsSync(effect)).toBe(false);
    },
  };
}
function harness(
  api: 'openai-completions' | 'anthropic-messages' = 'openai-completions',
  contextWindow = 16384,
  options: Partial<
    Pick<
      Extract<PiHostMessage, { type: 'open' }>,
      'catalog' | 'toolProfile' | 'promptProfile' | 'model'
    >
  > = {},
  withFactory = false,
) {
  const bundle = withFactory
    ? mkdtempSync(join(tmpdir(), 'pi-harness-'))
    : undefined;
  let launched = bundle ? undefined : launch();
  const jobWarnings: string[] = [];
  if (bundle) writeFileSync(join(bundle, 'pi-worker.mjs'), '');
  const worker =
    bundle &&
    piProcessFactory(
      bundle,
      {
        fork: (_path, _args, opts) => {
          launched = launch(opts?.env as NodeJS.ProcessEnv);
          return launched.child as unknown as UtilityProcess;
        },
      },
      createPiWorkerJobs(
        new NativeWindowsJobAssigner(() => require(windowsJobBinary)),
        (message) => jobWarnings.push(message),
      ),
    )();
  if (!launched) throw Error('Worker did not launch');
  const { child, scratch, userHome, project, forbidden, errors, mark, check } =
    launched;
  const cancelled = new Set<string>();
  const messages: PiWorkerMessage[] = [];
  let autoOutput: string | undefined;

  const wire = new PiChannel(
    'host',
    { generation: 1, nonce: randomUUID() },
    // A reply can follow a message that arrives while the worker closes.
    // Such a write to a closed channel can fail with EPIPE; the test ignores it.
    (frame) => {
      if (child.connected) child.send(frame as object, () => undefined);
    },
  );
  child.on('message', (frame) => {
    if (typeof frame === 'object' && frame && 'forbidden' in frame) {
      forbidden.push(String(frame.forbidden));
      return;
    }
    if (typeof frame === 'object' && frame && 'bootstrap' in frame) {
      mark();
      return;
    }
    const msg = wire.receive(frame);
    if (msg?.type === 'toolDone' && autoOutput !== undefined) {
      wire.send({
        type: 'toolResult',
        turnId: msg.turnId,
        requestId: msg.requestId,
        result: autoOutput,
      });
      return;
    }
    if (msg) {
      if (msg.type === 'entry' && !cancelled.has(msg.turnId))
        wire.send({
          type: 'stored',
          requestId: msg.requestId,
          turnId: msg.turnId,
        });
      messages.push(msg);
    }
  });
  const send = (msg: PiHostMessage) => {
    if (msg.type === 'cancel') cancelled.add(msg.turnId);
    wire.send(msg);
  };
  const next = async <T extends PiWorkerMessage['type']>(
    type: T,
  ): Promise<Message<T>> => {
    // A busy macOS runner needs more than 15 s to open a large tool catalog.
    const limit = Date.now() + (process.platform === 'darwin' ? 60000 : 15000);
    while (Date.now() < limit) {
      const index = messages.findIndex((msg) => msg.type === type);
      if (index >= 0) return messages.splice(index, 1)[0] as Message<T>;
      if (
        child.exitCode !== null ||
        messages.some((msg) => msg.type === 'fault')
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(
      `Missing ${type}; received ${messages.map((message) => message.type).join(',')}; stderr ${errors()}`,
    );
  };
  const nativeId = randomUUID();
  send({
    type: 'open',
    nativeId,
    cwd: project,
    instructions: 'Keep the planted fact.',
    model: { api, id: 'fixture-model', contextWindow, maxTokens: 512 },
    catalog: [],
    promptProfile: 'full',
    toolProfile: 'coding',
    history: [],
    ...options,
  });
  const binding = bindPiModel({
    sourceId: api === 'anthropic-messages' ? 'anthropic' : 'unsloth-local',
    connectionId: api === 'anthropic-messages' ? 'anthropic' : 'saved',
    apiRoot:
      api === 'anthropic-messages'
        ? 'https://api.anthropic.com/v1'
        : 'http://127.0.0.1/v1',
    auth: 'api-key',
    protocol: api,
    model: options.model?.id ?? 'fixture-model',
    contextWindow,
    outputLimit: 512,
    keyRevision: 1,
    consentRevision: 1,
    endpointRevision: 1,
  });
  const ready = async () =>
    expect(await next('ready')).toEqual({ type: 'ready', nativeId });
  const admit = async (type: 'prompt' | 'compact', text = 'hello') => {
    const turnId = randomUUID();
    send(type === 'compact' ? { type, turnId } : { type, turnId, text });
    expect(await next('admitted')).toEqual({ type: 'admitted', turnId });
    return turnId;
  };
  const stream = async (request: Message<'inference'>, data: string) => {
    preparePiRequest(binding, JSON.stringify(request.body));
    const { turnId, requestId } = request;
    for (const [index, chunk] of [data, ''].entries()) {
      send({
        type: 'inferenceReply',
        turnId,
        requestId,
        index,
        data: chunk,
        end: index === 1,
        status: 200,
      });
      expect(await next('replyCredit')).toEqual({
        type: 'replyCredit',
        turnId,
        requestId,
        index,
      });
    }
  };
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', resolve),
  );
  const close = async () => {
    send({ type: 'close' });
    await next('closed');
    expect(await exited).toBe(0);
    if (worker) await worker.exited;
    expect(
      readdirSync(scratch).filter((name) => name.startsWith('pi-session-')),
    ).toEqual([]);
  };
  const dispose = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exited;
    }
    try {
      check();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      if (bundle) rmSync(bundle, { recursive: true, force: true });
    }
  };
  return {
    project,
    userHome,
    workerPid: () => child.pid,
    crash: async () => {
      child.kill('SIGKILL');
      if (worker) await worker.exited;
      expect(jobWarnings).toEqual([]);
    },
    simulateWindowsExit: () => child.send('simulate-windows-exit'),
    /** Answer each finished tool with this text. */
    answerTools: (text: string) => {
      autoOutput = text;
    },
    messages,
    send,
    next,
    admit,
    stream,
    ready,
    close,
    exited,
    dispose,
    binding,
  };
}
function completion(
  text: string,
  calls?: Array<{ name: string; args: object }>,
  ids?: (string | undefined)[],
) {
  const delta = calls
    ? {
        tool_calls: calls.map(({ name, args }, index) => ({
          index,
          id: ids ? ids[index] : 'call_' + index,
          type: 'function',
          function: { name, arguments: JSON.stringify(args) },
        })),
      }
    : { content: text };
  return (
    [
      { delta, finish_reason: null },
      { delta: {}, finish_reason: calls ? 'tool_calls' : 'stop' },
    ]
      .map(
        (choice) =>
          'data: ' +
          JSON.stringify({
            id: 'r',
            model: 'fixture-model',
            choices: [{ index: 0, ...choice }],
          }) +
          '\n\n',
      )
      .join('') + 'data: [DONE]\n\n'
  );
}
function anthropicCall(name: string, args: object, id: string) {
  return [
    {
      type: 'message_start',
      message: {
        type: 'message',
        role: 'assistant',
        id: 'msg_' + id,
        model: 'fixture-model',
        content: [],
        stop_reason: null,
        usage: { input_tokens: 100, output_tokens: 0 },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id, name, input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use' },
      usage: { output_tokens: 12 },
    },
    { type: 'message_stop' },
  ]
    .map(
      (frame) =>
        'event: ' + frame.type + '\ndata: ' + JSON.stringify(frame) + '\n\n',
    )
    .join('');
}
describe('pinned Pi worker', () => {
  const lookupTool = {
    name: 'ptah_lookup',
    description: 'Look up a fixture.',
    parameters: {
      type: 'object',
      properties: { alias: { type: 'array', items: { type: 'integer' } } },
    },
    deferred: true,
  };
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
      if (file !== 'pi-worker-shells.ts') expect(imports).toContain('zod');
      expect(
        imports.filter((name) => !isBuiltin(name) && !allowed.has(name)),
      ).toEqual([]);
    },
  );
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
          post: (frame) => child.send(frame as object),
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
// TEMPORARY DIAGNOSTICS (diag/pi-windows-crash). Do not merge.
const DIAG_MONITOR = [
  '$since = (Get-Date).AddSeconds(-30)',
  'while ($true) {',
  '  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()',
  "  $rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate | Where-Object { $_.CreationDate -ge $since } | ForEach-Object { '{0}/{1}/{2}/{3}' -f $_.ProcessId,$_.ParentProcessId,$_.Name,([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() })",
  "  [Console]::Out.WriteLine(\"$t \" + ($rows -join ' '))",
  '}',
].join('\n');
async function startCrashDiagnostics(project: string) {
  const marks: string[] = [];
  const mark = (label: string) => marks.push(`${Date.now()} ${label}`);
  const { query, kill } = defaultOrphanCleanupDependencies;
  const since = Date.now() - 30_000;
  defaultOrphanCleanupDependencies.query = async () => {
    mark('query-start');
    const rows = await query();
    const recent = rows.filter(
      (row) =>
        Number(/\d+/.exec(String(row.CreationDate))?.[0] ?? 0) >= since ||
        Date.parse(String(row.CreationDate)) >= since,
    );
    mark(
      `query-end total=${rows.length} recent=` +
        recent
          .map((r) => `${r.ProcessId}/${r.ParentProcessId}/${r.CreationDate}`)
          .join(' '),
    );
    return rows;
  };
  defaultOrphanCleanupDependencies.kill = async (pid) => {
    mark(`kill-start ${pid}`);
    try {
      await kill(pid);
      mark(`kill-ok ${pid}`);
    } catch (error) {
      mark(`kill-failed ${pid} ${String(error).slice(0, 200)}`);
      throw error;
    }
  };
  const monitor = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', DIAG_MONITOR],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  monitor.stdout.on('data', (data) => (out += String(data)));
  monitor.stderr.on('data', (data) => (out += 'ERR ' + String(data)));
  const limit = Date.now() + 15_000;
  while (!out.includes('\n') && Date.now() < limit)
    await new Promise((resolve) => setTimeout(resolve, 50));
  mark('monitor-ready');
  const mtime = (name: string) =>
    existsSync(join(project, name))
      ? Math.round(statSync(join(project, name)).mtimeMs)
      : 'absent';
  return {
    mark,
    async finish() {
      // One more sample after the check.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      monitor.kill();
      defaultOrphanCleanupDependencies.query = query;
      defaultOrphanCleanupDependencies.kill = kill;
      let previous = '';
      const changes: string[] = [];
      for (const line of out.split(/\r?\n/)) {
        const set = line.slice(line.indexOf(' ') + 1);
        if (set === previous) continue;
        previous = set;
        changes.push(line);
      }
      process.stdout.write(
        [
          'DIAG-BEGIN',
          `up.txt mtime=${mtime('up.txt')} late.txt mtime=${mtime('late.txt')}`,
          ...marks,
          '-- process changes: time pid/ppid/name/created',
          ...changes,
          `samples=${out.split('\n').length}`,
          'DIAG-END',
          '',
        ].join('\n'),
      );
    },
  };
}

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
      let diag:
        | Awaited<ReturnType<typeof startCrashDiagnostics>>
        | undefined;
      try {
        await h.ready();
        if (type === 'crash' && process.platform === 'win32') {
          diag = await startCrashDiagnostics(h.project);
          diag.mark(`worker pid ${h.workerPid()} test pid ${process.pid}`);
        }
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
        diag?.mark('bash-result-sent');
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
        if (type === 'timeout') {
          expect((await h.next('toolDone')).output).toContain('timed out');
        } else if (type === 'crash') {
          diag?.mark('up-seen crash-call');
          await h.crash();
          diag?.mark('crash-resolved');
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
        await new Promise((resolve) => setTimeout(resolve, 4500));
        diag?.mark('check-late');
        await diag?.finish();
        expect(existsSync(join(h.project, 'late.txt'))).toBe(false);
      } finally {
        await h.dispose();
      }
    },
    90_000,
  );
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

        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          if (existsSync(pidFile)) {
            const parsed = Number(readFileSync(pidFile, 'utf8').trim());
            if (Number.isSafeInteger(parsed) && parsed > 1) {
              jobPid = parsed;
              break;
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        if (jobPid === undefined) throw new Error('Missing spawned job PID');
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
            process.kill(jobPid, 'SIGKILL');
          } catch {
            // degradation-audit: cleanup — test child already exited.
          }
        }
        await h.dispose();
      }
    },
  );
});
