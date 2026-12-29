/**
 * AntigravityAcpProfile — the vendor data the ACP runner needs to drive
 * `agy acp` (Antigravity CLI >= 1.5.1), TASK_2026_2291 (P3).
 *
 * Measured against agy 1.5.13 (preflight PF-3/PF-4, the `antigravity-*`
 * fixtures and the P3 live run):
 * - argv is `acp`. No isolation flag (D10): the lane runs on the user's
 *   shared, signed-in profile (default `--app-data-dir`). An unattended lane
 *   (resolved yolo, or no permission with auto-approve on) adds
 *   `--dangerously-skip-permissions`, and every lane adds
 *   `--add-dir <workingDirectory>`, which adds it to the agy workspace
 *   (`agy acp --help` 1.5.14 lists both).
 * - Windows: `NODE_PTY_USE_CONPTY=0` and a hidden console, because agy's
 *   shell tool runs through a pty.
 * - Instructions: `session/new` `_meta.antigravity.systemPrompt.append`
 *   when `initialize` advertises that hook ({@link antigravityInstructionsMeta});
 *   not re-sent on restore (`instructionsOnRestore: 'none'`): agy stores the
 *   append with the conversation and keeps it across a process restart and
 *   `session/resume` or `session/load` (TASK_2026_2301 S2 live probe, 1.5.14).
 * - Ptah MCP (D9): an ACP `http` entry with the lane bearer. agy advertises no
 *   `mcpCapabilities`, yet it connects to the entry, sends the header, lists
 *   the tools (`mcp_<server>_<tool>`) and calls them; it writes nothing to
 *   `~/.gemini/config/mcp_config.json` (P3 live run).
 * - `authenticate`: PF-4 (1.5.13/1.5.14) found a warm, signed-in profile's
 *   `session/new` succeeding without it; PF-4-cold (1.5.26) found a cold
 *   `agy acp` answering auth-required on that same signed-in profile until
 *   one `authenticate` (`oauth-personal`) warms it up, as `agy -p`'s own
 *   silent auth does. The runner retries once on auth-required from `session/new`,
 *   `session/resume` and `session/load` and keeps the sign-in hint when the
 *   retry (or an unadvertised method) still fails.
 * - Modes (`session/new.modes`): plan -> `plan`, auto-edit -> `accept-edits`,
 *   ask -> `default` (lane) or `plan` (chat, see {@link ANTIGRAVITY_CHAT_ASK_MODE};
 *   re-set before every chat prompt), yolo -> `auto`.
 * - Model: `session/set_config_option` `model` takes the full `agy models` id
 *   (`claude-sonnet-5-5-medium`, the effort in the id) and also the base
 *   (`claude-sonnet-5-5`). The effort travels as the `thought_level` option
 *   (`low|medium|high|xhigh`), only when the model id carries none, so an id
 *   such as `gpt-oss-120b-medium` keeps its own effort; `max` maps to `xhigh`.
 * - Interrupt: `session/cancel` answers the prompt `cancelled` and the
 *   process keeps running (`antigravity-p3-cancel-then-continue.ndjson`), so
 *   the cancel behaviour is `await-reply`.
 */
import type {
  InitializeResponse,
  McpServer,
  RequestPermissionRequest,
} from '@agentclientprotocol/sdk';
import {
  ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
  type ProviderMcpAttachment,
} from '@ptah-extension/provider-session-contracts';
import { antigravityMcpToolName } from '@ptah-extension/shared';
import { toAcpMcpServer } from '../acp-mcp-servers';
import { readAcpErrorDetail } from '../acp-vendor-profile';
import type {
  AcpRequestFailure,
  AcpSessionConfigEntry,
  AcpSessionConfigInput,
  AcpSessionOptions,
  AcpSpawnSpec,
  AcpVendorProfile,
} from '../acp-vendor-profile';

const SIGN_IN_HINT = 'Run agy once in a terminal to sign in.';
const JSONRPC_INVALID_PARAMS = -32602;
const EFFORT_CONFIG_ID = 'thought_level';
/** The env var agy reads a Gemini Developer API key from. */
const GEMINI_API_KEY_ENV = 'GEMINI_API_KEY';
/** agy's advertised ACP auth method for {@link GEMINI_API_KEY_ENV}. */
const GEMINI_API_KEY_AUTH_METHOD = 'gemini-api-key';
/**
 * agy's advertised method for CLI sign-in. In PF-4-cold (1.5.26) a signed-in
 * profile still needs this method before retrying `session/new`.
 */
const OAUTH_PERSONAL_AUTH_METHOD = 'oauth-personal';

/** The effort suffix of an `agy models` id; such an id needs no `thought_level`. */
const MODEL_EFFORT_SUFFIX = /-(?:low|medium|high|xhigh|max)$/;

/** `thought_level` values agy 1.5.13 advertises, keyed by the lane effort. */
const THOUGHT_LEVELS: Readonly<Record<string, string>> = {
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'xhigh',
};

/** Lane permission -> the agy session mode id. */
const MODES: Readonly<Record<string, string>> = {
  plan: 'plan',
  'auto-edit': 'accept-edits',
  ask: 'default',
  yolo: 'auto',
};

/**
 * The agy mode of a chat session whose Ptah permission is `ask` ("Manual").
 *
 * Ptah's Manual means no file write and no command runs without the user's
 * approval, as Claude's `ask` does. agy 1.5.14 has no ACP mode or config
 * option for that: `session/new` advertises only `default`, `accept-edits`,
 * `auto` and `plan` (plus the `model`, `thought_level` and `mode` config
 * options), and `default` is "Ask before edits and commands, per your
 * permission settings", i.e. the user's global agy Tool Permission
 * (`always-proceed`, `request-review`, `strict`, `proceed-in-sandbox` in
 * `settings.json` `toolPermission`). Under the stock setting `default` wrote a
 * workspace file with no `session/request_permission` (live test, 2026-11-21),
 * and only `strict` makes agy ask before every edit. The `_meta.antigravity`
 * hook takes only `systemPrompt`, so Ptah cannot set `strict` per session
 * without writing the user's global agy settings.
 *
 * So a Manual chat runs in `plan`, agy's read-only mode: it researches and
 * plans, and changes nothing unless the user approves its request to leave
 * plan mode (a `switch_mode` permission request, shown as an approval card
 * titled {@link ANTIGRAVITY_PLAN_EXIT_TITLE}). After that approval agy runs in
 * `default` and its in-workspace edits are no longer asked one by one, so the
 * approval covers only the turn it was given in: every prompt starts in
 * `plan` again ({@link AcpVendorProfile.turnStartMode}), and a prompt is not
 * sent when agy refuses the switch back. Auto-edit and yolo keep their modes.
 * A lane keeps `default` (headless; it has no user to ask).
 */
export const ANTIGRAVITY_CHAT_ASK_MODE = 'plan';

/** The approval card title of agy's request to leave plan mode in a Manual chat. */
export const ANTIGRAVITY_PLAN_EXIT_TITLE =
  'Leave plan mode and carry out the plan. Approving lets Antigravity edit files ' +
  'and run commands for the rest of this turn without asking for each one. ' +
  'Your next message starts in plan mode again.';

/** Whether these options are a Manual chat, which runs agy in plan mode. */
function isManualChat(
  options: Pick<AcpSessionOptions, 'permission' | 'consumer'>,
): boolean {
  return options.consumer === 'chat' && options.permission === 'ask';
}

/**
 * The ACP server name of the Ptah MCP attachment. agy also loads the shared
 * `~/.gemini/config/mcp_config.json`. Ptah no longer keeps a persistent `ptah`
 * entry there (TASK_2026_2297), but a user's own server or an older Ptah's
 * leftover may still use that key; a distinct name keeps the lane's own
 * server from clashing with or being shadowed by it. agy names the tools
 * `mcp_ptah_lane_<tool>`.
 */
export const ANTIGRAVITY_ACP_PTAH_MCP_NAME = 'ptah_lane';

/** What agy puts in front of each Ptah MCP tool name (`mcp_<server>_<tool>`). */
export const ANTIGRAVITY_ACP_PTAH_MCP_TOOL_PREFIX = `mcp_${ANTIGRAVITY_ACP_PTAH_MCP_NAME}_`;

/**
 * Whether the session runs unattended: resolved yolo, or no permission with
 * auto-approve on. Only then does `agy acp` get
 * `--dangerously-skip-permissions`, and only then may the lane's headless
 * sink grant a `session/request_permission` (`plan` and `auto-edit` lanes
 * pass `autoApprove: false` from this rule, so their permission requests
 * are refused).
 */
export function antigravitySkipsPermissions(
  options: Pick<AcpSessionOptions, 'permission' | 'autoApprove' | 'consumer'>,
): boolean {
  // A chat runs yolo as agy's `auto` mode and asks the rest through its sink.
  if (options.consumer === 'chat') return false;
  if (options.permission === 'yolo') return true;
  return options.permission === undefined && options.autoApprove !== false;
}

/** ACP tool kinds that change nothing: granted in every narrower mode. */
const READ_ONLY_KINDS: ReadonlySet<string> = new Set([
  'read',
  'search',
  'fetch',
  'think',
]);

/**
 * Kinds each narrower lane permission grants on top of the read-only ones.
 * `plan` adds nothing (edits, deletes, moves, exec and `switch_mode`, which
 * would leave plan, stay refused); `auto-edit` adds file edits, as agy's
 * `accept-edits` mode does, and still refuses exec, deletes and moves.
 */
const EXTRA_KINDS: Readonly<Record<string, ReadonlySet<string>>> = {
  plan: new Set(),
  'auto-edit': new Set(['edit']),
};

/** A tool of the lane's own Ptah MCP server, as agy names it (`mcp_ptah_lane_<tool>`). */
const PTAH_LANE_TOOL = new RegExp(
  `^${ANTIGRAVITY_ACP_PTAH_MCP_TOOL_PREFIX}\\w+$`,
);
/** agy titles an MCP call `Run <tool name>`. */
const PTAH_LANE_TITLE = new RegExp(
  `^Run ${ANTIGRAVITY_ACP_PTAH_MCP_TOOL_PREFIX}\\w+$`,
);

function recordField(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** What a fixed label (`name` or `title`) of a call says about its origin. */
type LabelOrigin =
  | { readonly kind: 'wrapper'; readonly tool?: string }
  | { readonly kind: 'lane'; readonly tool: string }
  | { readonly kind: 'foreign' }
  | { readonly kind: 'text' };

/**
 * The classifier's wrapper shapes (tool-call-classify.ts), any case. Each one
 * proves a wrapper only in its own field: `call_mcp_tool` as the name and
 * `MCP Tool <tool>` as the title.
 */
const MCP_WRAPPER_NAME = /^call_mcp_tool$/i;
const MCP_WRAPPER_TITLE = /^MCP Tool (\S+)$/i;

/** A tool name is an identity, so any name that is not the lane's is foreign. */
function originOfName(name: string): LabelOrigin {
  if (PTAH_LANE_TOOL.test(name)) {
    const tool = name.slice(ANTIGRAVITY_ACP_PTAH_MCP_TOOL_PREFIX.length);
    return { kind: 'lane', tool };
  }
  return { kind: MCP_WRAPPER_NAME.test(name) ? 'wrapper' : 'foreign' };
}

/** A title may be free text; only `mcp_...` or `Run mcp_...` claims an identity. */
function originOfTitle(title: string): LabelOrigin {
  if (PTAH_LANE_TITLE.test(title)) return originOfName(title.slice(4));
  if (/^(?:Run\s+)?mcp_/i.test(title)) return { kind: 'foreign' };
  const tool = MCP_WRAPPER_TITLE.exec(title)?.[1];
  return tool === undefined ? { kind: 'text' } : { kind: 'wrapper', tool };
}

function mcpArgument(toolCall: unknown, key: string): unknown {
  const input =
    recordField(toolCall, 'rawInput') ?? recordField(toolCall, 'input');
  const value = recordField(input, key);
  // agy may send a field JSON-quoted (`"\"ptah_lane\""`).
  return typeof value === 'string' ? value.replace(/^"(.*)"$/, '$1') : value;
}

function labelOrigins(toolCall: unknown): LabelOrigin[] {
  const name = recordField(toolCall, 'name');
  const title = recordField(toolCall, 'title');
  return [
    ...(typeof name === 'string' ? [originOfName(name)] : []),
    ...(typeof title === 'string' ? [originOfTitle(title)] : []),
  ];
}

/**
 * Whether a call looks like a generic MCP call by a wrapper shape in either
 * label or by its arguments. This is loose on purpose: it only narrows a grant.
 */
function looksLikeGenericMcpCall(toolCall: unknown): boolean {
  return (
    ['name', 'title'].some((field) => {
      const label = recordField(toolCall, field);
      return (
        typeof label === 'string' &&
        (MCP_WRAPPER_NAME.test(label) || MCP_WRAPPER_TITLE.test(label))
      );
    }) || mcpArgument(toolCall, 'ServerName') !== undefined
  );
}

/**
 * Whether the fixed labels prove that the call goes to the lane's own Ptah
 * server: a qualified lane name or `Run` title, or a recognized MCP wrapper
 * whose ServerName is the lane. ServerName and ToolName never prove it alone,
 * and every source that names a server or a tool must agree.
 */
function hasLaneIdentity(toolCall: unknown): boolean {
  const origins = labelOrigins(toolCall);
  if (origins.some((origin) => origin.kind === 'foreign')) return false;
  const direct = origins.some((origin) => origin.kind === 'lane');
  const wrapped = origins.some((origin) => origin.kind === 'wrapper');
  if (!direct && !wrapped) return false;

  const server = mcpArgument(toolCall, 'ServerName');
  const serverMissing = server === undefined && direct && !wrapped;
  if (!serverMissing && server !== ANTIGRAVITY_ACP_PTAH_MCP_NAME) return false;

  const tools = new Set<unknown>(
    origins.flatMap((origin) =>
      'tool' in origin && origin.tool !== undefined ? [origin.tool] : [],
    ),
  );
  const argumentTool = mcpArgument(toolCall, 'ToolName');
  if (argumentTool !== undefined) tools.add(argumentTool);
  return tools.size <= 1;
}

/** A call to the lane's own Ptah server. Mutating kinds never count. */
function isPtahLaneTool(toolCall: unknown): boolean {
  const kind = recordField(toolCall, 'kind');
  if (kind !== undefined && kind !== 'other') return false;
  return hasLaneIdentity(toolCall);
}

/**
 * The headless grant of a `plan` or `auto-edit` lane (live F1). Read-only
 * kinds and the lane's own Ptah MCP tools, which enforce their own access,
 * are granted; `auto-edit` adds file edits. Everything else is refused, so
 * S1 holds: no exec, delete or move without yolo.
 */
export function antigravityGrantsWithoutAutoApprove(
  request: RequestPermissionRequest,
  options: Pick<AcpSessionOptions, 'permission'>,
): boolean {
  const extra = options.permission
    ? EXTRA_KINDS[options.permission]
    : undefined;
  if (!extra) return false;
  const toolCall = recordField(request, 'toolCall');
  const kind = recordField(toolCall, 'kind');
  if (typeof kind === 'string' && READ_ONLY_KINDS.has(kind)) {
    return !looksLikeGenericMcpCall(toolCall) || hasLaneIdentity(toolCall);
  }
  if (typeof kind === 'string' && extra.has(kind)) {
    return !looksLikeGenericMcpCall(toolCall);
  }
  return isPtahLaneTool(toolCall);
}

function describeAntigravityError(
  failure: AcpRequestFailure,
): string | undefined {
  if (
    failure.code === JSONRPC_INVALID_PARAMS &&
    failure.method === 'session/set_config_option' &&
    failure.configId === 'model'
  ) {
    const detail = readAcpErrorDetail(failure.data);
    const model = String(failure.configValue ?? failure.options.model ?? '');
    const rejected = `Antigravity rejected model '${model}'${detail ? ` (${detail})` : ''}`;
    const available = failure.advertisedValues ?? [];
    return available.length > 0
      ? `${rejected}; available models: ${available.join(', ')}`
      : `${rejected}; run \`agy models\` to see the available models`;
  }
  return undefined;
}

/** The name the caller gives Ptah's own MCP attachment. */
const PTAH_MCP_ATTACHMENT_NAME = 'ptah';

/**
 * The caller identity marker the HTTP MCP gate reads off the URL query
 * string (`extractCallerCli`, `mcp-http/http-server.handler.ts`) into
 * `MCPRequest._callerCli`. Keep this literal in sync with the one
 * `protocol-dispatcher.ts` compares against — the two files do not share an
 * import so that `vscode-lm-tools` (runtime-agnostic) never depends on
 * `acp-runtime` (an ACP-specific adapter).
 */
const ANTIGRAVITY_CALLER_CLI = 'antigravity';

/**
 * Tag Ptah's own HTTP MCP attachment's URL with a `cli=antigravity` query
 * marker so the server can tell this one connection is agy. A stdio
 * attachment has no URL and is returned unchanged (never reached today:
 * Ptah's own attachment is always `http`, per the class doc above).
 */
function taggedForAntigravity(
  attachment: ProviderMcpAttachment,
): ProviderMcpAttachment {
  if (attachment.type === 'stdio') return attachment;
  const separator = attachment.url.includes('?') ? '&' : '?';
  return {
    ...attachment,
    url: `${attachment.url}${separator}cli=${ANTIGRAVITY_CALLER_CLI}`,
  };
}

/**
 * agy's system-prompt hook: `initialize` advertises
 * `agentCapabilities._meta.antigravity.systemPrompt.append: true`
 * (`antigravity-p2-handshake.ndjson`), and `session/new` then takes
 * `_meta.antigravity.systemPrompt.append: "<text>"`, appended to agy's own
 * system prompt. agy 1.5.14 logs "Ignoring invalid systemPrompt in
 * _meta.antigravity: 'append' key must be a string" for any other shape, so
 * the value is always the string. Without the advertisement the runtime
 * falls back to the prompt prefix.
 */
export function antigravityInstructionsMeta(
  instructions: string,
  init: InitializeResponse,
): Record<string, unknown> | undefined {
  const vendor = recordField(init.agentCapabilities?._meta, 'antigravity');
  const systemPrompt = recordField(vendor, 'systemPrompt');
  if (recordField(systemPrompt, 'append') !== true) return undefined;
  return { antigravity: { systemPrompt: { append: instructions } } };
}

/**
 * The child-only environment for a stored Gemini API key, if nonblank.
 */
export function antigravityApiKeyEnv(
  key: string | null | undefined,
): Readonly<Record<string, string>> | undefined {
  const trimmed = key?.trim();
  return trimmed ? { [GEMINI_API_KEY_ENV]: trimmed } : undefined;
}

function geminiKeyEnv(
  options: AcpSessionOptions,
): AcpSessionOptions['apiKeyEnv'] {
  return options.credentialKind === 'api-key'
    ? antigravityApiKeyEnv(options.apiKeyEnv?.[GEMINI_API_KEY_ENV])
    : undefined;
}

export const antigravityAcpProfile: AcpVendorProfile = {
  steersWithPrompt: (init) => {
    const version =
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[-\w.]+)?$/.exec(
        init.agentInfo?.version ?? '',
      );
    if (!version) return false;
    const [, major, minor, patch] = version.map(Number);
    return (
      major > 1 || (major === 1 && (minor > 6 || (minor === 6 && patch >= 4)))
    );
  },
  coldStartChatCommands: ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
  vendor: 'antigravity',
  displayName: 'Antigravity',
  signInHint: SIGN_IN_HINT,
  cancelBehavior: 'await-reply',
  replyEndsWithUsageUpdate: true,
  effortConfigId: EFFORT_CONFIG_ID,

  isBackgroundTool(tool): boolean {
    if (tool.isTaskTool) return false;
    if (tool.kind !== 'execute') return false;
    const title = tool.title ?? '';
    if (
      tool.presentation?.toolName.startsWith('mcp__') ||
      antigravityMcpToolName(title, tool.input) !== undefined ||
      (recordField(tool.input, 'ServerName') !== undefined &&
        antigravityMcpToolName('call_mcp_tool', tool.input) !== undefined) ||
      /^Run mcp_/i.test(title)
    ) {
      return false;
    }
    // Without a command the shape is unknown, and the call stays a normal row.
    return (
      typeof tool.input?.['command'] === 'string' ||
      typeof tool.input?.['CommandLine'] === 'string'
    );
  },

  /**
   * A missing Gemini key leaves no eligible method for an API session.
   * Only a CLI session may use the advertised OAuth method.
   */
  authMethod(options: AcpSessionOptions): string | undefined {
    if (options.credentialKind !== 'api-key') return OAUTH_PERSONAL_AUTH_METHOD;
    return geminiKeyEnv(options) ? GEMINI_API_KEY_AUTH_METHOD : undefined;
  },

  buildSpawn(options: AcpSessionOptions): AcpSpawnSpec {
    const windows = process.platform === 'win32';
    const keyEnv = geminiKeyEnv(options);
    const set: Record<string, string> = {
      ...keyEnv,
      ...(windows ? { NODE_PTY_USE_CONPTY: '0' } : {}),
    };
    return {
      args: [
        'acp',
        ...(antigravitySkipsPermissions(options)
          ? ['--dangerously-skip-permissions']
          : []),
        ...(options.workingDirectory
          ? ['--add-dir', options.workingDirectory]
          : []),
      ],
      env: {
        mode: 'merge',
        set,
        // The merge replaces inherited keys, including case variants on Windows.
        ...(!keyEnv ? { remove: [GEMINI_API_KEY_ENV] } : {}),
      },
      ...(windows ? { needsConsole: true } : {}),
    };
  },

  /**
   * The caller builds the attachments: Ptah's own server (scoped URL plus the
   * session bearer, name `ptah`), which agy takes as an ACP `http` entry (D9)
   * named {@link ANTIGRAVITY_ACP_PTAH_MCP_NAME}, and the user's servers
   * (`http`, `sse` or `stdio`), which keep their configured names. A user
   * server named {@link ANTIGRAVITY_ACP_PTAH_MCP_NAME} is dropped: it would
   * collide with Ptah's own entry and take over its `mcp_ptah_lane_` tools,
   * which the plan and auto-edit grants trust.
   *
   * Ptah's own entry's URL also gets {@link taggedForAntigravity}'s marker
   * (TASK_2026_2331): agy silently drops any Ptah MCP tool declaration over
   * roughly 2.1 KB (name + description + JSON schema), which breaks tools
   * like `ptah_session_start` and `ptah_agent_spawn` agy needs to run a lane.
   * `extractCallerCli` (`vscode-lm-tools` `mcp-http/http-server.handler.ts`)
   * reads the marker back off the URL the same way it already reads
   * `/session/{id}` into `_callerSessionId`, and `handleToolsList`
   * (`mcp-core/protocol-dispatcher.ts`) shortens only this caller's oversized
   * tool descriptions. No other caller's URL carries the marker, so every
   * other client's tool list is unaffected.
   */
  buildMcpServers(options: AcpSessionOptions): readonly McpServer[] {
    return (options.mcp ?? [])
      .filter((attachment) => attachment.name !== ANTIGRAVITY_ACP_PTAH_MCP_NAME)
      .map((attachment) =>
        toAcpMcpServer(
          attachment.name === PTAH_MCP_ATTACHMENT_NAME
            ? taggedForAntigravity(attachment)
            : attachment,
          attachment.name === PTAH_MCP_ATTACHMENT_NAME
            ? ANTIGRAVITY_ACP_PTAH_MCP_NAME
            : attachment.name,
        ),
      );
  },

  instructionsMeta: antigravityInstructionsMeta,
  // agy keeps the `session/new` append across a restart with
  // `session/resume` or `session/load` (TASK_2026_2301 S2 live probe,
  // 1.5.14); 'meta' would append the instructions a second time.
  instructionsOnRestore: 'none',

  modeFor(options: AcpSessionOptions): string | undefined {
    if (!options.permission) return undefined;
    if (isManualChat(options)) return ANTIGRAVITY_CHAT_ASK_MODE;
    return MODES[options.permission];
  },

  turnStartMode(options: AcpSessionOptions): string | undefined {
    return isManualChat(options) ? ANTIGRAVITY_CHAT_ASK_MODE : undefined;
  },

  approvalTitle(
    request: RequestPermissionRequest,
    options: AcpSessionOptions,
  ): string | undefined {
    if (!isManualChat(options)) return undefined;
    const kind = recordField(recordField(request, 'toolCall'), 'kind');
    return kind === 'switch_mode' ? ANTIGRAVITY_PLAN_EXIT_TITLE : undefined;
  },

  sessionConfig(
    options: AcpSessionConfigInput,
  ): readonly AcpSessionConfigEntry[] {
    const entries: AcpSessionConfigEntry[] = [];
    if (options.model) {
      // Binding: a model agy rejects fails the turn instead of silently
      // running the lane on another model.
      entries.push({ configId: 'model', value: options.model, binding: true });
    }
    const level = options.reasoningEffort
      ? THOUGHT_LEVELS[options.reasoningEffort]
      : undefined;
    if (level && !(options.model && MODEL_EFFORT_SUFFIX.test(options.model))) {
      entries.push({ configId: EFFORT_CONFIG_ID, value: level });
    }
    return entries;
  },

  grantsWithoutAutoApprove: antigravityGrantsWithoutAutoApprove,

  describeError: describeAntigravityError,
};
