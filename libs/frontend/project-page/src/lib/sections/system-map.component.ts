import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { LucideAngularModule } from 'lucide-angular';
import { selectBuildPath, type ProjectBuildPath } from '@ptah-extension/shared';
import type { ProjectView } from '../state/apply-outbox';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { ViewDepthService } from '../depth/view-depth.service';
import { MAP_ZONES, type MapZoneInfo } from './map-layout';
import {
  COVERAGE_ICONS,
  MapPartDetailComponent,
  type MapNodeView,
} from './map-part-detail.component';
import { SectionFrameComponent } from './section-frame.component';
import { isWaitingOnUser } from './waiting-on-user';
import {
  COVERAGE_WORDS,
  optionalPartIds,
  partClassLabel,
  pathOptions,
} from './section-labels';

interface ZoneView {
  info: MapZoneInfo;
  nodes: MapNodeView[];
}

/** Wide enough for the map and the side panel next to each other. */
const SIDE_BY_SIDE_PX = 1100;

let nextMapId = 0;

/**
 * The system map as three zones: ready-made (adopt), built by you (build),
 * outside services (outside). Each zone is a grid of compact part cards whose
 * height follows their content, so nothing overlaps at any width. A card has a
 * glyph, a name, a class label and its "Talks to" text, and its shape follows
 * its class (rounded box, pill, dashed box), so color is never the only sign.
 * Selecting a part opens its detail and marks the parts it talks to. An
 * optional part that is off stays on the map, dashed and marked "off".
 * "Remove part" drafts a removal in the outbox; the part stays, marked, until
 * Ptah records it, and Undo takes it back.
 */
@Component({
  selector: 'ptah-system-map',
  standalone: true,
  imports: [LucideAngularModule, MapPartDetailComponent, SectionFrameComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './system-map.component.html',
  styleUrls: ['./section-tokens.css', './system-map.component.css'],
})
export class SystemMapComponent {
  public readonly view = input.required<ProjectView>();
  /** The workspace key the outbox saves removals under. */
  public readonly rootKey = input.required<string>();
  public readonly startOpen = input(true);
  /** The wizard tab for "Learn more" questions. */
  public readonly tabId = input<string | null>(null);
  /** A "Learn more" question was put in the chat box. */
  public readonly composerFilled = output<void>();

  protected readonly depth = inject(ViewDepthService).depth;
  private readonly outbox = inject(ProjectOutboxService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly wrap = viewChild<ElementRef<HTMLElement>>('wrap');
  private readonly frame = viewChild(SectionFrameComponent);

  protected readonly headingId = `ptah-map-heading-${++nextMapId}`;
  protected readonly detailId = `ptah-map-detail-${nextMapId}`;
  protected readonly detailTitleId = `ptah-map-detail-title-${nextMapId}`;
  protected readonly selectedId = signal<string | null>(null);
  protected readonly width = signal(0);
  /** Why Undo did nothing; shown in the panel. Cleared on the next action. */
  protected readonly undoBlock = signal('');
  protected readonly overlayOn = signal(false);
  private readonly overlayChoice = signal<ProjectBuildPath | null>(null);

  protected readonly coverIcons = COVERAGE_ICONS;
  protected readonly coverWords = COVERAGE_WORDS;

  protected readonly sideBySide = computed(
    () => this.width() >= SIDE_BY_SIDE_PX,
  );

  protected readonly paths = computed(() => pathOptions(this.view().state));
  protected readonly hasPathMap = computed(() =>
    this.view().state.parts.some((p) => p.pathMap !== undefined),
  );
  protected readonly overlayPath = computed(
    () =>
      this.overlayChoice() ??
      selectBuildPath(this.view().state) ??
      this.paths()[0].id,
  );

  /** Parts on the map: kept ones, and optional ones that are off. Ordered by `grid`, else as listed. */
  private readonly nodeViews = computed((): MapNodeView[] => {
    const view = this.view();
    const optional = optionalPartIds(view.state);
    const shown = view.parts.filter(
      ({ part }) => part.included || optional.has(part.id),
    );
    const hasGrid = shown.every(({ part }) => part.grid !== undefined);
    const ordered = hasGrid
      ? [...shown].sort(
          (a, b) =>
            (a.part.grid?.row ?? 0) - (b.part.grid?.row ?? 0) ||
            (a.part.grid?.col ?? 0) - (b.part.grid?.col ?? 0),
        )
      : shown;
    const byId = new Map(ordered.map(({ part }) => [part.id, part]));
    const openFor = new Set(
      view.decisions
        .filter(isWaitingOnUser)
        .flatMap((d) => d.decision.affects),
    );
    return ordered.map(({ part, removalEntry }) => ({
      part,
      removalEntry,
      classLabel: partClassLabel(part),
      optionalOff: !part.included,
      talksTo: part.talksTo.flatMap((id) => {
        const other = byId.get(id);
        return other
          ? [{ name: other.name, optionalOff: !other.included }]
          : [];
      }),
      hasOpenDecision: openFor.has(part.id),
    }));
  });

  protected readonly zones = computed((): ZoneView[] => {
    const nodes = this.nodeViews();
    return MAP_ZONES.map((info) => ({
      info,
      nodes: nodes.filter((n) => n.part.class === info.id),
    }));
  });

  protected readonly count = computed(() => this.nodeViews().length);

  protected readonly selected = computed(
    () => this.nodeViews().find((n) => n.part.id === this.selectedId()) ?? null,
  );

  public constructor() {
    // One observer on the map wrapper, released with the component.
    effect((onCleanup) => {
      const element = this.wrap()?.nativeElement;
      if (!element || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver((entries) => {
        this.width.set(entries[0]?.contentRect.width ?? element.clientWidth);
      });
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });
  }

  protected select(id: string): void {
    this.undoBlock.set('');
    this.selectedId.update((current) => (current === id ? null : id));
    if (this.selectedId() !== null) this.revealPanel();
  }

  /** Opens a part from outside, for example from a journey step. */
  public showPart(id: string): void {
    if (!this.nodeViews().some((n) => n.part.id === id)) return;
    // A collapsed section hides the panel: open it before the focus moves.
    this.frame()?.show();
    this.undoBlock.set('');
    this.selectedId.set(id);
    this.revealPanel();
  }

  protected backToMap(): void {
    const id = this.selectedId();
    const node = this.element(`[data-part="${id}"] button`);
    node?.focus();
    node?.scrollIntoView?.({ block: 'center' });
  }

  /** A part the selected one talks to, or one that talks to it. */
  protected isLinked(node: MapNodeView): boolean {
    const chosen = this.selected();
    if (chosen === null || chosen.part.id === node.part.id) return false;
    return (
      chosen.part.talksTo.includes(node.part.id) ||
      node.part.talksTo.includes(chosen.part.id)
    );
  }

  protected coverageOf(node: MapNodeView) {
    const entry = node.part.pathMap?.[this.overlayPath()];
    return entry ? entry.how : null;
  }

  protected talksToText(node: MapNodeView): string {
    return node.talksTo.length > 0
      ? node.talksTo.map((t) => t.name).join(', ')
      : 'nothing else';
  }

  protected setOverlay(event: Event): void {
    this.overlayOn.set((event.target as HTMLInputElement).checked);
  }

  protected setOverlayPath(id: ProjectBuildPath): void {
    this.overlayChoice.set(id);
  }

  protected remove(node: MapNodeView): void {
    if (this.outbox.draftPartRemoval(this.rootKey(), node.part)) {
      this.focusAfterRender(`[data-undo="${node.part.id}"]`);
    }
  }

  protected undo(node: MapNodeView): void {
    if (!node.removalEntry) return;
    // A refused undo (Ptah already has it) or a removal sentence that may still
    // sit in the chat box is told to the user, never dropped silently.
    const { cleared, message } = this.outbox.clearAnswer(
      this.rootKey(),
      node.removalEntry.id,
    );
    this.undoBlock.set(message ?? '');
    if (cleared) this.focusAfterRender(`[data-remove="${node.part.id}"]`);
  }

  /** Below the map the panel is out of sight: bring it in and move focus to it. */
  private revealPanel(): void {
    if (this.sideBySide()) return;
    afterNextRender(
      () => {
        const panel = this.element('[data-testid="map-detail"]');
        panel?.scrollIntoView?.({ block: 'start' });
        panel?.focus();
      },
      { injector: this.injector },
    );
  }

  private focusAfterRender(selector: string): void {
    afterNextRender(() => this.element(selector)?.focus(), {
      injector: this.injector,
    });
  }

  private element(selector: string): HTMLElement | null {
    return this.host.nativeElement.querySelector<HTMLElement>(selector);
  }
}
