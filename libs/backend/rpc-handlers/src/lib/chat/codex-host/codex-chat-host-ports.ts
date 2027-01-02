import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import type {
  CodexHomeAuthService,
  NativeApiKeyAccess,
  ProviderOwnerResolver,
} from '@ptah-extension/auth-providers';
import {
  CodexChatAdapterError,
  PTAH_MCP_PORT,
  PTAH_UI_HINT_CODEX,
  VISUAL_REPORTS_TEXT_CODEX,
  visualReportsActive,
} from '@ptah-extension/agent-sdk';
import type {
  CodexChatAdapterPorts,
  HostAttentionCoordinator,
  PermissionPromptLifecycleEvent,
} from '@ptah-extension/agent-sdk';
import {
  assertCodexApiExecutableSupported,
  type CodexSelectionSnapshotPort,
  buildCodexExecutionProfile,
  CODEX_PTAH_TOOL_TIMEOUT_SEC,
  normalizeCodexWorkspaceKey,
  ptahMcpSessionUrl,
  type CodexContext,
  type CodexExecutionProfileInput,
  type CodexMcpServer,
  type CodexThreadIdentity,
} from '@ptah-extension/codex-runtime';
import { readCodexUserMcpServerNames } from '@ptah-extension/cli-agent-runtime';
import type { IMcpCallerCredentials } from '@ptah-extension/platform-core';
import { INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS } from '@ptah-extension/platform-core';
import type {
  McpSessionEvidence,
  McpSessionEvidenceKey,
} from '@ptah-extension/vscode-lm-tools';
import {
  type McpHttpServerOverride,
  codexSandboxModeSchema,
  isCodexConnectionId,
  resolveNativeSessionProvider,
  DEFAULT_CODEX_SANDBOX_MODE,
  type PermissionResponse,
  type PermissionLevel,
  SessionId,
  TabId,
  MESSAGE_TYPES,
} from '@ptah-extension/shared';
import {
  createChatRuntimeProfileService,
  type ChatRuntimeAdmissionDeps,
} from '../session/chat-runtime-admission';
import { PTAH_NATIVE_TOOL_POLICY } from '../ptah-native-tool-policy';
import { createCodexChatApprovalPresentation } from './codex-chat-approval-presentation';
import {
  classifyCodexChatOptions,
  CodexChatOptionError,
} from './codex-chat-profile-options';
import type { ChatStreamBroadcaster } from '../streaming/chat-stream-broadcaster.service';

export interface CodexChatHostPortsDeps
  extends
    ChatRuntimeAdmissionDeps,
    Pick<
      CodexChatAdapterPorts,
      'logger' | 'info' | 'createScope' | 'metadata' | 'approvals' | 'callbacks'
    > {
  /** Resolve by chat session id; the runtime identity store itself is keyed by context id. */
  readResumeIdentity(
    sessionId: SessionId,
  ): Promise<CodexThreadIdentity | undefined>;
  readSavedPermissionLevel(workspacePath: string): PermissionLevel;
  /** Return the reference already admitted for this open on hosts with separate admission. */
  usageRefFor?(
    input: Parameters<CodexChatAdapterPorts['profile']>[0],
    sessionId?: SessionId,
  ): string | undefined;
  usageRefForHome?(home: string): Promise<string | undefined>;
  /** A billing read alone cannot authorize a native dispatch. */
  readonly billingAuth?: Pick<CodexHomeAuthService, 'forHome' | 'admit'>;
  readonly nativeKeys?: Pick<
    NativeApiKeyAccess,
    'revision' | 'forCodexApiLaunch' | 'isLaunchCredentialCurrent'
  >;
  readonly selectionSnapshot?: Pick<
    CodexSelectionSnapshotPort,
    'selectForOpen'
  >;
  /**
   * Names the owner an API-key home bills, so its usage reaches the spend
   * ledger (issue #1583). Absent: API-key usage is recorded without an owner,
   * which the ledger ignores, as before.
   */
  readonly codexOwner?: Pick<ProviderOwnerResolver, 'ownerForCodexHome'> &
    Partial<
      Pick<
        ProviderOwnerResolver,
        'ownerForCodexApiHome' | 'codexApiSpendOwnerKey'
      >
    >;
  broadcaster: Pick<ChatStreamBroadcaster, 'streamEventsToWebview'>;
  tabId(sessionId: SessionId): string;
  mcpCredentials?: IMcpCallerCredentials;
  /** Authenticated session evidence from the Ptah MCP HTTP server. */
  catalogProbe?: {
    waitForSessionCatalog(
      key: McpSessionEvidenceKey,
      timeoutMs: number,
      signal?: AbortSignal,
      notBefore?: number,
    ): Promise<McpSessionEvidence | undefined>;
  };
  /** Releases the host notice the webview attention observer raised for a request. */
  hostAttention?: Pick<HostAttentionCoordinator, 'resolve'>;
  /**
   * Gateway notices. Electron binds this to
   * `SdkPermissionHandler.publishPromptLifecycle`; other hosts may omit it.
   */
  promptLifecycle?: {
    publish(event: PermissionPromptLifecycleEvent): void;
  };
}

export interface CodexChatHostPorts extends Omit<
  CodexChatAdapterPorts,
  'driver'
> {
  /** Host permission bridge must try this before the Claude permission handler. */
  handlePermissionResponse(response: PermissionResponse): boolean;
}

export const CODEX_CHAT_PTAH_AUTH_REFERENCE = 'mcp.ptah.authorization';
const CODEX_CHAT_CATALOG_TIMEOUT_MS = 15_000;

/** Ptah MCP is running but the chat has neither a tab id nor a session id to route by. */
export class CodexChatRoutingError extends Error {
  readonly code = 'ptah-mcp-routing-id-missing';

  constructor() {
    super(
      'Codex chat cannot attach Ptah MCP: no tab id or session id to route the session by.',
    );
    this.name = 'CodexChatRoutingError';
  }
}

/** Two user MCP servers map to the same Codex server name; the message names originals only. */
export class CodexChatMcpServerNameError extends Error {
  readonly code = 'codex-mcp-server-name-collision';

  constructor(readonly serverNames: readonly string[]) {
    super(
      `Codex chat cannot attach MCP servers ${serverNames.map((name) => `"${name}"`).join(', ')}: their names map to the same Codex server name.`,
    );
    this.name = 'CodexChatMcpServerNameError';
  }
}

/** A user MCP server URL is not a valid http(s) URL; the message names the server only. */
export class CodexChatMcpServerUrlError extends Error {
  readonly code = 'codex-mcp-server-url-invalid';

  constructor(readonly serverName: string) {
    super(
      `Codex chat cannot attach MCP server "${serverName}": its URL is not a valid http(s) URL.`,
    );
    this.name = 'CodexChatMcpServerUrlError';
  }
}

/** `consumer` selects the runtime route. It is not a Codex thread option, so classification must not reject it. */
function withoutRuntimeConsumer<
  T extends { readonly consumer?: 'chat' | 'gateway' },
>(config: T): Omit<T, 'consumer'> {
  if (config.consumer === undefined) return config;
  const { consumer: _consumer, ...options } = config;
  return options;
}

type CodexHttpMcpServer = Extract<
  CodexMcpServer,
  { readonly transport: 'http' | 'sse' }
>;

interface CodexUserMcpServers {
  readonly servers: readonly CodexHttpMcpServer[];
  readonly secrets: ReadonlyMap<string, string>;
}

/**
 * Map the user's MCP servers (OAuth, caller overrides) to Codex http
 * servers. The profile keeps references only; every header value and any URL
 * that carries a query, userinfo or hash travels in the returned secrets.
 */
function userMcpServers(
  overrides: Readonly<Record<string, McpHttpServerOverride>> | undefined,
): CodexUserMcpServers {
  const servers: CodexHttpMcpServer[] = [];
  const secrets = new Map<string, string>();
  const originals = new Map<string, string>();
  for (const [original, override] of Object.entries(overrides ?? {})) {
    // Codex applies server names as dotted config keys (OAuth keys carry dots).
    const name = original.replace(/[^A-Za-z0-9_-]/g, '_');
    const previous = originals.get(name);
    if (previous !== undefined)
      throw new CodexChatMcpServerNameError([previous, original].sort());
    originals.set(name, original);
    let parsed: URL;
    try {
      parsed = new URL(override.url);
    } catch {
      // The parser's message may echo the URL; name the server only.
      throw new CodexChatMcpServerUrlError(original);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      throw new CodexChatMcpServerUrlError(original);
    const secretUrl =
      parsed.search !== '' ||
      parsed.hash !== '' ||
      parsed.username !== '' ||
      parsed.password !== '';
    let urlReference: string | undefined;
    if (secretUrl) {
      urlReference = `mcp.${name}.url`;
      secrets.set(urlReference, override.url);
    }
    const headerReferences: Record<string, string> = {};
    Object.entries(override.headers ?? {}).forEach(([header, value], index) => {
      // An empty header carries nothing and the runtime refuses empty secrets.
      if (value === '') return;
      const reference = `mcp.${name}.header.${index}`;
      headerReferences[header] = reference;
      secrets.set(reference, value);
    });
    servers.push({
      name,
      transport: 'http',
      url: secretUrl ? `${parsed.origin}${parsed.pathname}` : override.url,
      ...(urlReference !== undefined ? { urlReference } : {}),
      headerReferences,
    });
  }
  return { servers, secrets };
}

export async function resolveBillingMode(
  home: string,
  auth: Pick<CodexHomeAuthService, 'forHome'> | undefined,
  logger: Pick<CodexChatHostPortsDeps['logger'], 'error'>,
  context?: CodexContext,
  signal?: AbortSignal,
): Promise<'api-key' | 'subscription' | 'unknown'> {
  try {
    if (context?.identity?.providerId === 'codex-api') {
      if (
        context.identity.normalizedHome !== home ||
        context.identity.apiTransport !== 'env-key'
      )
        return 'unknown';
      return (await context.readBillingMode?.()) === 'api-key'
        ? 'api-key'
        : 'unknown';
    }
    if (context?.readBillingMode) return await context.readBillingMode();
    return (await auth?.forHome(home).getBillingMode()) ?? 'unknown';
  } catch {
    // degradation-audit: reported - billing falls back to unknown and the failure is logged.
    // A cancelled open closes its context, which rejects the pending account read;
    // the adapter discards that result, so it is not an account-status failure.
    if (signal?.aborted) return 'unknown';
    logger.error(
      '[CodexChatHostPorts] Native billing mode resolution failed.',
      new Error('Codex App Server account status is unavailable.'),
    );
    return 'unknown';
  }
}

/** API display identity and the historical home spend address are distinct. */
export function resolveCodexBillingOwner(
  home: string,
  providerId: string,
  billingMode: 'api-key' | 'subscription' | 'unknown',
  owners: CodexChatHostPortsDeps['codexOwner'],
  logger: Pick<CodexChatHostPortsDeps['logger'], 'warn'>,
): {
  owner?: ReturnType<ProviderOwnerResolver['ownerForCodexHome']>;
  ownerKey?: string;
} {
  if (!owners) return {};
  try {
    if (providerId === 'openai-codex' && billingMode === 'subscription')
      return { owner: owners.ownerForCodexHome(home) };
    if (
      providerId === 'codex-api' &&
      billingMode === 'api-key' &&
      owners.ownerForCodexApiHome &&
      owners.codexApiSpendOwnerKey
    ) {
      return {
        owner: owners.ownerForCodexApiHome(home),
        ownerKey: owners.codexApiSpendOwnerKey(home),
      };
    }
  } catch {
    // degradation-audit: reported - keep usage unattributed on resolver failure.
    logger.warn(
      '[CodexChatHostPorts] Codex owner unresolved. Usage is unattributed.',
    );
  }
  return {};
}

function refuseProviderResume(): never {
  throw Object.assign(
    new CodexChatAdapterError('identity-mismatch', 'identity'),
    {
      message:
        'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.',
    },
  );
}

async function prepareApiChat(
  deps: CodexChatHostPortsDeps,
  normalizedHome: string,
  cwd: string,
  overrides: ReadonlyMap<string, CodexHttpMcpServer>,
) {
  const { nativeKeys, selectionSnapshot } = deps;
  if (!nativeKeys || !selectionSnapshot)
    throw new CodexChatAdapterError('unavailable', 'billing');
  const selection = await selectionSnapshot.selectForOpen();
  await assertCodexApiExecutableSupported(
    selection.selected,
    selection.bundledFallback,
  );
  const discovery = await readCodexUserMcpServerNames(cwd, {
    codexHome: normalizedHome,
    includePtah: true,
  });
  if (
    !discovery.complete ||
    discovery.names.some((name) => name === 'ptah' || overrides.has(name))
  )
    throw new CodexChatAdapterError('unavailable', 'MCP isolation');
  try {
    const revision = nativeKeys.revision('codex-api');
    const apiCredential =
      revision === undefined
        ? undefined
        : await nativeKeys.forCodexApiLaunch(revision);
    if (apiCredential && apiCredential.revision === revision) {
      return {
        apiLaunch: { selection, apiCredential },
        disabledUserMcpServers: Object.freeze([...discovery.names]),
        admitChatDispatch: async (home: string, connection: string) =>
          home === normalizedHome &&
          connection === 'codex-api' &&
          // degradation-audit: reported - a failed currency check is reported as revoked, which fails closed.
          nativeKeys
            .isLaunchCredentialCurrent(apiCredential)
            .catch(() => false),
      };
    }
  } catch {
    // Store errors may include private data. Expose only the fixed refusal below.
  }
  throw new CodexChatAdapterError('unavailable', 'billing');
}

export function createCodexChatHostPorts(
  deps: CodexChatHostPortsDeps,
): CodexChatHostPorts {
  const service = createChatRuntimeProfileService(deps);
  const approval = createCodexChatApprovalPresentation({
    logger: deps.logger,
    approvals: {
      respond: (address, reply) => deps.approvals.respond(address, reply),
    },
    tabId: (sessionId) => deps.tabId(sessionId),
    webviewManager: deps.webviewManager,
    promptLifecycle: {
      publish: (event) => deps.promptLifecycle?.publish(event),
    },
    hostAttention: {
      resolve: (key, timestamp) => deps.hostAttention?.resolve(key, timestamp),
    },
    setTimer: (callback, delay) => setTimeout(callback, delay),
    clearTimer: (timer) => clearTimeout(timer),
  });
  return {
    logger: deps.logger,
    info: deps.info,
    createScope: deps.createScope,
    metadata: deps.metadata,
    approvals: deps.approvals,
    callbacks: (id, turn, billingMode) => deps.callbacks(id, turn, billingMode),
    async resolveBilling(context, home, signal) {
      const billingMode = await resolveBillingMode(
        home,
        deps.billingAuth,
        deps.logger,
        context,
        signal,
      );
      const attribution = resolveCodexBillingOwner(
        home,
        context.identity.providerId,
        billingMode,
        deps.codexOwner,
        deps.logger,
      );
      return { billingMode, ...attribution };
    },
    checkOptions(config) {
      const { rejected } = classifyCodexChatOptions(
        withoutRuntimeConsumer(config),
      );
      if (rejected.length > 0) throw new CodexChatOptionError(rejected[0]);
      // Classification strips ambient inputs; active turns consume only the prompt.
      // Profile notices belong to session preparation and must not repeat per turn.
    },
    async profile(input, sessionId) {
      const consumer = input.consumer ?? 'chat';
      const {
        supported: config,
        rejected,
        stripped,
      } = classifyCodexChatOptions(withoutRuntimeConsumer(input));
      const attachPtahMcp = input.mcpServerRunning === true;
      // A normal chat must not quietly continue tool-less when the local MCP
      // server was unavailable at admission. Secondary gateway consumers may
      // intentionally run without it.
      if (consumer === 'chat' && input.mcpServerRunning === false)
        throw new CodexChatAdapterError('ptah-mcp-unavailable', 'profile');
      if (stripped.includes('thinking')) {
        deps.logger.info(
          'Thinking is not applied to Codex chat; Codex uses native effort.',
          {
            code: 'codex-thinking-not-applied',
          },
        );
      }
      if (stripped.includes('outputStyleName')) {
        deps.logger.info('Output style by name is not applied to Codex chat.', {
          code: 'codex-output-style-not-applied',
        });
      }
      if (rejected.length > 0) throw new CodexChatOptionError(rejected[0]);
      // Claude main-chat parity: the session segment carries the tab id when
      // present, else the session id; never attach Ptah MCP anonymously.
      const routingId =
        typeof input.tabId === 'string' && input.tabId.trim() !== ''
          ? input.tabId
          : sessionId;
      if (attachPtahMcp && !routingId) throw new CodexChatRoutingError();
      // Map before any resolution so a bad server fails fast, like a rejected option.
      const user = userMcpServers(
        'mcpServersOverride' in input ? input.mcpServersOverride : undefined,
      );
      if (user.servers.length > 0) {
        // Names and transports only; URLs and headers may carry secrets.
        // "Configured" is not reachability: nothing has connected yet.
        deps.logger.info('User MCP servers are configured for Codex chat.', {
          code: 'codex-user-mcp-configured',
          serverNames: user.servers.map((server) => server.name).sort(),
          transports: [
            ...new Set(user.servers.map((server) => server.transport)),
          ],
        });
      }
      const resume = sessionId
        ? await deps.readResumeIdentity(sessionId)
        : undefined;
      if (sessionId && !resume)
        throw new Error('Native resume identity unavailable');
      if (resume && resume.threadId !== sessionId)
        throw new Error('Native resume identity mismatch');
      let identity;
      if (resume && sessionId) {
        const cli = resume.providerId === 'codex-api' ? 'codex-api' : 'codex';
        if (
          !isCodexConnectionId(resume.providerId) ||
          resume.apiTransport !== (cli === 'codex-api' ? 'env-key' : undefined)
        )
          refuseProviderResume();
        const restored = resolveNativeSessionProvider({
          cli,
          identity: {
            version: 1,
            sessionId,
            runtime: 'codex-app-server',
            providerId: resume.providerId,
            workspaceId: resume.workspaceId,
            codex: { normalizedHome: resume.normalizedHome },
          },
        });
        if (
          !restored.ok ||
          restored.cli !== cli ||
          restored.identity.providerId !== resume.providerId
        )
          refuseProviderResume();
        identity = restored.identity;
      }
      const execution = await service.prepare(
        input.consumer === undefined ? config : { ...config, consumer },
        identity,
      );
      if (execution.runtime !== 'codex-app-server')
        throw new Error('Native provider required');
      const { seed, cwd, workspacePath } = execution;
      if (resume && resume.providerId !== seed.providerId)
        refuseProviderResume();
      const mcpServers = new Map<string, CodexHttpMcpServer>();
      // Keep the host's session-scoped Ptah entry ahead of user overrides.
      const ptahSessionUrl =
        attachPtahMcp && routingId
          ? ptahMcpSessionUrl(PTAH_MCP_PORT, routingId, cwd)
          : undefined;
      if (ptahSessionUrl) {
        mcpServers.set('ptah', {
          name: 'ptah',
          transport: 'http',
          // Live binding: read the port the host bound at open time.
          url: ptahSessionUrl,
          headerReferences: {},
          toolTimeoutSec: CODEX_PTAH_TOOL_TIMEOUT_SEC,
        });
      }
      for (const server of user.servers) {
        if (server.name === 'ptah' && ptahSessionUrl) {
          deps.logger.debug('Ignoring user Ptah MCP override for Codex chat.');
          continue;
        }
        mcpServers.set(server.name, server);
      }
      const secrets = new Map(user.secrets);
      let releasePtahCredential: (() => void) | undefined;
      let ptahCredentialSubject: string | undefined;
      if (ptahSessionUrl) {
        for (const reference of secrets.keys()) {
          if (reference.startsWith('mcp.ptah.')) secrets.delete(reference);
        }
      }
      if (ptahSessionUrl && mcpServers.get('ptah')?.url === ptahSessionUrl) {
        try {
          const credentials = deps.mcpCredentials;
          if (!credentials || !routingId)
            throw new Error('Codex chat credential port is unavailable');
          const credentialSubject = `codex-chat:${randomUUID()}`;
          ptahCredentialSubject = credentialSubject;
          let released = false;
          releasePtahCredential = () => {
            if (released) return;
            credentials.revokeSubject(credentialSubject);
            released = true;
          };
          const tab = TabId.safeParse(input.tabId ?? '');
          const session = SessionId.safeParse(sessionId);
          const codexGatewayPrompt =
            consumer === 'chat' && (tab || session)
              ? approval.gatewayPrompt(tab, session)
              : null;
          if (!codexGatewayPrompt) {
            deps.logger.warn(
              'Workspace MCP connectors withheld from Codex chat because no approval route is available.',
              {
                code: 'codex-gateway-approval-unavailable',
                sessionId: routingId,
              },
            );
          }
          const token = z
            .string()
            .regex(/^[A-Za-z0-9_-]{43}$/)
            .parse(
              credentials.issue(
                {
                  kind: 'session',
                  sessionId: routingId,
                  workspaceRoot: cwd,
                  capability: 'privileged',
                  ...(codexGatewayPrompt && {
                    gatewayApproval: {
                      mode: 'per-call-callback',
                      prompt: codexGatewayPrompt,
                    },
                  }),
                },
                credentialSubject,
                INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS,
              ),
            );
          mcpServers.set('ptah', {
            name: 'ptah',
            transport: 'http',
            url: ptahSessionUrl,
            headerReferences: {},
            authReference: CODEX_CHAT_PTAH_AUTH_REFERENCE,
            toolTimeoutSec: CODEX_PTAH_TOOL_TIMEOUT_SEC,
          });
          secrets.set(CODEX_CHAT_PTAH_AUTH_REFERENCE, token);
        } catch {
          try {
            releasePtahCredential?.();
          } catch (cleanupError) {
            deps.logger.error(
              '[CodexChatHostPorts] Ptah MCP credential cleanup failed.',
              cleanupError instanceof Error
                ? cleanupError
                : new Error(String(cleanupError)),
            );
          }
          releasePtahCredential = undefined;
          ptahCredentialSubject = undefined;
          mcpServers.delete('ptah');
          deps.logger.warn(
            'Ptah MCP credential is unavailable for Codex chat.',
            { code: 'codex-ptah-mcp-credential-unavailable' },
          );
          if (consumer === 'chat')
            throw new CodexChatAdapterError('ptah-mcp-unavailable', 'profile');
        }
      }
      if (ptahSessionUrl && mcpServers.get('ptah')?.url === ptahSessionUrl) {
        // Once per open (profile runs at open, not per turn). Pathname only:
        // host, port, userinfo, query and hash can carry secrets; routing ids
        // in the path are the session address and are allowed.
        deps.logger.info('Ptah MCP is attached to Codex chat.', {
          code: 'ptah-mcp-attached',
          path: new URL(ptahSessionUrl).pathname,
        });
      }
      try {
        const entries: CodexExecutionProfileInput['paths']['entries'] = {};
        const paths = [
          cwd,
          seed.home,
          ...('files' in config ? (config.files ?? []) : []),
        ];
        for (const path of paths) {
          const absolute = resolve(cwd, path);
          try {
            const [info, canonical] = await Promise.all([
              stat(absolute),
              realpath(absolute),
            ]);
            entries[absolute] = {
              kind: info.isDirectory() ? 'directory' : 'file',
              realpath: canonical,
            };
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !('code' in error) ||
              error.code !== 'ENOENT'
            )
              throw error;
            entries[absolute] = { kind: 'missing' };
          }
        }
        const profileInput: CodexExecutionProfileInput = {
          paths: {
            platform: process.platform === 'win32' ? 'win32' : 'posix',
            baseDirectory: cwd,
            entries,
          },
          session: {
            contextId: resume?.contextId ?? randomUUID(),
            consumer,
            normalizedHome: seed.home,
            providerId: seed.providerId,
            workspaceId: workspacePath,
            cwd,
            model: seed.model,
            effort: config.effort,
            permissionLevel:
              config.permissionLevel ??
              deps.readSavedPermissionLevel(workspacePath),
            systemPrompt: config.systemPrompt,
            enhancedPrompt: config.enhancedPromptsContent,
            outputStyle: config.outputStyleBody,
            attachments: [
              ...('files' in config ? (config.files ?? []) : []).map(
                (path) => ({
                  type: 'file' as const,
                  path,
                }),
              ),
              ...('images' in config ? (config.images ?? []) : []).map(
                (image) => ({ type: 'image' as const, ...image }),
              ),
            ],
            ...(mcpServers.size > 0
              ? { mcpServers: [...mcpServers.values()] }
              : {}),
          },
        };
        let developerPrompt = profileInput.session.developerPrompt;
        if (ptahSessionUrl && mcpServers.get('ptah')?.url === ptahSessionUrl) {
          developerPrompt = [developerPrompt, PTAH_NATIVE_TOOL_POLICY]
            .filter((part) => part !== undefined)
            .join('\n\n');
        }
        if (
          config.ptahUiFence === true &&
          (config.mcpToolProfile ?? 'coding') === 'coding'
        ) {
          // The switch text rides with the hint, inside the same condition.
          const visualReports = visualReportsActive(
            { ptahUiHint: true, answerAudience: config.answerAudience },
            config.visualReports,
          );
          developerPrompt = [
            developerPrompt,
            PTAH_UI_HINT_CODEX,
            visualReports ? VISUAL_REPORTS_TEXT_CODEX : undefined,
          ]
            .filter((part) => part !== undefined)
            .join('\n\n');
        }
        const validated = buildCodexExecutionProfile({
          ...profileInput,
          session: {
            ...profileInput.session,
            developerPrompt,
            codexSandboxMode: codexSandboxModeSchema.parse(
              deps.workspaceProvider.getConfiguration(
                'ptah',
                'agentOrchestration.codexSandboxMode',
                DEFAULT_CODEX_SANDBOX_MODE,
              ),
            ),
          },
        });
        // Bind the selected connection after validation. Only the in-memory
        // runtime gets this gate, never the fingerprint, identity or wire data.
        const { normalizedHome, providerId } = validated;
        if (
          resume &&
          (resume.normalizedHome !== validated.normalizedHome ||
            normalizeCodexWorkspaceKey(resume.workspaceId, process.platform) !==
              normalizeCodexWorkspaceKey(
                validated.workspaceId,
                process.platform,
              ))
        )
          throw new Error('Native resume identity mismatch');
        const api =
          providerId === 'codex-api'
            ? await prepareApiChat(deps, normalizedHome, cwd, mcpServers)
            : undefined;
        const profile = Object.freeze({
          ...validated,
          ...(api && { disabledUserMcpServers: api.disabledUserMcpServers }),
          admitChatDispatch:
            api?.admitChatDispatch ??
            ((home: string, connection: string) =>
              deps.billingAuth &&
              home === normalizedHome &&
              connection === 'openai-codex' &&
              providerId === connection
                ? deps.billingAuth.admit(normalizedHome, connection)
                : Promise.resolve(false)),
        });
        const catalogSubject = ptahCredentialSubject;
        const awaitPtahCatalog =
          consumer === 'chat' &&
          ptahSessionUrl &&
          mcpServers.get('ptah')?.authReference ===
            CODEX_CHAT_PTAH_AUTH_REFERENCE &&
          deps.catalogProbe &&
          catalogSubject
            ? async (signal: AbortSignal): Promise<boolean> => {
                const evidence = await deps.catalogProbe?.waitForSessionCatalog(
                  {
                    port: Number(new URL(ptahSessionUrl).port),
                    sessionId: routingId as string,
                    workspaceRoot: cwd,
                    toolProfile: 'coding',
                    credentialSubject: catalogSubject,
                  },
                  CODEX_CHAT_CATALOG_TIMEOUT_MS,
                  signal,
                );
                return (
                  evidence?.credentialSubject === catalogSubject &&
                  evidence?.catalogRequestedAt !== undefined
                );
              }
            : undefined;
        let usageRef = api
          ? undefined
          : 'usageRef' in execution && typeof execution.usageRef === 'string'
            ? execution.usageRef
            : deps.usageRefFor?.(input, sessionId);
        if (!api && usageRef === undefined && deps.usageRefForHome) {
          // Fail the open: a turn written without its account would stay in the legacy scope.
          usageRef = await deps.usageRefForHome(seed.home);
        }
        return {
          profile,
          ...(api && { apiLaunch: api.apiLaunch }),
          resume,
          ...(usageRef === undefined ? {} : { usageRef }),
          ...(secrets.size > 0 && { secrets }),
          ...(awaitPtahCatalog && { awaitPtahCatalog }),
          ...(releasePtahCredential && { releasePtahCredential }),
        };
      } catch (error) {
        try {
          releasePtahCredential?.();
        } catch (cleanupError) {
          deps.logger.error(
            '[CodexChatHostPorts] Ptah MCP credential cleanup failed.',
            cleanupError instanceof Error
              ? cleanupError
              : new Error(String(cleanupError)),
          );
        }
        throw error;
      }
    },
    presentation: approval.presentation,
    handlePermissionResponse: approval.handlePermissionResponse,
    replacement: {
      validateReplacement(request, input) {
        if (
          request.kind !== 'command' ||
          Object.keys(input).some((name) => name !== 'command')
        )
          return undefined;
        const command = input['command'];
        return typeof command === 'string' && command.trim()
          ? command
          : undefined;
      },
      failed() {
        deps.logger.error('Codex approval follow-up failed.');
      },
    },
    publish: (id, stream) =>
      deps.broadcaster.streamEventsToWebview(id, stream, deps.tabId(id)),
    publishNotice: async (id, events) => {
      for (const event of events) {
        await deps.webviewManager.broadcastMessage(MESSAGE_TYPES.CHAT_CHUNK, {
          tabId: deps.tabId(id),
          sessionId: id,
          event,
        });
      }
    },
  };
}
