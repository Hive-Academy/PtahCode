import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { approvalTextParts } from './browser-approval';

let nextDetailsId = 0;

/**
 * Everything that a person approves in a browser request: the site and the full text of the action.
 *
 * A hostile page can influence both values, so they are bound as plain text only, never as HTML or
 * markdown. Hidden characters become visible markers, long lines wrap, and the component says when
 * there is more text than the visible area shows.
 */
@Component({
  selector: 'ptah-browser-approval-details',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'min-w-0',
    '[class.block]': '!fillHeight()',
    '[class.flex]': 'fillHeight()',
    '[class.flex-col]': 'fillHeight()',
    '[class.min-h-0]': 'fillHeight()',
  },
  styles: `
    .browser-approval-fill-body {
      max-height: clamp(6rem, calc(100dvh - 37.75rem), 38dvh);
    }
    @media (max-height: 650px) {
      .browser-approval-fill-dl,
      .browser-approval-fill-dd {
        gap: 2px;
      }
    }
  `,
  template: `
    <dl
      class="flex flex-col gap-[var(--ptah-gap-label)] text-xs"
      [class.min-h-0]="fillHeight()"
      [class.flex-1]="fillHeight()"
      [class.browser-approval-fill-dl]="fillHeight()"
    >
      <dt
        class="font-semibold text-base-content"
        [class.shrink-0]="fillHeight()"
      >
        Site
      </dt>
      <dd
        class="font-mono text-base-content [overflow-wrap:anywhere]"
        [class.shrink-0]="fillHeight()"
        dir="ltr"
        data-testid="browser-approval-origin"
      >
        @for (part of originParts(); track $index) {
          @if (part.marker) {
            <span
              class="rounded-sm border border-current px-0.5 text-[0.9em] font-semibold text-state-err"
              >{{ part.text }}</span
            >
          } @else {
            {{ part.text }}
          }
        } @empty {
          Not reported
        }
      </dd>
      <dt
        class="font-semibold text-base-content"
        [class.shrink-0]="fillHeight()"
        [id]="id + '-label'"
      >
        What you approve
      </dt>
      <dd
        class="flex min-w-0 flex-col gap-[var(--ptah-gap-label)]"
        [class.min-h-0]="fillHeight()"
        [class.flex-1]="fillHeight()"
        [class.browser-approval-fill-dd]="fillHeight()"
      >
        @if (overflows()) {
          <p
            [id]="id + '-scroll'"
            class="font-semibold text-base-content"
            [class.shrink-0]="fillHeight()"
            data-testid="browser-approval-scroll-hint"
          >
            Scroll to read all {{ length() }} characters.
          </p>
        }
        @if (hasHidden()) {
          <p
            [id]="id + '-hidden'"
            class="text-base-content"
            [class.shrink-0]="fillHeight()"
            data-testid="browser-approval-hidden-hint"
          >
            Hidden characters are shown as codes, for example
            <span
              class="rounded-sm border border-current px-0.5 text-[0.9em] font-semibold text-state-err"
              >U+200B</span
            >.
          </p>
        }
        <pre
          #body
          role="region"
          tabindex="0"
          dir="ltr"
          class="m-0 overflow-y-auto rounded-[var(--ptah-card-radius)] border border-surface-border bg-base-100 p-[var(--ptah-gap-controls)] font-mono text-xs text-base-content [overflow-wrap:anywhere] [white-space:break-spaces] focus-visible:outline focus-visible:outline-[length:var(--ptah-focus-ring-width)] focus-visible:outline-offset-[length:var(--ptah-focus-ring-offset)] focus-visible:outline-[color:var(--ptah-focus-ring-color)]"
          [class.max-h-60]="!fillHeight()"
          [class.min-h-24]="fillHeight()"
          [class.flex-1]="fillHeight()"
          [class.browser-approval-fill-body]="fillHeight()"
          [attr.aria-labelledby]="id + '-label'"
          [attr.aria-describedby]="describedBy()"
          data-testid="browser-approval-text"
        >@for (part of parts(); track $index) {@if (part.marker) {<span class="rounded-sm border border-current px-0.5 text-[0.9em] font-semibold text-state-err" data-hidden-character>{{ part.text }}</span>} @else {{{ part.text }}}}</pre>
      </dd>
    </dl>
  `,
})
export class BrowserApprovalDetailsComponent {
  /** The `origin` of the tool input; not a string when the host did not report one. */
  readonly origin = input.required<unknown>();
  readonly text = input.required<string>();
  /**
   * When true (Command Center rail), caps `<pre>` by viewport height
   * (`clamp(6rem, calc(100dvh - 37.75rem), 38dvh)`) instead of `max-h-60`
   * so Deny/Approve stay visible while filling free height on taller screens.
   */
  readonly fillHeight = input(false);

  protected readonly id = `ptah-browser-approval-${++nextDetailsId}`;

  protected readonly originParts = computed(() => {
    const origin = this.origin();
    return typeof origin === 'string' ? approvalTextParts(origin) : [];
  });
  protected readonly parts = computed(() => approvalTextParts(this.text()));
  protected readonly hasHidden = computed(() =>
    [...this.originParts(), ...this.parts()].some((part) => part.marker),
  );
  protected readonly length = computed(() =>
    this.text().length.toLocaleString('en-US'),
  );
  protected readonly overflows = signal(false);
  protected readonly describedBy = computed(
    () =>
      [
        this.overflows() && `${this.id}-scroll`,
        this.hasHidden() && `${this.id}-hidden`,
      ]
        .filter(Boolean)
        .join(' ') || null,
  );

  private readonly body = viewChild.required<ElementRef<HTMLElement>>('body');

  constructor() {
    const measure = (): void => {
      const body = this.body().nativeElement;
      this.overflows.set(body.scrollHeight > body.clientHeight + 1);
    };
    afterRenderEffect(() => {
      this.parts();
      measure();
    });
    const destroyRef = inject(DestroyRef);
    // The width of the card decides where lines wrap, so the overflow can change later.
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(this.body().nativeElement);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }
}
