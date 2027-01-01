/** Test support for the pi-worker specs: it starts the real worker. Not for product code. */
import 'reflect-metadata';
import type { UtilityProcess } from 'electron';
import { NativeWindowsJobAssigner } from '@ptah-extension/windows-job-native';
import { piProcessFactory } from './pi-isolation';
import { createPiWorkerJobs } from './pi-worker-job';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  realpathSync,
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindPiModel } from '@ptah-extension/auth-providers';
import { preparePiRequest } from './pi-inference';
import { removeWhenReleased } from './pi-test-cleanup';
import {
  PI_SHELL_PREFIX,
  PiChannel,
  type PiHostMessage,
  type PiWorkerMessage,
} from './pi-protocol';

export type Message<T extends PiWorkerMessage['type']> = Extract<
  PiWorkerMessage,
  { type: T }
>;
export const entry = join(__dirname, 'pi-worker.ts');
const windowsJobBinary = join(
  __dirname,
  '../../../../../libs/backend/windows-job-native/build/Release/windows_job.node',
);
export const loaderEnv = {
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
export function launch(factoryEnv?: NodeJS.ProcessEnv) {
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
export function harness(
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
    // A failed check stays the reported error. A cleanup error must not hide it.
    let failure: unknown;
    try {
      check();
    } catch (error) {
      failure = error;
    }
    try {
      // On Windows a killed command can still hold the directory for a moment.
      await removeWhenReleased(scratch);
      if (bundle) await removeWhenReleased(bundle);
    } catch (error) {
      failure ??= error;
    }
    if (failure !== undefined) throw failure;
  };
  return {
    project,
    userHome,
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
export function completion(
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
export function anthropicCall(name: string, args: object, id: string) {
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
export const lookupTool = {
  name: 'ptah_lookup',
  description: 'Look up a fixture.',
  parameters: {
    type: 'object',
    properties: { alias: { type: 'array', items: { type: 'integer' } } },
  },
  deferred: true,
};
