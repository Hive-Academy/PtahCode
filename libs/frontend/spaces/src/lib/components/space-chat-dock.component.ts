import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
  type ElementRef,
} from '@angular/core';
import {
  ExecutionNodeComponent,
  PermissionRequestCardComponent,
  QuestionCardComponent,
  SESSION_CONTEXT,
} from '@ptah-extension/chat';
import {
  StreamRouter,
  StreamingSurfaceRegistry,
  WorkflowSessionClaimService,
} from '@ptah-extension/chat-routing';
import {
  ConversationRegistry,
  SessionLivenessRegistry,
  SurfaceId,
  TabSessionBinding,
  type LivenessStatus,
} from '@ptah-extension/chat-state';
import {
  ExecutionTreeBuilderService,
  PermissionHandlerService,
  TurnStateApplier,
} from '@ptah-extension/chat-streaming';
import { createEmptyStreamingState } from '@ptah-extension/chat-types';
import { ClaudeRpcService } from '@ptah-extension/core';
import type {
  ExecutionNode,
  SessionId,
  SpaceSharedSnapshot,
} from '@ptah-extension/shared';
import { SPACE_PROMPT_LIMITS } from '@ptah-extension/shared/mcp-apps-contracts';

import { PtahButtonDirective, PtahTextareaDirective } from '@ptah-extension/ui';

type TranscriptItem =
  | { key: string; at: number; text: string }
  | { key: string; at: number; node: ExecutionNode };

@Component({
  selector: 'ptah-space-chat-dock',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahButtonDirective,
    PtahTextareaDirective,
    ExecutionNodeComponent,
    PermissionRequestCardComponent,
    QuestionCardComponent,
  ],
  providers: [
    {
      provide: SESSION_CONTEXT,
      useFactory: () =>
        signal(inject(SpaceChatDockComponent).routingId).asReadonly(),
    },
  ],
  template: `
    <div
      #transcript
      class="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
      role="log"
      aria-label="Space chat transcript"
    >
      @for (item of items(); track item.key) {
        @if ('node' in item) {
          <ptah-execution-node
            [node]="item.node"
            [isStreaming]="isProcessing()"
          />
        } @else {
          <div class="flex justify-end">
            <p
              class="max-w-[90%] whitespace-pre-wrap break-words rounded-lg bg-surface-2 px-3 py-2 text-sm"
            >
              {{ item.text }}
            </p>
          </div>
        }
      }
      @for (request of permissions(); track request.id) {
        <ptah-permission-request-card
          [request]="request"
          (responded)="permissionHandler.handlePermissionResponse($event)"
        />
      }
      @for (request of questions(); track request.id) {
        <ptah-question-card
          [request]="request"
          (answered)="permissionHandler.handleQuestionResponse($event)"
        />
      }
    </div>
    <div class="space-y-2 border-t border-surface-border p-3">
      @if (error()) {
        <p role="alert" class="text-sm text-error">{{ error() }}</p>
      }
      <ng-content />
      <p
        role="status"
        class="text-xs text-base-content-muted"
        [class.!mt-0]="!draftStatus()"
      >
        {{ draftStatus() }}
      </p>
      <form class="flex items-end gap-2" (submit)="submit($event)">
        <textarea
          #composer
          ptahTextarea
          class="min-w-0 flex-1 resize-y"
          rows="2"
          aria-label="Message the Space agent"
          placeholder="Message the Space agent…"
          [value]="draft()"
          (input)="onDraftInput(composer.value)"
          (keydown)="onComposerKeydown($event)"
        ></textarea>
        @if (isProcessing()) {
          <button
            ptahButton
            type="button"
            variant="primary"
            size="sm"
            (click)="stop()"
          >
            Stop
          </button>
        } @else {
          <button
            ptahButton
            type="submit"
            variant="primary"
            size="sm"
            [disabled]="!draft().trim()"
          >
            Send
          </button>
        }
      </form>
    </div>
  `,
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class SpaceChatDockComponent {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly destroy = inject(DestroyRef);
  private readonly surfaces = inject(StreamingSurfaceRegistry);
  private readonly claims = inject(WorkflowSessionClaimService);
  private readonly router = inject(StreamRouter);
  private readonly binding = inject(TabSessionBinding);
  private readonly conversations = inject(ConversationRegistry);
  private readonly liveness = inject(SessionLivenessRegistry);
  private readonly turnStates = inject(TurnStateApplier);
  private readonly treeBuilder = inject(ExecutionTreeBuilderService);
  protected readonly permissionHandler = inject(PermissionHandlerService);
  private readonly transcript =
    viewChild<ElementRef<HTMLElement>>('transcript');
  private readonly composer =
    viewChild<ElementRef<HTMLTextAreaElement>>('composer');

  public readonly instanceId = input.required<string>();
  public readonly snapshot = input.required<SpaceSharedSnapshot>();
  public readonly draftRequests = input<
    readonly { id: number; text: string }[]
  >([]);
  public readonly sendStarted = output<void>();
  public readonly sent = output<void>();
  protected readonly routingId = crypto.randomUUID();
  private readonly surfaceId = SurfaceId.create();
  private readonly streaming = signal(createEmptyStreamingState());
  private readonly turns = signal<readonly TranscriptItem[]>([]);
  private readonly startedId = signal<SessionId | undefined>(undefined);
  private readonly sending = signal(false);
  private readonly pending = signal<{
    status: LivenessStatus | undefined;
    revision: number | undefined;
  } | null>(null);
  protected readonly error = signal('');
  private bound = false;

  private readonly sessionId = computed(() => {
    const id = this.binding.conversationForSurface(this.surfaceId);
    const record = id && this.conversations.getRecord(id);
    return (record && record.sessions.at(-1)) || this.startedId();
  });

  private readonly status = computed(() => {
    const id = this.sessionId();
    return this.liveness.statuses().get(id ?? this.routingId);
  });

  private readonly revision = computed(() =>
    this.turnStates.surfaceRevisionFor(this.sessionId() ?? this.routingId),
  );

  private readonly awaitingTurnState = computed(() => {
    const pending = this.pending();
    return (
      pending !== null &&
      this.status() === pending.status &&
      this.revision() === pending.revision
    );
  });

  protected readonly isProcessing = computed(() => {
    const status = this.status();
    return (
      this.sending() ||
      status === 'streaming' ||
      status === 'awaiting-background' ||
      this.awaitingTurnState()
    );
  });

  protected readonly draft = signal('');
  private readonly appDraftCount = signal(0);
  private readonly draftFullCount = signal(0);
  protected readonly draftStatus = computed(() => {
    const fullCount = this.draftFullCount();
    if (fullCount > 0) {
      return fullCount === 1
        ? 'The app tried to add more text, but your message is full.'
        : `The app tried to add more text, but your message is full (${fullCount} times).`;
    }
    const count = this.appDraftCount();
    if (count === 0) return '';
    return count === 1
      ? 'The app added text to your message. Review it, then press Send.'
      : `The app added more text to your message (${count} additions). Review it, then press Send.`;
  });
  private lastAppliedDraftId = 0;
  private inFlight: string | null = null;

  public focusComposer(): void {
    this.composer()?.nativeElement.focus();
  }

  protected onDraftInput(value: string): void {
    this.draft.set(value);
    this.appDraftCount.set(0);
    this.draftFullCount.set(0);
  }

  protected onComposerKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void this.submit();
  }

  protected async submit(event?: Event): Promise<void> {
    event?.preventDefault();
    const draft = this.draft();
    const prompt = draft.trim();
    if (!prompt || this.isProcessing()) return;
    const appliedBefore = this.lastAppliedDraftId;
    const sent = draft.trimEnd();
    this.inFlight = sent;
    try {
      if (await this.send(prompt)) {
        const current = this.draft();
        const prefix = `${sent}\n\n`;
        if (current === draft) {
          this.draft.set('');
        } else if (
          this.lastAppliedDraftId > appliedBefore &&
          current.startsWith(prefix)
        ) {
          this.draft.set(current.slice(prefix.length));
        }
        if (!this.draft().trim()) {
          this.appDraftCount.set(0);
          this.draftFullCount.set(0);
        }
        this.sent.emit();
      }
    } finally {
      this.inFlight = null;
    }
  }

  protected readonly items = computed(() => {
    const state = this.streaming();
    const nodes = state.events.size
      ? this.treeBuilder.buildTree(state, this.surfaceId)
      : [];
    return [
      ...this.turns(),
      ...nodes.map((node) => ({
        key: node.id,
        at: node.startTime ?? Number.POSITIVE_INFINITY,
        node,
      })),
    ].sort((a, b) => a.at - b.at);
  });

  protected readonly permissions = computed(() => {
    this.permissionHandler.routingTargetRevision();
    return this.permissionHandler
      .permissionRequests()
      .filter(({ id }) =>
        this.permissionHandler.targetTabsFor(id).includes(this.surfaceId),
      );
  });

  protected readonly questions = computed(() => {
    this.permissionHandler.routingTargetRevision();
    return this.permissionHandler
      .questionRequests()
      .filter(({ id }) =>
        this.permissionHandler
          .questionTargetTabsFor(id)
          .includes(this.surfaceId),
      );
  });

  public constructor() {
    effect(() => {
      const requests = this.draftRequests();
      untracked(() => {
        let current = this.draft();
        for (const request of requests) {
          if (request.id <= this.lastAppliedDraftId) continue;
          this.lastAppliedDraftId = request.id;
          const text = request.text.replace(/\r\n?/g, '\n');
          const next = current.trim()
            ? `${current.trimEnd()}\n\n${text}`
            : text;
          const baseLength =
            this.inFlight !== null && current.startsWith(this.inFlight)
              ? this.inFlight.length
              : 0;
          if (next.length - baseLength > SPACE_PROMPT_LIMITS.draftMax) {
            this.draftFullCount.update((count) => count + 1);
            continue;
          }
          current = next;
          this.draft.set(next);
          this.draftFullCount.set(0);
          this.appDraftCount.update((count) => count + 1);
        }
      });
    });
    this.claims.claim(this.routingId, this.surfaceId);
    this.surfaces.register(
      this.surfaceId,
      this.streaming,
      (state) => {
        // The shared stream accumulator can update its event map in place.
        this.streaming.set({ ...state });
      },
      { interactive: true },
    );
    this.router.onSurfaceCreated(this.surfaceId);
    this.destroy.onDestroy(() => {
      const shouldStop = this.isProcessing();
      const activeSessionId = this.sessionId();
      this.claims.release(this.routingId);
      this.router.onSurfaceClosed(this.surfaceId);
      if (shouldStop && activeSessionId) void this.stop(activeSessionId);
    });
    afterRenderEffect(() => {
      // A complete turn can pass through streaming and return to the same
      // status before the renderer catches up. Its revision still advances.
      if (this.pending() && !this.awaitingTurnState()) this.pending.set(null);
      this.items();
      this.permissions();
      this.questions();
      const transcript = this.transcript()?.nativeElement;
      if (transcript) transcript.scrollTop = transcript.scrollHeight;
    });
  }

  private async send(prompt: string): Promise<boolean> {
    if (this.isProcessing()) return false;
    const tabId = this.routingId;
    const spaceInstanceId = this.instanceId();
    const spaceTurn = { spaceInstanceId, snapshot: this.snapshot() };
    this.sendStarted.emit();
    const sessionId = this.sessionId();
    const clientMessageId = crypto.randomUUID();
    const turn = { key: clientMessageId, text: prompt, at: Date.now() };
    this.error.set('');
    this.sending.set(true);
    this.pending.set({ status: this.status(), revision: this.revision() });
    this.turns.update((turns) => [...turns, turn]);
    try {
      if (!this.bound) {
        const binding = await this.rpc.call('space:bindSession', {
          sessionId: tabId,
          spaceInstanceId,
        });
        if (this.destroy.destroyed) return false;
        if (!binding.success || !binding.data?.ok)
          throw new Error('Could not bind the Space chat.');
        this.bound = true;
      }
      const common = {
        prompt,
        tabId,
        clientMessageId,
        surfaceMode: true,
        mcpToolProfile: 'apps' as const,
        spaceTurn,
      };
      const reply = sessionId
        ? await this.rpc.call('chat:continue', {
            ...common,
            sessionId,
            admission: 'require-idle',
          })
        : await this.rpc.call('chat:start', {
            ...common,
            name: spaceTurn.snapshot.space.title,
          });
      if (!reply.success || !reply.data?.success) {
        throw new Error(
          reply.data?.error || reply.error || 'Could not send the message.',
        );
      }
      if (reply.data.sessionId) this.startedId.set(reply.data.sessionId);
      if (reply.data.settled || this.destroy.destroyed) {
        this.pending.set(null);
        if (this.destroy.destroyed && reply.data.sessionId) {
          await this.stop(reply.data.sessionId);
        }
      }
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported — the dock shows the failure and retains the draft.
      this.error.set(
        error instanceof Error ? error.message : 'Could not send the message.',
      );
      this.turns.update((turns) =>
        turns.filter(({ key }) => key !== clientMessageId),
      );
      this.pending.set(null);
      return false;
    } finally {
      this.sending.set(false);
    }
  }

  protected async stop(sessionId = this.sessionId()): Promise<void> {
    if (!sessionId) return;
    try {
      const reply = await this.rpc.call('chat:abort', { sessionId });
      if (!reply.success || reply.data?.success === false) {
        throw new Error(
          reply.data?.error || reply.error || 'Could not stop the Space chat.',
        );
      }
      this.pending.set(null);
    } catch (error: unknown) {
      // degradation-audit: reported — the dock shows failed stop requests.
      this.error.set(
        error instanceof Error
          ? error.message
          : 'Could not stop the Space chat.',
      );
    }
  }
}
