import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  NgZone,
  type OnChanges,
  type SimpleChanges,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  FloatingUIService,
  MonogramTileComponent,
  ProviderMarkComponent,
  PROVIDER_BRAND_SLUGS,
  PROVIDER_MARKS,
} from '@ptah-extension/ui';
import { Bot, GitBranch, LucideAngularModule, Sparkles } from 'lucide-angular';
import type { LucideIconData } from 'lucide-angular';
import { ContextRingComponent } from '@ptah-extension/chat-ui';
import { CommandCenterStore } from '../model/command-center.store';
import type { CommandWorkNode } from '../model/command-center.store';
import type { ProjectionResult } from '../model/work-projection';
import type { SceneLabel } from '../scene/command-scene-renderer';
import { CommandOverlayPositioner } from './command-overlay-positioner';
import {
  CommandNodeDetailComponent,
  type CommandChildStats,
} from './command-node-detail.component';
import { labelDisplays } from '../scene/scene-label';
import { PLATE_STATE_ICONS, stateBorder, stateColor } from './command-state-icon';

export const COMMAND_OVERLAY_OPEN_DELAY_MS = 150;
export const COMMAND_OVERLAY_CLOSE_DELAY_MS = 200;

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement)
  );
}

@Component({
  selector: 'ptah-command-overlay',
  standalone: true,
  imports: [
    ProviderMarkComponent,
    MonogramTileComponent,
    LucideAngularModule,
    CommandNodeDetailComponent,
    ContextRingComponent,
  ],
  providers: [FloatingUIService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './command-overlay.component.css',
  template: `
    <div class="pointer-events-none absolute inset-0">
      <div
        class="pointer-events-none absolute inset-0"
        [style.clip-path]="'inset(' + reservedTop() + 'px 0 0)'"
      >
        @for (node of projection().nodes; track node.id) {
          @let display = displays().get(node.id)!;
          <button
            type="button"
            data-glass-surface="plate"
            class="command-plate pointer-events-auto absolute left-0 top-0 flex min-h-11 min-w-11 flex-col items-center justify-center rounded-lg border border-base-300 border-l-4 bg-base-100/95 px-2 text-xs text-base-content shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
            [class]="stateBorder(node.state)"
            [class.plate-compact]="compactLabelIds().includes(node.id)"
            [class.plate-root]="node.kind === 'root'"
            [class.plate-child]="node.kind === 'child'"
            [class.border-warning]="selectedId() === node.id"
            [class.ring-2]="selectedId() === node.id"
            [class.ring-warning]="selectedId() === node.id"
            [class.outline]="selectedId() === node.id"
            [class.outline-2]="selectedId() === node.id"
            [class.outline-warning]="selectedId() === node.id"
            [style.visibility]="
              visibleLabelIds() === null || visibleLabelIds()?.includes(node.id)
                ? null
                : 'hidden'
            "
            [attr.data-node-id]="node.id"
            [attr.data-kind]="node.kind"
            [attr.aria-label]="plateAriaLabel(node)"
            [attr.aria-pressed]="selectedId() === node.id"
            [attr.aria-describedby]="
              activeNodeId() === node.id && !pinnedNodeId()
                ? 'command-node-card'
                : null
            "
            [attr.aria-expanded]="
              activeNodeId() === node.id && pinnedNodeId() === node.id
                ? 'true'
                : 'false'
            "
            [attr.aria-controls]="
              pinnedNodeId() === node.id ? 'command-node-card' : null
            "
            (pointerenter)="onLabelEnter(node.id)"
            (pointerleave)="onLabelLeave(node.id)"
            (focus)="onLabelFocus($event, node.id)"
            (blur)="onLabelBlur()"
            (pointerdown)="onLabelPointerDown($event, node.id)"
            (click)="pin(node.id)"
            (keydown.enter)="onLabelEnterKey($event, node.id)"
            (keydown.space)="onLabelEnterKey($event, node.id)"
          >
            <span
              class="plate-title flex max-w-36 min-w-0 items-center font-semibold"
            >
              <lucide-angular
                [img]="kindIcon(node)"
                class="plate-kind-icon h-3 w-3 shrink-0"
                [class.plate-child-icon]="node.kind === 'child'"
                aria-hidden="true"
              />
              @if (knownProvider(node.providerId); as providerId) {
                @if (node.kind !== 'root') {
                  <ptah-provider-mark [providerId]="providerId" size="sm" />
                }
              } @else if (node.kind !== 'root') {
                <ptah-monogram-tile
                  [label]="
                    node.providerId && node.providerId !== 'unknown'
                      ? node.providerId
                      : node.kind === 'child'
                        ? 'CS'
                        : node.label
                  "
                  size="sm"
                />
              }
              <span class="plate-label inline-flex min-w-0 items-center gap-1">
                <span class="min-w-0 truncate">{{ display.text }}</span>
                @if (display.tag) {
                  <span class="plate-chip">{{ display.tag }}</span>
                }
              </span>
            </span>
            @if (node.kind === 'root') {
              <span class="plate-role">HEAD OF ENGINEERING</span>
              <span class="sr-only"
                >{{ providerLabel(node.providerId) }} · {{ node.state }}</span
              >
              <span class="plate-context">
                <lucide-angular
                  [img]="plateIcons[node.state]"
                  class="h-3 w-3"
                  [class]="stateColor(node.state)"
                  aria-hidden="true"
                />
                @if (rootContextPercent() !== null) {
                  <ptah-context-ring
                    [percent]="rootContextPercent()!"
                    [size]="28"
                    [tone]="rootContextTone()"
                    aria-hidden="true"
                  />
                  <span>Context {{ rootContextPercent() }}%</span>
                } @else {
                  <span>Context unknown</span>
                }
                @if (voiceWord(); as word) {
                  <span class="plate-voice">{{ word }}</span>
                }
              </span>
            } @else {
              <span class="plate-meta text-[11px] text-base-content-muted">
                <span>{{ providerLabel(node.providerId) }}</span>
                <span aria-hidden="true"> · </span>
                <span
                  class="plate-state inline-flex items-center gap-1"
                  [class]="stateColor(node.state)"
                >
                  <lucide-angular
                    [img]="plateIcons[node.state]"
                    class="h-3 w-3"
                    aria-hidden="true"
                  />
                  <span>{{ node.state }}</span>
                </span>
              </span>
            }
          </button>
        }
      </div>
      <span
        #cardAnchor
        aria-hidden="true"
        class="absolute left-0 top-0 h-0 w-0"
      ></span>
      @if (activeNode(); as node) {
        <section
          #card
          id="command-node-card"
          class="invisible fixed z-20 w-64 rounded-xl border border-base-300 bg-base-100 p-3 text-base-content shadow-xl"
          [class.pointer-events-none]="!pinnedNodeId()"
          [class.pointer-events-auto]="!!pinnedNodeId()"
          [class.transition-opacity]="!reducedMotion()"
          [attr.role]="pinnedNodeId() ? 'region' : 'tooltip'"
          [attr.aria-label]="pinnedNodeId() ? node.label + ' details' : null"
        >
          <div class="flex items-start gap-2">
            <ptah-command-node-detail
              class="min-w-0 flex-1"
              [node]="node"
              [childStats]="childStats()[node.id] ?? null"
              [now]="now()"
              [reducedMotion]="reducedMotion()"
            />
            @if (pinnedNodeId()) {
              <button
                type="button"
                class="min-h-11 min-w-11 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-base-content"
                aria-label="Close node details"
                (click)="closePinned()"
              >
                ×
              </button>
            }
          </div>
        </section>
      }
    </div>
  `,
})
export class CommandOverlayComponent implements OnChanges {
  public readonly compactLabelIds = input<readonly string[]>([]);
  public readonly visibleLabelIds = input<readonly string[] | null>(null);
  public readonly reservedTop = input(0);
  private readonly store = inject(CommandCenterStore);
  public readonly projection = input.required<ProjectionResult>();
  public readonly hoveredNodeId = input<string | null>(null);
  public readonly selectedId = input<string | null>(null);
  public readonly reducedMotion = input(false);
  public readonly rootContextPercent = input<number | null>(null);
  public readonly rootContextTone = input<'normal' | 'warning'>('normal');
  public readonly childStats = input<
    Readonly<Record<string, CommandChildStats>>
  >({});
  public readonly now = input.required<number>();
  public readonly plateHover = output<string | null>();
  public readonly plateFocus = output<string | null>();
  public readonly focusWorkListRow = output<string>();
  private readonly _activeNodeId = signal<string | null>(null);
  public readonly activeNodeId = this._activeNodeId.asReadonly();
  private readonly _pinnedNodeId = signal<string | null>(null);
  public readonly pinnedNodeId = this._pinnedNodeId.asReadonly();
  public readonly activeNode = computed(
    () =>
      this.projection().nodes.find((node) => node.id === this.activeNodeId()) ??
      null,
  );
  public readonly plateIcons = PLATE_STATE_ICONS;
  public readonly voiceWord = computed(() => {
    const voice = this.store.voiceState();
    return voice === 'idle' ? '' : voice;
  });
  public readonly displays = computed(() => {
    const context = typeof CanvasRenderingContext2D === 'undefined'
      ? null
      : document.createElement('canvas').getContext('2d');
    return labelDisplays(this.projection().nodes, (text, mono) => {
      // Approximate the 10px mono chip and 12px semibold title without canvas.
      if (!context) return text.length * (mono ? 6 : 6.4);
      context.font = mono
        ? '500 10px ui-monospace, monospace'
        : '600 12px system-ui, sans-serif';
      return context.measureText(text).width;
    });
  });
  public readonly stateColor = stateColor;
  public readonly stateBorder = stateBorder;
  public readonly kindIcons = {
    root: Sparkles,
    child: GitBranch,
    agent: Bot,
  } satisfies Record<CommandWorkNode['kind'], LucideIconData>;

  public kindIcon(node: CommandWorkNode): LucideIconData {
    return this.kindIcons[node.kind];
  }

  private readonly floating = inject(FloatingUIService);
  private readonly zone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly anchorRef =
    viewChild.required<ElementRef<HTMLElement>>('cardAnchor');
  private readonly cardRef = viewChild<ElementRef<HTMLElement>>('card');
  private focusedId: string | null = null;
  private labelHoverId: string | null = null;
  private dismissedHoverId: string | null = null;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly positioner = new CommandOverlayPositioner(
    this.floating,
    () => this.activeNodeId(),
    () => this.getOverlayLabels(false),
    () => this.getCardAnchor(),
    () => this.cardRef()?.nativeElement ?? null,
    () => !!this.pinnedNodeId(),
  );
  private selectedBeforePin: string | null = null;
  private destroyed = false;

  public constructor() {
    effect(() => {
      const hover = this.hoveredNodeId();
      if (
        this.dismissedHoverId &&
        hover !== this.dismissedHoverId &&
        this.labelHoverId !== this.dismissedHoverId
      )
        this.dismissedHoverId = null;
      if (hover && !this.pinnedNodeId()) this.requestOpen(hover);
      else this.scheduleClose();
    });
    effect(() => {
      const selection = this.store.selectedId();
      const pinned = this.pinnedNodeId();
      if (pinned && selection !== this.selectedBeforePin) this.unpin(false);
    });
    effect(() => {
      const id = this.activeNodeId();
      if (!id) return;
      // Pinning can reveal a previously hidden preview without changing its node.
      this.pinnedNodeId();
      this.zone.runOutsideAngular(() => this.positioner.schedule());
    });
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.removeDismissListeners();
      this.clearTimers();
      this.positioner.destroy();
    });
  }

  // Read actual focus before @for removes a plate or visibility changes.
  public ngOnChanges(changes: SimpleChanges): void {
    if (!changes['projection'] && !changes['visibleLabelIds']) return;
    const ids = new Set(this.projection().nodes.map((node) => node.id));
    const visible = this.visibleLabelIds();
    const hidden = (id: string) =>
      !ids.has(id) || (visible !== null && !visible.includes(id));
    const active = document.activeElement;
    const focused = active instanceof HTMLButtonElement && this.hostRef.nativeElement.contains(active)
      ? active.dataset['nodeId']
      : undefined;
    const pinned = this.pinnedNodeId();
    const previous: readonly string[] | null | undefined =
      changes['visibleLabelIds']?.previousValue;
    let handoff = focused && hidden(focused) ? focused : null;
    if (this.labelHoverId && hidden(this.labelHoverId)) this.onLabelLeave(this.labelHoverId);
    if (
      pinned && hidden(pinned) &&
      (!ids.has(pinned) || previous === null || previous?.includes(pinned) || focused === pinned)
    ) {
      if (active === this.hostRef.nativeElement || this.cardRef()?.nativeElement.contains(active)) {
        handoff = pinned;
      }
      this.unpin(false);
    }
    const card = this.activeNodeId();
    if (card && !ids.has(card)) this.close();
    if (handoff) {
      if (focused && active instanceof HTMLElement) active.blur();
      this.focusWorkListRow.emit(handoff);
    }
  }

  /** Call after the overlay view renders and whenever projection changes. */
  public getOverlayLabels(fullSize = true): readonly SceneLabel[] {
    const root = this.anchorRef().nativeElement.parentElement;
    if (!root) return [];
    const elements = new Map(
      Array.from(root.querySelectorAll<HTMLElement>('[data-node-id]')).map(
        (element) => [element.dataset['nodeId'], element],
      ),
    );
    // Measure the full candidates in one layout pass, even when the last
    // layout hid or compacted them. Card positioning uses the live sizes.
    const compact: HTMLElement[] = [];
    const hidden: HTMLElement[] = [];
    if (fullSize) {
      for (const element of elements.values()) {
        if (element.classList.contains('plate-compact')) {
          compact.push(element);
          element.classList.remove('plate-compact');
        }
        if (element.style.display === 'none') {
          hidden.push(element);
          element.style.display = '';
        }
      }
    }
    const labels = this.projection().nodes.flatMap((node) => {
      const element = elements.get(node.id);
      if (!element) return [];
      const rect = element.getBoundingClientRect();
      return [
        {
          id: node.id,
          element,
          width: Math.ceil(rect.width),
          height: Math.ceil(rect.height),
        },
      ];
    });
    for (const element of compact) element.classList.add('plate-compact');
    for (const element of hidden) element.style.display = 'none';
    return labels;
  }

  public getCardAnchor(): HTMLElement {
    return this.anchorRef().nativeElement;
  }

  public knownProvider(id: string | null): string | null {
    return id &&
      (Object.hasOwn(PROVIDER_BRAND_SLUGS, id) ||
        Object.hasOwn(PROVIDER_MARKS, id))
      ? id
      : null;
  }

  public providerLabel(id: string | null): string {
    if (!id || id.toLowerCase() === 'unknown') return 'Provider unknown';
    if (!this.knownProvider(id)) return id;
    return id
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  public plateAriaLabel(node: CommandWorkNode): string {
    const context = node.kind === 'root' ? this.rootContextPercent() : null;
    const display = this.displays().get(node.id);
    const name = display?.tag ? `${display.full} (${display.tag})` : display?.full ?? node.label;
    const voice = node.kind === 'root' ? this.voiceWord() : '';
    return [
      name,
      this.providerLabel(node.providerId),
      context === null ? '' : `Context ${context}%`,
      node.state,
      voice,
    ].filter(Boolean).join(', ');
  }

  public selectFromCanvas(id: string | null): void {
    if (this.pinnedNodeId() !== id) this.unpin(false);
    this.store.select(id);
  }

  public onLabelEnter(id: string): void {
    if (this.dismissedHoverId && this.dismissedHoverId !== id)
      this.dismissedHoverId = null;
    this.labelHoverId = id;
    this.plateHover.emit(id);
    this.cancelClose();
    if (!this.pinnedNodeId()) this.requestOpen(id);
  }

  public onLabelLeave(id: string): void {
    if (this.labelHoverId === id) {
      this.labelHoverId = null;
      this.plateHover.emit(null);
    }
    if (this.dismissedHoverId === id && this.hoveredNodeId() !== id)
      this.dismissedHoverId = null;
    if (this.focusedId !== id) this.cancelOpen();
    this.scheduleClose();
  }

  public onLabelFocus(event: FocusEvent, id: string): void {
    const button = event.currentTarget;
    this.plateFocus.emit(
      button instanceof HTMLElement && button.matches(':focus-visible') ? id : null,
    );
    this.focusedId = id;
    this.requestOpen(id);
  }

  public onLabelBlur(): void {
    this.plateFocus.emit(null);
    this.focusedId = null;
    if (!this.labelHoverId && !this.hoveredNodeId()) this.cancelOpen();
    this.scheduleClose();
  }

  public onLabelPointerDown(event: PointerEvent, id: string): void {
    if (event.button !== 0 || event.isPrimary === false) return;
    this.dismissedHoverId = id;
    // Keep the positioned preview mounted through the click that pins it.
    if (!this.pinnedNodeId() && this.activeNodeId() !== id) this.close();
  }

  public onLabelEnterKey(event: Event, id: string): void {
    if (!(event instanceof KeyboardEvent)) return;
    event.preventDefault();
    this.pin(id);
  }

  public pin(id: string): void {
    this.clearTimers();
    this.store.select(id);
    this.selectedBeforePin = id;
    this._pinnedNodeId.set(id);
    this.activate(id);
  }

  public closePinned(): void {
    this.unpin(true);
  }

  public closeCard(): void {
    this.clearTimers();
    this._pinnedNodeId.set(null);
    this.close();
  }

  private readonly onDocumentPointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (
      target instanceof Element &&
      this.hostRef.nativeElement.contains(target)
    ) {
      if (target.closest('[data-node-id]')) return;
      if (this.pinnedNodeId() && this.cardRef()?.nativeElement.contains(target))
        return;
    }
    this.zone.run(() => this.dismiss());
  };

  private readonly onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (
      event.key !== 'Escape' ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.defaultPrevented ||
      (!this.activeNodeId() && !this.pinnedNodeId() && this.openTimer === null)
    )
      return;
    // A hover preview yields to a text field: its own Escape handling runs
    // and the preview closes when the pointer leaves.
    if (!this.pinnedNodeId() && isEditableTarget(event.target)) return;
    this.zone.run(() => this.dismiss());
    event.preventDefault();
  };

  private listenForDismissal(): void {
    this.zone.runOutsideAngular(() => {
      document.addEventListener(
        'pointerdown',
        this.onDocumentPointerDown,
        true,
      );
      document.addEventListener('keydown', this.onDocumentKeyDown, true);
    });
  }

  private removeDismissListeners(): void {
    document.removeEventListener(
      'pointerdown',
      this.onDocumentPointerDown,
      true,
    );
    document.removeEventListener('keydown', this.onDocumentKeyDown, true);
  }

  private dismiss(): void {
    this.dismissedHoverId = this.labelHoverId ?? this.hoveredNodeId();
    if (this.pinnedNodeId()) this.unpin(true);
    else this.close();
  }

  private unpin(restoreFocus: boolean): void {
    const id = this.pinnedNodeId();
    if (!id) return;
    const card = this.cardRef()?.nativeElement;
    const focusInCard = !!card && card.contains(document.activeElement);
    this.dismissedHoverId =
      this.labelHoverId ?? this.hoveredNodeId() ?? this.dismissedHoverId;
    this.close();
    if (restoreFocus && focusInCard) {
      const trigger = this.findLabel(id);
      if (trigger && trigger.style.display !== 'none') trigger.focus();
      else this.focusWorkListRow.emit(id);
    }
    this._pinnedNodeId.set(null);
  }

  private requestOpen(id: string): void {
    if (
      this.destroyed ||
      this.dismissedHoverId === id ||
      this.pinnedNodeId() ||
      !this.projection().nodes.some((node) => node.id === id)
    )
      return;
    this.cancelClose();
    if (this.activeNodeId() === id) return;
    this.cancelOpen();
    this.listenForDismissal();
    this.zone.runOutsideAngular(() => {
      this.openTimer = setTimeout(() => {
        this.openTimer = null;
        if (this.isPreviewed(id)) this.zone.run(() => this.activate(id));
        else if (!this.activeNodeId()) this.removeDismissListeners();
      }, COMMAND_OVERLAY_OPEN_DELAY_MS);
    });
  }

  private isPreviewed(id: string): boolean {
    return (
      this.focusedId === id ||
      this.labelHoverId === id ||
      this.hoveredNodeId() === id
    );
  }

  private scheduleClose(): void {
    const id = this.activeNodeId();
    if (!id || this.pinnedNodeId() || this.isPreviewed(id) || this.closeTimer)
      return;
    this.zone.runOutsideAngular(() => {
      this.closeTimer = setTimeout(() => {
        this.closeTimer = null;
        if (
          this.activeNodeId() === id &&
          !this.isPreviewed(id) &&
          !this.pinnedNodeId()
        )
          this.zone.run(() => this.close());
      }, COMMAND_OVERLAY_CLOSE_DELAY_MS);
    });
  }

  private activate(id: string): void {
    this.listenForDismissal();
    if (this.activeNodeId() !== id) {
      this.positioner.stop();
      this._activeNodeId.set(id);
    }
  }

  private close(): void {
    this.clearTimers();
    this.removeDismissListeners();
    this._activeNodeId.set(null);
    this.positioner.stop();
  }

  private findLabel(id: string): HTMLElement | null {
    return (
      this.getOverlayLabels(false).find((label) => label.id === id)?.element ?? null
    );
  }

  private cancelOpen(): void {
    if (!this.openTimer) return;
    clearTimeout(this.openTimer);
    if (!this.activeNodeId()) this.removeDismissListeners();
    this.openTimer = null;
  }

  private cancelClose(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = null;
  }

  private clearTimers(): void {
    this.cancelOpen();
    this.cancelClose();
  }
}
