import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  Injector,
  input,
  output,
} from '@angular/core';
import type { DoCheck } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type { SessionVoice } from '@ptah-extension/chat-state';
import {
  SessionVoiceMarkComponent,
  sessionVoiceLabel,
} from '../../atoms/session-voice-mark.component';
import type {
  CompactGitState,
  CompactLinkedTask,
  CompactTodoState,
} from './compact-session-metrics';
import { CompactRailMetaComponent } from './compact-rail-meta.component';
import {
  railCompactRollupText,
  railRollupEntries,
  railRollupText,
  railTreeItemName,
} from './compact-rail-relation';
import { compactRailStateLabel } from './compact-rail-state-label.util';
import type { CompactSessionSummary } from './compact-session-summary';
import {
  COMPACT_RAIL_CARD_HEIGHT,
  type CompactCallout,
  type CompactLaneSummary,
  type CompactPermissionCallout,
  type CompactRailDensity,
  type CompactRailRelation,
  type CompactRailState,
} from './compact-lane.types';

const EMPTY_LANES: CompactLaneSummary = {
  rows: [],
  moreCount: 0,
  total: 0,
  counts: { running: 0, waiting: 0, error: 0, done: 0, stopped: 0 },
  kinds: { cli: 0, subagent: 0, background: 0 },
};

@Component({
  selector: 'ptah-compact-rail-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CompactRailMetaComponent,
    NgTemplateOutlet,
    SessionVoiceMarkComponent,
  ],
  host: {
    class:
      'rc-card block relative overflow-hidden rounded-lg border border-base-content/10 text-base-content',
    '[style.height.px]': 'cardHeight()',
    '[class.rc-dense]': 'density() === "dense"',
    '[class.rc-corner-reserved]': 'reserveActionCorner()',
    '[class.rc-focused]': 'focused()',
    '[class.rc-tree]': 'treeRelation() !== null',
    '[class.rc-related]': 'related()',
    '[attr.data-state]': 'state()',
  },
  styles: [
    `
      /* The focused frame ink, at least 3:1 on the page and the transparent
         unfocused card. anubis primary #2563eb: 3.59:1 on base-100.
         anubis-light primary is a bright teal (1.40:1 on its cream), so that
         theme uses the deep teal primary-content: 9.80:1 on its cream page. */
      :host {
        box-sizing: border-box;
        padding: 4px 10px 4px 14px;
        --rc-focus-frame: oklch(var(--p));
        --rail-active-fill: color-mix(
          in oklch,
          oklch(var(--p)) 22%,
          oklch(var(--b3))
        );
        background-color: transparent;
      }
      :host(:hover:not(.rc-focused)) {
        background-color: oklch(var(--bc) / 0.05);
      }
      @media (prefers-reduced-motion: no-preference) {
        :host {
          transition:
            background-color 180ms cubic-bezier(0.22, 0.61, 0.36, 1),
            border-color 180ms cubic-bezier(0.22, 0.61, 0.36, 1),
            box-shadow 180ms cubic-bezier(0.22, 0.61, 0.36, 1);
        }
      }
      :host-context([data-theme='anubis-light']) {
        --rc-focus-frame: oklch(var(--pc));
      }
      :host::before {
        content: '';
        position: absolute;
        inset: 0 auto 0 0;
        width: 4px;
        background: var(--rail-state-ink);
      }
      :host([data-state='running']),
      .rc-rollup-dot[data-state='running'] {
        --rail-state-ink: var(--state-ink-run, oklch(var(--in)));
      }
      /* Between running and done: the turn ended, its background work runs on. */
      :host([data-state='background']),
      .rc-rollup-dot[data-state='background'] {
        --rail-state-ink: color-mix(
          in oklch,
          var(--state-ink-run, oklch(var(--in))) 55%,
          var(--state-ink-done, oklch(var(--su)))
        );
      }
      :host([data-state='needs']),
      .rc-rollup-dot[data-state='needs'] {
        --rail-state-ink: var(--state-ink-need, oklch(var(--wa)));
      }
      :host([data-state='error']),
      .rc-rollup-dot[data-state='error'] {
        --rail-state-ink: var(--state-ink-err, oklch(var(--er)));
      }
      :host([data-state='done']),
      .rc-rollup-dot[data-state='done'] {
        --rail-state-ink: var(--state-ink-done, oklch(var(--su)));
      }
      :host([data-state='idle']),
      .rc-rollup-dot[data-state='idle'] {
        --rail-state-ink: var(--state-ink-idle, oklch(var(--bc)));
      }
      .rc-body {
        height: 100%;
        display: grid;
        grid-template-rows: 26px 16px 54px 22px;
        min-width: 0;
      }
      :host(.rc-dense) .rc-body {
        grid-template-rows: 24px 22px;
      }
      .rc-line {
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 4px;
        overflow: hidden;
        white-space: nowrap;
      }
      /* A host-owned 24 px control sits 6 px inside the top-right corner,
         over the title line: 6 + 24 + a 3 px gap, less the border 1 and the
         right padding 10, keeps the title and state pill clear of it. */
      :host(.rc-corner-reserved) .rc-title {
        padding-right: 22px;
      }
      .rc-ellipsis {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .rc-select {
        position: absolute;
        inset: 0;
        z-index: 0;
        opacity: 0;
        pointer-events: none;
      }
      .rc-content {
        position: relative;
        z-index: 1;
        pointer-events: none;
      }
      .rc-content button {
        pointer-events: auto;
      }
      .rc-action {
        position: relative;
        flex-shrink: 0;
        min-width: 39px;
        height: 18px;
        padding: 0 4px;
        border-radius: 3px;
        font-size: 10px;
        line-height: 18px;
      }
      .rc-action::after {
        content: '';
        position: absolute;
        inset: -3px 0;
      }
      .rc-action:focus-visible {
        outline: 2px solid var(--rail-state-ink);
        outline-offset: 1px;
      }
      /* .rc-select is opacity 0, which hides its own outline, so the host
         draws the keyboard ring. Inset 4 px: inside the 2 px focused frame and
         clear of the parent's overflow clip. */
      :host(:has(.rc-select:focus-visible)) {
        outline: 2px solid var(--rail-state-ink);
        outline-offset: -4px;
      }
      /* Hover changes paint only (no padding, border width or size), so the
         128/56 px card and the lane block never shift. The state inks
         clear 3:1 on base-100/200/300 in both themes (state-ink-contrast.spec);
         the inactive card now shows its underlying rail surface. */
      :host(:hover) {
        border-color: var(--rail-state-ink);
      }
      /* The active session: a focus frame (the 1 px border plus a 1 px
         inset ring, so no size change and nothing for the parent's overflow
         to clip) over a primary tint mixed into base-300. After
         :host(:hover) so hover never repaints the active frame; the left
         state stripe paints over the ring's left edge. */
      :host(.rc-focused) {
        border-color: var(--rc-focus-frame);
        box-shadow: inset 0 0 0 1px var(--rc-focus-frame);
        background-color: var(--rail-active-fill);
      }
      /* A parent or child of the hovered or focused card: a subtle ring and
         tint. Never repaints the active frame. */
      :host(.rc-related:not(.rc-focused)) {
        border-color: var(--rail-state-ink);
        background-color: color-mix(
          in oklch,
          var(--rail-state-ink) 10%,
          transparent
        );
      }
      .rc-action:hover {
        box-shadow: inset 0 0 0 1px currentColor;
      }
      .rc-lane-row:hover {
        background-color: oklch(var(--bc) / 0.1);
      }
      .rc-lane-row:focus-visible {
        outline: 2px solid var(--rail-state-ink);
        outline-offset: -2px;
      }
      .rc-callout {
        min-width: 0;
        border: 1px solid var(--rail-state-ink);
        border-radius: 4px;
        background: color-mix(in oklch, var(--rail-state-ink) 14%, transparent);
        color: oklch(var(--bc));
      }
      /* 10 px pill text needs 4.5:1. The raw state inks are a 3:1 UI tier
         (idle 3.18:1 on the dark focused tint), so the pill pulls its ink 40%
         toward base-content in OKLab (no hue rotation). At 30% it measured
         at least 4.99:1 on the focused tint and 5.63:1 on base-200; the extra
         10% offsets the 12% ink tint behind the pill text. */
      .rc-pill {
        color: color-mix(in oklab, var(--rail-state-ink) 60%, oklch(var(--bc)));
        background: color-mix(in oklch, var(--rail-state-ink) 12%, transparent);
      }
      .rc-lanes {
        min-height: 0;
        overflow: hidden;
      }
      :host(.rc-dense) .rc-meta,
      :host(.rc-dense) .rc-lanes {
        display: none;
      }
      :host(.rc-dense) .rc-lanes.rc-dense-callout {
        display: block;
        height: 22px;
      }
      .rc-relation {
        display: flex;
        flex: 0 1 auto;
        align-items: center;
        gap: 4px;
        min-width: 0;
        max-width: 60%;
        pointer-events: auto;
      }
      .rc-relation-compact {
        max-width: 88px;
      }
      /* The fixed-width actions keep their space as the relation and message truncate. */
      :host(.rc-tree.rc-dense) .rc-callout-message {
        flex: 1 1 0;
        min-width: 0;
      }
      .rc-rollup-dot {
        display: inline-block;
        width: 6px;
        height: 6px;
        margin-inline-end: 2px;
        vertical-align: 1px;
        border-radius: 50%;
        background: var(--rail-state-ink);
      }
      :host(.rc-tree) .rc-child-glyph,
      :host(.rc-tree) .rc-child-count {
        pointer-events: auto;
      }
      :host(.rc-tree.rc-focused) .rc-child-glyph,
      :host(.rc-tree.rc-focused) .rc-meta-muted,
      :host(.rc-tree.rc-focused) ptah-compact-rail-meta,
      :host(.rc-tree.rc-focused) .rc-lane-buttons {
        color: oklch(var(--bc));
      }
    `,
  ],
  template: `
    @if (treeRelation()) {
      <span hidden [id]="nameId() ?? ''">{{ treeName() }}</span>
    } @else {
      <button
        type="button"
        class="rc-select"
        [attr.aria-label]="selectName()"
        [attr.aria-current]="focused() ? 'true' : null"
        [tabIndex]="tabStop() ? 0 : -1"
        (click)="selectRequested.emit()"
      ></button>
    }
    <div class="rc-body rc-content text-xs">
      <div class="rc-line rc-title">
        <span
          aria-hidden="true"
          class="h-2 w-2 shrink-0 rounded-full"
          [style.background]="'var(--rail-state-ink)'"
        ></span>
        @if (visibleParentLabel() !== null) {
          <span
            class="rc-child-glyph shrink-0 text-base-content-muted"
            data-testid="rail-child-glyph"
            aria-hidden="true"
            [attr.title]="orphanTooltip()"
            >↳</span
          >
        }
        <span class="rc-ellipsis flex-1 font-semibold" [title]="title()">{{
          title()
        }}</span>
        @if (voice(); as mark) {
          <ptah-session-voice-mark [voice]="mark" />
        }
        @if (visibleChildCount() > 0) {
          <span
            class="rc-child-count rc-pill shrink-0 rounded px-1 text-[10px]"
            data-testid="rail-child-count"
            [title]="childCountTooltip()"
            >⑂ {{ visibleChildCount() }}</span
          >
        }
        <span class="rc-pill shrink-0 rounded px-1 text-[10px]">{{
          stateLabel()
        }}</span>
      </div>
      @if (density() === 'comfortable') {
        <div
          class="rc-line rc-meta rc-meta-muted text-[11px] text-base-content-muted"
        >
          @if (hasRelationSlot()) {
            <ng-container *ngTemplateOutlet="relationSlot" />
            <span aria-hidden="true">·</span>
          } @else if (!treeRelation()) {
            @if (childOf(); as parent) {
              <span
                class="rc-ellipsis max-w-[40%] shrink-0"
                data-testid="rail-child-parent"
                [title]="'Child of ' + parent"
                >↳ {{ parent }}</span
              >
              <span aria-hidden="true">·</span>
            }
          }
          <span class="rc-ellipsis"
            >{{ branch() || '—' }} · {{ model() || '—' }} ·
            {{ elapsed() }}</span
          >
        </div>
      }
      @if (density() === 'dense' && !callout()) {
        @if (hasRelationSlot()) {
          <div
            class="rc-line rc-meta-muted text-[11px] text-base-content-muted"
          >
            <ng-container *ngTemplateOutlet="relationSlot" />
            @if (hasMeta()) {
              <span aria-hidden="true">·</span>
              <ng-container *ngTemplateOutlet="railMeta" />
            }
          </div>
        } @else if (hasMeta()) {
          <ng-container *ngTemplateOutlet="railMeta" />
        }
      }
      <div
        class="rc-lanes"
        [class.rc-dense-callout]="density() === 'dense' && !!callout()"
      >
        @if (callout(); as current) {
          @for (c of [current]; track c.requestId) {
            <div
              class="rc-callout rc-line h-full px-1"
              [attr.data-rid]="c.requestId"
              [attr.aria-label]="c.kind + ' request'"
              role="group"
            >
              @if (density() === 'dense' && hasRelationSlot()) {
                <ng-container *ngTemplateOutlet="relationSlot" />
              }
              <span
                class="rc-callout-message rc-ellipsis flex-1"
                [title]="c.text"
                >{{ c.text }}</span
              >
              @if (c.kind === 'permission') {
                @if (!c.needsFullCard) {
                  <button
                    type="button"
                    class="rc-action bg-success/20"
                    [attr.data-rid]="c.requestId"
                    [attr.aria-label]="'Allow ' + c.text"
                    [tabIndex]="innerTabbable() ? 0 : -1"
                    (click)="allow.emit(c)"
                  >
                    Allow
                  </button>
                }
                <button
                  type="button"
                  class="rc-action bg-error/20"
                  [attr.data-rid]="c.requestId"
                  [attr.aria-label]="'Deny ' + c.text"
                  [tabIndex]="innerTabbable() ? 0 : -1"
                  (click)="deny.emit(c)"
                >
                  Deny
                </button>
                <button
                  type="button"
                  class="rc-action bg-base-300"
                  [attr.data-rid]="c.requestId"
                  [attr.aria-label]="'Open ' + title()"
                  [tabIndex]="innerTabbable() ? 0 : -1"
                  (click)="openRequest.emit(c)"
                >
                  Open
                </button>
              } @else if (c.kind === 'question') {
                <button
                  type="button"
                  class="rc-action bg-warning/20"
                  [attr.data-rid]="c.requestId"
                  [attr.aria-label]="'Answer ' + c.text"
                  [tabIndex]="innerTabbable() ? 0 : -1"
                  (click)="answer.emit(c.requestId)"
                >
                  Answer
                </button>
              } @else {
                <button
                  type="button"
                  class="rc-action bg-base-300"
                  [attr.data-rid]="c.requestId"
                  [attr.aria-label]="'Show output of ' + title()"
                  [tabIndex]="innerTabbable() ? 0 : -1"
                  (click)="showOutput.emit(c.requestId)"
                >
                  Output
                </button>
              }
            </div>
          }
        } @else {
          <div class="rc-lane-rows">
            <div class="rc-lane-buttons">
              @for (row of lanes().rows.slice(0, 3); track row.id) {
                <button
                  type="button"
                  class="rc-line rc-lane-row h-[18px] w-full rounded-sm text-left text-[11px]"
                  [attr.aria-label]="
                    'Open ' + row.name + ' output, ' + row.status
                  "
                  [tabIndex]="innerTabbable() ? 0 : -1"
                  (click)="laneSelected.emit(row.id)"
                >
                  {{ row.name }} · {{ row.status }}
                </button>
              }
            </div>
          </div>
        }
      </div>
      @if (density() === 'comfortable' && hasMeta()) {
        <ng-container *ngTemplateOutlet="railMeta" />
      }
    </div>
    <ng-template #railMeta>
      <ptah-compact-rail-meta
        [title]="title()"
        [density]="density()"
        [lanes]="lanes()"
        [todos]="todos()"
        [linkedTask]="linkedTask()"
        [agentCount]="summary().metrics.agentCount"
        [contextPercent]="contextPercent()"
        [gitStats]="gitStats()"
        [innerTabbable]="innerTabbable()"
        (moreLanes)="moreLanes.emit()"
      />
    </ng-template>
    <ng-template #relationSlot>
      @if (treeRelation(); as relation) {
        @let compact = density() === 'dense' && callout() !== null;
        <span
          class="rc-relation text-[11px]"
          [class.rc-relation-compact]="compact"
          data-testid="rail-relation"
          [attr.title]="relationTooltip()"
        >
          @if (relation.board; as board) {
            <b class="shrink-0 font-medium text-base-content">{{
              board.boardCount
            }}</b>
            <span class="rc-ellipsis font-medium text-base-content">
              @if (compact) {
                · {{ compactRollup() }}
              } @else {
                @for (entry of rollup(); track entry.state) {
                  ·
                  <span
                    class="rc-rollup-dot"
                    [attr.data-state]="entry.state"
                  ></span
                  >{{ entry.words }}
                }
                @if (board.offBoard > 0) {
                  <span
                    class="rc-meta-muted font-normal text-base-content-muted"
                  >
                    · +{{ board.offBoard }} off board
                  </span>
                }
              }
            </span>
          } @else {
            <span class="rc-meta-muted rc-ellipsis text-base-content-muted">
              {{ compact ? '↳ ' : '↳ parent: '
              }}{{ relation.missingParentLabel }}
            </span>
          }
        </span>
      }
    </ng-template>
  `,
})
export class CompactRailCardComponent implements DoCheck {
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  private readonly injector = inject(Injector);
  readonly title = input('');
  readonly summary = input.required<CompactSessionSummary>();
  readonly lanes = input<CompactLaneSummary>(EMPTY_LANES);
  readonly callout = input<CompactCallout>(null);
  readonly branch = input<string | null>(null);
  readonly model = input<string | null>(null);
  readonly elapsed = input('');
  readonly contextPercent = input<number | null>(null);
  readonly todos = input<CompactTodoState>({ kind: 'none' });
  readonly gitStats = input<CompactGitState>({ kind: 'none' });
  /** The session's primary linked task, shown in the footer line. */
  readonly linkedTask = input<CompactLinkedTask | null>(null);
  readonly state = input<CompactRailState>('idle');
  readonly density = input<CompactRailDensity>('comfortable');
  /** Set only while this session owns live voice. */
  readonly voice = input<SessionVoice | null>(null);
  readonly focused = input(false);
  readonly tabStop = input(false);
  readonly innerTabbable = input(false);
  /** The host overlays a control on the top-right corner; keep the title clear of it. */
  readonly reserveActionCorner = input(false);
  /** Label of the parent session when this card is a child; null otherwise. */
  readonly childOf = input<string | null>(null);
  /** Child sessions this card's session started (live and finished). */
  readonly childCount = input(0);
  /** How many of those children run now. */
  readonly childRunning = input(0);
  readonly relation = input<CompactRailRelation | null>(null);
  /** Id referenced by the treeitem's aria-labelledby. */
  readonly nameId = input<string | null>(null);
  /** Hover or focus on a related card: tint this card. */
  readonly related = input(false);
  readonly treeRelation = computed(() =>
    this.nameId() !== null ? this.relation() : null,
  );
  readonly visibleParentLabel = computed(() => {
    const relation = this.treeRelation();
    return relation ? relation.missingParentLabel : this.childOf();
  });
  readonly visibleChildCount = computed(
    () => this.treeRelation()?.total ?? this.childCount(),
  );
  readonly hasRelationSlot = computed(() => {
    const relation = this.treeRelation();
    return (
      relation !== null &&
      (relation.board !== null || relation.missingParentLabel !== null)
    );
  });
  readonly orphanTooltip = computed(() => {
    const parent = this.treeRelation()?.missingParentLabel;
    return parent == null ? null : `Child of ${parent}`;
  });
  readonly relationTooltip = computed(() => {
    const board = this.treeRelation()?.board;
    return board
      ? `${board.boardCount} · ${railRollupText(board)}`
      : this.orphanTooltip();
  });
  readonly rollup = computed(() => {
    const board = this.treeRelation()?.board;
    return board ? railRollupEntries(board) : [];
  });
  readonly compactRollup = computed(() => {
    const board = this.treeRelation()?.board;
    return board ? railCompactRollupText(board) : '';
  });
  readonly childCountTooltip = computed(() => {
    const n = this.visibleChildCount();
    const running = this.treeRelation()?.totalRunning ?? this.childRunning();
    const base = `${n} child session${n === 1 ? '' : 's'}`;
    return running > 0 ? `${base} (${running} running)` : base;
  });
  readonly selectRequested = output<void>();
  readonly laneSelected = output<string>();
  readonly allow = output<CompactPermissionCallout>();
  readonly deny = output<CompactPermissionCallout>();
  readonly openRequest = output<CompactPermissionCallout>();
  readonly answer = output<string>();
  readonly showOutput = output<string>();
  readonly moreLanes = output<void>();
  readonly hasMeta = computed(
    () =>
      this.lanes().total > 0 ||
      this.lanes().moreCount > 0 ||
      this.todos().kind === 'known' ||
      this.linkedTask() !== null ||
      this.summary().metrics.agentCount > 0 ||
      this.lanes().kinds.cli > 0 ||
      this.contextPercent() !== null ||
      this.gitStats().kind === 'known',
  );
  readonly cardHeight = computed(
    () => COMPACT_RAIL_CARD_HEIGHT[this.density()],
  );
  readonly selectName = computed(
    () =>
      `${this.title()}${this.childOf() !== null ? ', child session of ' + this.childOf() : ''}${this.childCount() > 0 ? ', ' + this.childCountTooltip() : ''}, ${this.stateLabel()}${this.voiceName()}${this.branch() ? ', branch ' + this.branch() : ''}${this.linkedTask() ? ', task ' + this.linkedTask()?.taskId : ''}${this.callout()?.kind === 'permission' ? ', asks permission' : ''}${this.focused() ? ', in focus' : ''}`,
  );
  private readonly voiceName = computed(() => {
    const voice = this.voice();
    return voice ? `, ${sessionVoiceLabel(voice)}` : '';
  });
  readonly stateLabel = computed(() => compactRailStateLabel(this.state()));
  readonly treeName = computed(() => {
    const relation = this.treeRelation();
    return relation
      ? railTreeItemName({
          title: this.title(),
          stateLabel: this.stateLabel(),
          relation,
          branch: this.branch(),
          task: this.linkedTask()?.taskId ?? null,
          asksPermission: this.callout()?.kind === 'permission',
        }) + this.voiceName()
      : '';
  });
  /** Every CLI lane of the session, including rows capped into `+N more`. */
  readonly cliCount = computed(() => this.lanes().kinds.cli);
  readonly todoCount = computed(() => {
    const t = this.todos();
    return t.kind === 'known' ? `${t.done}/${t.total}` : '—';
  });
  readonly roundedContextPercent = computed(() => {
    const percent = this.contextPercent();
    return percent === null ? null : Math.round(percent);
  });
  readonly gitCount = computed(() => {
    const g = this.gitStats();
    return g.kind === 'known' ? `+${g.additions} −${g.deletions}` : '—';
  });
  private seenRequestId: string | null = null;

  ngDoCheck(): void {
    const id = this.callout()?.requestId ?? null;
    if (id !== this.seenRequestId) {
      const active = this.host.nativeElement.ownerDocument.activeElement;
      const previous =
        this.host.nativeElement.querySelector<HTMLElement>('.rc-callout');
      if (previous && active && previous.contains(active)) {
        afterNextRender(
          () => {
            const host = this.host.nativeElement;
            const target = this.treeRelation()
              ? host.closest<HTMLElement>('[role="treeitem"]')
              : host.querySelector<HTMLButtonElement>('.rc-select');
            target?.focus();
          },
          { injector: this.injector },
        );
      }
      this.seenRequestId = id;
    }
  }
}
