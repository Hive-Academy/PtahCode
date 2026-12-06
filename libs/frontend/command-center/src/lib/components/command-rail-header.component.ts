import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { formatDuration } from '@ptah-extension/chat-ui';
import {
  MonogramTileComponent,
  ProviderMarkComponent,
  PROVIDER_BRAND_SLUGS,
  PROVIDER_MARKS,
} from '@ptah-extension/ui';
import { Clock, Cpu, ListChecks, LucideAngularModule } from 'lucide-angular';
import type {
  CommandWorkNode,
  CommandWorkState,
} from '../model/command-center.store';
import { relativeTime } from './command-relative-time';
import { stateColor, stateIcon, stateLabel } from './command-state-icon';

/** Row 4 keeps one line; the full first line stays in `title`. */
const RAIL_HEADER_TASK_MAX_LENGTH = 160;

const LIVE_STATES: ReadonlySet<CommandWorkState> = new Set([
  'running',
  'starting',
]);
const TERMINAL_STATES: ReadonlySet<CommandWorkState> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

let nextRailHeaderId = 0;

/**
 * The rail's selected-work header. A fixed 7rem block with four rows that render for every
 * node (missing values read "not available"), so the tabs below never move.
 */
@Component({
  selector: 'ptah-command-rail-header',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    LucideAngularModule,
    MonogramTileComponent,
    ProviderMarkComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .rail-header {
      display: flex;
      flex-direction: column;
      block-size: 7rem;
      padding: 12px;
      overflow: hidden;
    }
    .rail-header > * {
      flex: none;
      min-width: 0;
    }
    .row-1,
    .row-3,
    .row-4 {
      block-size: 1rem;
    }
    .row-2 {
      block-size: 1.5rem;
    }
    .field {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .field dt {
      display: inline-flex;
      flex: none;
      align-items: center;
      gap: 4px;
    }
    .field dd {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
      margin: 0;
      white-space: nowrap;
    }
    .num {
      font-variant-numeric: tabular-nums;
    }
  `,
  template: `
    <ng-template #missing>
      <span class="text-base-content-muted" aria-hidden="true">—</span>
      <span class="sr-only">not available</span>
    </ng-template>
    <header class="rail-header" aria-label="Selected work">
      <div
        class="row-1 flex items-center justify-between gap-2 text-ptah-caption text-base-content-muted"
      >
        <span class="truncate" [id]="kindId" data-test="header-kind">
          @if (kindLabel(); as kind) {
            {{ kind }}
          } @else {
            <ng-container [ngTemplateOutlet]="missing" />
          }
        </span>
        <span class="num shrink-0 whitespace-nowrap" data-test="header-updated">
          @if (updated(); as age) {
            Updated {{ age }}
          } @else if (node()) {
            Updated <ng-container [ngTemplateOutlet]="missing" />
          } @else {
            <ng-container [ngTemplateOutlet]="missing" />
          }
        </span>
      </div>

      <div class="row-2 mt-1 flex items-center gap-2">
        @if (node(); as current) {
          <h2
            class="m-0 min-w-0 flex-1 truncate text-ptah-section-title text-base-content"
            [title]="current.label"
            [attr.aria-describedby]="kindId + ' ' + stateId"
            data-test="header-label"
          >
            {{ current.label }}
          </h2>
          <span
            class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-ptah-label"
            [class]="stateColor(current.state)"
            [id]="stateId"
            data-test="header-state"
          >
            <lucide-angular
              [img]="stateIcon(current.state)"
              class="h-3.5 w-3.5"
              [class.animate-spin]="spinning()"
              aria-hidden="true"
            />
            {{ stateLabel(current.state) }}
          </span>
        } @else {
          <h2
            class="m-0 min-w-0 flex-1 truncate text-ptah-body leading-6 text-base-content-muted"
            data-test="header-label"
          >
            No agent selected
          </h2>
        }
      </div>

      <dl class="row-3 m-0 mt-2 grid grid-cols-2 gap-3">
        <div class="field">
          <dt class="text-ptah-label text-base-content-muted">
            <lucide-angular [img]="providerIcon" class="h-3.5 w-3.5" aria-hidden="true" />
            Provider
          </dt>
          <dd class="text-ptah-hint text-base-content" data-test="header-provider">
            @if (visibleProvider(); as provider) {
              @if (knownProvider()) {
                <ptah-provider-mark
                  [providerId]="provider"
                  size="sm"
                  aria-hidden="true"
                />
              } @else {
                <ptah-monogram-tile [label]="provider" size="sm" />
              }
              <span class="truncate" [title]="providerName()">{{
                providerName()
              }}</span>
            } @else {
              <ng-container [ngTemplateOutlet]="missing" />
            }
          </dd>
        </div>
        <div class="field">
          <dt class="text-ptah-label text-base-content-muted">
            <lucide-angular [img]="elapsedIcon" class="h-3.5 w-3.5" aria-hidden="true" />
            Elapsed
          </dt>
          <dd class="num text-ptah-hint text-base-content" data-test="header-elapsed">
            @if (elapsed(); as duration) {
              <span class="truncate">{{ duration }}</span>
            } @else {
              <ng-container [ngTemplateOutlet]="missing" />
            }
          </dd>
        </div>
      </dl>

      <dl class="row-4 m-0 mt-1">
        <div class="field">
          <dt class="text-ptah-label text-base-content-muted">
            <lucide-angular [img]="taskIcon" class="h-3.5 w-3.5" aria-hidden="true" />
            {{ taskLabel() }}
          </dt>
          <dd class="text-ptah-hint text-base-content" data-test="header-task">
            @if (taskValue(); as task) {
              <span class="truncate" [title]="task">{{ task }}</span>
            } @else {
              <ng-container [ngTemplateOutlet]="missing" />
            }
          </dd>
        </div>
      </dl>
    </header>
  `,
})
export class CommandRailHeaderComponent {
  public readonly node = input<CommandWorkNode | null>(null);
  /** Root row 4: how many nodes the orchestrator delegated. */
  public readonly delegatedCount = input(0);
  /** Root row 4: how many of the delegated nodes are running. */
  public readonly runningCount = input(0);
  public readonly now = input.required<number>();
  public readonly reducedMotion = input(false);

  private readonly instanceId = ++nextRailHeaderId;
  public readonly kindId = `command-rail-header-kind-${this.instanceId}`;
  public readonly stateId = `command-rail-header-state-${this.instanceId}`;
  public readonly stateIcon = stateIcon;
  public readonly stateColor = stateColor;
  public readonly stateLabel = stateLabel;
  protected readonly providerIcon = Cpu;
  protected readonly elapsedIcon = Clock;
  protected readonly taskIcon = ListChecks;

  public readonly kindLabel = computed(() => {
    const node = this.node();
    if (!node) return null;
    switch (node.kind) {
      case 'root':
        return 'Orchestrator';
      case 'child':
        return 'Child session';
      default:
        return node.agentKind === 'cli' ? 'CLI lane' : 'Subagent';
    }
  });

  public readonly updated = computed(() =>
    relativeTime(this.node()?.updatedAt, this.now()),
  );

  public readonly spinning = computed(() => {
    const state = this.node()?.state;
    return !!state && LIVE_STATES.has(state) && !this.reducedMotion();
  });

  public readonly visibleProvider = computed(() => {
    const id = this.node()?.providerId;
    return id && id.toLowerCase() !== 'unknown' ? id : null;
  });

  public readonly knownProvider = computed(() => {
    const id = this.visibleProvider();
    return (
      id !== null &&
      (Object.hasOwn(PROVIDER_BRAND_SLUGS, id) ||
        Object.hasOwn(PROVIDER_MARKS, id))
    );
  });

  public readonly providerName = computed(() => {
    const id = this.visibleProvider();
    return id && this.knownProvider()
      ? id
          .replace(/[-_]+/g, ' ')
          .replace(/\b\w/g, (letter) => letter.toUpperCase())
      : id;
  });

  public readonly elapsed = computed(() => {
    const node = this.node();
    if (!node || node.startedAt === undefined) return null;
    if (LIVE_STATES.has(node.state))
      return formatDuration(Math.max(0, this.now() - node.startedAt));
    if (TERMINAL_STATES.has(node.state) && node.updatedAt !== undefined)
      return `Ran ${formatDuration(Math.max(0, node.updatedAt - node.startedAt))}`;
    return null;
  });

  public readonly taskLabel = computed(() =>
    this.node()?.kind === 'root' ? 'Work' : 'Task',
  );

  public readonly taskValue = computed(() => {
    const node = this.node();
    if (!node) return null;
    if (node.kind === 'root') {
      const delegated = this.delegatedCount();
      return delegated > 0
        ? `${delegated} delegated, ${this.runningCount()} running`
        : 'None delegated';
    }
    const firstLine = node.task
      ?.split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim();
    return firstLine ? firstLine.slice(0, RAIL_HEADER_TASK_MAX_LENGTH) : null;
  });
}
