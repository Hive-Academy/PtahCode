import {
  ChangeDetectionStrategy,
  Component,
  effect,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { BrowserApprovalDetailsComponent } from '@ptah-extension/chat-ui';
import { PtahButtonDirective, PtahInputDirective } from '@ptah-extension/ui';
import type { CommandPendingInput } from '../model/command-center.store';
import {
  LucideAngularModule,
  MessageCircleQuestion,
  ShieldAlert,
} from 'lucide-angular';

@Component({
  selector: 'ptah-command-pending-input',
  standalone: true,
  imports: [
    BrowserApprovalDetailsComponent,
    LucideAngularModule,
    PtahButtonDirective,
    PtahInputDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-h-0 flex-col' },
  styles: `
    @media (max-height: 650px) {
      .pending-card {
        padding: 0.5rem 1rem;
      }
      .pending-mt-tight {
        margin-top: 0.25rem;
      }
      .pending-actions-tight {
        margin-top: 0.375rem;
      }
    }
  `,
  template: `
    <p class="sr-only" aria-live="assertive" aria-atomic="true">
      {{ pending() ? 'Action required: ' + pending()!.title : '' }}
    </p>
    @if (pending(); as request) {
      <section
        style="--glass-glow-ink: var(--ptah-gold)"
        class="pending-card glass-glow flex min-h-0 max-h-full flex-1 flex-col rounded-2xl border border-state-need bg-base-200 p-4 text-base-content shadow-lg"
        data-glass-surface="tile"
        aria-labelledby="pending-title"
      >
        <div class="flex shrink-0 items-center gap-2 text-state-need">
          <lucide-angular
            [img]="
              request.kind === 'approval' ? ShieldAlert : MessageCircleQuestion
            "
            class="h-4 w-4 shrink-0"
            aria-hidden="true"
            data-test="pending-kind-icon"
          />
          <p class="font-mono text-xs font-semibold uppercase tracking-wide">
            Action required · {{ request.kind }}
          </p>
        </div>
        <h2
          id="pending-title"
          class="pending-mt-tight mt-2 shrink-0 font-semibold leading-snug"
        >
          {{ request.title }}
        </h2>
        <p
          class="pending-mt-tight mt-1 shrink-0 text-xs text-base-content-muted"
        >
          For this session
        </p>
        @if (request.needsFullText) {
          <ptah-browser-approval-details
            class="pending-mt-tight mt-2 min-h-0 flex-1"
            [fillHeight]="true"
            [origin]="request.browserOrigin"
            [text]="request.description"
          />
        } @else {
          <p
            class="mt-2 min-h-12 max-h-[96px] shrink overflow-y-auto whitespace-pre-wrap text-sm text-base-content-muted"
            data-testid="pending-description-scroll"
          >
            {{ request.description }}
          </p>
        }
        @if (request.kind === 'question') {
          @if (choices().length) {
            <div class="mt-3 flex flex-wrap gap-2" aria-label="Answer choices">
              @for (choice of choices(); track choice) {
                <button
                  type="button"
                  ptahButton
                  size="md"
                  [disabled]="
                    timedOut() ||
                    respondedIds().has(request.id) ||
                    inFlightIds().has(request.id)
                  "
                  (click)="respond(request.id, choice)"
                >
                  {{ choice }}
                </button>
              }
            </div>
          }
          <label class="mt-3 block text-sm" for="pending-answer">Answer</label>
          <input
            #answerInput
            id="pending-answer"
            ptahInput
            size="md"
            class="mt-1 min-h-11 w-full"
            [placeholder]="
              choices()[0] ? 'e.g. ' + choices()[0] : 'Type an answer'
            "
            [value]="answer()"
            (input)="answer.set(answerInput.value)"
            [disabled]="
              timedOut() ||
              respondedIds().has(request.id) ||
              inFlightIds().has(request.id)
            "
          />
          <button
            type="button"
            class="btn btn-warning mt-3 min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
            [disabled]="
              !answer().trim() ||
              timedOut() ||
              respondedIds().has(request.id) ||
              inFlightIds().has(request.id)
            "
            (click)="respond(request.id, answer().trim())"
          >
            Send answer
          </button>
        } @else {
          <p class="pending-mt-tight mt-2 shrink-0 text-xs">
            Permission requires a click or keyboard activation. Voice cannot
            approve.
          </p>
          @if (request.requiresChatReview) {
            <p
              class="pending-mt-tight mt-2 shrink-0 text-sm"
              data-testid="pending-chat-review"
            >
              To approve, open this session in chat and review the full tool
              inputs on the permission card. You can deny the request here.
            </p>
          }
          <div class="pending-actions-tight mt-3 flex shrink-0 flex-wrap gap-2">
            <button
              type="button"
              ptahButton
              size="md"
              [disabled]="
                timedOut() ||
                respondedIds().has(request.id) ||
                inFlightIds().has(request.id)
              "
              (click)="respond(request.id, 'Deny')"
            >
              Deny
            </button>
            @if (request.requiresChatReview) {
              <button
                type="button"
                ptahButton
                variant="primary"
                size="md"
                class="min-h-11"
                data-testid="pending-open-in-chat"
                (click)="openInChat.emit()"
              >
                Open in chat
              </button>
            } @else {
              <button
                type="button"
                class="btn btn-warning min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
                [disabled]="
                  timedOut() ||
                  respondedIds().has(request.id) ||
                  inFlightIds().has(request.id)
                "
                (click)="respond(request.id, 'Approve')"
              >
                Approve
              </button>
            }
          </div>
        }
        @if (rejectedId() === request.id) {
          <p class="mt-3 shrink-0 text-sm text-error" role="status">
            That answer is not accepted here. Try another answer.
          </p>
        }
        @if (timedOut()) {
          <p
            class="mt-3 shrink-0 text-sm font-semibold text-error"
            role="status"
          >
            Request timed out. No action was taken.
          </p>
        }
      </section>
    }
  `,
})
export class CommandPendingInputComponent {
  public readonly ShieldAlert = ShieldAlert;
  public readonly MessageCircleQuestion = MessageCircleQuestion;
  public readonly pending = input<CommandPendingInput | null>(null);
  public readonly choices = input<readonly string[]>([]);
  public readonly timedOut = input(false);
  public readonly answerResult = input<{
    id: string;
    accepted: boolean;
  } | null>(null);
  public readonly answer = linkedSignal({
    source: () => this.pending()?.id,
    computation: () => '',
  });
  public readonly respondedIds = signal<ReadonlySet<string>>(new Set());
  public readonly inFlightIds = signal<ReadonlySet<string>>(new Set());
  public readonly rejectedId = signal<string | null>(null);
  public readonly response = output<{ id: string; answer: string }>();
  public readonly openInChat = output<void>();

  public constructor() {
    effect(() => {
      const result = this.answerResult();
      if (!result) return;
      this.inFlightIds.update((ids) => {
        const next = new Set(ids);
        next.delete(result.id);
        return next;
      });
      if (result.accepted) {
        this.respondedIds.update((ids) => new Set([...ids, result.id]));
        this.rejectedId.set(null);
      } else {
        this.rejectedId.set(result.id);
      }
    });
  }

  public respond(id: string, answer: string): void {
    if (
      this.timedOut() ||
      this.pending()?.id !== id ||
      (answer === 'Approve' && this.pending()?.requiresChatReview) ||
      this.respondedIds().has(id) ||
      this.inFlightIds().has(id)
    )
      return;
    this.rejectedId.set(null);
    this.inFlightIds.update((ids) => new Set([...ids, id]));
    this.response.emit({ id, answer });
  }
}
