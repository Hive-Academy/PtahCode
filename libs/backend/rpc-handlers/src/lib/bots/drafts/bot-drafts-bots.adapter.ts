import {
  BOT_HOST_DENIED_TOOLS,
  matchesBotToolList,
} from '@ptah-extension/agent-sdk';
import {
  BotDomainError,
  BotDraftError,
  botRecordState,
  readStoredBot,
  upgradeBotDefinition,
  type BotApplicationService,
  type BotCatalogPort,
  type BotDraftBotsPort,
  type BotDraftRepositoryPort,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import type { BotRepository } from '@ptah-extension/persistence-sqlite';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type {
  BotDiagnostic,
  BotEditable,
  BotRecord,
  BotRuntime,
  BotScope,
  BotsBotChangedEvent,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';

export interface BotDraftsBotsAdapterDeps {
  readonly application: Pick<
    BotApplicationService,
    'get' | 'create' | 'update' | 'setEnabled'
  >;
  readonly catalog: BotCatalogPort;
  readonly workspaceAuthorization: BotWorkspaceAuthorizationPort;
  readonly workspace: Pick<IWorkspaceProvider, 'getWorkspaceFolders'>;
  readonly botRepository: Pick<BotRepository, 'list'>;
  readonly draftRepository: Pick<BotDraftRepositoryPort, 'get'>;
  /** Called after each successful change of an existing bot record. */
  readonly onBotChanged?: (event: BotsBotChangedEvent) => void;
  readonly logger?: Pick<Logger, 'warn'>;
}

function mapBotDomainError(error: unknown): BotDraftError {
  if (error instanceof BotDraftError) return error;
  if (error instanceof BotDomainError) {
    switch (error.code) {
      case 'BOT_REVISION_CONFLICT':
        return new BotDraftError('REVISION_CONFLICT');
      case 'BOT_NOT_FOUND':
        return new BotDraftError('NOT_FOUND', 'Bot not found.');
      case 'BOT_ARCHIVED':
        return new BotDraftError('NOT_FOUND', 'Archived bots are read-only.');
      case 'UNAUTHORIZED_WORKSPACE':
        return new BotDraftError('WORKSPACE_CHANGED', error.message);
      case 'INVALID_PARAMS':
        return new BotDraftError('INVALID_PARAMS', error.message);
      case 'PERSISTENCE_UNAVAILABLE':
        return new BotDraftError('PERSISTENCE_UNAVAILABLE');
      default:
        return new BotDraftError('PERSISTENCE_UNAVAILABLE', error.message);
    }
  }
  return new BotDraftError('PERSISTENCE_UNAVAILABLE');
}

function readProposedScopeKind(
  proposedJson: string,
): 'workspace' | 'user' | null {
  try {
    const parsed = JSON.parse(proposedJson) as { scope?: unknown };
    if (parsed.scope === 'workspace' || parsed.scope === 'user') {
      return parsed.scope;
    }
    return null;
  } catch {
    // degradation-audit: reported — an unreadable stored proposal has no scope
    // hint; the lookup then searches the user scope and the draft's workspace.
    return null;
  }
}

/** Host adapter implementing `BotDraftBotsPort` over `BotApplicationService`, `BotCatalogPort`, and `BotRepository`. */
export class BotDraftsBotsAdapter implements BotDraftBotsPort {
  constructor(private readonly deps: BotDraftsBotsAdapterDeps) {}

  /** The write is stored: a failing listener must not fail the draft. */
  private reportBotChange(record: BotRecord): void {
    try {
      this.deps.onBotChanged?.({
        botId: record.id,
        state: botRecordState(record),
      });
    } catch (error: unknown) {
      // degradation-audit: reported - the bot record is stored; a bots:status read repairs the lost push
      this.deps.logger?.warn('Bot change listener failed', {
        error: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  isHostDeniedTool(id: string): boolean {
    return matchesBotToolList(BOT_HOST_DENIED_TOOLS, id);
  }

  async listVisible(workspaceRoot: string | null): Promise<BotRecord[]> {
    const scopes: BotScope[] = [];
    if (workspaceRoot !== null) {
      try {
        const authorizedRoot =
          await this.deps.workspaceAuthorization.authorize(workspaceRoot);
        scopes.push({ kind: 'workspace', workspaceRoot: authorizedRoot });
      } catch (error: unknown) {
        if (!(
          error instanceof BotDomainError &&
          error.code === 'UNAUTHORIZED_WORKSPACE'
        )) {
          throw mapBotDomainError(error);
        }
      }
    }
    scopes.push({ kind: 'user' });

    const records: BotRecord[] = [];
    for (const scope of scopes) {
      let rows;
      try {
        rows = this.deps.botRepository.list(scope);
      } catch (error: unknown) {
        throw mapBotDomainError(error);
      }
      for (const row of rows) {
        try {
          const record = readStoredBot(row, scope);
          if (record.archivedAt === null) {
            records.push(record);
          }
        } catch (error: unknown) {
          if (
            error instanceof BotDomainError &&
            error.code === 'BOT_SCHEMA_UNSUPPORTED'
          ) {
            continue;
          }
          throw mapBotDomainError(error);
        }
      }
    }
    return records;
  }

  async get(id: string, workspaceRoot?: string): Promise<BotRecord | null> {
    if (
      workspaceRoot !== undefined &&
      !this.deps.workspace.getWorkspaceFolders().includes(workspaceRoot)
    ) {
      throw new BotDraftError('WORKSPACE_CHANGED');
    }
    try {
      const result = await this.deps.application.get(
        { id },
        this.deps.workspace.getWorkspaceFolders(),
      );
      return result.record;
    } catch (error: unknown) {
      if (error instanceof BotDomainError && error.code === 'BOT_NOT_FOUND') {
        return null;
      }
      throw mapBotDomainError(error);
    }
  }

  async catalog(
    scope: BotScope,
    selection?: Pick<BotEditable, 'runtime' | 'skills' | 'toolRequirements'>,
  ): Promise<{
    status: 'available' | 'partial' | 'unavailable';
    skillIds: readonly string[];
    toolIds: readonly string[];
    diagnostics: readonly BotDiagnostic[];
    runtimeAvailable(runtime: BotRuntime): boolean;
  }> {
    const snapshot = await this.deps.catalog.read(scope, selection);
    return {
      status: snapshot.status,
      skillIds: snapshot.skills.map((skill) => skill.id),
      toolIds: snapshot.toolIds,
      diagnostics: snapshot.diagnostics,
      runtimeAvailable: (runtime: BotRuntime): boolean => {
        if (runtime.kind === 'default') return true;
        if (runtime.kind === 'main') {
          return snapshot.mainProviders.some(
            (choice) => choice.providerId === runtime.providerId,
          );
        }
        return snapshot.lanes.some(
          (choice) =>
            choice.available &&
            JSON.stringify(choice.target) === JSON.stringify(runtime.target),
        );
      },
    };
  }

  async create(input: {
    definition: BotEditable;
    enabled: boolean;
    draftId: string;
  }): Promise<{ id: string; revision: number; enabled: boolean }> {
    try {
      let definition = input.definition;
      let workspaceRoot: string | undefined;
      if (definition.scope.kind === 'workspace') {
        const authorizedRoot = await this.deps.workspaceAuthorization.authorize(
          definition.scope.workspaceRoot,
        );
        workspaceRoot = authorizedRoot;
        definition = {
          ...definition,
          scope: { kind: 'workspace', workspaceRoot: authorizedRoot },
          ...(definition.memoryScope.kind === 'workspace'
            ? {
                memoryScope: {
                  kind: 'workspace',
                  workspaceRoot: authorizedRoot,
                },
              }
            : {}),
        };
      }
      const result = await this.deps.application.create(
        {
          definition,
          source: { kind: 'wizard-generated', generationId: input.draftId },
        },
        workspaceRoot,
        { enabled: input.enabled },
      );
      return {
        id: result.record.id,
        revision: result.record.revision,
        enabled: result.record.enabled,
      };
    } catch (error: unknown) {
      throw mapBotDomainError(error);
    }
  }

  async update(input: {
    id: string;
    expectedRevision: number;
    definition: BotEditable;
  }): Promise<{ id: string; revision: number; enabled: boolean }> {
    try {
      const result = await this.deps.application.update(
        {
          id: input.id,
          expectedRevision: input.expectedRevision,
          schemaVersion: 2,
          definition: input.definition,
        },
        this.deps.workspace.getWorkspaceFolders(),
      );
      this.reportBotChange(result.record);
      return {
        id: result.record.id,
        revision: result.record.revision,
        enabled: result.record.enabled,
      };
    } catch (error: unknown) {
      throw mapBotDomainError(error);
    }
  }

  async setEnabled(input: {
    id: string;
    expectedRevision: number;
    enabled: true;
  }): Promise<{ id: string; revision: number; enabled: boolean }> {
    try {
      const result = await this.deps.application.setEnabled(
        {
          id: input.id,
          expectedRevision: input.expectedRevision,
          enabled: input.enabled,
        },
        this.deps.workspace.getWorkspaceFolders(),
      );
      this.reportBotChange(result.record);
      return {
        id: result.record.id,
        revision: result.record.revision,
        enabled: result.record.enabled,
      };
    } catch (error: unknown) {
      throw mapBotDomainError(error);
    }
  }

  async findByOriginDraft(draftId: string): Promise<{
    id: string;
    revision: number;
    enabled: boolean;
    record?: BotRecord;
  } | null> {
    try {
      const draftRow = this.deps.draftRepository.get(draftId);
      const scopes: BotScope[] = [];
      if (draftRow) {
        const proposedScope = readProposedScopeKind(draftRow.proposedJson);
        if (proposedScope === 'workspace' && draftRow.workspaceRoot !== null) {
          scopes.push({
            kind: 'workspace',
            workspaceRoot: draftRow.workspaceRoot,
          });
          scopes.push({ kind: 'user' });
        } else {
          scopes.push({ kind: 'user' });
          if (draftRow.workspaceRoot !== null) {
            scopes.push({
              kind: 'workspace',
              workspaceRoot: draftRow.workspaceRoot,
            });
          }
        }
      } else {
        scopes.push({ kind: 'user' });
        for (const workspaceRoot of this.deps.workspace.getWorkspaceFolders()) {
          scopes.push({ kind: 'workspace', workspaceRoot });
        }
      }

      for (const scope of scopes) {
        for (const row of this.deps.botRepository.list(scope)) {
          if (row.definition === null) continue;
          const record = upgradeBotDefinition(row.definition);
          if (
            record.origin.kind === 'wizard-generated' &&
            record.origin.generationId === draftId
          ) {
            return {
              record,
              id: record.id,
              revision: record.revision,
              enabled: record.enabled,
            };
          }
        }
      }
      return null;
    } catch (error: unknown) {
      throw mapBotDomainError(error);
    }
  }
}
