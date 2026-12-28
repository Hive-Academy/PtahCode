import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahFieldComponent,
  PtahMeterComponent,
  PtahStatusBadgeComponent,
  PtahTextareaDirective,
} from '@ptah-extension/ui';
import {
  Check,
  Copy,
  FileCode,
  Gauge,
  LucideAngularModule,
  Reply,
  X,
} from 'lucide-angular';
import {
  FINDING_SEVERITY_STYLE,
  findingVerificationStyle,
} from './review-finding-style';
import type { FindingTriage, ReviewFindingView } from './review-finding-view';

/**
 * One finding (design-spec F, R3, R7, R9). A 3 px severity accent on the left,
 * a header of chips (severity, lens, confidence, verification), the impact,
 * the location, evidence as code blocks, the Details disclosure and the
 * triage actions. Only the look changed: every control, label and status
 * line of the earlier card stays.
 */
@Component({
  selector: 'ptah-review-finding-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LucideAngularModule,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahFieldComponent,
    PtahMeterComponent,
    PtahStatusBadgeComponent,
    PtahTextareaDirective,
  ],
  // Keep surface-1: glass mode uses --glass-scrim-text, --glass-frame and --glass-content-shadow; subtle uses tile fill and line.
  template: `
    <article
      class="surface-1 rounded-lg border border-base-300 border-l-[3px] p-4 space-y-3"
      [class.border-l-state-err]="accent() === 'border-l-state-err'"
      [class.border-l-state-need]="accent() === 'border-l-state-need'"
      [class.border-l-info]="accent() === 'border-l-info'"
      [class.border-l-base-300]="accent() === 'border-l-base-300'"
      [attr.aria-label]="view().title"
      data-testid="review-finding-card"
    >
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        @if (view().severity === 'Critical' || view().severity === 'Major') {
          <ptah-ui-status-badge
            [status]="
              view().severity === 'Critical' ? 'failed' : 'needs-review'
            "
            [label]="view().severity"
          />
        } @else {
          <span
            ptahBadge
            size="sm"
            [appearance]="view().severity === 'Minor' ? 'outline' : 'soft'"
            ><span class="ptah-badge-text">{{ view().severity }}</span></span
          >
        }
        <span ptahBadge size="xs" class="max-w-full"
          ><span class="ptah-badge-text break-all">{{
            view().lens
          }}</span></span
        >
        <span
          class="inline-flex items-center gap-1.5"
          data-testid="review-finding-confidence"
        >
          <lucide-angular
            [img]="GaugeIcon"
            class="size-3.5 text-base-content-muted"
            aria-hidden="true"
          />
          <span class="text-sm font-semibold tabular-nums"
            >{{ confidencePercent() }}%</span
          >
          <span
            class="text-[11px] uppercase tracking-wider text-base-content-muted"
            >confidence</span
          >
          <span class="w-10" aria-hidden="true"
            ><ptah-meter
              size="xs"
              [value]="confidencePercent()"
              [max]="100"
              label="Confidence"
              tone="primary"
              [hideLabel]="true"
              [showValue]="false"
              [animate]="false"
          /></span>
        </span>
        <span
          ptahBadge
          size="xs"
          [tone]="view().verification === 'cross-family' ? 'ok' : 'warn'"
          [title]="view().verification"
          data-testid="review-finding-verification"
        >
          <lucide-angular
            [img]="verification().icon"
            class="size-3"
            aria-hidden="true"
          /><span class="ptah-badge-text">{{ verification().label }}</span>
        </span>
      </div>
      <h4 class="text-base font-semibold leading-snug break-words">
        {{ view().title }}
      </h4>
      <p class="flex flex-wrap items-baseline gap-2 text-sm">
        <span class="sr-only">Impact:</span>
        <span ptahBadge size="xs" appearance="outline"
          ><span class="ptah-badge-text">{{ view().category }}</span></span
        >
        <span class="min-w-0 break-words">{{ view().affectedBehavior }}</span>
      </p>
      <div class="flex min-w-0 items-center gap-1.5">
        <lucide-angular
          [img]="FileCodeIcon"
          class="size-4 shrink-0 text-base-content-muted"
          aria-hidden="true"
        />
        @if (canOpen()) {
          <button
            ptahButton
            variant="ghost"
            size="xs"
            type="button"
            class="!h-auto !min-h-0 min-w-0 !overflow-visible !whitespace-normal break-all text-left font-mono"
            [attr.aria-label]="
              'Open ' + view().path + ' at line ' + (view().line ?? 'unknown')
            "
            (click)="
              openEvidence.emit({ path: view().path, line: view().line })
            "
          >
            {{ view().path }}:{{ view().line ?? '—' }}
          </button>
        } @else {
          <span
            class="min-w-0 break-all font-mono text-xs"
            data-testid="finding-path"
            >{{ view().path }}:{{ view().line ?? '—' }}</span
          >
        }
      </div>
      <div>
        <h5
          class="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-base-content-muted"
        >
          Evidence
          <span class="font-semibold tabular-nums">{{
            view().evidence.length
          }}</span>
        </h5>
        <ul class="mt-2 space-y-2">
          @for (item of view().evidence; track $index) {
            <li
              class="rounded-md bg-base-300/40 font-mono text-xs leading-relaxed"
            >
              <div
                class="flex items-center border-b border-base-300 px-1 py-0.5"
              >
                @if (canOpen()) {
                  <button
                    ptahButton
                    variant="ghost"
                    size="xs"
                    type="button"
                    class="!h-auto !min-h-0 min-w-0 !overflow-visible !whitespace-normal break-all text-left font-mono"
                    [attr.aria-label]="
                      'Open evidence ' + item.path + ' at line ' + item.line
                    "
                    (click)="
                      openEvidence.emit({ path: item.path, line: item.line })
                    "
                  >
                    {{ item.path }}:{{ item.line }}
                  </button>
                } @else {
                  <span
                    class="min-w-0 break-all px-2 py-1"
                    data-testid="evidence-path"
                    >{{ item.path }}:{{ item.line }}</span
                  >
                }
              </div>
              <p class="whitespace-pre-wrap break-words px-3 py-2">
                {{ item.excerpt }}
              </p>
            </li>
          }
        </ul>
      </div>
      <details class="text-sm">
        <summary class="cursor-pointer font-medium">Details</summary>
        <dl
          class="mt-2 space-y-2 [&_dt]:text-[11px] [&_dt]:uppercase [&_dt]:tracking-wider [&_dt]:text-base-content-muted"
        >
          <dt class="font-medium">Failure mode</dt>
          <dd class="whitespace-pre-wrap break-words">
            {{ view().failureMode }}
          </dd>
          <dt class="font-medium">Scenario</dt>
          <dd class="whitespace-pre-wrap break-words">{{ view().scenario }}</dd>
          @if (view().affectedCaller) {
            <dt class="font-medium">Affected caller</dt>
            <dd class="break-words">{{ view().affectedCaller }}</dd>
          }
          @if (view().suggestedDiff) {
            <dt class="font-medium">Suggested diff</dt>
            <dd>
              <pre
                class="overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-base-300/40 p-3 font-mono text-xs leading-relaxed"
                >{{ view().suggestedDiff }}</pre>
            </dd>
          }
          <dt class="font-medium">Fix prompt</dt>
          <dd class="whitespace-pre-wrap break-words">
            {{ view().fixPrompt }}
          </dd>
        </dl>
      </details>
      <div
        class="flex flex-wrap items-center gap-2 border-t border-base-300 pt-3"
        data-testid="review-finding-actions"
      >
        @if (triage().state === 'open') {
          <button
            ptahButton
            variant="primary"
            size="xs"
            type="button"
            [disabled]="triage().pending || triage().state !== 'open'"
            (click)="respond.emit({ action: 'accept' })"
          >
            <lucide-angular
              [img]="CheckIcon"
              class="size-3.5"
              aria-hidden="true"
            />Accept
          </button>
          <button
            ptahButton
            variant="ghost"
            size="xs"
            type="button"
            [disabled]="triage().pending || triage().state !== 'open'"
            (click)="reasonOpen.set(!reasonOpen())"
          >
            <lucide-angular
              [img]="XIcon"
              class="size-3.5"
              aria-hidden="true"
            />Dismiss
          </button>
        } @else {
          <span
            ptahBadge
            appearance="outline"
            size="sm"
            class="self-center"
            data-triage-state
            ><span class="ptah-badge-text">{{
              triage().state === 'accepted' ? 'Accepted' : 'Dismissed'
            }}</span></span
          >
        }
        <button
          ptahButton
          variant="ghost"
          size="xs"
          type="button"
          [disabled]="triage().pending"
          (click)="replyOpen.set(!replyOpen())"
        >
          <lucide-angular
            [img]="ReplyIcon"
            class="size-3.5"
            aria-hidden="true"
          />Reply
        </button>
        <button
          ptahButton
          variant="secondary"
          size="xs"
          type="button"
          (click)="sendToLane.emit()"
        >
          <lucide-angular
            [img]="CopyIcon"
            class="size-3.5"
            aria-hidden="true"
          />Copy fix prompt
        </button>
      </div>
      @if (reasonOpen()) {
        <form class="space-y-2" (submit)="submitDismiss($event)">
          <ptah-field label="Reason (optional)" appearance="stacked">
            <textarea
              ptahTextarea
              class="w-full"
              [id]="'reason-' + view().key"
              maxlength="4000"
              [disabled]="triage().pending"
              [value]="reason()"
              (input)="reason.set(readValue($event))"
            ></textarea>
          </ptah-field>
          <button
            ptahButton
            size="xs"
            type="submit"
            [disabled]="triage().pending"
          >
            Submit dismissal
          </button>
        </form>
      }
      @if (replyOpen()) {
        <form class="space-y-2" (submit)="submitReply($event)">
          <ptah-field label="Reply on GitHub" appearance="stacked">
            <textarea
              ptahTextarea
              class="w-full"
              [id]="'reply-' + view().key"
              maxlength="4000"
              required
              [disabled]="triage().pending"
              [value]="reply()"
              (input)="reply.set(readValue($event))"
            ></textarea>
          </ptah-field>
          <button
            ptahButton
            size="xs"
            type="submit"
            [disabled]="triage().pending || !reply().trim()"
          >
            Send reply
          </button>
        </form>
      }
      @if (triage().pending) {
        <p role="status" class="text-sm">Sending to GitHub…</p>
      }
      @if (triage().state !== 'open') {
        <p role="status" class="text-sm">
          {{ triage().state === 'accepted' ? 'Accepted' : 'Dismissed' }}. The
          reply is on GitHub.
        </p>
      }
      @if (triage().replied) {
        <p role="status" class="text-sm">Reply sent to GitHub.</p>
      }
      @if (triage().error) {
        <p role="alert" class="text-sm text-error">{{ triage().error }}</p>
      }
    </article>
  `,
})
export class ReviewFindingCardComponent {
  readonly view = input.required<ReviewFindingView>();
  readonly triage = input.required<FindingTriage>();
  /** False on a remote browser: the file opens in the host's editor. */
  readonly canOpen = input(true);
  readonly openEvidence = output<{ path: string; line: number | null }>();
  readonly respond = output<{
    action: 'accept' | 'dismiss' | 'reply';
    body?: string;
  }>();
  readonly sendToLane = output<void>();
  readonly reasonOpen = signal(false);
  readonly replyOpen = signal(false);
  readonly reason = signal('');
  readonly reply = signal('');
  protected readonly GaugeIcon = Gauge;
  protected readonly FileCodeIcon = FileCode;
  protected readonly CheckIcon = Check;
  protected readonly XIcon = X;
  protected readonly ReplyIcon = Reply;
  protected readonly CopyIcon = Copy;
  protected readonly accent = computed(
    () => FINDING_SEVERITY_STYLE[this.view().severity].accent,
  );
  protected readonly confidencePercent = computed(() =>
    Math.round(this.view().confidence * 100),
  );
  protected readonly verification = computed(() =>
    findingVerificationStyle(this.view().verification),
  );
  constructor() {
    // Keep a draft until GitHub accepts it, so a failure does not lose the typed text.
    effect(() => {
      const triage = this.triage();
      if (triage.pending) return;
      if (triage.replied) {
        this.replyOpen.set(false);
        this.reply.set('');
      }
      if (triage.state !== 'open') {
        this.reasonOpen.set(false);
        this.reason.set('');
      }
    });
  }
  readValue(event: Event): string {
    return event.target instanceof HTMLTextAreaElement
      ? event.target.value
      : '';
  }
  submitDismiss(event: Event): void {
    event.preventDefault();
    if (!this.triage().pending)
      this.respond.emit({
        action: 'dismiss',
        body: this.reason().trim() || undefined,
      });
  }
  submitReply(event: Event): void {
    event.preventDefault();
    const body = this.reply().trim();
    if (body && !this.triage().pending)
      this.respond.emit({ action: 'reply', body });
  }
}
