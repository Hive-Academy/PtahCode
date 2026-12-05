/**
 * Autocomplete RPC Handlers
 *
 * Handles autocomplete-related RPC methods: autocomplete:agents, autocomplete:commands.
 * Uses AgentDiscoveryService and CommandDiscoveryService for discovery.
 */

import { injectable, inject } from 'tsyringe';
import { Logger, RpcHandler, TOKENS } from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import {
  AutocompleteAgentsParams,
  AutocompleteCommandsParams,
  providerRuntimeFor,
} from '@ptah-extension/shared';
import type { RpcMethodName } from '@ptah-extension/shared';
import { PLATFORM_TOKENS, type IWorkspaceProvider } from '@ptah-extension/platform-core';
import { CODEX_RUNTIME_TOKENS, type CodexActiveSkillCatalog } from '@ptah-extension/codex-runtime';
import {
  parseAutocompleteAgentsParams,
  parseAutocompleteCommandsParams,
} from './autocomplete-rpc.schema';

interface AgentDiscoveryService {
  searchAgents(request: {
    query: string;
    maxResults?: number;
    /** Explicit workspace; omitted → process-global active folder. */
    workspaceRoot?: string;
  }): Promise<unknown>;
}

interface CommandDiscoveryService {
  searchCommands(request: {
    query: string;
    maxResults?: number;
    /** Explicit workspace; omitted → process-global active folder. */
    workspaceRoot?: string;
  }): Promise<unknown>;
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
    private readonly workspaceProvider?: Pick<IWorkspaceProvider, 'getWorkspaceRoot'>,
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
          return result;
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
          const { query, maxResults, workspaceRoot, providerId } = parsed;
          this.logger.debug('RPC: autocomplete:commands called', {
            query,
            maxResults,
            workspaceRoot,
          });
          const runtime = providerId === 'ptah-cli'
            ? 'ptah-cli'
            : providerRuntimeFor(providerId ?? 'anthropic');
          if (runtime === 'codex-app-server') {
            const codexWorkspaceRoot = workspaceRoot ?? this.workspaceProvider?.getWorkspaceRoot();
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
          return result;
        } catch (error) {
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
}
