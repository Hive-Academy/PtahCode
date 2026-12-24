import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  ArrowRight,
  Check,
  CircleCheck,
  CircleDashed,
  Compass,
  FolderOpen,
  LoaderCircle,
  LucideAngularModule,
  Plug,
  SkipForward,
  SquareTerminal,
  TriangleAlert,
} from 'lucide-angular';
import { OnboardingFlagService } from '../first-run/onboarding-flag.service';
import { stripHistory } from '../first-run/onboarding-progress.derive';
import { READY_STEP_ORDER, STEP_URL, type SetupStep } from './ready-steps';
import { SetupProgressStore } from './setup-progress.store';

export const STEP_INFO = {
  connect: { label: 'Connect', icon: Plug },
  project: { label: 'Project', icon: FolderOpen },
  cli: { label: 'CLI tools', icon: SquareTerminal },
  home: { label: 'Choose a path', icon: Compass },
};
const LIVE_ICONS = {
  Ready: CircleCheck,
  'Needs install': TriangleAlert,
  Installing: LoaderCircle,
  Stopping: LoaderCircle,
  'Check install': TriangleAlert,
  'Needs sign-in': TriangleAlert,
  'Signing in': LoaderCircle,
  Checking: LoaderCircle,
  'Could not check': TriangleAlert,
  'Not verified': TriangleAlert,
  'Could not read': TriangleAlert,
  'Set in Providers': CircleDashed,
};
export type ConnectionLiveState = keyof typeof LIVE_ICONS;

function stepStatus(
  id: SetupStep,
  history: ReturnType<typeof stripHistory>,
  active: boolean,
  next: boolean,
  live: { name: string; state: ConnectionLiveState },
  folder: string | null,
) {
  if (id === 'connect' && (active || history === 'done')) {
    return {
      word: live.name + ': ' + live.state,
      icon: LIVE_ICONS[live.state],
    };
  }
  if (history === 'done') return { word: 'Done', icon: Check };
  if (history === 'skipped') return { word: 'Skipped', icon: SkipForward };
  if (active && id === 'project')
    return {
      word: folder ?? 'No folder',
      icon: folder ? FolderOpen : CircleDashed,
    };
  if (active) return { word: 'Current', icon: ArrowRight };
  if (next) return { word: 'Next', icon: ArrowRight };
  return { word: 'To do', icon: CircleDashed };
}

@Component({
  selector: 'ptah-setup-strip',
  standalone: true,
  imports: [LucideAngularModule, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ` <nav aria-label="Setup progress">
    <ol class="flex items-center">
      @for (item of items(); track item.id) {
        <li
          [class.current]="item.current"
          [class.skipped]="item.history === 'skipped'"
          [class.done]="item.done"
          [class.need]="item.need"
        >
          <ng-template #contents>
            <span class="dot"
              ><lucide-angular
                [img]="item.icon"
                class="size-4"
                aria-hidden="true"
            /></span>
            <span
              [class.compact-label]="!item.current"
              class="words min-w-0 text-xs leading-4"
            >
              <b class="block truncate font-semibold">{{ item.label }}</b>
              <span
                class="status flex items-center gap-1 text-base-content-muted"
                ><lucide-angular
                  [img]="item.stateIcon"
                  [class.motion-safe:animate-spin]="item.busy"
                  class="size-3 shrink-0"
                  aria-hidden="true"
                /><span class="word truncate" [title]="item.word">{{
                  item.word
                }}</span></span
              >
            </span>
          </ng-template>
          @if (!item.current && item.id !== 'home') {
            <a
              class="step"
              [href]="urls[item.id]"
              (click)="progress.follow($event, item.id)"
              [attr.aria-label]="item.name"
              ><ng-container [ngTemplateOutlet]="contents"
            /></a>
          } @else {
            <span
              class="step"
              [attr.aria-current]="item.current ? 'step' : null"
              ><ng-container [ngTemplateOutlet]="contents"
            /></span>
          }
        </li>
      }
    </ol>
  </nav>`,
  styles: [
    `
      :host {
        display: block;
        container: setup-strip / inline-size;
      }
      li {
        display: flex;
        align-items: center;
        flex: 1 1 auto;
        min-width: 0;
      }
      li:last-child {
        flex: 0 1 auto;
      }
      li:not(:last-child)::after {
        content: '';
        flex: 1;
        min-width: 8px;
        height: 2px;
        margin: 0 8px;
        background: var(--glass-divider);
      }
      li.done::after {
        background: var(--ptah-state-ok);
      }
      .step {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 12px 4px 4px;
        border-radius: 999px;
        min-width: 0;
        white-space: nowrap;
      }
      a.step:hover {
        background: var(--glass-hover);
      }
      .current .step {
        background:
          linear-gradient(var(--glass-sel), var(--glass-sel)),
          var(--glass-scrim-text);
        outline: 1px solid oklch(var(--p));
      }
      .dot {
        display: grid;
        place-items: center;
        flex: none;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        border: 1px solid var(--glass-divider);
      }
      .done .dot,
      .done .status {
        color: var(--ptah-state-ok);
        border-color: currentColor;
      }
      .need .dot,
      .need .status {
        color: var(--ptah-state-warn);
        border-color: currentColor;
      }
      .skipped .dot {
        border-style: dashed;
      }
      /* The strip in a 720px column, without the pane padding. */
      @container setup-strip (max-width: 42rem) {
        .compact-label {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
        }
        li:not(.current) .step {
          padding: 2px;
        }
        li:not(:last-child)::after {
          margin: 0 4px;
        }
        /* The live state is at the end of the word, so it wraps instead of being cut off. */
        .current .word {
          display: -webkit-box;
          -webkit-box-orient: vertical;
          -webkit-line-clamp: 2;
          white-space: normal;
          overflow-wrap: anywhere;
        }
      }
    `,
  ],
})
export class SetupStripComponent {
  public readonly current = input.required<SetupStep>();
  public readonly connectionName = input.required<string>();
  public readonly connectionState = input.required<ConnectionLiveState>();
  public readonly folder = input<string | null>(null);
  protected readonly progress = inject(SetupProgressStore);
  protected readonly urls = STEP_URL;
  private readonly flags = inject(OnboardingFlagService);

  protected readonly items = computed(() => {
    const order: readonly SetupStep[] = [...READY_STEP_ORDER, 'home'];
    const current = this.current();
    const ready = this.flags.flag().ready ?? {};
    const historyOf = (id: SetupStep) =>
      id === 'home' ? 'open' : stripHistory(ready, id, current === 'home');
    const next = order
      .slice(order.indexOf(current) + 1)
      .find((id) => historyOf(id) === 'open');
    const live = { name: this.connectionName(), state: this.connectionState() };
    return order.map((id) => {
      const history = historyOf(id);
      const active = current === id;
      const status = stepStatus(
        id,
        history,
        active,
        next === id,
        live,
        this.folder(),
      );
      const info = STEP_INFO[id];
      const labels = [info.label, status.word];
      if (id === 'connect' && history === 'skipped' && !active)
        labels.push(live.name + ': ' + live.state);
      return {
        ...info,
        id,
        history,
        current: active,
        word: status.word,
        stateIcon: status.icon,
        name: labels.join(', '),
        busy: status.icon === LoaderCircle,
        done:
          history === 'done' && (id !== 'connect' || live.state === 'Ready'),
        need: status.icon === TriangleAlert,
      };
    });
  });
}
