import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { ComposerAttachmentsService } from '@ptah-extension/chat';
import type { Blueprint } from '@ptah-extension/shared';
import { getBlueprint } from '@ptah-extension/shared/schemas';
import {
  PtahButtonDirective,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import {
  HarnessChatLaunchCancelledError,
  HarnessChatLauncherService,
} from '../launcher/harness-chat-launcher.service';
import { WorkspaceHeaderComponent } from '../shell/workspace-header.component';
import { BlueprintDraftStore } from './blueprint-draft.store';
import {
  buildBlueprintIntake,
  type BlueprintDraft,
} from './blueprint-flow.model';
import { BlueprintGapsComponent } from './blueprint-gaps.component';
import { BlueprintPreviewComponent } from './blueprint-preview.component';
import { BLUEPRINTS_ROUTE } from './blueprint-registry.component';

type FlowStep = 'preview' | 'gaps';

/**
 * One blueprint, in two steps of the same page: the preview, then the
 * fill-in-the-gaps step that starts the project. What the user entered is kept
 * in {@link BlueprintDraftStore}, so Back and Escape never lose it.
 */
@Component({
  selector: 'ptah-blueprint-flow-page',
  standalone: true,
  imports: [
    BlueprintGapsComponent,
    BlueprintPreviewComponent,
    PtahButtonDirective,
    PtahStatePanelComponent,
    WorkspaceHeaderComponent,
  ],
  providers: [ComposerAttachmentsService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown.escape)': 'onEscape($event)' },
  template: `
    @if (blueprint(); as bp) {
      @if (step() === 'preview') {
        <ptah-blueprint-preview
          [blueprint]="bp"
          [(draft)]="draft"
          (use)="showGaps()"
          (back)="backToList()"
        />
      } @else {
        <div
          class="mx-auto max-w-[760px] space-y-[var(--np-space-item)] px-[var(--ptah-page-gutter)] pt-[var(--ptah-page-gutter)]"
        >
          <ptah-workspace-header [canSwitch]="true" [compact]="true" />
          @if (workspaceEmpty() === null) {
            <p
              class="rounded-xl border border-base-300 p-[var(--np-card-pad)] np-body"
              role="status"
            >
              {{ workspaceCheckError() ?? 'Checking folder contents…' }}
              @if (workspaceCheckError()) {
                <button
                  ptahButton
                  type="button"
                  size="sm"
                  class="ml-2"
                  (click)="retryWorkspaceCheck()"
                >
                  Retry folder check
                </button>
              }
            </p>
          }
          @if (workspaceEmpty() === false && !confirmedNonEmpty()) {
            <ptah-state-panel
              state="partial"
              title="Folder is not empty"
              body="Starting a new project here may use existing files."
              actionLabel="Continue in this folder"
              (action)="confirmedNonEmpty.set(true)"
            />
          }
        </div>
        <ptah-blueprint-gaps
          [blueprint]="bp"
          [(draft)]="draft"
          [starting]="starting()"
          [blocked]="startBlocked()"
          [error]="actionError()"
          (create)="create()"
          (back)="showPreview()"
        />
      }
    } @else {
      <section
        class="mx-auto max-w-[760px] space-y-[var(--np-space-item)] p-[var(--ptah-page-gutter)]"
        aria-labelledby="blueprint-missing-title"
        data-testid="blueprint-missing"
      >
        <h1 id="blueprint-missing-title" class="np-title" tabindex="-1">
          Blueprint not found
        </h1>
        <p class="np-body text-base-content-muted">
          This blueprint does not exist in this version of Ptah.
        </p>
        <button
          ptahButton
          variant="primary"
          type="button"
          (click)="backToList()"
        >
          See the blueprints
        </button>
      </section>
    }
  `,
})
export class BlueprintFlowPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly store = inject(BlueprintDraftStore);
  private readonly launcher = inject(HarnessChatLauncherService);
  private readonly attachments = inject(ComposerAttachmentsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly params = toSignal(this.route.paramMap, {
    initialValue: this.route.snapshot.paramMap,
  });
  protected readonly blueprint = computed(() => {
    const id = this.params().get('id');
    return id ? getBlueprint(id) : undefined;
  });
  /** The draft of the open blueprint, shared with the store so it survives Back. */
  protected readonly draft = linkedSignal<
    Blueprint | undefined,
    BlueprintDraft
  >({
    source: this.blueprint,
    computation: (bp) =>
      bp ? untracked(this.store.draftFor(bp)) : ({} as BlueprintDraft),
  });

  protected readonly step = signal<FlowStep>('preview');
  protected readonly starting = signal(false);
  protected readonly actionError = signal<string | null>(null);
  protected readonly workspaceEmpty = signal<boolean | null>(null);
  protected readonly workspaceCheckError = signal<string | null>(null);
  protected readonly confirmedNonEmpty = signal(false);
  protected readonly startBlocked = computed(
    () =>
      this.workspaceEmpty() === null ||
      (this.workspaceEmpty() === false && !this.confirmedNonEmpty()),
  );

  private workspaceCheck = 0;
  private lastRoot = this.launcher.workspaceRoot();
  private launch: AbortController | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => this.launch?.abort());
    void this.checkWorkspace(this.lastRoot);
    effect(() => {
      const root = this.launcher.workspaceRoot();
      if (root !== this.lastRoot) {
        this.lastRoot = root;
        this.workspaceEmpty.set(null);
        this.workspaceCheckError.set(null);
        this.confirmedNonEmpty.set(false);
        this.actionError.set(null);
        void this.checkWorkspace(root);
      }
    });
    // Every edit goes back to the store, so leaving the page keeps it.
    effect(() => {
      const bp = this.blueprint();
      const draft = this.draft();
      if (bp) this.store.draftFor(bp).set(draft);
    });
  }

  private async checkWorkspace(root: string): Promise<void> {
    const check = ++this.workspaceCheck;
    this.workspaceCheckError.set(null);
    try {
      const empty = await this.launcher.checkFolderEmpty(root);
      if (!this.destroyRef.destroyed && check === this.workspaceCheck) {
        this.workspaceEmpty.set(empty);
      }
    } catch {
      // degradation-audit: reported - the page offers a retry when the folder check fails.
      if (!this.destroyRef.destroyed && check === this.workspaceCheck) {
        this.workspaceEmpty.set(null);
        this.workspaceCheckError.set('Could not check this folder. Try again.');
      }
    }
  }

  protected retryWorkspaceCheck(): Promise<void> {
    return this.checkWorkspace(this.launcher.workspaceRoot());
  }

  protected showGaps(): void {
    this.actionError.set(null);
    this.step.set('gaps');
    this.focusHeading();
  }

  protected showPreview(): void {
    this.actionError.set(null);
    this.step.set('preview');
    this.focusHeading();
  }

  protected async backToList(): Promise<void> {
    await this.router.navigate([BLUEPRINTS_ROUTE]);
  }

  /** Escape goes one step back and keeps every entry. It never closes a running start. */
  protected onEscape(event: Event): void {
    if (event.defaultPrevented || this.starting()) return;
    event.preventDefault();
    if (this.step() === 'gaps') this.showPreview();
    else void this.backToList();
  }

  /** "Create project": builds the intake from the blueprint and the draft, then starts through the launcher. */
  protected async create(): Promise<void> {
    const bp = this.blueprint();
    if (!bp || this.starting() || this.startBlocked()) return;
    if (this.launcher.workspaceRoot() !== this.lastRoot) return;
    const intake = buildBlueprintIntake(bp, this.draft());
    this.actionError.set(null);
    this.starting.set(true);
    const launch = new AbortController();
    this.launch = launch;
    try {
      await this.launcher.launchNewProject(
        intake,
        this.attachments.snapshotForSend(),
        {
          signal: launch.signal,
          authoredText: intake.what,
        },
      );
      // The project started, so the idea typed on the start page is spent too.
      this.store.clear(bp);
      this.store.startText.set('');
    } catch (cause: unknown) {
      // degradation-audit: reported - a cancelled launch is the user's own Back or
      // page exit, so there is no failure to show. Every other error is shown on the gaps step.
      if (cause instanceof HarnessChatLaunchCancelledError) return;
      if (!this.destroyRef.destroyed) {
        this.actionError.set(
          cause instanceof Error && cause.message
            ? cause.message
            : 'Could not start New Project. Try again.',
        );
      }
    } finally {
      if (this.launch === launch) this.launch = null;
      if (!this.destroyRef.destroyed) this.starting.set(false);
    }
  }

  /** A step change inside this page moves focus to the new heading. */
  private focusHeading(): void {
    afterNextRender(
      {
        write: () =>
          this.host.nativeElement
            .querySelector<HTMLElement>('h1[tabindex="-1"]')
            ?.focus(),
      },
      { injector: this.injector },
    );
  }
}
