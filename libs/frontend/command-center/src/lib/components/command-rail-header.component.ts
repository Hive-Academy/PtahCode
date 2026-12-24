import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import {
  MonogramTileComponent,
  ProviderMarkComponent,
  PROVIDER_BRAND_SLUGS,
  PROVIDER_MARKS,
  PtahBadgeDirective,
} from '@ptah-extension/ui';
import {
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  LoaderCircle,
  LucideAngularModule,
  MessageCircleQuestion,
  Square,
} from 'lucide-angular';
import type { LucideIconData } from 'lucide-angular';
import type {
  CommandPendingInput,
  CommandWorkNode,
  CommandWorkState,
} from '../model/command-center.store';
import { relativeTime } from './command-relative-time';
import type { CommandHeaderMetric } from './command-rail-stats-rows';

/** The identity line keeps one line; the full task stays in `title`. */
const RAIL_HEADER_TASK_MAX_LENGTH = 160;
/** The header shows at most three stat badges (spec §2.2). */
const MAX_METRICS = 3;

type HeroInk = 'run' | 'need' | 'done' | 'err' | 'idle';

interface HeroModel {
  readonly word: string;
  readonly detail: string;
  readonly ink: HeroInk;
  readonly icon: LucideIconData;
  readonly spin: boolean;
}

const HERO_STATES: Readonly<
  Record<CommandWorkState, { word: string; ink: HeroInk; icon: LucideIconData }>
> = {
  idle: { word: 'Idle', ink: 'idle', icon: Circle },
  unknown: { word: 'Unknown', ink: 'idle', icon: CircleDashed },
  queued: { word: 'Queued', ink: 'idle', icon: CircleDashed },
  starting: { word: 'Starting', ink: 'run', icon: LoaderCircle },
  running: { word: 'Working', ink: 'run', icon: LoaderCircle },
  'awaiting input': {
    word: 'Needs you',
    ink: 'need',
    icon: MessageCircleQuestion,
  },
  completed: { word: 'Done', ink: 'done', icon: CircleCheck },
  failed: { word: 'Failed', ink: 'err', icon: CircleAlert },
  cancelled: { word: 'Stopped', ink: 'idle', icon: Square },
};

/**
 * The rail's selected-work header (dock/header spec §2.2): a fixed 7.5rem
 * block with an identity row and one row of tiles. The hero tile names the
 * node's state; up to three stat badges follow. A missing figure removes its
 * badge and the hero takes the width, so there is never a dash.
 *
 * The badges are header-local tiles, not `ptah-stat layout="tile"`: that tile
 * pads 16px on every side and puts the label above the value, which does not
 * fit the 64px row (spec §7 fallback).
 */
@Component({
  selector: 'ptah-command-rail-header',
  standalone: true,
  imports: [
    LucideAngularModule,
    MonogramTileComponent,
    ProviderMarkComponent,
    PtahBadgeDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .rail-header {
      --hero-tint: 16%;
      --surface: oklch(var(--b2));
      display: flex;
      flex-direction: column;
      gap: 8px;
      block-size: 7.5rem;
      padding: 12px;
      overflow: hidden;
      container-type: inline-size;
    }
    /* Light themes: state ink on a 16% tint falls under 4.5:1, 8% holds it (spec §6). */
    :host-context([data-theme-mode='light']) .rail-header {
      --hero-tint: 8%;
    }
    .identity {
      display: flex;
      flex: none;
      align-items: center;
      gap: 8px;
      block-size: 1.5rem;
      min-width: 0;
    }
    .tiles {
      display: grid;
      flex: 1 1 auto;
      gap: 8px;
      min-height: 0;
    }
    .hero,
    .metric {
      min-width: 0;
      border-radius: 14px;
      border: 1px solid;
    }
    .hero {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 0 8px;
      border-color: color-mix(in srgb, var(--ink) 45%, transparent);
      background: color-mix(
        in srgb,
        var(--ink) var(--hero-tint),
        var(--surface)
      );
    }
    .hero[data-ink='run'] {
      --ink: var(--state-ink-run, oklch(var(--in)));
    }
    .hero[data-ink='need'] {
      --ink: var(--state-ink-need, oklch(var(--wa)));
    }
    .hero[data-ink='done'] {
      --ink: var(--state-ink-done, oklch(var(--su)));
    }
    .hero[data-ink='err'] {
      --ink: var(--state-ink-err, oklch(var(--er)));
    }
    .hero[data-ink='idle'] {
      --ink: var(--state-ink-idle, oklch(var(--bc)));
    }
    .hero-icon {
      display: grid;
      flex: none;
      place-items: center;
      inline-size: 32px;
      block-size: 32px;
      border-radius: 10px;
      color: var(--ink);
      background: color-mix(in srgb, var(--ink) 18%, transparent);
    }
    .hero-text {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .hero-word {
      font-size: 0.9375rem;
      line-height: 1.25rem;
      font-weight: 600;
      color: var(--ink);
    }
    .hero-detail,
    .metric-label {
      font-size: 0.6875rem;
      line-height: 1rem;
    }
    .metric {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      justify-content: center;
      gap: 2px;
      padding: 0 8px;
      border-color: oklch(var(--b3));
      background: color-mix(in srgb, oklch(var(--bc)) 6%, var(--surface));
    }
    .metric[data-tone='info'] {
      --ink: var(--state-ink-run, oklch(var(--in)));
      border-color: color-mix(in srgb, var(--ink) 40%, transparent);
      background: color-mix(
        in srgb,
        var(--ink) var(--hero-tint),
        var(--surface)
      );
    }
    .metric-value {
      font-size: 1rem;
      line-height: 1.25rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .metric-label {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-weight: 500;
    }
    @container (max-width: 350px) {
      .metric-label lucide-angular {
        display: none;
      }
    }
    @media (max-height: 650px) {
      .rail-header {
        block-size: 5rem;
        padding: 6px 12px;
        gap: 4px;
      }
    }
  `,
  template: `
    <header class="rail-header" aria-label="Selected work">
      <div class="identity">
        @if (node(); as current) {
          @if (visibleProvider(); as provider) {
            @if (knownProvider()) {
              <ptah-provider-mark
                class="shrink-0"
                [providerId]="provider"
                size="sm"
                aria-hidden="true"
              />
            } @else {
              <ptah-monogram-tile
                class="shrink-0"
                [label]="provider"
                size="sm"
                aria-hidden="true"
              />
            }
            <span class="sr-only" data-test="header-provider"
              >Provider: {{ providerName() }}</span
            >
          }
          <h2
            class="m-0 min-w-0 flex-1 truncate text-ptah-section-title text-base-content"
            [title]="titleText()"
            data-test="header-label"
          >
            {{ headline() }}
          </h2>
          <span
            ptahBadge
            appearance="outline"
            size="xs"
            class="shrink-0"
            data-test="header-kind"
            >{{ kindLabel() }}</span
          >
        } @else {
          <h2
            class="m-0 min-w-0 flex-1 truncate text-ptah-body leading-6 text-base-content-muted"
            data-test="header-label"
          >
            No agent selected
          </h2>
        }
      </div>

      <div
        class="tiles"
        role="group"
        aria-label="Status and statistics"
        [style.grid-template-columns]="columns()"
      >
        <div
          class="hero"
          role="status"
          [attr.data-ink]="hero().ink"
          data-test="header-hero"
        >
          <span class="hero-icon" aria-hidden="true">
            <lucide-angular
              [img]="hero().icon"
              class="h-[18px] w-[18px]"
              [class.animate-spin]="hero().spin"
            />
          </span>
          <span class="hero-text">
            <span class="hero-word truncate" data-test="header-hero-word">{{
              hero().word
            }}</span
            ><span class="sr-only">, </span>
            <span
              class="hero-detail truncate text-base-content"
              data-test="header-hero-detail"
              >{{ hero().detail }}</span
            >
          </span>
        </div>
        @for (metric of shownMetrics(); track metric.key) {
          <div
            class="metric"
            role="group"
            [attr.data-tone]="metric.tone"
            [attr.aria-label]="metric.accessibleLabel"
            [attr.title]="metric.detail ?? null"
            [attr.data-test]="'header-metric-' + metric.key"
          >
            <!-- prettier-ignore -->
            <span
              class="metric-value max-w-full truncate text-base-content"
              aria-hidden="true"
              >{{ metric.value
              }}@if (metric.unit) {<small
                  class="text-ptah-caption font-medium text-base-content-muted"
                  >{{ metric.unit }}</small
                >}</span
            >
            <span
              class="metric-label max-w-full truncate text-base-content-muted"
              aria-hidden="true"
            >
              <lucide-angular [img]="metric.icon" class="h-3 w-3 shrink-0" />
              {{ metric.label }}
            </span>
          </div>
        }
      </div>
    </header>
  `,
})
export class CommandRailHeaderComponent {
  public readonly node = input<CommandWorkNode | null>(null);
  /** Stat badges from `headerMetrics(...)`; at most three render. */
  public readonly metrics = input<readonly CommandHeaderMetric[]>([]);
  /** Root hero detail: how many delegated nodes run ("Working · 3 agents"). */
  public readonly runningCount = input(0);
  /** The waiting request, for the root's "Needs you" detail. */
  public readonly pending = input<CommandPendingInput | null>(null);
  public readonly now = input.required<number>();
  public readonly reducedMotion = input(false);

  public readonly shownMetrics = computed(() =>
    this.metrics().slice(0, MAX_METRICS),
  );

  /** The hero takes 2 shares and each badge 1; alone, it spans the row. */
  public readonly columns = computed(() => {
    const count = this.shownMetrics().length;
    return count > 0
      ? `minmax(0, 2fr) repeat(${count}, minmax(0, 1fr))`
      : 'minmax(0, 1fr)';
  });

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

  /** First non-blank task line of a delegated node, as text only. */
  private readonly taskLine = computed(() => {
    const node = this.node();
    if (!node || node.kind === 'root') return null;
    const line = node.task
      ?.split(/\r?\n/)
      .find((text) => text.trim())
      ?.trim();
    return line ? line.slice(0, RAIL_HEADER_TASK_MAX_LENGTH) : null;
  });

  /** Child, subagent and lane nodes are named by their task (spec §2.2). */
  public readonly headline = computed(
    () => this.taskLine() ?? this.node()?.label ?? '',
  );

  public readonly titleText = computed(() => {
    const node = this.node();
    if (!node) return '';
    return node.kind !== 'root' && node.task?.trim()
      ? node.task.trim()
      : node.label;
  });

  public readonly hero = computed<HeroModel>(() => {
    const node = this.node();
    if (!node)
      return {
        word: 'Idle',
        detail: 'Select a node on the stage',
        ink: 'idle',
        icon: Circle,
        spin: false,
      };
    const look = HERO_STATES[node.state] ?? HERO_STATES.unknown;
    return {
      ...look,
      detail: this.heroDetail(node),
      spin: look.icon === LoaderCircle && !this.reducedMotion(),
    };
  });

  private heroDetail(node: CommandWorkNode): string {
    const ago = relativeTime(node.updatedAt, this.now());
    switch (node.state) {
      case 'running':
      case 'starting': {
        const running = this.runningCount();
        if (node.kind === 'root' && running > 0)
          return `${running} ${running === 1 ? 'agent' : 'agents'}`;
        return node.state === 'starting' ? 'Starting up' : 'In progress';
      }
      case 'awaiting input': {
        const kind = node.kind === 'root' ? this.pending()?.kind : undefined;
        if (kind === 'question') return '1 question';
        if (kind === 'approval') return '1 approval';
        return 'Waiting for input';
      }
      // The Ran badge already shows the run time; the hero says when it finished (VR-09).
      case 'completed':
        return ago ? `Finished ${ago}` : 'Finished';
      case 'failed':
        return ago ?? 'Ended with an error';
      case 'cancelled':
        return ago ?? 'Ended early';
      default:
        return ago ?? (node.kind === 'root' ? 'No work yet' : 'Not started');
    }
  }
}
