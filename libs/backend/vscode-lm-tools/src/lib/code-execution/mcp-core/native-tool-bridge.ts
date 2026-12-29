import {
  AgentSpawnEnvironment,
  type AgentProcessManager,
  type PiInstruction,
  type PiLaneCall,
  type SessionSpawnerService,
} from '@ptah-extension/cli-agent-runtime';
import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import Ajv, { type ValidateFunction } from 'ajv';
import picomatch from 'picomatch';
import { DEFAULT_WORKSPACE_EXCLUDES } from '@ptah-extension/workspace-intelligence';
import {
  canonicalPathInsideRoot,
  evaluateFileUrl,
} from '../namespace-builders/browser-file-url';
import { validateWorkspaceGlob } from './glob-pattern-validation';
import {
  isGatewayRoutingId,
  walkGlobMatches,
  type McpCallerBinding,
} from '@ptah-extension/platform-core';
import type { MCPRequest, MCPToolDefinition, MCPResponse } from '../types';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';
import { ARTIFACT_ERROR_TEXTS } from './artifact-tool-handlers';
import { nativeEffectiveTools } from './effective-tool-list';
import {
  nativeToolKind,
  piChatTool,
  MCP_REQUEST_BYTE_LIMIT,
} from './mcp-caller-policy';
import { AgentSpawnArgsSchema } from './agent-spawn-args.schema';
import { AgentMessageArgsSchema } from './agent-message-args.schema';
import {
  SessionCloseArgsSchema,
  SessionSendArgsSchema,
  SessionStartArgsSchema,
} from './session-tool-args.schema';
import { resolveMcpCaller } from './mcp-caller';

export { nativeToolDefinition } from './effective-tool-list';
export interface NativeSkillSource {
  readonly names: readonly string[];
  readonly skipped?: readonly number[];
  read(name: string, signal: AbortSignal): Promise<string>;
}

/** Trusted catalog directories for promoted or workspace skills. Names alone cross IPC. */
export function createNativeSkillSource(
  enabled: readonly { name: string; directory: string }[],
): NativeSkillSource {
  const directories = new Map<string, string>();
  const skipped: number[] = [];
  for (const [index, { name, directory }] of enabled.entries()) {
    try {
      if (
        /^[a-zA-Z0-9_-]{1,128}$/.test(name) &&
        !directories.has(name) &&
        isAbsolute(directory) &&
        realpathSync(directory) === directory &&
        lstatSync(directory).isDirectory()
      ) {
        directories.set(name, directory);
        continue;
      }
    } catch {
      // A stale directory must not disable other skills.
    }
    skipped.push(index);
  }
  return {
    skipped: Object.freeze(skipped),
    names: Object.freeze([...directories.keys()]),
    async read(name, signal) {
      signal.throwIfAborted();
      const directory = directories.get(name) ?? deny();
      if (realpathSync(directory) !== directory) deny();
      const target = realpathSync(join(directory, 'SKILL.md'));
      if (!canonicalPathInsideRoot(target, directory)) deny();
      const stat = lstatSync(target);
      const { size } = stat;
      if (!stat.isFile() || size < 1 || size > 262144) deny();
      const bytes = await readFile(target, { signal });
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    },
  };
}
export interface NativeToolSession {
  readonly piChat?: true;
  readonly port: object;
  readonly generation: number;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly toolProfile: 'coding' | 'apps';
  readonly chatMode: PiLaneCall['chatMode'];
  readonly capability: 'privileged' | 'read-only';
  readonly phaseKind?: string;
  readonly disallowedTools?: readonly string[];
  readonly skills: NativeSkillSource;
  readonly signal: AbortSignal;
  readonly turnId?: string;
  /** Host checks tool-specific target ownership, nested paths and current policy. */
  permits(name: string, args: Readonly<Record<string, unknown>>): boolean;
}

export class NativeToolFailure extends Error {
  constructor(
    readonly kind: 'refused' | 'unavailable' | 'failed' | 'protocol',
    message: string,
  ) {
    super(message.slice(0, 2000));
  }
}

function deny(message = 'Native tool unavailable for this session'): never {
  throw new NativeToolFailure('refused', message);
}
function requestTooLarge(): never {
  return deny(
    `Native tool requests must fit within ${MCP_REQUEST_BYTE_LIMIT} bytes`,
  );
}
function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

export function validateNativeArguments(
  input: unknown,
): asserts input is Record<string, unknown> {
  if (!record(input)) deny('Tool arguments must be an object');
  let bytes = 0;
  function visit(value: unknown, depth: number) {
    if (depth > 64) deny('Tool arguments exceed the nesting limit of 64');
    if (++bytes > MCP_REQUEST_BYTE_LIMIT) requestTooLarge();
    if (typeof value === 'string') bytes += Buffer.byteLength(value);
    else if (Array.isArray(value))
      for (const item of value) visit(item, depth + 1);
    else if (record(value))
      for (const [key, item] of Object.entries(value)) {
        if (
          key.startsWith('_') ||
          [
            'constructor',
            'prototype',
            'parentSessionId',
            'parentPermission',
            'approvedInstruction',
            'piCall',
            'ownerId',
            'chatMode',
            'check',
            'lease',
            'piLaneCall',
            'piDelegation',
            'card',
            'approvedPolicy',
          ].includes(key)
        )
          deny();
        bytes += Buffer.byteLength(key);
        visit(item, depth + 1);
      }
    else if (
      value !== null &&
      typeof value !== 'boolean' &&
      !Number.isFinite(value)
    )
      deny();
    if (bytes > MCP_REQUEST_BYTE_LIMIT) requestTooLarge();
  }
  visit(input, 0);
}

const pathKeys = new Set([
  'workspaceRoot',
  'cwd',
  'workingDirectory',
  'worktreePath',
  'taskFolder',
  'file',
  'files',
  'deliverables',
  'path',
  'filePath',
  'directory',
  'folder',
]);
function checkPaths(value: unknown, root: string, key = '') {
  if (Array.isArray(value)) {
    for (const entry of value) checkPaths(entry, root, key);
    return;
  }
  if (record(value)) {
    for (const [field, entry] of Object.entries(value))
      checkPaths(entry, root, field);
    return;
  }
  if (!pathKeys.has(key) || typeof value !== 'string') return;
  const target = resolve(root, value);
  const within = (path: string) => {
    const sub = relative(root, path);
    return !isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + sep);
  };
  const outside = `Field ${key} must stay inside this chat workspace. Other locations, including other open roots and external worktrees, are unavailable.`;
  if (!within(target)) deny(outside);
  if (key === 'workspaceRoot' && (!isAbsolute(value) || target !== root))
    deny(
      'Omit workspaceRoot or use this chat’s absolute workspace root. Other open roots and external worktrees are unavailable.',
    );
  if (value.split(sep).includes('..'))
    deny(`Field ${key} must omit parent-directory segments`);
  let current = target;
  while (current !== root) {
    let resolved: string;
    try {
      resolved = realpathSync(current);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
        lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()
      )
        deny(
          'Check the path. A directory is inaccessible, invalid or a broken link.',
        );
      current = dirname(current);
      continue;
    }
    if (!within(resolved)) deny(outside);
    return;
  }
}

function checkPatterns(
  name: string,
  args: Record<string, unknown>,
  root: string,
) {
  const check = (pattern: unknown) => {
    if (typeof pattern !== 'string') return;
    const normalized = pattern.replace(/^\\\[/, './\\[');
    const value = normalized.trim().replace(/^!+/, '');
    // Treat brace arms and negated globs as independent path starts.
    if (
      [value, value.replace(/\\(.)/g, '$1')].some((part) =>
        /(?:^|[{,|])\s*!*(?:[~\\/]|[A-Za-z]:)|(?:^|[\\/,{|])\s*!*\.\.(?=$|[\\/,}|])/.test(
          part,
        ),
      ) ||
      validateWorkspaceGlob(value, root).error ||
      (normalized !== value && validateWorkspaceGlob(normalized, root).error)
    ) {
      deny(
        'Use a workspace-relative glob without absolute paths, ~ or parent segments, including inside braces.',
      );
    }
  };
  if (name === 'ptah_search_files') check(args['pattern']);
  if (name === 'ptah_grep') check(args['glob']);
  if (name === 'ptah_inspect' && Array.isArray(args['ops'])) {
    for (const op of args['ops']) {
      if (!record(op)) continue;
      check(op['glob']);
      if (op['op'] === 'list') check(op['pattern']);
    }
  }
}

// The HTTP provider follows symlinks. Native walks must constrain both the
// starting directory and links discovered below wildcard segments.
async function findNativeFiles(
  root: string,
  pattern: string,
  limit: number,
  signal: AbortSignal,
) {
  const base = picomatch
    .scan(pattern.replace(/^\.\/+/, ''))
    .base.replace(/\\(.)/g, '$1');
  checkPaths(base, root, 'path');
  const matches: string[] = [];
  const inside = (file: string) => {
    try {
      return canonicalPathInsideRoot(realpathSync(file), root);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === 'ENOENT' &&
        realpathSync(root) === root
      )
        return false;
      throw error;
    }
  };
  const explicitSpecs = /(?:^|[/{,])\.ptah\/specs(?:$|[/},])/.test(pattern);
  let incomplete = false;
  for await (const file of walkGlobMatches(pattern, {
    cwd: root,
    dot: false,
    exclude: DEFAULT_WORKSPACE_EXCLUDES.filter(
      (exclude) => !explicitSpecs || exclude !== '**/.ptah/specs/**',
    ),
    shouldFollowDirectorySymlink: async (link) => inside(link),
    onFailure: () => {
      incomplete = true;
    },
  })) {
    signal.throwIfAborted();
    if (!inside(file)) continue;
    matches.push(relative(root, file).split(sep).join('/'));
    if (matches.length === limit) break;
  }
  if (incomplete) deny('File search incomplete. Check workspace access.');
  return matches;
}

/** Tool errors stay hidden, except fixed texts that hold no paths or secrets. */
function publicError(content: unknown): string | undefined {
  const part: unknown =
    Array.isArray(content) && content.length === 1 ? content[0] : undefined;
  const text = record(part) ? part['text'] : undefined;
  return typeof text === 'string' && ARTIFACT_ERROR_TEXTS.has(text)
    ? text
    : undefined;
}

function unwrap(reply: MCPResponse) {
  if (reply.error)
    throw new NativeToolFailure(
      'protocol',
      reply.error.code === -32602
        ? 'Invalid tool arguments. Check the declared fields.'
        : 'Native tool protocol error (' + reply.error.code + ')',
    );
  if (!record(reply.result))
    throw new NativeToolFailure('protocol', 'Invalid native tool response');
  if (reply.result['isError']) {
    const details = reply.result['structuredContent'];
    const unavailable = record(details) && details['status'] === 'unavailable';
    throw new NativeToolFailure(
      unavailable ? 'unavailable' : 'failed',
      unavailable
        ? 'Native tool service unavailable'
        : (publicError(reply.result['content']) ??
            'Native tool execution failed. Check arguments and workspace state.'),
    );
  }
  return reply.result;
}

function childArguments(name: string, args: Record<string, unknown>) {
  if (name === 'ptah_session_stop' || name === 'ptah_session_close')
    return SessionCloseArgsSchema.parse(args);
  if (name === 'ptah_session_start')
    return SessionStartArgsSchema.pick({
      task: true,
      branch: true,
      model: true,
    })
      .strict()
      .parse(args);
  if (name === 'ptah_session_send') {
    const send = SessionSendArgsSchema.parse(args);
    if (send.mode && send.mode !== 'if-idle')
      deny('Pi may send only to an idle child.');
    return { ...send, mode: 'if-idle' as const };
  }
  return deny();
}

// Only these wrappers cross the engine membrane. Never spread the host API:
// agent, session, orchestration, browser and future namespaces need their own
// tool authorization. The dispatcher itself adds route and cron wrappers, so
// give those no service to call either.
function piCodeApi(
  api: ProtocolHandlerDependencies['ptahAPI'],
  root: string,
  signal: AbortSignal,
  validate: (tool: string, input: Record<string, unknown>) => void,
) {
  const path = (file: string) => {
    if (typeof file !== 'string' || !file) deny();
    validate('ptah_read_symbol', { file });
    // The files API accepts only paths relative to the workspace.
    return relative(root, resolve(root, file)) || '.';
  };
  const unavailable = () => deny('Use a separate tool for this operation.');
  type Api = ProtocolHandlerDependencies['ptahAPI'];
  const scoped: { [K in keyof Api]?: Partial<Api[K]> } = {
    workspace: {
      getInfo: async () => {
        validate('ptah_workspace_analyze', {});
        const info = await api.workspace.getInfo();
        if (!info || realpathSync(info.path) !== root) deny();
        return info;
      },
      analyze: async () => {
        validate('ptah_workspace_analyze', {});
        const result = await api.workspace.analyze();
        if (!result.info || realpathSync(result.info.path) !== root) deny();
        return result;
      },
    },
    files: {
      read: (file: string) => api.files.read(path(file)),
      readJson: (file: string) => api.files.readJson(path(file)),
      list: (directory: string) => api.files.list(path(directory)),
    },
    search: {
      findFiles: (pattern: string, limit = 20) => {
        validate('ptah_search_files', { pattern, limit });
        return findNativeFiles(root, pattern, limit, signal);
      },
    },
    route: { decide: unavailable },
    cron: {
      list: unavailable,
      get: unavailable,
      runs: unavailable,
      nextFire: unavailable,
    },
  };
  // ProtocolHandlerDependencies describes the full host. The engine enumerates
  // the actual object to build its per-call API.
  return scoped as Api;
}

/** Reserved on main for one open. The lookup is bound to its worker port. */
export class NativeToolBridge {
  private readonly childCards = new WeakMap<PiInstruction, string>();
  private readonly initial: Pick<
    NativeToolSession,
    | 'port'
    | 'piChat'
    | 'generation'
    | 'sessionId'
    | 'workspaceRoot'
    | 'toolProfile'
    | 'capability'
  >;
  private readonly schemas = new Map<
    string,
    { key: string; validate: ValidateFunction }
  >();
  private catalog?: { key: string; tools: Map<string, MCPToolDefinition> };
  private readonly ajv = new Ajv({
    strict: false,
    allErrors: true,
    ownProperties: true,
    addUsedSchema: false,
  });
  constructor(
    private readonly current: () => NativeToolSession | undefined,
    private readonly dependencies: () => ProtocolHandlerDependencies,
  ) {
    const {
      piChat,
      port,
      generation,
      sessionId,
      workspaceRoot,
      toolProfile,
      capability,
    } = current() ?? deny();
    this.initial = {
      piChat,
      port,
      generation,
      sessionId,
      workspaceRoot,
      toolProfile,
      capability,
    };
  }
  private admitted(turnId?: string) {
    const s = this.current() ?? deny();
    s.signal.throwIfAborted();
    if (!['privileged', 'read-only'].includes(s.capability))
      deny('Missing chat capability. Reopen this chat.');
    if (
      !s.port ||
      !s.sessionId.trim() ||
      !Number.isSafeInteger(s.generation) ||
      !['plan', 'ask', 'auto-edit', 'yolo'].includes(s.chatMode) ||
      (s.chatMode === 'plan' && s.capability !== 'read-only') ||
      !['coding', 'apps'].includes(s.toolProfile) ||
      Object.entries(this.initial).some(
        ([k, v]) => s[k as keyof typeof this.initial] !== v,
      ) ||
      (turnId !== undefined && (!turnId || turnId !== s.turnId))
    )
      deny();
    const deps = this.dependencies();
    if (
      !deps.workspaceProvider?.getWorkspaceFolders().some((folder) => {
        try {
          return realpathSync(folder) === s.workspaceRoot;
        } catch {
          // degradation-audit: optional-capability — A folder that cannot be resolved cannot prove workspace membership.
          return false;
        }
      })
    )
      deny();
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(s.workspaceRoot);
    } catch {
      return deny();
    }
    if (canonicalRoot !== s.workspaceRoot) deny();
    const binding: McpCallerBinding = {
      kind: 'session',
      ...(s.piChat && { browserApproval: !isGatewayRoutingId(s.sessionId) }),
      sessionId: s.sessionId,
      workspaceRoot: s.workspaceRoot,
      toolProfile: s.toolProfile,
      capability: s.capability,
      phaseKind: s.phaseKind,
      disallowedTools: s.disallowedTools,
    };
    return {
      s,
      binding,
      deps: {
        ...deps,
        gateway: undefined,
        nativeSkills: s.skills.names,
        findNativeFiles: (
          pattern: string,
          limit: number,
          signal: AbortSignal,
        ) => findNativeFiles(s.workspaceRoot, pattern, limit, signal),
        readNativeSkill: (name: string, signal: AbortSignal) =>
          s.skills.read(name, signal),
      },
    };
  }
  private request(
    method: string,
    params: Record<string, unknown>,
    binding: McpCallerBinding,
    signal: AbortSignal,
  ): MCPRequest {
    const wire = { jsonrpc: '2.0' as const, id: randomUUID(), method, params };
    if (Buffer.byteLength(JSON.stringify(wire)) > MCP_REQUEST_BYTE_LIMIT)
      requestTooLarge();
    return {
      ...wire,
      _callerBinding: binding,
      _callerCapability: binding.capability,
      _callerSessionId: binding.sessionId,
      _callerWorkspaceRoot: binding.workspaceRoot,
      _callerToolProfile: binding.toolProfile,
      _abortSignal: signal,
    };
  }
  async list(): Promise<MCPToolDefinition[]> {
    const { s, binding, deps } = this.admitted();
    const result = unwrap(
      await AgentSpawnEnvironment.withPiCall(
        {
          ownerId: s.sessionId,
          chatMode: s.chatMode,
          check: () => {
            this.admitted();
          },
        },
        () =>
          handleMCPRequest(
            this.request('tools/list', {}, binding, s.signal),
            deps,
          ),
      ),
    );
    this.admitted();
    const tools = result['tools'] as MCPToolDefinition[];
    return s.piChat ? tools : tools.filter((tool) => !piChatTool(tool.name));
  }
  validate(turnId: string, name: string, args: unknown): void {
    this.prepareRequest(turnId, name, args);
  }
  private policyKey(s: NativeToolSession, deps: ProtocolHandlerDependencies) {
    return JSON.stringify([
      s.chatMode,
      s.phaseKind,
      s.disallowedTools,
      s.skills.names,
      deps.hasIDECapabilities,
      deps.disabledMcpNamespaces,
    ]);
  }
  private prepareRequest(turnId: string, name: string, input: unknown) {
    if (typeof turnId !== 'string' || !turnId.trim()) deny();
    const { s, binding, deps } = this.admitted(turnId);
    if (piChatTool(name) && !s.piChat) deny();
    validateNativeArguments(input);
    const args = { ...input };
    if (args['workspaceRoot'] === s.workspaceRoot + sep)
      args['workspaceRoot'] = s.workspaceRoot;
    if (
      name === 'ptah_search_files' &&
      typeof args['pattern'] === 'string' &&
      args['pattern'].startsWith('\\[')
    )
      args['pattern'] = './' + args['pattern'];
    if (name === 'ptah_agent_message' && Object.hasOwn(args, 'delivery'))
      deny('Pi lane messages use queued delivery.');
    if (nativeToolKind(name) === 'lane') {
      try {
        AgentSpawnEnvironment.rejectPiHostChoices(args);
      } catch (error) {
        deny(error instanceof Error ? error.message : undefined);
      }
    }
    const request = this.request(
      'tools/call',
      { name, arguments: args },
      binding,
      s.signal,
    );
    const catalogKey = this.policyKey(s, deps);
    if (this.catalog?.key !== catalogKey) {
      const tools = nativeEffectiveTools(
        resolveMcpCaller(request),
        s.toolProfile,
        binding,
        deps,
        s.skills.names,
      );
      this.catalog = {
        key: catalogKey,
        tools: new Map(tools.map((tool) => [tool.name, tool])),
      };
    }
    const definition = this.catalog.tools.get(name);
    if (!definition) {
      const kind = nativeToolKind(name);
      if (kind && kind !== 'read' && s.capability === 'read-only')
        deny(
          s.chatMode === 'plan'
            ? 'This operation is not allowed in plan mode.'
            : 'This chat has read-only capability.',
        );
      if (s.disallowedTools?.includes(name))
        deny('This tool is disabled by the current phase.');
      deny('This tool is not available');
    }
    const key = JSON.stringify(definition.inputSchema);
    let schema = this.schemas.get(name);
    if (schema?.key !== key) {
      const inputSchema = piChatTool(name)
        ? { ...definition.inputSchema, additionalProperties: false }
        : definition.inputSchema;
      schema = { key, validate: this.ajv.compile(inputSchema) };
      this.schemas.set(name, schema);
    }
    if (!schema.validate(args)) {
      const reasons = schema.validate.errors?.slice(0, 3).map((error) => {
        const field =
          error.params['missingProperty'] ?? error.params['additionalProperty'];
        const path =
          'arguments' +
          error.instancePath +
          (typeof field === 'string' ? '/' + field : '');
        return `${path} ${error.message ?? error.keyword}`;
      });
      deny(reasons?.join('. ') || 'Arguments must match the tool schema');
    }
    if (name === 'ptah_memory_search' && args['global'] === true)
      deny('Only workspace memory is available to this chat.');
    checkPatterns(name, args, s.workspaceRoot);
    checkPaths(args, s.workspaceRoot);
    if (s.permits(name, args) !== true)
      deny(
        'Target is not owned by this chat or is blocked by its current policy.',
      );
    return { s, request, deps, catalogKey };
  }
  async previewChild(
    turnId: string,
    name: string,
    args: Record<string, unknown>,
    host: Pick<SessionSpawnerService, 'previewPiChild'>,
  ): Promise<PiInstruction> {
    const { s } = this.prepareRequest(turnId, name, args);
    const callerSessionId = s.sessionId;
    const input = childArguments(name, args);
    const binding = JSON.stringify([turnId, name, s.chatMode, input]);
    const preview = await host.previewPiChild(
      'message' in input
        ? {
            callerSessionId,
            childSessionId: input.sessionId,
            message: input.message,
            mode: input.mode,
          }
        : 'sessionId' in input
          ? {
              callerSessionId,
              childSessionId: input.sessionId,
              action: name === 'ptah_session_stop' ? 'stop' : 'close',
            }
          : { ...input, callerSessionId },
    );
    if (name !== 'ptah_session_' + preview.action) deny();
    const card = Object.freeze({
      ...preview,
      ...(preview.options && {
        options: AgentSpawnEnvironment.piOptions(preview.options),
      }),
    });
    this.childCards.set(card, binding);
    return card;
  }

  async previewLane(
    turnId: string,
    name: string,
    args: Record<string, unknown>,
    manager: Pick<AgentProcessManager, 'previewPiLane'>,
  ): Promise<PiInstruction> {
    const { s } = this.prepareRequest(turnId, name, args);
    if (name === 'ptah_agent_message') {
      const { agentId, message } = AgentMessageArgsSchema.parse(args);
      return manager.previewPiLane(s.sessionId, {
        action: 'message',
        targetId: agentId,
        instruction: message,
      });
    }
    if (name !== 'ptah_agent_spawn') return deny();
    const spawn = AgentSpawnArgsSchema.parse(args);
    const targetId = spawn.resume_session_id;
    if (!targetId && !spawn.cli && !spawn.ptahCliId)
      throw new Error('Choose a cli or ptahCliId for Pi lane approval.');
    if (spawn.ptahCliId) {
      AgentSpawnEnvironment.checkPiConfiguredOptions(spawn);
    }
    const folder =
      spawn.workingDirectory === undefined && targetId
        ? undefined
        : resolve(s.workspaceRoot, spawn.workingDirectory ?? '.');
    return manager.previewPiLane(s.sessionId, {
      action: targetId ? 'resume' : 'spawn',
      targetId,
      cli: spawn.cli,
      ptahCliId: spawn.ptahCliId,
      ...AgentSpawnEnvironment.piOptions(spawn),
      folder,
      instruction: spawn.task,
      permission: spawn.permission,
      network: spawn.network,
    });
  }

  async call(
    turnId: string,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    check: () => void,
    card?: PiInstruction,
    lease?: PiLaneCall['lease'],
  ): Promise<Record<string, unknown>> {
    const binding = card && this.childCards.get(card);
    if (card) this.childCards.delete(card);
    check();
    const child = nativeToolKind(name) === 'session';
    if (child) {
      validateNativeArguments(args);
      args = childArguments(name, args);
    }
    const { s, request, deps, catalogKey } = this.prepareRequest(
      turnId,
      name,
      args,
    );
    const kind = nativeToolKind(name);
    if (child) {
      if (binding !== JSON.stringify([turnId, name, s.chatMode, args])) deny();
    } else if (binding || (kind === 'lane') !== Boolean(card)) deny();
    // Resume and message folders come from the owned lane record.
    if (card?.action === 'spawn')
      checkPaths(card.folder, s.workspaceRoot, 'folder');
    if (name === 'ptah_agent_spawn' && card?.target === 'ptah-cli') {
      const spawn = AgentSpawnArgsSchema.parse(args);
      const folder = resolve(s.workspaceRoot, spawn.workingDirectory ?? '.');
      if (AgentSpawnEnvironment.piFolder(folder) !== card.folder)
        deny('Configured lane folder changed after approval');
    }
    const live = AbortSignal.any([signal, s.signal]);
    const recheck = () => {
      live.throwIfAborted();
      check();
      this.validate(turnId, name, args);
    };
    if (name === 'ptah_browser_navigate' && typeof args['url'] === 'string') {
      const url = args['url'].trim();
      if (
        URL.canParse(url) &&
        new URL(url).protocol === 'file:' &&
        !(await evaluateFileUrl(url, [s.workspaceRoot])).allowed
      )
        deny('The file URL must be inside this chat workspace.');
      recheck();
    }
    if (name === 'execute_code') {
      recheck();
      deps.ptahAPI = piCodeApi(
        deps.ptahAPI,
        s.workspaceRoot,
        live,
        (tool, input) => {
          recheck();
          this.validate(turnId, tool, input);
        },
      );
    }
    const reply = await AgentSpawnEnvironment.withPiCall(
      {
        ownerId: s.sessionId,
        chatMode: s.chatMode,
        ...(card && { card, lease }),
        check: recheck,
      },
      () => handleMCPRequest({ ...request, _abortSignal: live }, deps),
    );
    if (name === 'execute_code') live.throwIfAborted();
    const result = unwrap(reply);
    // After an effect, policy changes are advisory. Never re-run target checks here.
    try {
      live.throwIfAborted();
      check();
      const current = this.admitted(turnId);
      if (this.policyKey(current.s, current.deps) !== catalogKey) deny();
    } catch (error) {
      if (kind === 'read') throw error;
      const note =
        'Operation completed. The turn was cancelled or chat policy changed during the call. Check the result before retrying.';
      return {
        ...result,
        content: [
          ...(Array.isArray(result['content']) ? result['content'] : []),
          { type: 'text', text: note },
        ],
      };
    }
    return result;
  }
}
