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
    selection?: RpcMethodParams<'bots:draft-get'>['selection'],
  ): Promise<RpcResult<RpcMethodResult<'bots:draft-get'>>> {
    const result = await this.callDraftRpc('bots:draft-get', {
      draftId,
      ...(selection ? { selection } : {}),
    });
    // Working-copy diagnostics belong only to the requesting card.
    if (result.isSuccess() && !selection) {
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
        result: this.acceptedResult(params, result.data, existing.result),
      }));
      if (result.data.replayed) await this.reloadDraft(params.draftId);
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
    draftRevision: number,
  ): Promise<RpcResult<RpcMethodResult<'bots:draft-reject'>>> {
    const result = await this.callDraftRpc('bots:draft-reject', {
      draftId,
      draftRevision,
    });
    if (
      result.isSuccess() &&
      this._drafts().get(draftId)?.draftRevision === draftRevision
    ) {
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

  /**
   * A replay answers with the state of an earlier accept. It is never newer
   * than a known result, and this request may hold a name that was not saved.
   */
  private acceptedResult(
    params: BotDraftAcceptParams,
    accepted: BotDraftAcceptResult,
    known: BotDraftView['result'],
  ): BotDraftView['result'] {
    const { botId, revision, enabled, scope, replayed, name } = accepted;
    if (!replayed) {
      return {
        name: params.definition.name,
        scope: scope ?? params.definition.scope,
        botId,
        revision,
        enabled,
      };
    }
    return known?.botId === botId
      ? known
      : { botId, revision, enabled, scope, name };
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
        // A deleted bot has no newer revision, and it does not come back.
        if (cached.result?.removed && !draft.result?.removed) return prev;
        if (
          cached.result &&
          !draft.result?.removed &&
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
