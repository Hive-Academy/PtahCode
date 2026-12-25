import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  viewChild,
} from '@angular/core';
import type { ProjectTerm } from '@ptah-extension/shared';

let nextId = 0;
const PANEL_MARGIN_PX = 8;

/**
 * A technical word with a dotted underline. Press it to read what it means in
 * plain words. Escape closes the note and puts focus back on the word, and so
 * does leaving the note with the keyboard or the pointer.
 */
@Component({
  selector: 'ptah-term-button',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'relative inline',
    '(keydown.escape)': 'closeAndRefocus($event)',
    '(focusout)': 'onFocusOut($event)',
  },
  template: `
    <button
      #trigger
      type="button"
      class="m-0 inline cursor-help rounded-sm border-0 border-b-[1.5px] border-dotted border-current bg-transparent p-0 font-[inherit] text-inherit hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="open() ? panelId : null"
      [attr.aria-label]="'What ' + term().term + ' means'"
      (click)="toggle()"
    >
      {{ label() ?? term().term }}
    </button>
    @if (open()) {
      <span
        #panel
        [id]="panelId"
        role="dialog"
        aria-modal="false"
        [attr.aria-label]="'Meaning of ' + term().term"
        data-testid="term-panel"
        class="np-body absolute left-0 z-20 block w-64 max-w-[calc(100vw-1rem)] rounded-lg border border-base-content/20 bg-base-200 p-3 font-normal text-base-content shadow-lg"
        [class.top-full]="!above()"
        [class.mt-1]="!above()"
        [class.bottom-full]="above()"
        [class.mb-1]="above()"
        [style.max-width.px]="maxWidth()"
        [style.transform]="
          shift() === 0 ? null : 'translateX(' + shift() + 'px)'
        "
      >
        <strong class="np-item-title block">{{ term().term }}</strong>
        <span class="block">{{ term().plain }}</span>
        <button
          type="button"
          class="np-meta mt-2 min-h-6 cursor-pointer rounded-md border border-base-content/30 bg-base-100 px-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          (click)="closeAndRefocus()"
        >
          Close
        </button>
      </span>
    }
  `,
})
export class TermButtonComponent {
  /** The glossary entry to explain. */
  public readonly term = input.required<ProjectTerm>();
  /** The text shown as the word, for example a plural. Defaults to the term. */
  public readonly label = input<string | null>(null);

  protected readonly open = signal(false);
  /** Horizontal shift in px that keeps the note inside the pane and window. */
  protected readonly shift = signal(0);
  /** Maximum panel width in px so it fits the clipping pane and margins. */
  protected readonly maxWidth = signal<number | null>(null);
  /** The note opens above the word when there is no room below. */
  protected readonly above = signal(false);
  protected readonly panelId = `ptah-term-${nextId++}`;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  private readonly trigger =
    viewChild.required<ElementRef<HTMLButtonElement>>('trigger');

  protected toggle(): void {
    const next = !this.open();
    this.open.set(next);
    if (!next) return;
    this.shift.set(0);
    this.above.set(false);
    this.maxWidth.set(this.maxWidthFor(this.clippingBounds()));
    afterNextRender(() => this.keepInView(), { injector: this.injector });
  }

  /** Cap the note to the pane's usable width before measuring, then nudge or flip into view. */
  private keepInView(): void {
    const panelEl = this.panel()?.nativeElement;
    if (!panelEl) return;
    const margin = PANEL_MARGIN_PX;
    const bounds = this.clippingBounds();
    const maxW = this.maxWidthFor(bounds);
    panelEl.style.maxWidth = `${maxW}px`;
    this.maxWidth.set(maxW);
    const box = panelEl.getBoundingClientRect();
    let dx = 0;
    if (box.right > bounds.right - margin) dx = bounds.right - margin - box.right;
    if (box.left + dx < bounds.left + margin) dx = bounds.left + margin - box.left;
    this.shift.set(Math.round(dx));
    if (box.bottom > bounds.bottom - margin) {
      const word = this.trigger().nativeElement.getBoundingClientRect();
      if (word.top - box.height - margin >= bounds.top + margin) this.above.set(true);
    }
  }

  private maxWidthFor(bounds: { left: number; right: number }): number {
    return Math.max(
      0,
      Math.floor(bounds.right - bounds.left - PANEL_MARGIN_PX * 2),
    );
  }

  /** Visible bounds formed by the window and the nearest clipping ancestors. */
  private clippingBounds(): {
    left: number;
    right: number;
    top: number;
    bottom: number;
  } {
    const width = document.documentElement.clientWidth || window.innerWidth;
    const height = document.documentElement.clientHeight || window.innerHeight;
    let left = 0;
    let right = width;
    let top = 0;
    let bottom = height;
    const clip = new Set(['hidden', 'clip', 'scroll', 'auto']);
    let cur = this.host.nativeElement.parentElement;
    while (cur && cur !== document.documentElement) {
      const style = getComputedStyle(cur);
      const clipX = clip.has(style.overflowX || style.overflow);
      const clipY = clip.has(style.overflowY || style.overflow);
      if (clipX || clipY) {
        const r = cur.getBoundingClientRect();
        if (clipX && r.width > 0) {
          const innerLeft =
            cur.clientWidth > 0 ? r.left + cur.clientLeft : r.left;
          const innerRight =
            cur.clientWidth > 0 ? innerLeft + cur.clientWidth : r.right;
          left = Math.max(left, innerLeft);
          right = Math.min(right, innerRight);
        }
        if (clipY && r.height > 0) {
          const innerTop =
            cur.clientHeight > 0 ? r.top + cur.clientTop : r.top;
          const innerBottom =
            cur.clientHeight > 0 ? innerTop + cur.clientHeight : r.bottom;
          top = Math.max(top, innerTop);
          bottom = Math.min(bottom, innerBottom);
        }
      }
      cur = cur.parentElement;
    }
    return { left, right, top, bottom };
  }

  protected closeAndRefocus(event?: Event): void {
    if (!this.open()) return;
    event?.stopPropagation();
    this.open.set(false);
    this.trigger().nativeElement.focus();
  }

  protected onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && this.host.nativeElement.contains(next)) return;
    this.open.set(false);
  }
}
