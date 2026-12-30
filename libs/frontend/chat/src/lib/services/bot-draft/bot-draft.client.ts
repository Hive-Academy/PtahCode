import {
  Injectable,
  computed,
  inject,
  signal,
  type Provider,
  type Signal,
} from '@angular/core';
import {
  ClaudeRpcService,
  LoggingService,
  MESSAGE_HANDLERS,
  VSCodeService,
  type MessageHandler,
  type RpcResult,
} from '@ptah-extension/core';
import {
  BOT_DRAFT_CHANGED_MESSAGE,
  BotDraftChangedPayloadSchema,
  type BotDraftAcceptParams,
  type BotDraftAcceptResult,
  type BotDraftRpcMethod,
  type BotDraftView,
  type RpcMethodParams,
  type RpcMethodResult,
  type WizardInstallSkillsWithConsentResponse,
  type WizardSkillConsentPreview,
} from '@ptah-extension/shared';

/** The host verifies the catalog and saves the bot, which can pass 30 s. */
const ACCEPT_TIMEOUT_MS = 90_000;

/**
 * Transport and reactive draft cache for the `bots:draft-*` RPCs and
 * the `bots:draft-changed` host push.
 */
@Injectable({ providedIn: 'root' })
export class BotDraftClient implements MessageHandler {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly vscode = inject(VSCodeService);
  private readonly logger = inject(LoggingService);

  private readonly _drafts = signal<ReadonlyMap<string, BotDraftView>>(
    new Map(),
  );
  /** Drafts being reloaded; `true` means a push asked for one more reload. */
  private readonly reloads = new Map<string, boolean>();

  readonly handledMessageTypes = [BOT_DRAFT_CHANGED_MESSAGE] as const;

  /** Reactive snapshot map keyed by `draftId`. */
  readonly drafts = this._drafts.asReadonly();

  /** Whether this client may review drafts. All draft methods are desktop only. */
  readonly canAcceptOnHost = computed(() => {
    this.vscode.config?.();
    return this.vscode.isAvailableRemotely('bots:draft-accept');
  });

  /** Active workspace root if one is open on the host. */
  readonly workspaceRoot = computed(
    () => this.vscode.config().workspaceRoot ?? null,
  );

  /** Reactive lookup for a single draft id. */
  draftFor(draftId: string): Signal<BotDraftView | null> {
    return computed(() => this._drafts().get(draftId) ?? null);
  }

  handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type !== BOT_DRAFT_CHANGED_MESSAGE) return;
    const parsed = BotDraftChangedPayloadSchema.safeParse(message.payload);
    if (!parsed.success) return;
    void this.reloadDraft(parsed.data.draftId);
  }

  async get(
    draftId: string,
  ): Promise<RpcResult<RpcMethodResult<'bots:draft-get'>>> {
    const result = await this.callDraftRpc('bots:draft-get', { draftId });
    if (result.isSuccess()) {
      this.upsertDraft(result.data.draft);
    }
    return result;
  }

  async checkName(
    draftId: string,
    name: string,
  ): Promise<RpcResult<RpcMethodResult<'bots:draft-check-name'>>> {
    return this.callDraftRpc('bots:draft-check-name', { draftId, name });
  }

  async accept(
    params: BotDraftAcceptParams,
  ): Promise<RpcResult<BotDraftAcceptResult>> {
    const result = await this.rpc.call('bots:draft-accept', params, {
      timeout: ACCEPT_TIMEOUT_MS,
    });
    if (result.isSuccess()) {
      this.patchDraft(params.draftId, (existing) => ({
        ...existing,
        status: result.data.status,
        result: {
          name: params.definition.name,
          scope: result.data.scope ?? params.definition.scope,
          botId: result.data.botId,
          revision: result.data.revision,
          enabled: result.data.enabled,
        },
      }));
    }
    return result;
  }

  /**
   * Turns on the bot that this accepted draft made. The host checks desktop
   * control again and refuses anything but a desktop window.
   */
  async enable(
    draftId: string,
  ): Promise<RpcResult<RpcMethodResult<'bots:draft-enable'>>> {
    const result = await this.callDraftRpc('bots:draft-enable', { draftId });
    if (result.isSuccess()) {
      this.patchDraft(draftId, (existing) => ({
        ...existing,
        result: {
          ...existing.result,
          botId: result.data.botId,
          revision: result.data.revision,
          enabled: result.data.enabled,
        },
      }));
    }
    return result;
  }

  async reject(
    draftId: string,
  ): Promise<RpcResult<RpcMethodResult<'bots:draft-reject'>>> {
    const result = await this.callDraftRpc('bots:draft-reject', { draftId });
    if (result.isSuccess()) {
      this.patchDraft(draftId, (existing) => ({
        ...existing,
        status: 'rejected',
      }));
    }
    return result;
  }

  async renew(
    draftId: string,
  ): Promise<RpcResult<RpcMethodResult<'bots:draft-renew'>>> {
    const result = await this.callDraftRpc('bots:draft-renew', { draftId });
    if (result.isSuccess()) {
      this.upsertDraft(result.data.draft);
    }
    return result;
  }

  async previewSkill(
    skillId: string,
  ): Promise<WizardSkillConsentPreview | null> {
    const preview = await this.rpc.call('wizard:preview-skills-for-consent', {
      skills: [skillId],
    });
    if (!preview.isSuccess()) return null;
    const entry = preview.data.skills.find(
      (item) => item.skillName === skillId,
    );
    if (
      !entry ||
      (entry.hasScripts && (!entry.scriptFiles.length || !entry.contentHash))
    )
      return null;
    return entry;
  }

  /** Only submit the hash whose script list the user approved. */
  async installSkillWithConsent(
    draftId: string,
    previewEntry: WizardSkillConsentPreview,
  ): Promise<RpcResult<WizardInstallSkillsWithConsentResponse>> {
    const skillId = previewEntry.skillName;
    const workspacePath = this.workspaceRoot() ?? undefined;
    const consentDate = new Date().toISOString();
    const consentRecords = previewEntry.hasScripts
      ? [
          {
            skillName: skillId,
            contentHash: previewEntry.contentHash,
            consentDate,
          },
        ]
      : [];
    const installResult = await this.rpc.call(
      'wizard:install-skills-with-consent',
      {
        skills: [skillId],
        consentRecords,
        workspacePath,
        installRunId:
          typeof crypto !== 'undefined' &&
          typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `bot-draft-skill-${Date.now()}`,
      },
    );
    if (installResult.isSuccess() && installResult.data.success) {
      await this.get(draftId);
    }
    return installResult;
  }

  /** Pushes that arrive during a reload share one more reload after it. */
  private async reloadDraft(draftId: string): Promise<void> {
    if (this.reloads.has(draftId)) {
      this.reloads.set(draftId, true);
      return;
    }
    do {
      this.reloads.set(draftId, false);
      try {
        await this.get(draftId);
      } catch (error: unknown) {
        this.logger.error('BotDraftClient', 'Draft reload failed', error);
      }
    } while (this.reloads.get(draftId));
    this.reloads.delete(draftId);
  }

  /** Renew advances the revision. Reads at the same revision may lag a decision or enable. */
  private upsertDraft(draft: BotDraftView): void {
    this._drafts.update((prev) => {
      const cached = prev.get(draft.draftId);
      if (cached && draft.draftRevision < cached.draftRevision) return prev;
      if (cached && draft.draftRevision === cached.draftRevision) {
        if (
          cached.status !== 'pending-review' &&
          cached.status !== draft.status
        )
          return prev;
        if (
          cached.result &&
          (!draft.result ||
            draft.result.revision < cached.result.revision ||
            (draft.result.revision === cached.result.revision &&
              cached.result.enabled &&
              !draft.result.enabled))
        )
          return prev;
      }
      const next = new Map(prev);
      next.set(draft.draftId, draft);
      return next;
    });
  }

  private patchDraft(
    draftId: string,
    updater: (existing: BotDraftView) => BotDraftView,
  ): void {
    this._drafts.update((prev) => {
      const current = prev.get(draftId);
      if (!current) return prev;
      const next = new Map(prev);
      next.set(draftId, updater(current));
      return next;
    });
  }

  private callDraftRpc<M extends BotDraftRpcMethod>(
    method: M,
    params: RpcMethodParams<M>,
  ): Promise<RpcResult<RpcMethodResult<M>>> {
    return this.rpc.call(method, params);
  }
}

/** Registers `BotDraftClient` in `MESSAGE_HANDLERS` for `bots:draft-changed`. */
export function provideBotDraftClientMessageHandler(): Provider[] {
  return [
    {
      provide: MESSAGE_HANDLERS,
      useExisting: BotDraftClient,
      multi: true,
    },
  ];
}
