import type { FloatingUIService } from '@ptah-extension/ui';
import type { SceneLabel } from '../scene/command-scene-renderer';

/** Keeps transform-only scene writes out of Angular's change detection. */
export class CommandOverlayPositioner {
  private frame = 0;
  private observer: MutationObserver | null = null;
  private lastCardStyle = '';
  private lastAnchor: HTMLElement | null = null;
  private lastRect = '';
  private destroyed = false;

  public constructor(
    private readonly floating: FloatingUIService,
    private readonly activeId: () => string | null,
    private readonly labels: () => readonly SceneLabel[],
    private readonly sphereAnchor: () => HTMLElement,
    private readonly card: () => HTMLElement | null,
    private readonly pinned: () => boolean,
  ) {}

  public schedule(): void {
    if (this.frame || this.destroyed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.activeId()) return;
      if (!this.observer) this.observe();
      this.position();
    });
  }

  public stop(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.observer?.disconnect();
    this.observer = null;
    this.lastAnchor = null;
    this.lastRect = '';
    this.floating.cleanup();
    // A reused card must not show new content at the old node's slot.
    const card = this.card();
    if (card) card.style.visibility = 'hidden';
  }

  public destroy(): void {
    this.destroyed = true;
    this.stop();
  }

  private observe(): void {
    const card = this.card();
    this.observer = new MutationObserver((changes) => {
      // FloatingUI also writes coordinates on scroll and resize, after position() resolves.
      if (
        card &&
        changes.some((change) => change.target === card) &&
        card.style.cssText !== this.lastCardStyle &&
        this.lastAnchor
      ) {
        this.avoidNeighborPlates(this.lastAnchor, card, this.neighbors());
      }
      if (
        changes.some(
          (change) =>
            change.target instanceof HTMLElement &&
            change.target.dataset['nodeId'],
        )
      ) {
        this.schedule();
      }
    });
    if (card)
      this.observer.observe(card, {
        attributes: true,
        attributeFilter: ['style'],
      });
    const firstLabel = this.labels()[0]?.element;
    if (firstLabel?.parentElement)
      this.observer.observe(firstLabel.parentElement, {
        attributes: true,
        attributeFilter: ['style'],
        subtree: true,
      });
    this.observer.observe(this.sphereAnchor(), {
      attributes: true,
      attributeFilter: ['style'],
    });
  }

  private neighbors(): readonly SceneLabel[] {
    const id = this.activeId();
    return this.labels().filter(
      ({ id: other, element }) =>
        other !== id &&
        element.style.display !== 'none' &&
        element.style.visibility !== 'hidden',
    );
  }

  private position(): void {
    const id = this.activeId();
    const card = this.card();
    if (!id || !card) return;
    const label = this.labels().find((item) => item.id === id)?.element;
    const anchor =
      label && label.style.display !== 'none' ? label : this.sphereAnchor();
    const rect = anchor.getBoundingClientRect();
    const neighbors = this.neighbors();
    const key = `${this.pinned()}:${id}:${rect.left}:${rect.top}:${rect.width}:${rect.height}:${neighbors
      .map((item) => {
        const neighbor = item.element.getBoundingClientRect();
        return `${item.id}:${neighbor.left}:${neighbor.top}:${neighbor.width}:${neighbor.height}`;
      })
      .join('|')}`;
    if (anchor === this.lastAnchor && key === this.lastRect) return;
    this.lastAnchor = anchor;
    this.lastRect = key;
    void this.floating
      .position(anchor, card, { offset: 8, flip: true, shift: true })
      .then(() => {
        if (
          this.activeId() === id &&
          this.lastAnchor === anchor &&
          this.lastRect === key
        ) {
          this.avoidNeighborPlates(anchor, card, neighbors);
        }
      })
      .catch(() => {
        // A failed placement must not leave a pinned card invisible.
        if (this.activeId() === id && this.pinned())
          card.style.visibility = 'visible';
      });
  }

  private avoidNeighborPlates(
    anchor: HTMLElement,
    card: HTMLElement,
    neighbors: readonly SceneLabel[],
  ): void {
    const plates = neighbors.map((item) =>
      item.element.getBoundingClientRect(),
    );
    const cardRect = card.getBoundingClientRect();
    const { width, height } = cardRect;
    const rect = anchor.getBoundingClientRect();
    const right = Math.max(8, window.innerWidth - width - 8);
    const bottom = Math.max(8, window.innerHeight - height - 8);
    const candidates = [
      [cardRect.left, cardRect.top],
      [rect.right + 8, rect.top],
      [rect.left - width - 8, rect.top],
      [rect.left, rect.bottom + 8],
      [rect.left, rect.top - height - 8],
      [8, rect.top],
      [right, rect.top],
      [rect.left, 8],
      [rect.left, bottom],
      [8, 8],
      [right, 8],
      [8, bottom],
      [right, bottom],
    ] as const;
    let bestArea = Infinity;
    let bestLeft = 0;
    let bestTop = 0;
    for (const [x, y] of candidates) {
      const left = Math.max(8, Math.min(x, right));
      const top = Math.max(8, Math.min(y, bottom));
      let area = 0;
      for (const plate of plates) {
        const dx =
          Math.min(left + width, plate.right) - Math.max(left, plate.left);
        const dy =
          Math.min(top + height, plate.bottom) - Math.max(top, plate.top);
        if (dx > 0 && dy > 0) area += dx * dy;
      }
      if (area < bestArea) {
        bestArea = area;
        bestLeft = left;
        bestTop = top;
        if (!area) break;
      }
    }
    if (bestArea === 0 || this.pinned()) {
      card.style.left = `${bestLeft}px`;
      card.style.top = `${bestTop}px`;
      card.style.visibility = 'visible';
    } else {
      card.style.visibility = 'hidden';
    }
    this.lastCardStyle = card.style.cssText;
  }
}
