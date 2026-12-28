import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { DOCUMENT } from '@angular/common';
import {
  ComponentRef,
  DestroyRef,
  EnvironmentProviders,
  inject,
  Injectable,
  NgZone,
  provideEnvironmentInitializer,
} from '@angular/core';
import { positionOverlayBeforeFirstPaint } from '../overlays/shared/overlay-first-paint';
import { PtahTooltipPanelComponent } from './tooltip-panel.component';
import { TOOLTIP_HOST_ATTRIBUTE } from './tooltip.directive';

const SHOW_DELAY_MS = 500;
/** Clears the pointer glyph below the hot spot. */
const POINTER_GAP_BELOW_PX = 18;
const POINTER_GAP_ABOVE_PX = -6;
let nextPanelId = 0;

/**
 * Draws every native `title` tooltip inside the page.
 *
 * WHY: the browser shows a `title` in a separate system popup. On Linux with
 * Wayland the compositor places that popup, and Chromium opens it at the window
 * top-left corner, where it can stay (https://issues.chromium.org/issues/358041219).
 * The page cannot correct a system popup, so this service blanks the title of the
 * hovered element and shows the same text in a CDK overlay at the pointer. The
 * title is restored when the pointer leaves. New controls should use `ptahTooltip`.
 *
 * Not covered: an SVG `<title>` child, and an `iframe`, whose title is its name
 * and whose inner pointer events never reach this document. A form field that only
 * its title names has no accessible name during the hover: give it a label.
 */
@Injectable({ providedIn: 'root' })
export class PtahTitleTooltipService {
  private readonly document = inject(DOCUMENT);
  private readonly overlay = inject(Overlay);
  private readonly zone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);
  private started = false;
  private target: Element | null = null;
  private title: string | null = null;
  /** The `aria-label` lent to an element that only its title names. */
  private lentName: string | null = null;
  /** Set by a press, a key or a scroll: no tooltip until the pointer enters again. */
  private silenced = false;
  private observer?: MutationObserver;
  private timer?: ReturnType<typeof setTimeout>;
  private overlayRef?: OverlayRef;
  private panel?: ComponentRef<PtahTooltipPanelComponent>;
  private visibility?: IntersectionObserver;
  private point = { x: 0, y: 0 };

  start(): void {
    if (this.started) return;
    this.started = true;
    const abort = new AbortController();
    const options = { capture: true, passive: true, signal: abort.signal };
    this.zone.runOutsideAngular(() => {
      this.document.addEventListener('pointerover', this.onPointerOver, options);
      this.document.addEventListener('pointermove', this.onPointerMove, options);
      this.document.addEventListener('pointerout', this.onPointerOut, options);
      for (const type of ['pointerdown', 'keydown', 'wheel'] as const) {
        this.document.addEventListener(type, this.silence, options);
      }
      this.document.addEventListener('scroll', this.onScroll, options);
      this.document.defaultView?.addEventListener('blur', this.onBlur, options);
    });
    this.destroyRef.onDestroy(() => {
      abort.abort();
      this.release();
    });
  }

  private readonly onPointerOver = (event: PointerEvent): void => {
    if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
    // The held element has a blank title, so it still matches here.
    const next = event.target.closest('iframe, [title]');
    if (next !== this.target) {
      this.release();
      if (next?.hasAttribute('title') && !next.matches('iframe')) this.hold(next);
    }
    if (!this.target) return;
    // A `ptahTooltip` at or inside the titled element speaks for it.
    if (event.target.closest(`[title], [${TOOLTIP_HOST_ATTRIBUTE}]`)?.hasAttribute(TOOLTIP_HOST_ATTRIBUTE)) {
      this.dismiss();
    } else if (!this.silenced && !this.timer && !this.overlayRef) {
      this.point = { x: event.clientX, y: event.clientY };
      this.timer = setTimeout(() => this.show(), SHOW_DELAY_MS);
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (this.timer) this.point = { x: event.clientX, y: event.clientY };
  };

  private readonly onPointerOut = (event: PointerEvent): void => {
    // Null: the pointer left the document, so no `pointerover` follows.
    if (!event.relatedTarget) this.release();
  };

  /** A streaming chat scrolls all the time: only a scroll that moves the element counts. */
  private readonly onScroll = (event: Event): void => {
    if (event.target instanceof Node && event.target.contains(this.target)) this.silence();
  };

  /** The capture listener also receives the blur of every element: only the window counts. */
  private readonly onBlur = (event: Event): void => {
    if (event.target === this.document.defaultView) this.silence();
  };

  private readonly silence = (): void => {
    this.silenced = true;
    this.dismiss();
  };

  /** Hides the tooltip. The title stays blank until the pointer leaves. */
  private readonly dismiss = (): void => {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.visibility?.disconnect();
    this.visibility = undefined;
    this.overlayRef?.dispose();
    this.overlayRef = undefined;
    this.panel = undefined;
  };

  private hold(element: Element): void {
    this.target = element;
    this.silenced = false;
    this.title = element.getAttribute('title');
    this.observer = new MutationObserver(() => {
      // The application changed the title during the hover: keep the new value.
      this.title = element.getAttribute('title');
      this.blank(element);
      const text = this.title?.trim();
      if (!text) this.dismiss();
      else if (this.panel) {
        this.panel.setInput('text', text);
        this.panel.changeDetectorRef.detectChanges();
        this.overlayRef?.updatePosition();
      }
    });
    this.observer.observe(element, { attributes: true, attributeFilter: ['title'] });
    this.blank(element);
  }

  private blank(element: Element): void {
    this.dropLentName(element);
    const title = this.title?.trim();
    // An empty title also stops the browser from showing the title of an ancestor.
    element.setAttribute('title', '');
    if (
      title &&
      element.matches('button, a, summary, [role]') &&
      !element.hasAttribute('aria-label') &&
      !element.hasAttribute('aria-labelledby') &&
      !element.textContent?.trim()
    ) {
      element.setAttribute('aria-label', title);
      this.lentName = title;
    }
    this.observer?.takeRecords();
  }

  private dropLentName(element: Element): void {
    // A different value is a label that the application wrote during the hover.
    if (this.lentName !== null && element.getAttribute('aria-label') === this.lentName) {
      element.removeAttribute('aria-label');
    }
    this.lentName = null;
  }

  private release(): void {
    this.dismiss();
    const element = this.target;
    if (!element) return;
    // A title written since the last observer callback wins over the held one.
    const pending = (this.observer?.takeRecords().length ?? 0) > 0;
    this.observer?.disconnect();
    this.observer = undefined;
    this.dropLentName(element);
    if (!pending) {
      if (this.title === null) element.removeAttribute('title');
      else element.setAttribute('title', this.title);
    }
    this.target = null;
    this.title = null;
  }

  private show(): void {
    this.timer = undefined;
    const text = this.title?.trim();
    if (!text || !this.target?.isConnected) return;
    const ref = this.overlay.create({
      positionStrategy: this.overlay
        .position()
        .flexibleConnectedTo(this.point)
        .withPositions([
          { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: POINTER_GAP_BELOW_PX },
          { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: POINTER_GAP_ABOVE_PX },
        ])
        .withFlexibleDimensions(false)
        .withViewportMargin(8)
        .withPush(true),
      maxWidth: 360,
      usePopover: true,
    });
    this.overlayRef = ref;
    const panel = (this.panel = ref.attach(new ComponentPortal(PtahTooltipPanelComponent)));
    panel.setInput('id', `ptah-title-tooltip-${++nextPanelId}`);
    panel.setInput('text', text);
    // Like a native tooltip: never takes a click, and keeps line breaks.
    Object.assign(ref.overlayElement.style, {
      pointerEvents: 'none',
      whiteSpace: 'pre-line',
      overflowWrap: 'anywhere',
    });
    panel.changeDetectorRef.detectChanges();
    positionOverlayBeforeFirstPaint(ref);
    // A still pointer sends no event when its element goes away.
    if (typeof IntersectionObserver === 'undefined') return;
    this.visibility = new IntersectionObserver((entries) => {
      if (!entries.at(-1)?.isIntersecting) this.dismiss();
    });
    this.visibility.observe(this.target);
  }
}

/** Shows native `title` text in the page. Add it to the providers of each renderer window. */
export function providePtahTitleTooltips(): EnvironmentProviders {
  return provideEnvironmentInitializer(() => inject(PtahTitleTooltipService).start());
}
