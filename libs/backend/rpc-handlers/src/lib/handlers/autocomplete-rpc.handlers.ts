/**
 * Autocomplete RPC Handlers
 *
 * Handles autocomplete-related RPC methods: autocomplete:agents, autocomplete:commands.
 * Uses AgentDiscoveryService and CommandDiscoveryService for discovery.
 */

import { injectable, inject } from 'tsyringe';
import {
  Logger,
  RpcHandler,
  RpcUserError,
  TOKENS,
} from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import {
  AutocompleteAgentsParams,
  AutocompleteCommandsParams,
  type AutocompleteCommandInfo,
  isGeminiConnectionId,
  providerRuntimeFor,
} from '@ptah-extension/shared';
import type { RpcMethodName } from '@ptah-extension/shared';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  CODEX_RUNTIME_TOKENS,
  type CodexActiveSkillCatalog,
} from '@ptah-extension/codex-runtime';
import {
  ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
  resolveAntigravitySlashCommand,
  type AntigravitySlashTemplateRef,
  type ProviderAvailableCommand,
} from '@ptah-extension/provider-session-contracts';
import { isRemoteCaller } from '../remote-access/remote-file-access-policy';
import { isAuthorizedRealWorkspace } from '../utils/workspace-authorization';
import {
  parseAutocompleteAgentsParams,
  parseAutocompleteCommandsParams,
} from './autocomplete-rpc.schema';

/**
 * Optional host-bound token for Antigravity live command and contained template lookup.
 * Bound by Electron in `provider-session-composition.ts`; omitted on other hosts.
 */
export const AUTOCOMPLETE_ANTIGRAVITY_LOOKUP = Symbol.for(
  'AutocompleteAntigravityLookup',
);

export interface AntigravityCommandLookup {
  peekAvailableCommands(input: {
    readonly sessionId?: string;
    readonly providerId: string;
    readonly workspaceRoot: string;
  }): readonly ProviderAvailableCommand[] | undefined;
  listTemplates(input: {
    readonly sessionId?: string;
    readonly providerId: string;
    readonly workspaceRoot: string;
  }): Promise<readonly AntigravitySlashTemplateRef[]>;
}

/** Discovery entries can carry the file body, which no picker shows. */
interface DiscoveredAgents {
  readonly agents?: readonly { readonly prompt?: string }[];
}

interface DiscoveredCommands {
  readonly commands?: readonly { readonly template?: string }[];
}

interface AgentDiscoveryService {
  searchAgents(request: {
    query: string;
    maxResults?: number;
    /** Explicit workspace; omitted → process-global active folder. */
    workspaceRoot?: string;
  }): Promise<DiscoveredAgents>;
}

interface CommandDiscoveryService {
  searchCommands(request: {
    query: string;
    maxResults?: number;
    /** Explicit workspace; omitted → process-global active folder. */
    workspaceRoot?: string;
  }): Promise<DiscoveredCommands>;
}

/**
 * RPC handlers for autocomplete operations
 */
@injectable()
export class AutocompleteRpcHandlers {
  static readonly METHODS = [
    'autocomplete:agents',
    'autocomplete:commands',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(TOKENS.AGENT_DISCOVERY_SERVICE)
    private readonly agentDiscovery: AgentDiscoveryService,
    @inject(TOKENS.COMMAND_DISCOVERY_SERVICE)
    private readonly commandDiscovery: CommandDiscoveryService,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    @inject(CODEX_RUNTIME_TOKENS.ActiveSkillCatalog, { isOptional: true })
    private readonly codexCatalog?: Pick<CodexActiveSkillCatalog, 'list'>,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspaceProvider?: Pick<
      IWorkspaceProvider,
      'getWorkspaceRoot'
    > &
      Partial<Pick<IWorkspaceProvider, 'getWorkspaceFolders'>>,
    @inject(AUTOCOMPLETE_ANTIGRAVITY_LOOKUP, { isOptional: true })
    private readonly antigravityLookup?: AntigravityCommandLookup,
  ) {}

  /**
   * Register all autocomplete RPC methods
   */
  register(): void {
    this.registerAgents();
    this.registerCommands();

    this.logger.debug('Autocomplete RPC handlers registered', {
      methods: ['autocomplete:agents', 'autocomplete:commands'],
    });
  }

  /**
   * autocomplete:agents - Search for agents
   */
  private registerAgents(): void {
    this.rpcHandler.registerMethod<AutocompleteAgentsParams, unknown>(
      'autocomplete:agents',
      async (params) => {
        const remote = isRemoteCaller();
        // Validate BEFORE the try: a malformed payload is a caller fault, not
        // a discovery failure, so it must not be wrapped as one or reported to
        // Sentry as a backend error.
        const parsed = parseAutocompleteAgentsParams(params);
        if (!parsed) {
          throw new Error(
            'Invalid autocomplete:agents parameters: expected optional ' +
              'query (string), maxResults (non-negative integer) and ' +
              'workspaceRoot (non-empty absolute path).',
          );
        }
        try {
          const { query, maxResults, workspaceRoot } = parsed;
          this.logger.debug('RPC: autocomplete:agents called', {
            query,
            maxResults,
            workspaceRoot,
          });
          const result = await this.agentDiscovery.searchAgents({
            query: query || '',
            maxResults,
            workspaceRoot,
          });
          if (!remote || !result.agents) return result;
          // The entries are shared with the discovery cache: copy, never edit.
          return {
            ...result,
            agents: result.agents.map(({ prompt: _prompt, ...agent }) => agent),
          };
        } catch (error) {
          this.logger.error(
            'RPC: autocomplete:agents failed',
            error instanceof Error ? error : new Error(String(error)),
          );
          this.sentryService.captureException(
            error instanceof Error ? error : new Error(String(error)),
            { errorSource: 'AutocompleteRpcHandlers.registerAgents' },
          );
          throw new Error(
            `Failed to search agents: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      },
    );
  }

  /**
   * autocomplete:commands - Search for commands
   */
  private registerCommands(): void {
    this.rpcHandler.registerMethod<AutocompleteCommandsParams, unknown>(
      'autocomplete:commands',
      async (params) => {
        const remote = isRemoteCaller();
        // Validate BEFORE the try — see registerAgents.
        const parsed = parseAutocompleteCommandsParams(params);
        if (!parsed) {
          throw new Error(
            'Invalid autocomplete:commands parameters: expected optional ' +
              'query (string), maxResults (non-negative integer) and ' +
              'workspaceRoot (non-empty absolute path).',
          );
        }
        try {
          const { query, maxResults, workspaceRoot, providerId, sessionId } =
            parsed;
          this.logger.debug('RPC: autocomplete:commands called', {
            query,
            maxResults,
            workspaceRoot,
          });
          if (providerId && isGeminiConnectionId(providerId)) {
            return await this.listAntigravityCommands({
              providerId,
              sessionId,
              workspaceRoot,
              query,
              maxResults,
            });
          }
          const runtime =
            providerId === 'ptah-cli'
              ? 'ptah-cli'
              : providerRuntimeFor(providerId ?? 'anthropic');
          if (runtime === 'codex-app-server') {
            const codexWorkspaceRoot =
              workspaceRoot ?? this.workspaceProvider?.getWorkspaceRoot();
            const names =
              codexWorkspaceRoot && this.codexCatalog
                ? await this.codexCatalog.list(codexWorkspaceRoot)
                : [];
            const lowerQuery = query?.toLowerCase() ?? '';
            const matches = names.filter((name) =>
              name.toLowerCase().includes(lowerQuery),
            );
            return {
              success: true,
              commands: matches.slice(0, maxResults ?? 20).map((name) => ({
                name,
                description: 'Codex skill',
                scope: 'project',
                source: 'skill',
              })),
            };
          }
          if (runtime !== 'claude-sdk') {
            return { success: true, commands: [] };
          }
          const result = await this.commandDiscovery.searchCommands({
            query: query || '',
            maxResults,
            workspaceRoot,
          });
          if (!remote || !result.commands) return result;
          // The entries are shared with the discovery cache: copy, never edit.
          return {
            ...result,
            commands: result.commands.map(
              ({ template: _template, ...command }) => command,
            ),
          };
        } catch (error) {
          if (error instanceof RpcUserError) {
            throw error;
          }
          this.logger.error(
            'RPC: autocomplete:commands failed',
            error instanceof Error ? error : new Error(String(error)),
          );
          this.sentryService.captureException(
            error instanceof Error ? error : new Error(String(error)),
            { errorSource: 'AutocompleteRpcHandlers.registerCommands' },
          );
          throw new Error(
            `Failed to search commands: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      },
    );
  }

  private async listAntigravityCommands(input: {
    readonly providerId: string;
    readonly sessionId?: string;
    readonly workspaceRoot?: string;
    readonly query?: string;
    readonly maxResults?: number;
  }): Promise<{ success: true; commands: AutocompleteCommandInfo[] }> {
    if (!this.antigravityLookup) {
      return { success: true, commands: [] };
    }
    if (input.workspaceRoot !== undefined) {
      const hasFolderPolicy =
        this.workspaceProvider &&
        typeof this.workspaceProvider.getWorkspaceFolders === 'function';
      if (
        !hasFolderPolicy ||
        !(await isAuthorizedRealWorkspace(
          input.workspaceRoot,
          this.workspaceProvider as IWorkspaceProvider,
        ))
      ) {
        throw new RpcUserError(
          'Access denied: workspace path is not an open folder.',
          'UNAUTHORIZED_WORKSPACE',
        );
      }
    }
    const effectiveRoot =
      input.workspaceRoot ?? this.workspaceProvider?.getWorkspaceRoot();
    if (!effectiveRoot) {
      return { success: true, commands: [] };
    }

    const snapshot = this.antigravityLookup.peekAvailableCommands({
      sessionId: input.sessionId,
      providerId: input.providerId,
      workspaceRoot: effectiveRoot,
    });
    const templateRefs = await this.antigravityLookup.listTemplates({
      sessionId: input.sessionId,
      providerId: input.providerId,
      workspaceRoot: effectiveRoot,
    });
    const templatesByFolded = new Map<string, AntigravitySlashTemplateRef>();
    for (const tpl of templateRefs) {
      if (!templatesByFolded.has(tpl.folded)) {
        templatesByFolded.set(tpl.folded, tpl);
      }
    }

    const activeNative = snapshot ?? ANTIGRAVITY_COLD_START_CHAT_COMMANDS;
    const candidates: AutocompleteCommandInfo[] = [];
    const seen = new Set<string>();

    const clearResolution = resolveAntigravitySlashCommand({
      text: '/clear',
      snapshot,
      seeds: ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
      templates: templatesByFolded,
    });
    if (clearResolution.kind === 'local-clear') {
      seen.add('clear');
      candidates.push({
        name: 'clear',
        description: 'Clear conversation and start fresh',
        scope: 'builtin',
        source: 'builtin',
      });
    }

    for (const nativeCmd of activeNative) {
      const folded = nativeCmd.name.trim().toLowerCase();
      if (!folded || seen.has(folded)) continue;
      const res = resolveAntigravitySlashCommand({
        text: `/${nativeCmd.name}`,
        snapshot,
        seeds: ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
        templates: templatesByFolded,
      });
      if (res.kind === 'native' || res.kind === 'native-compact') {
        seen.add(folded);
        candidates.push({
          name: res.name,
          description: nativeCmd.description ?? '',
          scope: 'builtin',
          source: 'builtin',
        });
      }
    }

    for (const tpl of templateRefs) {
      if (seen.has(tpl.folded)) continue;
      const res = resolveAntigravitySlashCommand({
        text: `/${tpl.name}`,
        snapshot,
        seeds: ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
        templates: templatesByFolded,
      });
      if (res.kind === 'template' && res.template.scope === tpl.scope) {
        seen.add(tpl.folded);
        candidates.push({
          name: tpl.name,
          description: tpl.description,
          scope: tpl.scope,
          source: 'command',
        });
      }
    }

    const lowerQuery = (input.query ?? '').trim().toLowerCase();
    const filtered = lowerQuery
      ? candidates.filter(
          (cmd) =>
            cmd.name.toLowerCase().includes(lowerQuery) ||
            cmd.description.toLowerCase().includes(lowerQuery),
        )
      : candidates;

    const limit = input.maxResults ?? 100;
    return {
      success: true,
      commands: filtered.slice(0, limit),
    };
  }
}
