/**
 * Slash command router.
 *
 * Owns the chat:continue follow-up slash-command interception path
 * extracted from `ChatSessionService.handleFollowUpSlashCommand`. The
 * session service calls `routeFollowUpSlashCommand` and falls through to
 * regular LLM streaming when the result is null (passthrough).
 *
 * Every log message, MESSAGE_TYPES.CHAT_COMPLETE payload, and
 * `executeSlashCommand` argument shape is preserved byte-identically from
 * the pre-extraction version.
 */

import { injectable, inject } from 'tsyringe';
import {
  isProviderSlashTraversal,
  parseProviderSlashCommand,
} from '@ptah-extension/provider-session-contracts';
import { Logger, RpcUserError, TOKENS } from '@ptah-extension/vscode-core';
import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import { SessionChildRegistry } from '@ptah-extension/cli-agent-runtime';
import type { ModelSettings } from '@ptah-extension/settings-core';
import {
  AuthRequiredError,
  ProviderSessionChatAdapter,
  CodexChatAdapter,
  isCodexChatAdapterError,
  SDK_TOKENS,
  sessionQuestionCards,
  SlashCommandInterceptor,
  type ManualCompactAdmission,
  type SdkAgentAdapter,
  type SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  ProviderAccountService,
  type ActiveProviderResolver,
  type WorkspaceProviderProfileResolver,
} from '@ptah-extension/auth-providers';
import type {
  IAgentAdapter,
  SessionId,
  AgentSessionResumeConfig,
  SessionRuntimeControls,
  ChatContinueParams,
  ChatContinueResult,
  PermissionLevel,
  ProviderAccountSelection,
} from '@ptah-extension/shared';
import {
  MESSAGE_TYPES,
  delegateFirstProviderSupported,
  isGeminiConnectionId,
  PROVIDER_ACCOUNT_RESULT_CODES,
  isChatBuiltinCommand,
  isSafeProviderAccountSummary,
} from '@ptah-extension/shared';
import { ProviderAccountSelectionSchema } from '@ptah-extension/shared/schemas';
import type { ProviderAccountPortRefusal } from '@ptah-extension/auth-providers-tokens';
import {
  OUTPUT_STYLE_TOKENS,
  type OutputStyleSessionActivationService,
} from '@ptah-extension/output-styles';

import {
  resolveClaudeExecution,
  storedChatRuntimeIdentity,
  type ChatRuntimeProfileService,
} from './chat-runtime-profile.service';
import { applyLiveTurnSettings } from './live-turn-settings';
import { providerSessionFailure } from './provider-session-failure';
import { personaPreferences, redactPersonaError } from './redact-persona-error';
import { CHAT_TOKENS } from '../tokens';
import type { ChatSdkContextService } from './chat-sdk-context.service';
import type {
  ChatStreamBroadcaster,
  WebviewManager,
} from '../streaming/chat-stream-broadcaster.service';

/** `/compact` on a provider session: the provider owns its own context. */
export const PROVIDER_SESSION_COMPACT_UNSUPPORTED =
  'This chat provider does not support /compact.';

/** What `/clear` needs of a native chat adapter (Codex or provider session). */
interface ClosableNativeChatAdapter {
  owns(sessionId: SessionId): boolean;
  closeSession(sessionId: SessionId): Promise<void>;
}

/** Local extension until the shared RPC schema carries account selections. */
export interface MainSessionAccountSelection {
  readonly accountSelection?: ProviderAccountSelection;
}

/** Keep account refusals out of AUTH_REQUIRED's recovery/fallback UI. */
export function mainSessionAccountFailure(error: unknown):
  | {
      success: false;
      error: string;
      accountRefusal: ProviderAccountPortRefusal;
    }
  | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return;
  const code = error.code;
  const normalized =
    code === 'binding-conflict'
      ? 'conflict'
      : code === 'linkage-incomplete'
        ? 'invalid-bound'
        : code;
  const known = PROVIDER_ACCOUNT_RESULT_CODES.find(
    (value) => value !== 'ok' && value === normalized,
  );
  if (!known || known === 'ok') return;
  const summary =
    'summary' in error &&
    typeof error.summary === 'string' &&
    isSafeProviderAccountSummary(error.summary)
      ? error.summary
      : 'The session account could not be verified. The conversation was preserved.';
  return {
    success: false,
    error: summary,
    accountRefusal: { code: known, summary },
  };
}

function refuseAccount(code: ProviderAccountPortRefusal['code']): never {
  throw {
    code,
    summary:
      'The session account could not be verified. The conversation was preserved.',
  } satisfies ProviderAccountPortRefusal;
}

/** The only selection the gate forwards: a named profile the SDK run admits. */
export type ResolvedMainAccountSelection = Extract<
  ProviderAccountSelection,
  { kind: 'named' }
>;

/**
 * Pre-context gate shared by fresh, resume/rewind and slash entry points.
 * Registry lookup precedes local metadata: an index without a profile cannot
 * turn a bound SDK session into an ambient session. Defaults apply ONLY to new
 * native main sessions. No caller-supplied route or identity is accepted.
 *
 * Returns the resolved named selection the launch must carry, or `undefined`
 * for the ambient path. Admission, lease and binding belong to the SDK run
 * (`NamedAccountQueryAdmission`); the gate never reserves a route itself.
 */
export async function gateMainSessionAccount(
  dependencies: {
    accounts?: Pick<ProviderAccountService, 'selection' | 'lookupBySdkSession'>;
    activeProvider?: Pick<ActiveProviderResolver, 'resolveActiveAuthForPath'>;
    metadata: Pick<
      SessionMetadataStore,
      'get' | 'resolveAccountBinding' | 'getAccountBound'
    >;
  },
  input: MainSessionAccountSelection & {
    workspacePath?: string;
    sessionId?: string;
  },
): Promise<ResolvedMainAccountSelection | undefined> {
  const { accounts, activeProvider, metadata } = dependencies;
  let selection = input.accountSelection;
  if (selection !== undefined) {
    const parsed = ProviderAccountSelectionSchema.safeParse(selection);
    if (!parsed.success) refuseAccount('conflict');
    selection = parsed.data;
  }
  if (input.sessionId) {
    if (!accounts) {
      const local = await metadata.get(input.sessionId);
      if (local?.accountBinding || selection?.kind === 'named')
        refuseAccount('unavailable-storage');
      return;
    }
    const binding = await metadata.resolveAccountBinding(
      input.sessionId,
      (sdkSessionId) =>
        accounts.lookupBySdkSession({ provider: 'claude', sdkSessionId }),
    );
    if (!binding) {
      // A new default must never bind a legacy conversation retroactively.
      if (selection?.kind === 'named') refuseAccount('invalid-bound');
      return;
    }
    if (!(await metadata.getAccountBound(input.sessionId, binding)))
      refuseAccount('invalid-bound');
    if (binding.provider !== 'claude') refuseAccount('wrong-provider');
    if (binding.identity.kind !== 'known') refuseAccount('identity-unproved');
    if (
      selection?.kind === 'ambient' ||
      (selection?.kind === 'named' && selection.profileId !== binding.profileId)
    )
      refuseAccount('conflict');
    // The run resumes with this stored binding (same runId, no second binding).
    return { kind: 'named', profileId: binding.profileId };
  } else {
    // Explicit ambient adds no account, auth, model or storage calls.
    if (selection?.kind === 'ambient') return;
    if (!accounts || !activeProvider) {
      if (selection?.kind === 'named') refuseAccount('unavailable-storage');
      return;
    }
    // This config-only read must precede model/profile/proxy resolution.
    if (
      activeProvider.resolveActiveAuthForPath(input.workspacePath ?? '')
        .authMethod !== 'claudeCli'
    )
      return;
    if (!selection || selection.kind === 'omitted') {
      const selected = accounts.selection(input.workspacePath ?? '', 'main');
      if (!selected.profileId) return;
      selection = { kind: 'named', profileId: selected.profileId };
    }
  }
  if (selection?.kind !== 'named') refuseAccount('unavailable-storage');
  return { kind: 'named', profileId: selection.profileId };
}

@injectable()
export class ChatSlashCommandRouterService {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.WEBVIEW_MANAGER)
    private readonly webviewManager: WebviewManager,
    @inject(SETTINGS_TOKENS.MODEL_SETTINGS)
    private readonly modelSettings: ModelSettings,
    @inject(TOKENS.AGENT_ADAPTER)
    private readonly sdkAdapter: IAgentAdapter,
    @inject(SDK_TOKENS.SDK_SLASH_COMMAND_INTERCEPTOR)
    private readonly slashCommandInterceptor: SlashCommandInterceptor,
    @inject(CHAT_TOKENS.SDK_CONTEXT)
    private readonly sdkContext: ChatSdkContextService,
    @inject(CHAT_TOKENS.STREAM_BROADCASTER)
    private readonly streamBroadcaster: ChatStreamBroadcaster,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER)
    private readonly workspaceProviderProfileResolver: WorkspaceProviderProfileResolver,
    @inject(SDK_TOKENS.SDK_COMPACTION_COORDINATOR, { isOptional: true })
    private readonly manualCompactAdmission?: ManualCompactAdmission,
    @inject(ProviderAccountService, { isOptional: true })
    private readonly accounts?: ProviderAccountService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER, {
      isOptional: true,
    })
    private readonly activeProvider?: ActiveProviderResolver,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { isOptional: true })
    private readonly metadata?: SessionMetadataStore,
    @inject(CHAT_TOKENS.RUNTIME_PROFILE, { isOptional: true })
    private readonly runtimeProfile?: ChatRuntimeProfileService,
    @inject(SDK_TOKENS.SESSION_RUNTIME_ROUTER, { isOptional: true })
    private readonly runtimeControls: SessionRuntimeControls | null = null,
    @inject(SDK_TOKENS.CODEX_CHAT_ADAPTER, { isOptional: true })
    private readonly nativeAdapter: CodexChatAdapter | null = null,
    @inject(SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER, { isOptional: true })
    private readonly providerSessionAdapter: ClosableNativeChatAdapter | null = null,
    @inject(SessionChildRegistry, { isOptional: true })
    private readonly sessionChildren:
      SessionChildRegistry | undefined = undefined,
    @inject(OUTPUT_STYLE_TOKENS.SESSION_ACTIVATION, { isOptional: true })
    private readonly outputStyleActivation?: OutputStyleSessionActivationService,
  ) {}

  /**
   * Route a follow-up slash command for an active chat session.
   *
   * Returns a structured `ChatContinueResult` if the command was intercepted
   * (native or SDK new-query), or `null` to indicate the caller should
   * proceed with normal LLM streaming.
   *
   * Extracted from `ChatSessionService.handleFollowUpSlashCommand` â€” every
   * log message and MESSAGE_TYPES.CHAT_COMPLETE payload is byte-identical.
   */
  async routeFollowUpSlashCommand(
    prompt: string,
    sessionId: SessionId,
    tabId: string,
    workspacePath: string | undefined,
    params: ChatContinueParams &
      MainSessionAccountSelection & {
        pluginConfigAncestorRoots?: readonly string[];
        readHandoffBlocker?: () => string | undefined;
        derivedSystemPrompt?: string;
        isChildSession?: boolean;
        resolvePermissionLevel?: () => PermissionLevel | undefined;
      },
    preparationProviderId?: string,
  ): Promise<(ChatContinueResult & { startedQuery?: true }) | null> {
    const antigravity = isGeminiConnectionId(preparationProviderId);
    if (antigravity && isProviderSlashTraversal(prompt))
      throw new RpcUserError(
        'Invalid command path.',
        'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      );
    if (antigravity && !parseProviderSlashCommand(prompt)) return null;
    const interceptResult = this.slashCommandInterceptor.intercept(
      prompt,
      antigravity,
    );

    if (interceptResult.action === 'passthrough') {
      return null; // Not a slash command, caller continues with normal flow
    }

    let accountSelection: ResolvedMainAccountSelection | undefined;
    try {
      if (this.metadata) {
        accountSelection = await gateMainSessionAccount(
          {
            accounts: this.accounts,
            activeProvider: this.activeProvider,
            metadata: this.metadata,
          },
          {
            sessionId,
            workspacePath,
            accountSelection: params.accountSelection,
          },
        );
      } else if (this.accounts || params.accountSelection?.kind === 'named') {
        refuseAccount('unavailable-storage');
      }
    } catch (error: unknown) {
      const refusal = mainSessionAccountFailure(error);
      if (!refusal) throw error;
      this.logger.warn('[RPC] slash account admission refused', {
        code: refusal.accountRefusal.code,
      });
      return { ...refusal, sessionId };
    }

    if (interceptResult.action === 'native') {
      this.logger.info('[RPC] chat:continue - native command intercepted', {
        command: interceptResult.commandName,
        sessionId,
      });

      if (interceptResult.commandName === 'clear') {
        // A native session is closed after the interrupt, so its process
        // (Codex thread, provider-session pool slot) is released, not kept.
        const nativeAdapter = [
          this.nativeAdapter,
          this.providerSessionAdapter,
        ].find((adapter) => adapter?.owns(sessionId));
        if (nativeAdapter) {
          try {
            await this.sdkAdapter.interruptSession(sessionId, 'user-stop');
          } finally {
            await nativeAdapter.closeSession(sessionId);
          }
        } else {
          await this.sdkAdapter.interruptSession(sessionId, 'user-stop');
        }

        await this.webviewManager.broadcastMessage(
          MESSAGE_TYPES.CHAT_COMPLETE,
          {
            tabId,
            sessionId,
            command: 'clear',
            message:
              'Conversation cleared. Start a new message to begin fresh.',
          },
        );
        return { success: true, sessionId };
      }
      this.logger.warn('[RPC] chat:continue - unrecognized native command', {
        command: interceptResult.commandName,
        sessionId,
      });
      return { success: true, sessionId };
    }

    if (interceptResult.action === 'new-query') {
      this.logger.info(
        '[RPC] chat:continue - SDK slash command intercepted, starting new query',
        {
          sessionId,
        },
      );
      if (
        !antigravity &&
        interceptResult.commandName === 'compact' &&
        this.manualCompactAdmission
      ) {
        try {
          const decision =
            this.manualCompactAdmission.requestManualCompact(sessionId);
          if (decision.action !== 'send') {
            this.logger.info(
              '[RPC] chat:continue - manual compact admitted without send',
              {
                sessionId,
                decision: decision.action,
              },
            );
            return { success: true, sessionId, settled: true };
          }
        } catch (error) {
          this.logger.warn(
            '[RPC] chat:continue - manual compact admission failed',
            {
              sessionId,
              error: error instanceof Error ? error.message : String(error),
            },
          );
        }
      }
      const mcpServerRunning = this.sdkContext.isMcpServerRunning();
      const enhancedPromptsContent =
        await this.sdkContext.resolveEnhancedPromptsContent(workspacePath);
      const command = interceptResult.rawCommand ?? prompt;
      let reservationId: string | undefined;
      try {
        const metadata = await this.metadata?.get(sessionId);
        // The stored mode survives a tab that sends no flag (restart, recovery).
        // An explicit `cards` wins: that client cannot show the project page.
        const questionCards =
          params.questionCards ?? sessionQuestionCards(metadata);
        const knownSessionChild =
          params.isChildSession === true ||
          !!this.sessionChildren?.get(sessionId) ||
          metadata?.isChildSession === true;
        const mainChat =
          !knownSessionChild &&
          !params.surfaceMode &&
          params.mcpToolProfile !== 'apps';
        // As a main chat start or resume: only a main chat answers the user,
        // on every resume below. The selection is read ONCE, in the scope the
        // relaunch's style activation uses, and feeds both the style and the
        // visual reports gate. Without the activation service both stay absent.
        const visualReports =
          mainChat && this.outputStyleActivation
            ? this.outputStyleActivation.resolveVisualReports(workspacePath)
            : undefined;
        const answerFields = visualReports
          ? { answerAudience: 'user' as const, visualReports }
          : {};
        const identity = this.runtimeProfile
          ? storedChatRuntimeIdentity(sessionId, metadata, workspacePath ?? '')
          : undefined;
        // Read after the last await before prepare(), so the model and the
        // provider profile see the same provider.
        const modelIsStored = !params.model;
        // A child session runs in a worktree: its provider and stored model
        // belong to the workspace it is stored under. Without a path, the
        // stored model is the one of the active workspace.
        const authWorkspace =
          metadata?.workspaceId?.trim() || (workspacePath ?? '');
        const requestedModel =
          params.model ||
          (authWorkspace.trim()
            ? this.modelSettings.selectedModelForPath(authWorkspace)
            : this.modelSettings.selectedModel.get()) ||
          'default';
        const config: AgentSessionResumeConfig = {
          model: requestedModel,
          projectPath: workspacePath,
          mcpServerRunning,
          enhancedPromptsContent,
          tabId,
          ...(params.sessionRole ? { sessionRole: params.sessionRole } : {}),
          ...(questionCards ? { questionCards } : {}),
          ...(params.mcpToolProfile
            ? { mcpToolProfile: params.mcpToolProfile }
            : {}),
          ...(params.ptahUiFence !== undefined
            ? { ptahUiFence: params.ptahUiFence }
            : {}),
          ...answerFields,
          ...(params.systemPrompt ? { systemPrompt: params.systemPrompt } : {}),
        };
        const execution = this.runtimeProfile
          ? await this.runtimeProfile.prepare(config, identity, modelIsStored)
          : await resolveClaudeExecution(
              this.workspaceProviderProfileResolver,
              authWorkspace,
              requestedModel,
              modelIsStored,
            );
        if (
          execution.runtime === 'provider-session' &&
          (execution.seed.profile === 'antigravity' ||
            (execution.seed.profile === 'pi' &&
              interceptResult.commandName !== 'compact'))
        ) {
          const userCommand = {
            ...config,
            prompt,
            userTypedSlash: true as const,
            files: params.files,
            images: params.images,
            clientMessageId: params.clientMessageId,
          };
          const stream = await this.sdkAdapter.resumeSession(
            sessionId,
            userCommand,
          );
          this.streamBroadcaster.streamEventsToWebview(
            sessionId,
            stream,
            tabId,
            undefined,
            personaPreferences(params.systemPrompt),
          );
          return { success: true, sessionId, startedQuery: true };
        }
        if (
          execution.runtime === 'provider-session' &&
          execution.seed.profile !== 'pi' &&
          interceptResult.commandName === 'compact'
        ) {
          // Refused before any compaction reservation or adapter call.
          return {
            success: false,
            sessionId,
            errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
            error: PROVIDER_SESSION_COMPACT_UNSUPPORTED,
          };
        }
        if (
          interceptResult.commandName === 'compact' &&
          this.manualCompactAdmission
        ) {
          try {
            const admission =
              this.manualCompactAdmission.admitManualCompact(sessionId);
            if (admission.decision.action !== 'send') {
              this.logger.info(
                '[RPC] chat:continue - manual compact admitted without send',
                {
                  sessionId,
                  decision: admission.decision.action,
                },
              );
              return { success: true, sessionId, settled: true };
            }
            reservationId = admission.reservationId;
          } catch (error) {
            this.logger.warn(
              '[RPC] chat:continue - manual compact admission failed',
              {
                sessionId,
                error: error instanceof Error ? error.message : String(error),
              },
            );
          }
        }
        if (
          execution.runtime === 'codex-app-server' ||
          (execution.runtime === 'provider-session' &&
            interceptResult.commandName === 'compact')
        ) {
          if (interceptResult.commandName !== 'compact') {
            if (
              this.nativeAdapter &&
              !isChatBuiltinCommand(interceptResult.commandName)
            ) {
              const active = this.sdkAdapter.isSessionActive(sessionId);
              if (!active) {
                await this.nativeAdapter.resumeSessionForSkillLookup(
                  sessionId,
                  config,
                );
              }
              const invoked = await this.nativeAdapter.invokeSkillCommand(
                sessionId,
                command,
                {
                  clientMessageId: params.clientMessageId,
                  files: params.files,
                  images: params.images,
                },
                () =>
                  applyLiveTurnSettings(
                    this.sdkAdapter,
                    this.logger,
                    sessionId,
                    {
                      model: active ? params.model : execution.seed.model,
                      effort: params.effort,
                    },
                  ),
              );
              if (invoked) {
                return { success: true, sessionId };
              }
            }
            return {
              success: false,
              sessionId,
              errorCode: 'CODEX_UNSUPPORTED_OPTION',
              error: `Codex app-server does not support /${interceptResult.commandName} in Ptah chat.`,
            };
          }
          if (!this.runtimeControls) {
            throw new Error('Native session runtime controls are unavailable.');
          }
          if (!this.sdkAdapter.isSessionActive(sessionId)) {
            // Reopen a closed thread without starting an assistant turn.
            await this.sdkAdapter.resumeSession(sessionId, {
              ...config,
              prompt: '',
            });
          }
          await this.runtimeControls.compact(sessionId);
          return { success: true, sessionId, settled: true };
        }
        const effectiveProviderId =
          execution.runtime === 'claude-sdk'
            ? (execution.providerProfile?.providerId ?? metadata?.providerId)
            : execution.seed.providerId;
        const effectiveSystemPrompt =
          params.systemPrompt ||
          (execution.runtime === 'claude-sdk' &&
          !knownSessionChild &&
          delegateFirstProviderSupported(effectiveProviderId)
            ? params.derivedSystemPrompt
            : undefined);
        const useEnhancedPreset =
          execution.runtime === 'claude-sdk' &&
          mainChat &&
          !!enhancedPromptsContent?.trim();
        const outputStyle = useEnhancedPreset
          ? await this.outputStyleActivation?.resolveSessionFields({
              workspaceRoot: workspacePath,
              selectionWorkspacePath: workspacePath,
              ...(visualReports
                ? { selectedStyleName: visualReports.selectedStyleName }
                : {}),
            })
          : undefined;
        const stream = await this.sdkAdapter.executeSlashCommand(
          sessionId,
          command,
          {
            sessionConfig: {
              tabId,
              model:
                execution.runtime === 'claude-sdk'
                  ? execution.model
                  : execution.seed.model,
              projectPath: workspacePath,
              ...(useEnhancedPreset
                ? { preset: 'enhanced' as const, ...outputStyle }
                : {}),
              ...(params.pluginConfigAncestorRoots !== undefined
                ? {
                    pluginConfigAncestorRoots: params.pluginConfigAncestorRoots,
                  }
                : {}),
              ...(params.sessionRole
                ? { sessionRole: params.sessionRole }
                : {}),
              ...(questionCards ? { questionCards } : {}),
              ...(params.mcpToolProfile
                ? { mcpToolProfile: params.mcpToolProfile }
                : {}),
              ...(params.ptahUiFence !== undefined
                ? { ptahUiFence: params.ptahUiFence }
                : {}),
              ...answerFields,
              ...(effectiveSystemPrompt
                ? { systemPrompt: effectiveSystemPrompt }
                : {}),
            },
            mcpServerRunning,
            enhancedPromptsContent,
            tabId,
            ...(knownSessionChild ? { knownSessionChild: true } : {}),
            ...(params.resolvePermissionLevel
              ? { resolvePermissionLevel: params.resolvePermissionLevel }
              : {}),
            ...(interceptResult.commandName === 'session-handoff' &&
            params.readHandoffBlocker
              ? { readQueryReplacementBlocker: params.readHandoffBlocker }
              : {}),
            ...(execution.runtime === 'claude-sdk'
              ? {
                  providerProfile: execution.providerProfile,
                  // Named only: the relaunch resumes on the session's stored binding.
                  ...(accountSelection ? { accountSelection } : {}),
                  // Desktop main chat on the ambient account keeps continuation
                  // redelivery across the relaunch, as its start/resume did.
                  ...(mainChat && !accountSelection
                    ? { continuationRedelivery: true }
                    : {}),
                }
              : {}),
          } satisfies Parameters<SdkAgentAdapter['executeSlashCommand']>[2],
        );
        this.streamBroadcaster.streamEventsToWebview(
          sessionId,
          stream,
          tabId,
          undefined,
          personaPreferences(effectiveSystemPrompt),
        );

        return {
          success: true,
          sessionId,
          startedQuery: true,
          ...(params.sessionRole
            ? { sessionRoleEnforced: execution.runtime === 'claude-sdk' }
            : {}),
        };
      } catch (cause) {
        const slashError = redactPersonaError(
          cause,
          personaPreferences(params.systemPrompt || params.derivedSystemPrompt),
        );
        if (
          antigravity &&
          ProviderSessionChatAdapter.isCompactCoalesced(slashError)
        )
          return { success: true, sessionId, settled: true };
        if (isCodexChatAdapterError(slashError)) {
          if (
            command === '/compact' &&
            slashError.operation === 'compact' &&
            slashError.code === 'runtime-failed'
          ) {
            // The adapter already broadcast CHAT_ERROR. Let the client settle
            // without rendering the same failure from the RPC response again.
            return {
              success: false,
              sessionId,
              settled: true,
              errorCode: 'CODEX_RUNTIME_FAILED',
            };
          }
          // Busy/unavailable admission failures have not broadcast an error.
          throw slashError;
        }
        const providerFailure = providerSessionFailure(slashError);
        if (providerFailure) return { ...providerFailure, sessionId };
        // A named relaunch's refusal keeps its typed code, not AUTH_REQUIRED.
        const refusal = mainSessionAccountFailure(slashError);
        if (refusal) {
          this.logger.warn('[RPC] slash account admission refused', {
            code: refusal.accountRefusal.code,
          });
          return { ...refusal, sessionId };
        }
        // Any other typed refusal keeps its code: continueSession maps an
        // RpcUserError to `errorCode`, and the `finally` below still releases
        // a compact reservation (PR #1450 review).
        if (slashError instanceof RpcUserError) throw slashError;
        const message =
          slashError instanceof Error ? slashError.message : String(slashError);
        this.logger.warn(
          '[RPC] chat:continue - executeSlashCommand rejected by runtime',
          { sessionId, command: interceptResult.commandName, error: message },
        );
        const result: ChatContinueResult = {
          success: false,
          sessionId,
          error: message,
          ...(slashError instanceof AuthRequiredError
            ? {
                errorCode:
                  slashError.kind === 'provider-mismatch'
                    ? 'PROVIDER_MISMATCH'
                    : 'AUTH_REQUIRED',
                ...(slashError.providerId
                  ? { providerId: slashError.providerId }
                  : {}),
              }
            : {}),
        };
        return result;
      } finally {
        if (reservationId !== undefined && this.manualCompactAdmission) {
          try {
            this.manualCompactAdmission.releaseManualReservation(
              sessionId,
              reservationId,
            );
          } catch (error) {
            this.logger.warn(
              '[RPC] chat:continue - manual compact release failed',
              {
                sessionId,
                error: error instanceof Error ? error.message : String(error),
              },
            );
          }
        }
      }
    }

    return null;
  }
}
