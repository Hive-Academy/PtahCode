import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  viewChild,
  inject,
  signal,
} from '@angular/core';
import {
  ActivatedRoute,
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  Router,
  RouterLink,
  RouterOutlet,
} from '@angular/router';
import { filter, take } from 'rxjs/operators';
import {
  FolderOpen,
  House,
  LucideAngularModule,
  MessageSquare,
  RefreshCw,
} from 'lucide-angular';
import { PtahTooltipDirective, PtahButtonDirective } from '@ptah-extension/ui';
import { isWorking } from '../project/project-step.store';
import { SetupProgressStore } from '../ready/setup-progress.store';
import { OnboardingWorkspaceStore } from './onboarding-workspace.store';
import { AppStateManager, GithubSetupService } from '@ptah-extension/core';
import { OnboardingFlagService } from '../first-run/onboarding-flag.service';
import { OnboardingAnnouncerService } from './onboarding-announcer.service';
import { OnboardingFocusService } from './onboarding-focus.service';
import { OnboardingRunPillService } from './onboarding-run-pill.service';
import { WorkspaceHeaderComponent } from './workspace-header.component';

/**
 * The frame every onboarding page renders in: a 1120px column by default,
 * 1440px for `data.layout: 'wide'`, and uncapped for `data.layout: 'full'`, the top bar
 * (breadcrumb and the read-only provider/model pill of a running flow), the
 * page outlet and the one polite status region.
 *
 * Get ready keeps a Home breadcrumb and a compact Back to chat action. Other
 * onboarding flows keep their route crumb and workspace header.
 */
@Component({
  selector: 'ptah-onboarding-shell',
  standalone: true,
  imports: [
    RouterOutlet,
    RouterLink,
    WorkspaceHeaderComponent,
    LucideAngularModule,
    PtahButtonDirective,
    PtahTooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class:
      '[--ptah-radius-control:9999px] [--rounded-badge:9999px] [--rounded-btn:9999px] h-full min-h-0 w-full scroll-pb-24 overflow-y-auto overflow-x-hidden',
    '[class.block]': '!setupBar()',
    '[class.flex]': 'setupBar()',
    '[class.flex-col]': 'setupBar()',
    'data-testid': 'onboarding-shell',
  },
  template: `
    <div
      [attr.data-glass-surface]="setupBar() ? 'bar' : null"
      [class]="
        setupBar()
          ? 'm-2 flex min-h-10 shrink-0 items-center gap-2 px-2 pl-4'
          : 'mx-auto mb-6 flex w-full flex-wrap items-center gap-3 px-5 pt-5'
      "
      [class.max-w-[1120px]]="!setupBar() && layout() === null"
      [class.max-w-[1440px]]="!setupBar() && layout() === 'wide'"
    >
      <nav
        aria-label="Breadcrumb"
        class="mr-auto flex min-w-0 items-center gap-2"
        [class]="setupBar() ? 'text-xs leading-4' : 'text-sm'"
      >
        @if (onHome() && !setupBar()) {
          <button
            type="button"
            class="link link-hover text-base-content-muted hover:text-base-content"
            data-testid="onboarding-back-to-chat"
            (click)="backToChat()"
          >
            Back to chat
          </button>
        } @else if (onHome()) {
          <span class="inline-flex items-center gap-1"
            ><lucide-angular
              [img]="icons.home"
              class="size-4"
              aria-hidden="true"
            />Home</span
          >
        } @else if (onReady()) {
          <a
            href="/onboarding"
            class="link link-hover inline-flex items-center gap-1"
            (click)="progress.follow($event, 'home')"
            data-testid="onboarding-crumb-home"
            ><lucide-angular
              [img]="icons.home"
              class="size-4"
              aria-hidden="true"
            />Home</a
          >
          <span aria-hidden="true" class="max-[560px]:hidden">/</span
          ><span
            aria-current="page"
            class="max-[560px]:sr-only"
            data-testid="onboarding-crumb-page"
            >Get ready</span
          >
        } @else {
          <a
            routerLink="/onboarding"
            class="link link-hover text-base-content-muted hover:text-base-content"
            data-testid="onboarding-crumb-home"
            >Onboarding</a
          >
          @if (crumb(); as crumb) {
            <span class="text-base-content-muted" aria-hidden="true">/</span>
            <span aria-current="page" data-testid="onboarding-crumb-page">{{
              crumb
            }}</span>
          }
        }
      </nav>
      @if (runPill.label(); as label) {
        <span
          class="ml-auto inline-flex items-center rounded-full border border-base-300 bg-base-200 px-3 py-0.5 text-xs"
          title="Provider and model for this run"
          data-glass-surface="tile"
          data-testid="onboarding-run-pill"
          >{{ label }}</span
        >
      } @else if (runPill.badges().length) {
        <div
          class="ml-auto flex flex-wrap items-center gap-2"
          data-testid="onboarding-run-pill"
        >
          @for (badge of runPill.badges(); track badge.key) {
            <span
              class="inline-flex items-center rounded-full border border-base-300 bg-base-200 px-3 py-0.5 text-xs"
              [title]="
                badge.status === 'failed'
                  ? 'Provider and model attempted for this run'
                  : 'Provider and model for this run'
              "
              data-glass-surface="tile"
              data-testid="onboarding-run-pill-badge"
              >{{ badge.label }}: {{ badge.pair }}</span
            >
          }
        </div>
      }
      @if (setupBar() && runningWork(); as label) {
        <span
          class="min-w-0 max-w-56 truncate text-xs max-[560px]:max-w-28"
          [title]="label"
          data-testid="onboarding-running-work"
          >{{ label }}</span
        >
      }
      @if (onReady() && workspace.active(); as folder) {
        <span
          class="inline-flex min-w-0 max-w-56 items-center gap-1.5 text-xs max-[560px]:max-w-28"
          [title]="folder.path"
        >
          <lucide-angular
            [img]="icons.folder"
            class="size-4 shrink-0"
            aria-hidden="true"
          /><span class="truncate">{{ folder.name }}</span>
        </span>
      }
      @if (setupBar()) {
        <button
          type="button"
          ptahButton
          variant="ghost"
          size="xs"
          data-testid="onboarding-back-to-chat"
          ptahTooltip="Back to chat"
          aria-label="Back to chat"
          (click)="backToChat()"
        >
          <lucide-angular
            [img]="icons.chat"
            class="size-4"
            aria-hidden="true"
          /><span class="max-[560px]:hidden">Back to chat</span>
        </button>
      }
    </div>
    <div
      class="mx-auto w-full pb-16 text-base-content"
      [class.px-5]="!setupBar()"
      [class.my-auto]="setupBar()"
      [class.max-w-[1120px]]="layout() === null"
      [class.max-w-[1440px]]="layout() === 'wide'"
      data-testid="onboarding-column"
    >
      @if (!onReady() && !onHome() && !onEntryPage()) {
        <ptah-workspace-header class="mb-5 block" />
      }

      @if (progress.failure()) {
        <div
          role="alert"
          class="mx-auto mb-2 flex max-w-[69rem] items-center justify-between gap-2 p-2 text-sm"
          data-glass-surface="tile"
        >
          Couldn't open this step.
          <button
            #retryButton
            type="button"
            ptahButton
            variant="secondary"
            size="xs"
            (click)="progress.retry()"
          >
            <lucide-angular
              [img]="icons.retry"
              class="size-3"
              aria-hidden="true"
            />Retry
          </button>
        </div>
      }
      <router-outlet (activate)="onPageActivated()" />

      <div
        class="sr-only"
        role="status"
        aria-live="polite"
        data-testid="onboarding-announcer"
      >
        {{ announcer.message() }}
      </div>
    </div>
  `,
})
export class OnboardingShellComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly focus = inject(OnboardingFocusService);
  private readonly flag = inject(OnboardingFlagService);
  private readonly appState = inject(AppStateManager);

  private readonly github = inject(GithubSetupService);

  /** The clone or creation that runs now, on each setup page. */
  protected readonly runningWork = computed(() => {
    const work = this.github.state()?.operations.find(isWorking);
    if (!work) return null;
    const verb = work.stage === 'create' ? 'Creating' : 'Cloning';
    return `${verb} ${work.repository.name}`;
  });
  protected readonly workspace = inject(OnboardingWorkspaceStore);
  protected readonly progress = inject(SetupProgressStore);
  protected readonly icons = {
    home: House,
    chat: MessageSquare,
    folder: FolderOpen,
    retry: RefreshCw,
  };
  protected readonly onReady = signal(false);
  private readonly retryButton =
    viewChild<ElementRef<HTMLButtonElement>>('retryButton');

  public constructor() {
    afterRenderEffect(() => this.retryButton()?.nativeElement.focus());
  }

  protected readonly announcer = inject(OnboardingAnnouncerService);
  protected readonly runPill = inject(OnboardingRunPillService);

  /** Whether the outlet shows Home (the bare `/onboarding` route). */
  protected readonly onHome = signal(true);
  protected readonly setupBar = computed(
    () => this.onReady() || (this.onHome() && this.workspace.isElectron),
  );
  protected readonly onEntryPage = signal(false);
  /** The second crumb, from the active child route's `data.crumb`. */
  protected readonly crumb = signal<string | null>(null);
  protected readonly layout = signal<'wide' | 'full' | null>(null);

  /** A new page is in the outlet: update the crumb and focus its h1. */
  protected onPageActivated(): void {
    const child = this.route.firstChild;
    this.onHome.set(child?.routeConfig?.path === '');
    const path = child?.routeConfig?.path;
    this.onReady.set(path === 'ready');
    this.progress.failure.set(null);
    this.onEntryPage.set(path === 'new-project' || path === 'team-builder');
    const crumb: unknown = child?.snapshot.data['crumb'];
    this.crumb.set(typeof crumb === 'string' ? crumb : null);
    let page = child;
    while (page?.firstChild) page = page.firstChild;
    const layout: unknown = page?.snapshot.data['layout'];
    this.layout.set(layout === 'wide' || layout === 'full' ? layout : null);
    this.focus.focusHeading(this.host.nativeElement);
  }

  protected backToChat(): void {
    if (this.runningWork()) {
      // The Project step can ask first. "Stay" must not record a dismissal.
      this.router.events
        .pipe(
          filter(
            (event) =>
              event instanceof NavigationEnd ||
              event instanceof NavigationCancel ||
              event instanceof NavigationError ||
              event instanceof NavigationSkipped,
          ),
          take(1),
        )
        .subscribe((event) => {
          if (event instanceof NavigationEnd) this.flag.markDismissed();
        });
    } else this.flag.markDismissed();
    this.appState.setCurrentView('chat');
  }
}
