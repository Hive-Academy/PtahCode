import {
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';

/** Below this width of the section itself, the section becomes a disclosure. */
export const NARROW_SECTION_PX = 720;

let nextFrameId = 0;

/**
 * The frame every page section sits in: a heading, one plain sentence and the
 * content. At wide widths it is a plain section. Below `NARROW_SECTION_PX`
 * the heading turns into a button (`aria-expanded`) that opens and closes the
 * content; the shell decides which sections start open with `startOpen`
 * (the first two). One resize observer per frame, released with the frame.
 *
 * A collapsed section opens when something moves focus to it from outside:
 * `show()` is the explicit way, and a script or keyboard focus on the page's
 * own section wrapper (the closest `[data-section]`, which the page nav,
 * "See all risks" and search results focus) calls it, so the user never lands
 * on a closed body. A mouse press on the wrapper does not open it.
 */
@Component({
  selector: 'ptah-section-frame',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section class="frame" [attr.aria-labelledby]="titleId()">
      <header>
        <h2 class="frame-title np-section" [id]="titleId()">
          @if (narrow()) {
            <button
              type="button"
              class="frame-toggle"
              [attr.aria-expanded]="open()"
              [attr.aria-controls]="bodyId"
              (click)="open.set(!open())"
            >
              <svg
                aria-hidden="true"
                class="frame-chevron"
                [class.frame-chevron-open]="open()"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="m9 6 6 6-6 6" />
              </svg>
              <span>{{ heading() }}</span>
            </button>
          } @else {
            {{ heading() }}
          }
        </h2>
        @if (description() && (!narrow() || open())) {
          <p class="frame-description np-body" data-testid="frame-description">
            {{ description() }}
          </p>
        }
      </header>
      <div [id]="bodyId" [hidden]="narrow() && !open()" data-testid="frame-body">
        <ng-content />
      </div>
    </section>
  `,
  styles: `
    .frame {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--np-space-item, 1rem);
    }
    .frame-title,
    .frame-description {
      margin: 0;
    }
    .frame-description {
      margin-top: 0.125rem;
      color: oklch(var(--bcm, var(--bc)));
    }
    .frame-toggle {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      min-height: 2rem;
      padding: 0 0.25rem;
      margin-left: -0.25rem;
      border-radius: 0.5rem;
      font: inherit;
      color: inherit;
      text-align: left;
      background: none;
      border: 0;
      cursor: pointer;
    }
    .frame-toggle:focus-visible {
      outline: var(--ptah-focus-ring-width, 2px) solid
        var(--ptah-focus-ring-color, currentColor);
      outline-offset: var(--ptah-focus-ring-offset, 2px);
    }
    .frame-chevron {
      width: 1rem;
      height: 1rem;
      flex: none;
      transition: transform 0.15s;
    }
    .frame-chevron-open {
      transform: rotate(90deg);
    }
    @media (prefers-reduced-motion: reduce) {
      .frame-chevron {
        transition: none;
      }
    }
  `,
})
export class SectionFrameComponent {
  public readonly heading = input.required<string>();
  public readonly description = input<string | null>(null);
  /** Id for the heading; the section is labelled by it. */
  public readonly headingId = input<string | null>(null);
  /** Whether the section starts open when it is narrow. The shell opens the first two. */
  public readonly startOpen = input(true);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly ownId = `ptah-frame-${++nextFrameId}`;
  protected readonly bodyId = `${this.ownId}-body`;

  protected readonly open = linkedSignal(() => this.startOpen());
  protected readonly narrow = signal(false);

  /** Opens the section. Harmless when it is not collapsed. */
  public show(): void {
    this.open.set(true);
  }

  protected titleId(): string {
    return this.headingId() ?? `${this.ownId}-title`;
  }

  public constructor() {
    effect((onCleanup) => {
      const element = this.host.nativeElement;
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? element.clientWidth;
        this.narrow.set(width > 0 && width < NARROW_SECTION_PX);
      });
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });

    // The page focuses the section wrapper to "go to" a section. Focus does
    // not bubble, so listen on the wrapper itself; one set of listeners per
    // frame. A mouse press inside the wrapper also focuses it (it is
    // focusable), but that is not a request to open: ignore a focus that a
    // pointer press caused.
    effect((onCleanup) => {
      const wrapper = this.host.nativeElement.closest('[data-section]');
      if (!wrapper) return;
      let pointerPressed = false;
      const onPointerDown = (): void => {
        pointerPressed = true;
      };
      const onPointerEnd = (): void => {
        pointerPressed = false;
      };
      const onFocus = (event: Event): void => {
        const fromPointer = pointerPressed;
        pointerPressed = false;
        if (event.target === wrapper && !fromPointer) this.show();
      };
      wrapper.addEventListener('pointerdown', onPointerDown, true);
      // On the document, so a press released outside the wrapper (a text
      // selection drag, a mouse that has no implicit capture) still ends.
      const doc = wrapper.ownerDocument;
      doc.addEventListener('pointerup', onPointerEnd, true);
      doc.addEventListener('pointercancel', onPointerEnd, true);
      wrapper.addEventListener('focus', onFocus);
      onCleanup(() => {
        wrapper.removeEventListener('pointerdown', onPointerDown, true);
        doc.removeEventListener('pointerup', onPointerEnd, true);
        doc.removeEventListener('pointercancel', onPointerEnd, true);
        wrapper.removeEventListener('focus', onFocus);
      });
    });
  }
}
