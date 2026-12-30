import type {
  MemoryGraphEdgeWire,
  MemoryGraphNodeWire,
} from '@ptah-extension/shared';
import type { ConnectedMemory } from './memory-inspector.component';

export const GRAPH_BUTTON_TEXT_SM_STYLE = `
  button.btn[data-ptah-button].text-sm {
    font-size: 0.875rem !important;
    line-height: 1.25rem !important;
  }
`;

export const GRAPH_MODE_PILL_STYLE = `
  [data-testid='memory-graph-mode'] button.btn[data-ptah-button] {
    flex-wrap: nowrap !important;
    padding-left: 0.75rem !important;
    padding-right: 0.75rem !important;
    padding-inline: 0.75rem !important;
  }
`;

export const GRAPH_CANVAS_HOST_STYLE = `
  :host {
    display: block;
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 0;
    min-width: 0;
    outline-offset: -3px;
  }
  :host:focus-visible {
    outline: var(--ptah-focus-ring-width, 2px) solid
      var(--ptah-focus-ring-color, currentColor);
    outline-offset: -3px;
  }
`;

export const GRAPH_HEADING_FOCUS_STYLE = `
  [tabindex='-1']:focus-visible {
    outline: var(--ptah-focus-ring-width, 2px) solid
      var(--ptah-focus-ring-color, currentColor);
    outline-offset: var(--ptah-focus-ring-offset, 2px);
  }
`;

export const GRAPH_VIEW_STYLES = `
      ${GRAPH_BUTTON_TEXT_SM_STYLE}
      :host {
        display: flex;
        flex-direction: column;
        flex: 1 1 auto;
        min-height: 0;
        min-width: 0;
      }
      .graph-pane {
        container-type: inline-size;
        display: flex;
        flex-direction: column;
        flex: 1 1 auto;
        min-width: 0;
        min-height: 0;
        position: relative;
        border: 1px solid var(--surface-border);
        border-radius: 0.625rem;
        background: var(--graph-canvas, var(--surface-0));
        overflow: hidden;
      }
      .graph-pane.is-fullscreen {
        position: fixed;
        inset: 0;
        z-index: var(--ptah-z-overlay, 1000);
        border-radius: 0;
        border: 0;
      }
      .graph-grid {
        display: flex;
        flex: 1 1 auto;
        min-height: 0;
        min-width: 0;
        position: relative;
      }
      .graph-rail {
        width: 18rem;
        flex: none;
        min-width: 0;
        min-height: 0;
        border-right: 1px solid var(--surface-border);
        background: var(--surface-2);
      }
      .graph-rail.is-overlay {
        position: absolute;
        z-index: 15;
        left: 0;
        top: 0;
        bottom: 0;
        width: min(18rem, 85%);
        border-right: 1px solid var(--surface-border-strong);
        box-shadow: var(--elev-shadow-raised);
        transition: transform 160ms var(--ptah-ease-standard, ease);
      }
      .graph-rail.is-sheet {
        position: absolute;
        z-index: 30;
        left: 0;
        right: 0;
        bottom: 0;
        top: auto;
        width: auto;
        max-height: 85%;
        border-right: 0;
        border-top: 1px solid var(--surface-border-strong);
        border-radius: 1rem 1rem 0 0;
        box-shadow: var(--elev-shadow-raised);
        transition: transform 160ms var(--ptah-ease-standard, ease);
      }
      .graph-main {
        min-width: 0;
        min-height: 0;
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
        position: relative;
      }
      .graph-canvas {
        flex: 1 1 auto;
        min-width: 0;
        min-height: 0;
        position: relative;
      }
      .graph-summary {
        position: absolute;
        z-index: 12;
        left: 0.75rem;
        top: 0.75rem;
        width: min(21.25rem, calc(100% - 1.5rem));
        max-height: calc(100% - 1.5rem);
      }
      .graph-inspector {
        position: absolute;
        z-index: 20;
        right: 0;
        top: 0;
        bottom: 0;
        width: min(20rem, 85%);
        min-width: 0;
        border-left: 1px solid var(--surface-border-strong);
        background: var(--surface-2);
        box-shadow: var(--elev-shadow-raised);
        transition: transform 160ms var(--ptah-ease-standard, ease);
      }
      .graph-inspector.is-sheet {
        left: 0;
        right: 0;
        top: auto;
        bottom: 0;
        width: auto;
        max-height: 85%;
        border-left: 0;
        border-top: 1px solid var(--surface-border-strong);
        border-radius: 1rem 1rem 0 0;
        z-index: 30;
      }
      .graph-scrim {
        position: absolute;
        inset: 0;
        z-index: 29;
        background: rgb(0 0 0 / 0.45);
      }
      @media (prefers-reduced-motion: reduce) {
        .graph-rail,
        .graph-rail.is-overlay,
        .graph-rail.is-sheet,
        .graph-inspector,
        .graph-inspector.is-sheet {
          transition: none !important;
          animation: none !important;
        }
      }
    `;

/** Smallest gap (px) between a floating overlay and the edges of the pane. */
const PANE_MARGIN = 12;

/** Move an overlay inside the pane. One that does not fit starts at the margin. */
export function clampToPane(
  position: { readonly x: number; readonly y: number },
  size: { readonly width: number; readonly height: number },
  pane: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number } {
  const clamp = (value: number, length: number, available: number): number =>
    Math.max(PANE_MARGIN, Math.min(value, available - length - PANE_MARGIN));
  return {
    x: clamp(position.x, size.width, pane.width),
    y: clamp(position.y, size.height, pane.height),
  };
}

export function connectedMemories(
  selected: readonly MemoryGraphNodeWire[],
  nodes: readonly MemoryGraphNodeWire[],
  edges: readonly MemoryGraphEdgeWire[],
): readonly ConnectedMemory[] {
  if (selected.length !== 1) return [];
  const id = selected[0].id;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return edges
    .flatMap((edge) => {
      const other =
        edge.source === id
          ? edge.target
          : edge.target === id
            ? edge.source
            : null;
      const node = other ? byId.get(other) : undefined;
      return node ? [{ node, kind: edge.kind, weight: edge.weight }] : [];
    })
    .sort((a, b) => b.weight - a.weight);
}

export function formatCreatedRangeChip(
  from: number | null,
  to: number | null,
): string | null {
  if (from === null && to === null) return null;
  if (from !== null && to === null) {
    const days = Math.round((Date.now() - from) / 86_400_000);
    if (days >= 6 && days <= 8) return 'Last 7 days';
    if (days >= 29 && days <= 31) return 'Last 30 days';
    if (days >= 90 && days <= 92) return 'Last 91 days';
  }
  const fmt = (ms: number) =>
    new Date(ms).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  if (from !== null && to !== null) return `${fmt(from)} – ${fmt(to)}`;
  if (from !== null) return `From ${fmt(from)}`;
  if (to !== null) return `Until ${fmt(to)}`;
  return null;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function restoreInertElements(elements: HTMLElement[]): void {
  for (const element of elements) {
    element.removeAttribute('inert');
    if ('inert' in element) {
      (element as HTMLElement & { inert: boolean }).inert = false;
    }
  }
  elements.length = 0;
}

function isElementInert(element: HTMLElement): boolean {
  return (
    element.hasAttribute('inert') ||
    ('inert' in element && (element as HTMLElement & { inert: boolean }).inert)
  );
}

export function setModalInertSiblings(
  container: HTMLElement,
  previous: HTMLElement[],
  stopAt?: HTMLElement | null,
): HTMLElement[] {
  restoreInertElements(previous);
  const body = container.ownerDocument.body;
  const boundary = stopAt ?? body;
  const inerted: HTMLElement[] = [];
  let current: HTMLElement | null = container;
  while (
    current &&
    current.parentElement &&
    current !== boundary &&
    current !== body
  ) {
    const parent: HTMLElement = current.parentElement;
    for (const child of Array.from(parent.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (
        child === current ||
        child.tagName === 'SCRIPT' ||
        child.tagName === 'STYLE' ||
        child.classList.contains('cdk-overlay-container') ||
        child.classList.contains('graph-scrim') ||
        isElementInert(child)
      ) {
        continue;
      }
      child.setAttribute('inert', '');
      if ('inert' in child) {
        (child as HTMLElement & { inert: boolean }).inert = true;
      }
      inerted.push(child);
    }
    current = parent;
  }
  return inerted;
}

export function trapModalTabKey(
  container: HTMLElement,
  event: KeyboardEvent,
): void {
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    target.closest('.cdk-overlay-container')
  ) {
    return;
  }
  const focusable = [
    ...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ].filter((el) => {
    if (el.closest('[hidden], [inert]')) return false;
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    return style?.display !== 'none' && style?.visibility !== 'hidden';
  });
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const targetInFocusable =
    target instanceof HTMLElement && focusable.includes(target);
  if (event.shiftKey && (target === first || !targetInFocusable)) {
    event.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!event.shiftKey && (target === last || !targetInFocusable)) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

export function observeGraphPane(
  element: HTMLElement,
  onWidth: (width: number) => void,
  onTheme: () => void,
): () => void {
  const effectiveWidth = (measured: number): number =>
    measured > 0
      ? measured
      : (element.ownerDocument.defaultView?.innerWidth ?? 1280);
  onWidth(effectiveWidth(element.getBoundingClientRect().width));
  const resize =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver((entries) =>
          onWidth(
            effectiveWidth(
              entries[0]?.contentRect.width ?? element.clientWidth,
            ),
          ),
        );
  resize?.observe(element);
  onTheme();
  const theme = new MutationObserver(onTheme);
  theme.observe(element.ownerDocument.documentElement, {
    attributes: true,
    attributeFilter: [
      'class',
      'data-theme',
      'data-theme-mode',
      'data-glass',
      'data-glass-mode',
    ],
  });
  return () => {
    resize?.disconnect();
    theme.disconnect();
  };
}
