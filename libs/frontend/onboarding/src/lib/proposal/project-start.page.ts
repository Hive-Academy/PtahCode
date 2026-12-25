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
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { ArrowRight, FolderPlus, LucideAngularModule } from 'lucide-angular';
import {
  AttachmentTrayComponent,
  ComposerAttachmentsService,
} from '@ptah-extension/chat';
import {
  AppStateManager,
  ClaudeRpcService,
  ModelStateService,
} from '@ptah-extension/core';
import type { ProjectGroup } from '@ptah-extension/shared';
import {
  listBlueprints,
  matchBlueprints,
} from '@ptah-extension/shared/schemas';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahFieldComponent,
  PtahSelectDirective,
  PtahStatePanelComponent,
  PtahTextareaDirective,
} from '@ptah-extension/ui';
import {
  HarnessChatLaunchCancelledError,
  HarnessChatLauncherService,
} from '../launcher/harness-chat-launcher.service';
import { WorkspaceHeaderComponent } from '../shell/workspace-header.component';
import {
  START_EXAMPLES,
  START_TEXT_MAX_CHARS,
  buildIntakeFromFacts,
  groupsFromExtraction,
  isSampleOrEmpty,
  rowsFromExtraction,
  rowsFromText,
  type FactRow,
  type StartExample,
} from './project-start.model';
import { BLUEPRINTS_ROUTE } from './blueprint-registry.component';
import { BlueprintDraftStore } from './blueprint-draft.store';
import { UnderstoodFactsComponent } from './understood-facts.component';

/** Bounds the wait for the host to read the text. */
const EXTRACT_TIMEOUT_MS = 60_000;

/** The host's transport timeout and abort strings carry a method name, which the user must not see. */
const TRANSPORT_FAILURE = /^RPC (timeout|aborted)\b/;

type StartScreen = 'start' | 'facts';

/**
 * The New Project start screen: one box for the user's own words, then a
 * screen that shows what Ptah understood. The classic form stays reachable
 * under "Advanced" for one release.
 */
@Component({
  selector: 'ptah-project-start-page',
  standalone: true,
  imports: [
    FormsModule,
    AttachmentTrayComponent,
    LucideAngularModule,
    PtahAlertComponent,
    PtahButtonDirective,
    PtahFieldComponent,
    PtahSelectDirective,
    PtahStatePanelComponent,
    PtahTextareaDirective,
    UnderstoodFactsComponent,
    WorkspaceHeaderComponent,
  ],
  providers: [ComposerAttachmentsService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (screen() === 'facts') {
      <ptah-understood-facts
        [(rows)]="rows"
        [(groups)]="groups"
        [notice]="factsNotice()"
        [starting]="starting()"
        [blocked]="startBlocked()"
        [error]="actionError()"
        (confirm)="start()"
        (back)="backToText()"
      />
    } @else {
      <section
        class="mx-auto max-w-[760px] space-y-[var(--np-space-item)] p-[var(--ptah-page-gutter)]"
        aria-labelledby="project-start-title"
        data-testid="project-start"
      >
        <header
          class="flex items-center gap-[var(--ptah-gap-heading)] pb-[var(--np-space-group)]"
        >
          <span
            class="flex size-9 shrink-0 items-center justify-center rounded-xl border border-base-300 text-state-need"
            data-glass-surface="tile"
          >
            <lucide-angular
              [img]="icons.folder"
              class="size-5"
              aria-hidden="true"
            />
          </span>
          <div class="np-measure">
            <h1 id="project-start-title" class="np-title" tabindex="-1">
              Start a new project
            </h1>
            <p class="np-body text-base-content-muted">
              Describe what you want in your own words. You choose nothing else
              now.
            </p>
          </div>
        </header>
        <ptah-workspace-header [canSwitch]="true" [compact]="true" />
        @if (workspaceEmpty() === null) {
          <div
            class="rounded-xl border border-base-300 p-[var(--np-card-pad)] np-body"
            role="status"
          >
            @if (workspaceCheckError()) {
              <p>{{ workspaceCheckError() }}</p>
              <button
                ptahButton
                type="button"
                class="mt-2"
                (click)="retryWorkspaceCheck()"
              >
                Retry folder check
              </button>
            } @else {
              Checking folder contents…
            }
          </div>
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
        <form
          class="space-y-[var(--np-space-item)] rounded-[22px] border border-base-300 p-[var(--np-card-pad)]"
          data-glass-surface="content"
          (ngSubmit)="continueWithText()"
          novalidate
        >
          <div>
            <ptah-field
              label="Describe your project"
              appearance="stacked"
              [required]="true"
              [error]="whatError()"
              errorRole="alert"
            >
              <textarea
                #whatBox
                id="project-start-what"
                name="what"
                ptahTextarea
                class="w-full [--ptah-field-textarea-min-h:160px]"
                placeholder="Example: a paid community where creators run their own spaces and members subscribe. We want to launch in three months."
                [attr.maxlength]="textMax"
                [ngModel]="what()"
                (ngModelChange)="setWhat($event)"
                (paste)="attachments.onPaste($event)"
                (dragover)="$event.preventDefault()"
                (drop)="attachments.onDrop($event)"
                aria-describedby="project-start-attachments project-start-files-note"
              ></textarea>
            </ptah-field>
            <div
              id="project-start-attachments"
              class="mt-2 flex flex-wrap items-center gap-2 np-meta text-base-content-muted"
            >
              <button
                ptahButton
                size="sm"
                type="button"
                (click)="attachments.pickFiles()"
              >
                Add files
              </button>
              <span>or paste or drop screenshots and briefs into the box</span>
            </div>
            <ptah-attachment-tray [showPickButtons]="false" />
            <p
              id="project-start-files-note"
              class="mt-1 np-meta np-measure text-base-content-muted"
              data-testid="files-note"
            >
              Attached files are not read to find facts. Ptah looks at them
              after you start. Attachments are not saved if you leave this page.
            </p>
          </div>
          <div class="np-body" data-testid="blueprint-entry">
            or
            <button
              ptahButton
              variant="link"
              type="button"
              [noPadding]="true"
              data-testid="start-from-blueprint"
              (click)="openBlueprints()"
            >
              start from a blueprint
            </button>
            <span class="text-base-content-muted">
              (a ready starting plan for a common kind of product)
            </span>
          </div>
          @if (blueprintOffers().length > 0) {
            <section
              class="space-y-2 rounded-[14px] border border-base-300 p-[var(--np-card-pad)]"
              data-glass-surface="tile"
              aria-labelledby="blueprint-offer-title"
              data-testid="blueprint-offer"
            >
              <h2 id="blueprint-offer-title" class="m-0 np-item-title">
                A blueprint may fit your text
              </h2>
              @for (offer of blueprintOffers(); track offer.id) {
                <p class="m-0 flex flex-wrap items-center gap-2 np-body">
                  <span>{{ offer.title }}</span>
                  <button
                    ptahButton
                    size="sm"
                    type="button"
                    [attr.data-testid]="'offer-' + offer.id"
                    [attr.aria-label]="'Look at the blueprint: ' + offer.title"
                    (click)="openBlueprint(offer.id)"
                  >
                    Look at it
                  </button>
                </p>
              }
              <p class="m-0 np-meta text-base-content-muted">
                This is only an offer. Nothing is chosen for you, and your text
                stays here.
              </p>
            </section>
          }
          @if (showExamples()) {
            <div
              class="flex flex-wrap items-center gap-2"
              role="group"
              aria-label="Examples. Optional."
            >
              <span class="np-body text-base-content-muted">Examples:</span>
              @for (example of examples; track example.id) {
                <button
                  ptahButton
                  size="sm"
                  type="button"
                  (click)="useExample(example)"
                >
                  {{ example.label }}
                </button>
              }
            </div>
          }
          @if (exampleLoaded()) {
            <p class="np-body text-base-content-muted" role="status">
              This is sample text. Replace it with your own.
            </p>
          }
          @if (extractFailure(); as failure) {
            <ptah-alert
              tone="error"
              live="assertive"
              data-testid="extract-error"
            >
              Ptah could not read your text for facts. {{ failure }}
              <div alertAction class="flex flex-wrap items-center gap-2">
                <button
                  ptahButton
                  type="button"
                  size="sm"
                  (click)="continueWithText()"
                >
                  Try again
                </button>
                <button
                  ptahButton
                  type="button"
                  size="sm"
                  variant="primary"
                  (click)="continueWithMyTextOnly()"
                >
                  Continue with my text only
                </button>
              </div>
            </ptah-alert>
          }
          <details
            class="rounded-[14px] border border-base-300 p-[var(--np-card-pad)]"
            data-glass-surface="tile"
            data-testid="advanced"
            (toggle)="onAdvancedToggle($event)"
          >
            <summary class="cursor-pointer np-item-title">
              Advanced: provider, model, classic form
            </summary>
            <div class="mt-2 space-y-2" data-testid="model-section">
              @if (!modelState.isLoaded()) {
                <p class="np-body text-base-content-muted" role="status">
                  Loading models…
                </p>
              } @else if (modelState.availableModels().length === 0) {
                <p
                  class="np-body text-base-content-muted"
                  role="status"
                  data-testid="no-models"
                >
                  No models are available for your current provider. Choose a
                  provider and sign in in Settings.
                </p>
              } @else {
                <ptah-field
                  label="Model"
                  appearance="stacked"
                  hint="This model is used for all your Ptah sessions, not only this project."
                >
                  <select
                    ptahSelect
                    class="w-full"
                    data-testid="model-select"
                    [disabled]="modelState.isPending()"
                    (change)="onModelChange($event)"
                  >
                    @for (
                      model of modelState.availableModels();
                      track model.id
                    ) {
                      <option
                        [value]="model.id"
                        [selected]="model.id === modelState.currentModel()"
                      >
                        {{ model.name }}
                      </option>
                    }
                  </select>
                </ptah-field>
              }
              @if (modelError(); as failure) {
                <ptah-alert
                  tone="error"
                  live="assertive"
                  data-testid="model-error"
                >
                  {{ failure }}
                </ptah-alert>
              }
              <p class="np-body text-base-content-muted">
                Changing the provider ends running chat sessions.
                <button
                  ptahButton
                  variant="link"
                  type="button"
                  [noPadding]="true"
                  data-testid="open-settings"
                  (click)="openSettings()"
                >
                  Change provider in Settings
                </button>
              </p>
            </div>
            <button
              ptahButton
              variant="link"
              type="button"
              class="mt-2"
              (click)="openClassic()"
            >
              Use the classic form instead
            </button>
          </details>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <button ptahButton variant="ghost" type="button" (click)="back()">
              Back
            </button>
            <div class="flex flex-wrap items-center gap-3">
              <span
                class="np-body text-base-content-muted"
                role="status"
                data-testid="start-hint"
                >{{ hint() }}</span
              >
              <button
                ptahButton
                variant="primary"
                type="submit"
                [busy]="extracting()"
                [disabled]="startBlocked()"
              >
                {{
                  extracting() ? 'Reading your text…' : 'Continue with my text'
                }}
                <lucide-angular
                  [img]="icons.next"
                  class="size-4"
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
        </form>
      </section>
    }
  `,
})
export class ProjectStartPage {
  protected readonly icons = { folder: FolderPlus, next: ArrowRight };
  protected readonly examples = START_EXAMPLES;
  protected readonly textMax = START_TEXT_MAX_CHARS;
  readonly attachments = inject(ComposerAttachmentsService);
  protected readonly launcher = inject(HarnessChatLauncherService);
  private readonly rpc = inject(ClaudeRpcService);
  protected readonly modelState = inject(ModelStateService);
  private readonly appState = inject(AppStateManager);
  private readonly router = inject(Router);
  private readonly drafts = inject(BlueprintDraftStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly whatBox =
    viewChild<ElementRef<HTMLTextAreaElement>>('whatBox');

  readonly screen = signal<StartScreen>('start');
  readonly what = signal('');
  readonly submitted = signal(false);
  readonly exampleLoaded = signal(false);
  readonly extracting = signal(false);
  readonly extractFailure = signal<string | null>(null);
  readonly factsNotice = signal<string | null>(null);
  readonly rows = signal<FactRow[]>([]);
  readonly groups = signal<ProjectGroup[]>([]);
  readonly starting = signal(false);
  readonly actionError = signal<string | null>(null);
  readonly workspaceEmpty = signal<boolean | null>(null);
  readonly workspaceCheckError = signal<string | null>(null);
  readonly confirmedNonEmpty = signal(false);
  readonly modelError = signal<string | null>(null);

  readonly whatError = computed(() =>
    this.submitted() && !this.what().trim()
      ? 'Describe your project to continue.'
      : null,
  );
  /** Blueprints whose hint words (two or more) appear in the text. An offer only: it is never applied. */
  readonly blueprintOffers = computed(() => {
    const ids = new Set(
      matchBlueprints(this.what())
        .filter((match) => match.hints.length >= 2)
        .map((match) => match.id),
    );
    return ids.size === 0
      ? []
      : listBlueprints().filter((summary) => ids.has(summary.id));
  });
  readonly showExamples = computed(() => isSampleOrEmpty(this.what()));
  readonly hint = computed(() =>
    this.extracting()
      ? 'Ptah is reading your text.'
      : 'Ptah reads your text first. You confirm what it understood.',
  );
  /** The folder is still being checked, needs confirmation, or a file is still being read. */
  readonly startBlocked = computed(
    () =>
      this.workspaceEmpty() === null ||
      (this.workspaceEmpty() === false && !this.confirmedNonEmpty()) ||
      this.attachments.pendingReads() > 0,
  );

  private workspaceCheck = 0;
  private lastRoot = this.launcher.workspaceRoot();
  /** Cancels a pending extraction or launch when the user leaves this page. */
  private extraction: AbortController | null = null;
  private launch: AbortController | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.extraction?.abort();
      this.launch?.abort();
    });
    // Back from the blueprint list: the text the user typed before leaving.
    const kept = this.drafts.startText();
    if (kept) this.setWhat(kept);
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

  retryWorkspaceCheck(): Promise<void> {
    return this.checkWorkspace(this.launcher.workspaceRoot());
  }

  setWhat(value: string): void {
    // A running read belongs to the old text. Typing cancels it, so the facts
    // the user confirms always come from the text that start() sends.
    if (value !== this.what()) this.cancelExtraction();
    this.what.set(value);
    this.drafts.startText.set(value);
    this.extractFailure.set(null);
    this.exampleLoaded.set(
      START_EXAMPLES.some((example) => example.text === value.trim()),
    );
  }

  protected useExample(example: StartExample): void {
    this.setWhat(example.text);
  }

  /** "Continue with my text": read the text for facts, then show what was understood. */
  async continueWithText(): Promise<void> {
    if (this.startBlocked() || this.extracting()) return;
    this.submitted.set(true);
    const text = this.what().trim();
    if (!text) {
      this.focusWhatBox();
      return;
    }
    this.extractFailure.set(null);
    this.extracting.set(true);
    const controller = new AbortController();
    this.extraction = controller;
    try {
      const result = await this.rpc.call(
        'harness:extract-facts',
        { text },
        { timeout: EXTRACT_TIMEOUT_MS, signal: controller.signal },
      );
      if (controller.signal.aborted || this.destroyRef.destroyed) return;
      if (!result.isSuccess() || !result.data) {
        this.extractFailure.set(
          !result.error
            ? 'The request did not finish. Try again.'
            : TRANSPORT_FAILURE.test(result.error)
              ? 'The request took too long. Try again.'
              : result.error,
        );
        return;
      }
      if (!result.data.success) {
        this.extractFailure.set(result.data.error);
        return;
      }
      this.rows.set(rowsFromExtraction(result.data.facts));
      this.groups.set(groupsFromExtraction(result.data.groups));
      this.showFacts(null);
    } finally {
      // A cancelled read must not clear the state of a newer one.
      if (this.extraction === controller) {
        this.extraction = null;
        if (!this.destroyRef.destroyed) this.extracting.set(false);
      }
    }
  }

  private cancelExtraction(): void {
    if (!this.extraction) return;
    this.extraction.abort();
    this.extraction = null;
    this.extracting.set(false);
  }

  /** The way out when reading failed: the user's own text is the only fact. */
  continueWithMyTextOnly(): void {
    this.rows.set(rowsFromText(this.what()));
    this.groups.set([]);
    this.showFacts(
      'Ptah did not read your text for facts. Your text is kept as it is. Add the facts you know, or leave them unknown.',
    );
  }

  backToText(): void {
    this.actionError.set(null);
    this.screen.set('start');
    this.focusHeading();
  }

  private showFacts(notice: string | null): void {
    this.factsNotice.set(notice);
    this.actionError.set(null);
    this.extractFailure.set(null);
    this.screen.set('facts');
    this.focusHeading();
  }

  /** "Looks right, start": the user confirmed the facts, so this builds the intake and launches. */
  async start(): Promise<void> {
    if (this.starting() || this.startBlocked()) return;
    if (this.launcher.workspaceRoot() !== this.lastRoot) return;
    const intake = buildIntakeFromFacts(
      this.what(),
      this.rows(),
      this.groups(),
    );
    this.actionError.set(null);
    this.starting.set(true);
    const snapshot = this.attachments.snapshotForSend();
    const launch = new AbortController();
    this.launch = launch;
    try {
      await this.launcher.launchNewProject(intake, snapshot, {
        signal: launch.signal,
        authoredText: intake.what,
      });
      this.drafts.startText.set('');
    } catch (cause: unknown) {
      // degradation-audit: reported - a cancelled launch is the user's own Back or
      // page exit, so there is no failure to show. Every other error is shown on the facts screen.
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

  /** Loads the model list the first time the user opens "Advanced". */
  protected onAdvancedToggle(event: Event): void {
    const details = event.currentTarget as HTMLDetailsElement;
    if (details.open && !this.modelState.isLoaded()) {
      void this.modelState.refreshModels();
    }
  }

  /** One change calls `switchModel` once. A failed switch keeps the old model and says so. */
  protected async onModelChange(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const model = select.value;
    if (!model || model === this.modelState.currentModel()) return;
    this.modelError.set(null);
    try {
      await this.modelState.switchModel(model);
    } catch {
      // degradation-audit: reported - the failure is shown below the list and the old model stays.
    }
    if (this.destroyRef.destroyed) return;
    // The service rolls the model back on failure; the native list must follow.
    select.value = this.modelState.currentModel();
    if (this.modelState.currentModel() !== model) {
      this.modelError.set(
        'Could not change the model. Your previous model is still selected.',
      );
    }
  }

  protected openSettings(): void {
    this.appState.openSettingsTab('providers');
  }

  async openBlueprints(): Promise<void> {
    await this.router.navigate([BLUEPRINTS_ROUTE]);
  }

  async openBlueprint(id: string): Promise<void> {
    await this.router.navigate([BLUEPRINTS_ROUTE, id]);
  }

  async openClassic(): Promise<void> {
    await this.router.navigate(['/onboarding/new-project/classic']);
  }

  async back(): Promise<void> {
    this.cancelExtraction();
    this.drafts.startText.set('');
    await this.router.navigate(['/onboarding']);
  }

  private focusWhatBox(): void {
    afterNextRender(
      { write: () => this.whatBox()?.nativeElement.focus() },
      { injector: this.injector },
    );
    this.whatBox()?.nativeElement.focus();
  }

  /** A screen change inside this page moves focus to the new heading. */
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
