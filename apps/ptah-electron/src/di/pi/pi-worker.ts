import { ownedBashOperations } from './pi-worker-shells';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AgentSession,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import {
  validPiCatalogEntry,
  PiChannel,
  localToolStream,
  piAddressFromOpen,
  preparePiBootstrap,
  piEnvironment,
  piShellEnvironment,
  PI_SMALL_EDIT_SCHEMA,
  PI_CHUNK_BYTES,
  PI_TOOL_OUTPUT_CHARS,
  PI_CREDITS,
  PI_INFERENCE_REQUEST_BYTES,
  trimPiToolImages,
  type PiHostMessage,
  type PiOpenMessage,
  type PiWorkerMessage,
} from './pi-protocol';

const port = process.parentPort;
if (!port) throw new Error('Pi worker requires an Electron parent port');
preparePiBootstrap(process.env);
const shellOwner = process.env['PTAH_PI_OWNER'] ?? randomUUID();
const shellLedger = process.env['PTAH_PI_SHELL_LEDGER'];
const root = mkdtempSync(join(tmpdir(), 'pi-session-'));
const env = piEnvironment(root);
const shellEnv = piShellEnvironment(env, process.env);
for (const directory of ['agent', 'tmp', 'config', 'cache'])
  mkdirSync(join(root, directory), { mode: 0o700 });
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, env);
process.chdir(root);
process.once('exit', () => {
  process.chdir(join(root, '..'));
  rmSync(root, { recursive: true, force: true });
});
globalThis.fetch = async () => {
  throw new Error('External fetch disabled');
};

const provider = 'ptah-relay';
const marker = 'ptah-inert-marker';
const origin = 'https://pi.invalid';
const object = z.record(z.string(), z.json());
const refused = () => new Error('Pi host refused the request');
let catalogRuntime:
  | {
      sdk: Sdk;
      mcp: typeof import('@earendil-works/pi-mcp');
      open: PiOpenMessage;
    }
  | undefined;
type Reply = Extract<
  PiHostMessage,
  { type: 'toolResult' | 'inferenceReply' | 'refused' | 'stored' }
>;
interface Pending {
  accept(reply: Reply): void;
  reject(): void;
}
interface Turn {
  kind: 'prompt' | 'compact';
  id: string;
  abort: AbortController;
  failed: boolean;
  finalReason?: string;
  writes: Promise<void>;
  reserved: number;
  inference?: string;
  overCapacity?: boolean;
  duplicateToolId?: boolean;
  steering: boolean;
  rawArgs: Map<string, unknown>;
  calls: Map<string, Pending>;
  changed: EventEmitter;
}
let channel: PiChannel<'worker'> | undefined;
let session: AgentSession | undefined;
let unsubscribe: (() => void) | undefined;
let opened = false;
let closed = false;
/** A failed send is fatal: from here only exitWorker ends the process. */
let exiting = false;
let turn: Turn | undefined;
let lastSettledId: string | undefined;

type TextUpdate = Extract<PiWorkerMessage, { type: 'event' }>;
let pendingText: TextUpdate | undefined;
let textTimer: ReturnType<typeof setTimeout> | undefined;
function flushText() {
  clearTimeout(textTimer);
  const message = pendingText;
  pendingText = undefined;
  if (message) transmit(message);
}
// The chat view keeps a limited number of updates. One update per token would
// push the tool calls of a long turn out of it.
function sendText(message: TextUpdate) {
  const last = pendingText;
  if (
    last?.event === message.event &&
    last.turnId === message.turnId &&
    last.itemId === message.itemId &&
    last.text.length + message.text.length <= PI_CHUNK_BYTES / 4
  ) {
    last.text += message.text;
    return;
  }
  flushText();
  pendingText = message;
  textTimer = setTimeout(flushText, 100);
}
function send(message: PiWorkerMessage) {
  // Text always arrives before the work that follows it.
  flushText();
  transmit(message);
}
function transmit(message: PiWorkerMessage) {
  if (!channel) throw new Error('Missing Pi channel');
  if (exiting) return;
  try {
    channel.send(message);
  } catch {
    // degradation-audit: reported — worker exit reports a channel that cannot safely carry another record.
    exitWorker(1);
  }
}
function active(): Turn {
  if (!turn || closed || turn.duplicateToolId || turn.abort.signal.aborted)
    throw refused();
  return turn;
}
function release(owner: Turn, requestId: string) {
  if (owner.inference === requestId) owner.inference = undefined;
  if (owner.calls.delete(requestId)) owner.changed.emit('release');
}
// SessionManager appends model and thinking settings during open. Keep them
// with the next turn and acknowledge each new leaf before allowing effects.
let persisted = 0;
async function reserve(owner: Turn, kind: 'entry' | 'invoke' | 'inference') {
  while (
    owner.calls.size + owner.reserved >= PI_CREDITS ||
    (kind === 'inference' && owner.inference)
  ) {
    await once(owner.changed, 'release');
  }
  if (
    closed ||
    owner !== turn ||
    (kind !== 'entry' && owner.abort.signal.aborted)
  )
    throw refused();
  const id = randomUUID();
  owner.reserved++;
  if (kind === 'inference') owner.inference = id;
  return id;
}
function register(owner: Turn, id: string, call: Pending) {
  owner.reserved--;
  if (owner.abort.signal.aborted || closed) {
    call.reject();
    return false;
  }
  owner.calls.set(id, call);
  return true;
}
function flushEntries(owner: Turn) {
  owner.writes = owner.writes.then(async () => {
    if (!session || closed) throw refused();
    const manager = session.sessionManager;
    if (manager.getEntryCount() === persisted) return;
    for (const raw of manager.getEntries().slice(persisted)) {
      const entry = object.parse(JSON.parse(JSON.stringify(raw)));
      // Keep binary tool output in the live SDK context only. The journal
      // replays tool results as text, including after a model switch.
      const message = entry['message'];
      if (
        message &&
        typeof message === 'object' &&
        !Array.isArray(message) &&
        message['role'] === 'toolResult' &&
        Array.isArray(message['content'])
      ) {
        message['content'] = message['content'].map((part) =>
          part &&
          typeof part === 'object' &&
          !Array.isArray(part) &&
          part['type'] === 'image'
            ? { type: 'text', text: '[Tool image omitted from history]' }
            : part,
        );
      }
      const requestId = await reserve(owner, 'entry');
      await new Promise<void>((resolve, reject) => {
        register(owner, requestId, {
          accept(reply) {
            release(owner, requestId);
            if (reply.type === 'stored') resolve();
            else reject(refused());
          },
          reject: () =>
            owner.abort.signal.aborted ? resolve() : reject(refused()),
        });
        // Cancel releases the waiter locally. The host still drains entries in order.
        send({ type: 'entry', turnId: owner.id, requestId, entry });
      });
      persisted++;
    }
  });
  return owner.writes;
}
/** An approved Pi tool. It keeps its host credit until the host has its output. */
class RunningTool {
  requestId?: string;
  readonly stop = new AbortController();
  private settle?: { resolve(text: string): void; reject(): void };
  accept(reply: Reply) {
    // Before the output is sent, a reply can only be a time limit.
    if (reply.type === 'toolResult' && this.settle)
      this.settle.resolve(String(reply.result));
    else this.reject();
  }
  reject() {
    this.stop.abort();
    this.settle?.reject();
  }
  /** The host returns the output without stored keys. Only that copy is used. */
  report(owner: Turn, output: string, isError: boolean) {
    const requestId = this.requestId;
    if (!requestId || this.stop.signal.aborted || active() !== owner)
      throw refused();
    return new Promise<string>((resolve, reject) => {
      this.settle = { resolve, reject: () => reject(refused()) };
      send({
        type: 'toolDone',
        turnId: owner.id,
        requestId,
        output: output.slice(-PI_TOOL_OUTPUT_CHARS),
        isError,
      });
    });
  }
}
async function invoke(name: string, id: string, running?: RunningTool) {
  const owner = active();
  if (owner.kind !== 'prompt') throw refused();
  const parsed = object.parse(owner.rawArgs.get(id));
  await flushEntries(owner);
  const requestId = await reserve(owner, 'invoke');
  const result = await new Promise<Extract<Reply, { type: 'toolResult' }>>(
    (resolve, reject) => {
      if (
        !register(owner, requestId, {
          accept(reply) {
            if (running && !running.requestId && reply.type === 'toolResult') {
              running.requestId = requestId;
              resolve(reply);
              return;
            }
            release(owner, requestId);
            if (running?.requestId) running.accept(reply);
            else if (reply.type === 'toolResult') resolve(reply);
            else
              reject(
                reply.type === 'refused' && reply.reason
                  ? new Error(reply.reason)
                  : refused(),
              );
          },
          reject: () => {
            running?.reject();
            reject(refused());
          },
        })
      )
        return;
      send({ type: 'invoke', turnId: owner.id, requestId, name, args: parsed });
    },
  );
  return result;
}
async function proxy(name: string, id: string) {
  const { result, images } = await invoke(name, id);
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  return {
    content: [
      { type: 'text' as const, text },
      ...(images ?? []).map((image) => ({ type: 'image' as const, ...image })),
    ],
    details: undefined,
  };
}
const approvedTool = z.union([
  z.strictObject({ path: z.string() }),
  z.strictObject({ cwd: z.string(), timeout: z.number() }),
]);
const flatEdit = z.strictObject({
  path: z.string(),
  oldText: z.string(),
  newText: z.string(),
});
type ToolContext = Parameters<ToolDefinition['execute']>[4];
function nativeTool(sdk: Sdk, name: string, cwd: string): ToolDefinition {
  // Each SDK definition has its own argument type. The host checked the values.
  const define: Record<string, () => unknown> = {
    read: () => sdk.createReadToolDefinition(cwd),
    edit: () => sdk.createEditToolDefinition(cwd),
    write: () => sdk.createWriteToolDefinition(cwd),
    bash: () =>
      sdk.createBashToolDefinition(cwd, {
        exposeSessionEnvironment: false,
        ...(process.platform !== 'win32' && {
          operations: ownedBashOperations(
            sdk.createLocalBashOperations(),
            shellOwner,
            root,
            shellLedger,
          ),
        }),
        // The SDK session itself runs in the scratch folder.
        spawnHook: (spawn) => ({
          ...spawn,
          cwd,
          env: { ...shellEnv, PTAH_PI_OWNER: shellOwner },
        }),
      }),
  };
  const make = define[name];
  if (!make) throw refused();
  return make() as ToolDefinition;
}
/** Ask the host first, then let Pi's own tool do the work. */
async function runNative(
  sdk: Sdk,
  name: string,
  id: string,
  signal: AbortSignal | undefined,
  context: ToolContext,
) {
  const owner = active();
  const raw = object.parse(owner.rawArgs.get(id));
  const running = new RunningTool();
  const { result: reply } = await invoke(name, id, running);
  let output: string;
  let isError: boolean;
  try {
    const approved = approvedTool.parse(
      typeof reply === 'string' ? JSON.parse(reply) : reply,
    );
    const flat = name === 'edit' ? flatEdit.safeParse(raw) : undefined;
    const args = flat?.success
      ? { edits: [{ oldText: flat.data.oldText, newText: flat.data.newText }] }
      : raw;
    const result = await nativeTool(
      sdk,
      name,
      'cwd' in approved ? approved.cwd : root,
    ).execute(
      id,
      {
        ...args,
        ...('path' in approved
          ? { path: approved.path }
          : { timeout: approved.timeout }),
      },
      AbortSignal.any([running.stop.signal, ...(signal ? [signal] : [])]),
      undefined,
      context,
    );
    output = result.content
      .map((part) =>
        part.type === 'text' ? part.text : '[Image content is not supported]',
      )
      .join('\n');
    isError = 'isError' in result && result.isError === true;
  } catch (error) {
    // degradation-audit: reported — return the native tool failure through the host approval channel.
    output = error instanceof Error ? error.message : 'Tool failed';
    isError = true;
  }
  const text = await running.report(owner, output, isError);
  if (isError) throw new Error(text);
  return { content: [{ type: 'text' as const, text }], details: undefined };
}
function relayFetch(open: PiOpenMessage): typeof fetch {
  const used = new Set<string>();
  for (const entry of open.history) {
    const message = entry['message'];
    if (!message || typeof message !== 'object' || Array.isArray(message))
      continue;
    if (message['role'] === 'assistant' && Array.isArray(message['content'])) {
      for (const part of message['content'])
        if (
          part &&
          typeof part === 'object' &&
          !Array.isArray(part) &&
          part['type'] === 'toolCall' &&
          typeof part['id'] === 'string'
        )
          used.add(part['id']);
    }
  }
  return async (input, init) => {
    const owner = active();
    const request = new Request(input, init);
    const url = new URL(request.url);
    const path =
      open.model.api === 'openai-completions'
        ? '/v1/chat/completions'
        : '/v1/messages';
    if (
      request.method !== 'POST' ||
      url.origin !== origin ||
      url.pathname !== path
    )
      throw refused();
    const openai = open.model.api === 'openai-completions';
    if (
      request.headers.get('authorization') !==
        (openai ? 'Bearer ' + marker : null) ||
      request.headers.get('x-api-key') !== (openai ? null : marker)
    )
      throw refused();
    const raw = await request.text();
    if (active() !== owner) throw refused();
    const parsed: unknown = JSON.parse(raw);
    const bytes = trimPiToolImages(
      parsed,
      Buffer.byteLength(raw),
      (size) => size <= PI_INFERENCE_REQUEST_BYTES,
    );
    if (bytes > PI_INFERENCE_REQUEST_BYTES) {
      owner.overCapacity = owner.failed = true;
      throw new Error('over-capacity');
    }
    const body = object.parse(parsed);
    if (body['model'] !== open.model.id || body['stream'] !== true)
      throw refused();
    await flushEntries(owner);
    const requestId = await reserve(owner, 'inference');
    const ids = { turnId: owner.id, requestId };
    return new Promise<Response>((resolve, reject) => {
      let controller: ReadableStreamDefaultController<Uint8Array>;
      const normalize = openai ? localToolStream(used) : undefined;
      let expected = 0;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
      });
      // The provider parser may finish at [DONE], before the transport end.
      let consumed = false;
      const fail = () => {
        owner.failed = true;
        release(owner, requestId);
        controller.error(refused());
        reject(refused());
      };
      if (
        !register(owner, requestId, {
          reject: fail,
          accept(reply) {
            if (reply.type !== 'inferenceReply' || reply.index !== expected) {
              fail();
              return;
            }
            if (expected++ === 0)
              resolve(
                new Response(stream, {
                  status: reply.status,
                  headers: { 'content-type': 'text/event-stream' },
                }),
              );
            if (!consumed) {
              let data = reply.data;
              try {
                if (normalize && data) data = normalize(data);
              } catch {
                // degradation-audit: reported — fail() errors the response stream and rejects the inference request.
                fail();
                return;
              }
              try {
                if (data) controller.enqueue(Buffer.from(data));
                if (reply.end) controller.close();
              } catch {
                // degradation-audit: optional-capability — The response stream was already consumed or closed.
                consumed = true;
              }
            }
            // Not send(): one credit follows each model chunk, and a flush here
            // would undo the grouping of text updates.
            transmit({ type: 'replyCredit', ...ids, index: reply.index });
            if (reply.end) release(owner, requestId);
          },
        })
      )
        return;
      send({
        type: 'inference',
        ...ids,
        body,
        ...(session?.isCompacting ? { compaction: true as const } : {}),
      });
    });
  };
}
type Sdk = typeof import('@earendil-works/pi-coding-agent');
const approvedSearch = z.strictObject({
  query: z.string().trim().min(1).max(512),
  limit: z.number().int().min(1).max(16).optional(),
});
async function resources(sdk: Sdk, open: PiOpenMessage, agentDir: string) {
  const settingsManager = sdk.SettingsManager.inMemory(
    {
      defaultProjectTrust: 'never',
      defaultTools: open.toolProfile === 'disabled' ? [] : ['+tool_search'],
      packages: [],
      cacheWarming: 'off',
      enableAnalytics: false,
      retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } },
      compaction: {
        enabled: true,
        keepRecentTokens: Math.min(
          2048,
          Math.floor(open.model.contextWindow / 8),
        ),
        reserveTokens: Math.min(4096, Math.floor(open.model.contextWindow / 4)),
      },
    },
    { projectTrusted: false },
  );
  const loader = new sdk.DefaultResourceLoader({
    cwd: root,
    agentDir,
    settingsManager,
    noExtensions: true,
    noContextFiles: true,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    extensionFactories: [
      (pi) => {
        if (open.toolProfile !== 'disabled')
          sdk.createToolSearchExtension()({
            ...pi,
            registerTool: (tool) =>
              pi.registerTool({
                ...tool,
                description:
                  'Find and load matching deferred tools for the next call.',
                async execute(id, args, signal, update, context) {
                  const { result } = await invoke('tool_search', id);
                  const approved = approvedSearch.parse(
                    typeof result === 'string' ? JSON.parse(result) : result,
                  );
                  signal?.throwIfAborted();
                  return tool.execute(
                    id,
                    approved as typeof args,
                    signal,
                    update,
                    context,
                  );
                },
              }),
          });
        pi.on('session_before_compact', (event) =>
          event.willRetry ? { cancel: true } : undefined,
        );
        pi.on('before_agent_start', (event) => {
          event.systemPromptOptions.cwd = open.cwd;
        });
      },
    ],
    disabledBuiltinExtensions: ['mcp'],
    systemPrompt: 'Ptah',
    systemPromptOverride: () =>
      open.instructions || 'You are a coding assistant running inside Ptah.',
    appendSystemPrompt: [],
  });
  await loader.reload();
  return { loader, settingsManager };
}
async function createRelayModel(
  sdk: Sdk,
  ai: typeof import('@earendil-works/pi-ai/compat'),
  open: PiOpenMessage,
  agentDir: string,
) {
  const runtime = await sdk.ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: null,
    modelsStorePath: join(agentDir, 'models-cache'),
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const { api } = open.model;
  const fetch = relayFetch(open);
  runtime.registerProvider(provider, {
    api,
    baseUrl: api === 'openai-completions' ? origin + '/v1' : origin,
    apiKey: marker,
    models: [
      {
        ...open.model,
        name: open.model.id,
        input: open.model.images ? ['text', 'image'] : ['text'],
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        compat:
          api === 'anthropic-messages'
            ? { supportsEagerToolInputStreaming: false }
            : { supportsStore: false, maxTokensField: 'max_tokens' },
      },
    ],
    streamSimple: (model, context, options) => {
      const owner = active();
      if (
        model.id !== open.model.id ||
        model.provider !== provider ||
        model.api !== api
      )
        throw refused();
      return ai.streamSimple(model, context, {
        apiKey: marker,
        fetch,
        signal: owner.abort.signal,
        maxRetries: 0,
        cacheRetention: 'none',
        maxTokens: Math.min(
          options?.maxTokens ?? model.maxTokens,
          model.maxTokens,
        ),
      });
    },
  });
  const model = runtime.getModel(provider, open.model.id);
  const auth = await runtime.getAuth(provider);
  if (
    !model ||
    !runtime.hasConfiguredAuth(provider) ||
    !(await runtime.checkAuth(provider)) ||
    auth?.auth.apiKey !== marker ||
    Object.keys(auth.auth.headers ?? {}).length
  )
    throw refused();
  return { runtime, model };
}
function proxyTools(
  sdk: Sdk,
  mcp: typeof import('@earendil-works/pi-mcp'),
  open: PiOpenMessage,
) {
  const native =
    open.toolProfile === 'coding'
      ? [
          sdk.createReadToolDefinition(root),
          sdk.createBashToolDefinition(root),
          sdk.createEditToolDefinition(root),
          sdk.createWriteToolDefinition(root),
        ]
      : [];
  const customTools: ToolDefinition[] = native.map(
    ({ name, label, description, parameters }) => ({
      name,
      label,
      description,
      parameters:
        name === 'edit' && open.promptProfile === 'small'
          ? PI_SMALL_EDIT_SCHEMA
          : parameters,
      executionMode: 'parallel',
      execute: (id, _args, signal, _update, context) =>
        runNative(sdk, name, id, signal, context),
    }),
  );
  for (const tool of customTools)
    if (!mcp.isMcpInputSchemaDeclarable(tool.parameters)) throw refused();
  if (open.toolProfile === 'disabled') return [];
  const names = new Set<string>();
  for (const { name, description, parameters, deferred } of open.catalog) {
    if (
      !validPiCatalogEntry(name, parameters, names) ||
      !mcp.isMcpInputSchemaDeclarable(parameters)
    )
      throw refused();
    names.add(name);
    customTools.push({
      name,
      label: name,
      description,
      parameters,
      exposure: deferred ? 'deferred' : 'direct',
      defaultActive: !deferred,
      executionMode: 'parallel',
      execute: (id) => proxy(name, id),
    });
  }
  return customTools;
}
async function openSession(open: PiOpenMessage) {
  const [sdk, ai, mcp] = await Promise.all([
    import('@earendil-works/pi-coding-agent'),
    import('@earendil-works/pi-ai/compat'),
    import('@earendil-works/pi-mcp'),
  ]);
  const agentDir = env['PI_CODING_AGENT_DIR'];
  const { loader, settingsManager } = await resources(sdk, open, agentDir);
  const { runtime, model } = await createRelayModel(sdk, ai, open, agentDir);
  const customTools = proxyTools(sdk, mcp, open);
  const [header, ...entries] = open.history;
  if (
    header &&
    (header['type'] !== 'session' || header['id'] !== open.nativeId)
  )
    throw refused();
  let leaf: string | null = null;
  const ids = new Set<string>();
  for (const entry of entries) {
    const id = entry['id'];
    if (typeof id !== 'string' || ids.has(id) || entry['parentId'] !== leaf)
      throw refused();
    ids.add(id);
    leaf = id;
  }
  // Main validates each SDK record against its pinned journal schema.
  const manager = sdk.SessionManager.inMemory(
    root,
    { id: open.nativeId },
    open.history as unknown as Parameters<
      typeof sdk.SessionManager.inMemory
    >[2],
  );
  if (
    manager.getSessionId() !== open.nativeId ||
    manager.getLeafId() !== leaf ||
    manager.getEntryCount() !== entries.length
  )
    throw refused();
  persisted = entries.length;
  const search = open.toolProfile === 'disabled' ? [] : ['tool_search'];
  const { session: created } = await sdk.createAgentSession({
    cwd: root,
    agentDir,
    modelRuntime: runtime,
    model,
    thinkingLevel: 'off',
    settingsManager,
    sessionManager: manager,
    resourceLoader: loader,
    tools: [...customTools.map((tool) => tool.name), ...search],
    customTools,
  });
  if (closed) {
    created.dispose();
    return;
  }
  await created.bindExtensions({});
  // Explicit SDK allowlists also activate every match, including restored tools.
  created.setActiveToolsByName([
    ...customTools
      .filter((tool) => tool.exposure !== 'deferred')
      .map((tool) => tool.name),
    ...search,
  ]);
  if (closed) {
    created.dispose();
    return;
  }
  session = created;
  catalogRuntime = { sdk, mcp, open };
  unsubscribe = subscribeToDeltas(created);
  send({ type: 'ready', nativeId: open.nativeId });
}
function subscribeToDeltas(created: AgentSession) {
  let itemId = randomUUID();
  return created.subscribe((event) => {
    const owner = turn;
    if (!owner || owner.abort.signal.aborted || closed) return;
    // Pi may coerce values for validation. Gate needs the original JSON.
    if (event.type === 'tool_execution_start')
      owner.rawArgs.set(event.toolCallId, structuredClone(event.args));
    if (event.type === 'tool_execution_end')
      owner.rawArgs.delete(event.toolCallId);
    if (event.type === 'message_start') itemId = randomUUID();
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const ids = new Set<string>();
      for (const part of event.message.content) {
        if (part.type !== 'toolCall') continue;
        if (ids.has(part.id)) {
          owner.duplicateToolId = true;
          owner.failed = true;
          // Keep journal acknowledgements live while the SDK stops.
          // degradation-audit: optional-capability — SDK abort is best effort once duplicate tool IDs have failed the turn.
          void created.abort().catch(() => undefined);
          return;
        }
        ids.add(part.id);
      }
      owner.finalReason = event.message.stopReason;
    }
    if (event.type !== 'message_update') return;
    const update = event.assistantMessageEvent;
    if (update.type !== 'text_delta' && update.type !== 'thinking_delta')
      return;
    for (let start = 0; start < update.delta.length;) {
      let end = Math.min(start + PI_CHUNK_BYTES / 4, update.delta.length);
      if (
        end < update.delta.length &&
        /[\uD800-\uDBFF]/.test(update.delta[end - 1])
      )
        end--;
      sendText({
        type: 'event',
        event: update.type === 'text_delta' ? 'text' : 'reasoning',
        turnId: owner.id,
        itemId,
        text: update.delta.slice(start, end),
      });
      start = end;
    }
  });
}
function exitWorker(code: number) {
  if (exiting) return;
  exiting = true;
  closed = true;
  const exit = () => process.exit(code);
  try {
    abort();
  } finally {
    // Windows: taskkill finds the children of a command only while this process,
    // and so the shell, is alive. It runs on its own, so give it time.
    scheduleExit(exit);
  }
}
function scheduleExit(exit: () => void) {
  if (process.platform === 'win32') setTimeout(exit, 1000);
  else setImmediate(exit);
}
function abort() {
  if (!turn) return;
  turn.abort.abort();
  for (const call of turn.calls.values()) call.reject();
  turn.calls.clear();
  turn.changed.emit('release');
  session?.clearQueue();
  session?.abortCompaction();
  // degradation-audit: optional-capability — SDK abort is best effort after revoking the turn signal and pending calls.
  void session?.abort().catch(() => undefined);
}
async function handle(message: PiHostMessage) {
  if (!opened) {
    if (message.type !== 'open') throw refused();
    opened = true;
    await openSession(message);
    return;
  }
  if (closed) return;
  if (message.type === 'ping') {
    send({ type: 'pong', requestId: message.requestId });
    return;
  }
  if (message.type === 'close') {
    closed = true;
    abort();
    unsubscribe?.();
    session?.dispose();
    send({ type: 'closed' });
    scheduleExit(() => {
      if (!exiting) process.exit(0);
    });
    return;
  }
  if (message.type === 'catalog') {
    if (!session || !catalogRuntime) throw refused();
    if (
      JSON.stringify(catalogRuntime.open.catalog) ===
      JSON.stringify(message.catalog)
    )
      return;
    const next = { ...catalogRuntime.open, catalog: message.catalog };
    const tools = proxyTools(catalogRuntime.sdk, catalogRuntime.mcp, next);
    const previouslyActive = new Set(session.getActiveToolNames());
    // The pinned Pi SDK exposes activation but no public catalog replacement.
    // Refresh its registry in place so the running turn and journal stay intact.
    const registry = session as unknown as {
      _customTools: ToolDefinition[];
      _allowedTools: (name: string) => boolean;
      _allowlistFiltersMcp: boolean;
      _refreshToolRegistry(): void;
    };
    const allowed = new Set([...tools.map((tool) => tool.name), 'tool_search']);
    registry._customTools = tools;
    registry._allowedTools = (name) => allowed.has(name);
    registry._allowlistFiltersMcp = true;
    registry._refreshToolRegistry();
    session.setActiveToolsByName([
      ...new Set([
        ...tools
          .filter(
            (tool) =>
              tool.exposure !== 'deferred' || previouslyActive.has(tool.name),
          )
          .map((tool) => tool.name),
        ...(next.toolProfile === 'disabled' ? [] : ['tool_search']),
      ]),
    ]);
    catalogRuntime.open = next;
    return;
  }
  if (message.type === 'prompt' || message.type === 'compact') {
    const turnId = message.turnId;
    if (!session || turn) {
      send({ type: 'rejected', turnId });
      return;
    }
    const owner: Turn = {
      kind: message.type,
      id: turnId,
      abort: new AbortController(),
      failed: false,
      writes: Promise.resolve(),
      reserved: 0,
      steering: false,
      rawArgs: new Map(),
      calls: new Map(),
      changed: new EventEmitter().setMaxListeners(0),
    };
    turn = owner;
    send({ type: 'admitted', turnId });
    try {
      if (message.type === 'compact') await session.compact();
      else
        await session.prompt(message.text, {
          expandPromptTemplates: false,
          images: message.images,
        });
    } catch {
      // degradation-audit: reported — the failed owner settles the turn with a failure status.
      owner.failed = true;
    }
    if (!closed) await flushEntries(owner);
    while ((owner.calls.size || owner.steering || owner.reserved) && !closed)
      await once(owner.changed, 'release');
    // Only stop is a successful final assistant state. toolUse can precede
    // another answer. pending and deferred are not completed responses.
    const incomplete =
      owner.finalReason !== undefined && owner.finalReason !== 'stop';
    const error = owner.duplicateToolId
      ? 'duplicate-tool-id'
      : owner.overCapacity
        ? 'over-capacity'
        : owner.finalReason === 'length'
          ? 'length'
          : incomplete &&
              owner.finalReason !== 'error' &&
              owner.finalReason !== 'aborted'
            ? 'incomplete'
            : undefined;
    if (incomplete) owner.failed = true;
    turn = undefined;
    lastSettledId = turnId;
    if (!closed)
      send({
        type: 'settled',
        turnId,
        ...(error && !owner.abort.signal.aborted ? { error } : {}),
        status: owner.abort.signal.aborted
          ? 'interrupted'
          : owner.failed
            ? 'failed'
            : 'completed',
      });
    return;
  }
  if (message.type === 'steer') {
    const { turnId, requestId } = message;
    if (
      !session?.isStreaming ||
      turn?.id !== turnId ||
      turn.steering ||
      turn.abort.signal.aborted
    ) {
      send({ type: 'rejected', turnId, requestId });
      return;
    }
    const owner = turn;
    owner.steering = true;
    try {
      await session.steer(message.text, message.images);
      send({ type: 'admitted', turnId, requestId });
    } catch {
      // degradation-audit: reported — reject the steering request explicitly on the host channel.
      send({ type: 'rejected', turnId, requestId });
    } finally {
      owner.steering = false;
      owner.changed.emit('release');
    }
    return;
  }
  // A host interrupt and the terminal frame can cross on the port.
  if (
    message.type === 'cancel' &&
    message.turnId === lastSettledId &&
    turn?.id !== message.turnId
  )
    return;
  if (
    message.type === 'refused' &&
    (message.turnId !== turn?.id || !turn.calls.has(message.requestId))
  )
    return;
  if (!('turnId' in message) || !turn || message.turnId !== turn.id)
    throw refused();
  if (message.type === 'cancel') {
    abort();
    return;
  }
  if (turn.abort.signal.aborted) return;
  const call = turn.calls.get(message.requestId);
  if (!call) throw refused();
  call.accept(message);
}
function fault() {
  if (closed) return;
  closed = true;
  abort();
  unsubscribe?.();
  session?.dispose();
  send({ type: 'fault' });
  scheduleExit(() => {
    if (!exiting) process.exit(1);
  });
}
port.on('message', ({ data }) => {
  if (exiting) return;
  try {
    channel ??= new PiChannel('worker', piAddressFromOpen(data), (frame) =>
      port.postMessage(frame),
    );
    const message = channel.receive(data);
    // degradation-audit: reported — fault() sends a fault frame to the host and schedules worker exit.
    if (message) void handle(message).catch(fault);
  } catch {
    // degradation-audit: reported — report a fault or exit if no channel can carry it.
    if (channel) fault();
    else exitWorker(1);
  }
});
