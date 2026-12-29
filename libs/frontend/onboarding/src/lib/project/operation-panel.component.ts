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
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type {
  GithubFailureCode,
  GithubOperationSnapshot,
  GithubRepositorySummary,
} from '@ptah-extension/shared';
import { BrandMarkComponent, PtahButtonDirective } from '@ptah-extension/ui';
import {
  CircleCheck,
  CircleDashed,
  ExternalLink,
  Folder,
  FolderGit2,
  FolderOpen,
  LoaderCircle,
  LucideAngularModule,
  Pencil,
  RefreshCw,
} from 'lucide-angular';

import { StepActionDirective, findStepControl } from '../ready/step-actions';

export type OperationAction =
  | 'cancel'
  | 'retry-stop'
  | 'clone-again'
  | 'choose-place'
  | 'show-folder'
  /** Open the finished copy of this operation. */
  | 'open'
  /** Open the folder that was already at the target path. */
  | 'open-existing'
  /** Show the form again with `failure.repository` and `failure.childPath`. */
  | 'review-target'
  | 'leave'
  | 'change-repository'
  | 'sign-in'
  | 'check-github'
  | 'view-github'
  | 'clone-instead'
  | 'back-to-form'
  | 'review'
  | 'dismiss';
interface OperationButton {
  readonly label: string;
  readonly action: OperationAction;
  /** Complete accessible name. Default: the label and the repository. */
  readonly name?: string;
}
interface OperationView {
  readonly heading: string;
  readonly message: string;
  readonly actions: readonly OperationButton[];
  readonly busy?: boolean;
  readonly error?: boolean;
  /** The heading or the message only names what the rest of the card shows. */
  readonly headingHidden?: boolean;
  readonly messageHidden?: boolean;
  readonly stages?: boolean;
  /** The message names repository and path itself. */
  readonly compact?: boolean;
  /** The opened repository: the projected Git access panel announces this state. */
  readonly opened?: boolean;
  readonly saveIn?: boolean;
}

/** The host refuses these while another install, sign-in or operation runs. */
const BLOCKED_WHILE_BUSY: ReadonlySet<OperationAction> = new Set([
  'clone-again',
  'check-github',
  'sign-in',
]);
const SETTLED_ACCESS: ReadonlySet<GithubOperationSnapshot['access']> = new Set([
  'verified',
  'read-only',
  'empty',
  'declined',
]);
const LEAVE = { label: 'Leave it for now', action: 'leave' } as const;
const CHOOSE_PLACE = {
  label: 'Choose another place',
  action: 'choose-place',
} as const;
const SIGN_IN = { label: 'Sign in again', action: 'sign-in' } as const;
const CLONE_AGAIN = { label: 'Clone again', action: 'clone-again' } as const;
const VIEW = { label: 'View on GitHub', action: 'view-github' } as const;
const SHOW_FOLDER = { label: 'Show folder', action: 'show-folder' } as const;
const BACK = { label: 'Back to the form', action: 'back-to-form' } as const;
const CHANGE = {
  label: 'Change repository',
  action: 'change-repository',
} as const;

/** One sentence for each cause that the host proves. Other codes add no claim. */
const REASONS: Partial<Record<GithubFailureCode, string>> = {
  network: 'Ptah could not reach GitHub.',
  timeout: 'GitHub did not answer in time.',
  'signed-out': 'You are signed out of GitHub.',
  'identity-changed': 'The GitHub account or repository changed.',
  'rate-limited': 'GitHub limits requests now. Try again later.',
  'git-missing': 'Ptah could not use Git.',
  'gh-missing': 'Ptah could not use GitHub CLI.',
  'destination-expired': 'Choose a folder.',
  'destination-not-writable': 'Choose a writable folder.',
  'path-too-long': 'The path is too long.',
  'disk-full': 'Not enough disk space.',
  'invalid-name': "This name can't be used on this computer.",
  'name-taken': 'You already have a repository with this name.',
  'visibility-forbidden':
    'This organization does not allow public repositories.',
  'owner-denied':
    "You can't create repositories in this organization. Choose another owner.",
};
const PLACE_CODES: ReadonlySet<GithubFailureCode | undefined> = new Set([
  'destination-expired',
  'destination-not-writable',
  'path-too-long',
  'disk-full',
  'target-exists',
]);
const RETRY_CODES: ReadonlySet<GithubFailureCode | undefined> = new Set([
  'network',
  'timeout',
  'rate-limited',
]);

@Component({
  selector: 'ptah-operation-panel',
  standalone: true,
  imports: [
    BrandMarkComponent,
    LucideAngularModule,
    NgTemplateOutlet,
    PtahButtonDirective,
    StepActionDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="ptah-card"
      data-glass-surface="content"
      [attr.aria-labelledby]="headingId"
    >
      <h2 [id]="headingId" tabindex="-1" [class.sr-only]="view().headingHidden">
        {{ view().heading }}
      </h2>
      @if (!view().compact) {
        <p class="context">
          <ptah-brand-mark brandSlug="github" label="GitHub" size="sm" />
          {{ repository() }} in
          <code [title]="operation().childPath">{{
            operation().childPath
          }}</code>
        </p>
      }
      @if (view().stages) {
        <ol class="stages" aria-label="Progress">
          @for (stage of stages(); track stage.label) {
            <li [class.waiting]="stage.state === 'waiting'">
              @switch (stage.state) {
                @case ('done') {
                  <lucide-angular [img]="doneIcon" aria-hidden="true" />
                }
                @case ('in progress') {
                  <lucide-angular
                    class="motion-safe:animate-spin"
                    [img]="busyIcon"
                    aria-hidden="true"
                  />
                }
                @default {
                  <lucide-angular [img]="waitingIcon" aria-hidden="true" />
                }
              }
              <span
                >{{ stage.label
                }}<span class="sr-only">, {{ stage.state }}</span></span
              >
            </li>
          }
        </ol>
      }
      @if (!view().opened) {
        <p
          data-testid="operation-live"
          tabindex="-1"
          [class.sr-only]="view().messageHidden"
          [class.status]="view().busy"
          [class.warn]="view().error"
          [attr.role]="view().error ? 'alert' : 'status'"
        >
          {{ view().message }}
        </p>
      } @else if (operation().empty && operation().access !== 'empty') {
        <!-- With access "empty" the Git access panel shows this sentence. -->
        <p>Empty repository. Git worktrees need a first commit.</p>
      }
      @if (refusal(); as text) {
        <p class="warn" role="alert">{{ text }}</p>
      }
      @if (view().busy) {
        <div
          class="progress"
          role="progressbar"
          [attr.aria-label]="view().heading"
          [attr.aria-valuenow]="progress()?.percent"
          [attr.aria-valuemin]="progress() ? 0 : null"
          [attr.aria-valuemax]="progress() ? 100 : null"
        >
          <span
            [class.known]="progress()"
            [style.width.%]="progress()?.percent"
          ></span>
        </div>
        @if (elapsed(); as time) {
          <!-- Changes each second, so no live region. -->
          <p class="counter" data-testid="clone-counter">
            <span>{{ progressText() }}</span
            ><span>{{ time }}</span>
          </p>
        }
      }
      @if (view().saveIn) {
        <div class="save-in">
          <lucide-angular [img]="folderIcon" aria-hidden="true" />
          <span
            >Save in
            @if (clonePath(); as path) {
              <code [title]="path">{{ path }}</code>
            }
          </span>
          <button
            ptahButton
            size="xs"
            type="button"
            data-action="choose-place"
            [variant]="clonePath() ? 'ghost' : 'secondary'"
            [attr.aria-label]="
              (clonePath() ? 'Change folder' : 'Choose folder') +
              ' for ' +
              repository()
            "
            [title]="
              clonePath() ? 'Change the folder to save in' : 'Choose folder'
            "
            (click)="action.emit('choose-place')"
          >
            @if (clonePath()) {
              <lucide-angular [img]="pencilIcon" aria-hidden="true" />
            } @else {
              Choose folder
            }
          </button>
        </div>
      }
      @if (view().actions.length) {
        <ng-template #button let-item let-first="first">
          <button
            ptahButton
            type="button"
            [attr.data-action]="item.action"
            [variant]="first && !view().busy ? 'primary' : 'ghost'"
            [busy]="busy() && blockedWhileBusy.has(item.action)"
            [attr.aria-label]="item.name ?? item.label + ' for ' + repository()"
            (click)="action.emit(item.action)"
          >
            @if (actionIcon(item.action); as icon) {
              <lucide-angular [img]="icon" aria-hidden="true" />
            }
            {{ item.label }}
          </button>
        </ng-template>
        <div class="actions">
          <ng-container *ptahStepAction="'primary'; inline: deferred()">
            <ng-container
              [ngTemplateOutlet]="button"
              [ngTemplateOutletContext]="{
                $implicit: view().actions[0],
                first: true,
              }"
            />
          </ng-container>
          <ng-container *ptahStepAction="'secondary'; inline: deferred()">
            @for (item of view().actions.slice(1); track item.action) {
              <ng-container
                [ngTemplateOutlet]="button"
                [ngTemplateOutletContext]="{ $implicit: item, first: false }"
              />
            }
          </ng-container>
        </div>
      }
      <!-- Only the opened repository has a Git access state, so only one panel announces. -->
      @if (showsAccess()) {
        <ng-content />
      }
    </section>
  `,
  styles: `
    lucide-angular {
      width: var(--ptah-icon-sm);
      height: var(--ptah-icon-sm);
    }
    :host {
      display: block;
      min-width: 0;
    }
    section {
      display: grid;
      gap: var(--ptah-space-3);
      padding: var(--ptah-space-4);
    }
    h2,
    p {
      margin: 0;
      font-size: var(--ptah-text-body-size);
      line-height: var(--ptah-text-body-leading);
      overflow-wrap: anywhere;
    }
    h2 {
      font-weight: 600;
    }
    .status,
    .context {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--ptah-space-1);
    }
    .context,
    code {
      font-size: var(--ptah-text-label-size);
      line-height: var(--ptah-text-label-leading);
    }
    code {
      font-family: var(--ptah-font-mono);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--ptah-space-2);
    }
    .stages {
      display: flex;
      flex-wrap: wrap;
      gap: var(--ptah-space-4);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .stages li,
    .save-in {
      display: flex;
      align-items: center;
      gap: var(--ptah-space-2);
      font-size: var(--ptah-text-label-size);
      line-height: var(--ptah-text-label-leading);
    }
    .stages .waiting {
      color: oklch(var(--bcm));
    }
    .save-in {
      padding: var(--ptah-space-2) var(--ptah-space-3);
      background: oklch(var(--b2));
      border: 1px solid oklch(var(--b3));
      border-radius: var(--ptah-radius-control);
    }
    .save-in > span {
      flex: 1;
      min-width: 0;
    }
    .warn {
      color: var(--ptah-state-warn);
    }
    .progress {
      overflow: hidden;
      height: var(--ptah-space-1);
      background: oklch(var(--b3));
      border-radius: var(--ptah-radius-pill);
    }
    .counter {
      display: flex;
      justify-content: space-between;
      gap: var(--ptah-space-3);
      font-size: var(--ptah-text-label-size);
      line-height: var(--ptah-text-label-leading);
      font-variant-numeric: tabular-nums;
      color: oklch(var(--bcm));
    }
    .actions:empty {
      display: none;
    }
    .progress .known {
      animation: none;
      transition: width 0.3s ease-out;
    }
    .progress span {
      display: block;
      width: 40%;
      height: 100%;
      background: oklch(var(--p));
      animation: progress 1.4s ease-in-out infinite alternate;
    }
    @keyframes progress {
      from {
        transform: translateX(0);
      }
      to {
        transform: translateX(150%);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .progress span {
        animation: none;
      }
    }
  `,
})
export class OperationPanelComponent {
  private static nextId = 0;
  protected readonly headingId = `project-operation-${OperationPanelComponent.nextId++}`;
  public readonly operation = input.required<GithubOperationSnapshot>();
  public readonly opening = input(false);
  public readonly openFailed = input(false);
  public readonly currentFolder = input<string>();
  public readonly deferred = input(false);
  /** The snapshot has no visibility. Without a value the text does not name one. */
  public readonly visibility = input<GithubRepositorySummary['visibility']>();
  /**
   * Full path for "Clone again" after a creation. Undefined: the path of the
   * operation, if it can still be used. Null: the user must choose a folder.
   */
  public readonly savePath = input<string | null>();
  /** `GithubSetupState.busy`: actions that the host would refuse keep the focus but do not start. */
  public readonly busy = input(false);
  /** Text for a request that the host refused. The parent clears it. */
  public readonly refusal = input<string | null>(null);
  public readonly action = output<OperationAction>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  protected readonly blockedWhileBusy = BLOCKED_WHILE_BUSY;
  protected readonly doneIcon = CircleCheck;
  protected readonly busyIcon = LoaderCircle;
  protected readonly waitingIcon = CircleDashed;
  protected readonly folderIcon = Folder;
  protected readonly pencilIcon = Pencil;
  protected actionIcon(action: OperationAction) {
    switch (action) {
      case 'open':
      case 'open-existing':
      case 'show-folder':
        return FolderOpen;
      case 'clone-again':
      case 'clone-instead':
        return FolderGit2;
      case 'check-github':
      case 'retry-stop':
        return RefreshCw;
      case 'view-github':
        return ExternalLink;
      default:
        return null;
    }
  }

  private readonly now = signal(Date.now());
  /** The page makes the Git access panel only when this is true. Its buttons are in the footer. */
  public readonly showsAccess = computed(() => !!this.view().opened);
  protected readonly progress = computed(
    () => (!this.opening() && this.operation().cloneProgress) || null,
  );
  protected readonly progressText = computed(() => {
    const progress = this.progress();
    if (!progress) return 'Starting the download';
    const phase = {
      receiving: 'Downloading',
      resolving: 'Processing',
      checkout: 'Writing files',
    }[progress.phase];
    return `${phase} ${progress.percent}%${progress.received ? ` (${progress.received})` : ''}`;
  });
  private readonly counting = computed(
    () => this.operation().cloneStartedAt !== undefined,
  );
  /** Time since the clone started, as m:ss. */
  protected readonly elapsed = computed(() => {
    const start = this.operation().cloneStartedAt;
    if (start === undefined) return null;
    const seconds = Math.max(0, Math.floor((this.now() - start) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  });

  public constructor() {
    effect((onCleanup) => {
      if (!this.counting()) return;
      this.now.set(Date.now());
      const timer = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(timer));
    });
  }

  protected readonly repository = computed(
    () =>
      `${this.operation().repository.owner}/${this.operation().repository.name}`,
  );
  protected readonly clonePath = computed(() => {
    const chosen = this.savePath();
    if (chosen !== undefined) return chosen;
    const op = this.operation();
    // The host refuses these paths, so they are not a proposal for a new copy.
    return PLACE_CODES.has(op.failure?.code) && op.failure?.code !== 'disk-full'
      ? null
      : op.childPath || null;
  });
  protected readonly stages = computed(() => {
    const op = this.operation();
    const current = this.opening() ? 2 : op.stage === 'clone' ? 1 : 0;
    return [
      op.kind === 'create' ? 'Create on GitHub' : 'Check repository',
      'Clone',
      'Open',
    ].map((label, index) => ({
      label,
      state:
        index < current
          ? 'done'
          : index === current
            ? 'in progress'
            : 'waiting',
    }));
  });

  /** Running work first, then the facts that the snapshot proves, then the failure code. */
  protected readonly view = computed<OperationView>(() => {
    const op = this.operation();
    if (this.opening())
      return {
        heading: 'Opening folder',
        message: `Opening ${this.openingPath(op)}...`,
        busy: true,
        stages: op.state === 'succeeded',
        actions: [],
      };
    if (
      op.state === 'running' ||
      op.state === 'cancelling' ||
      op.state === 'stop-failed'
    )
      return this.workView(op);
    if (this.deferred()) return this.deferredView(op);
    if (op.state === 'succeeded')
      return op.opened
        ? {
            heading: `${op.repository.name} is open`,
            message: '',
            opened: true,
            actions: [],
          }
        : {
            heading: 'Copied, not open',
            message: `The files are in ${op.childPath}. ${this.openFailed() ? "Ptah couldn't open the folder. " : ''}${this.currentFolder() ? this.currentFolder() + ' is still open.' : ''}`,
            error: this.openFailed(),
            actions: [this.openAction(), LEAVE],
          };
    if (op.failure?.code === 'target-changed') return this.changedView(op);
    if (op.remote?.createdByPtah) return this.createdView(op);
    if (op.state === 'unconfirmed' || op.failure?.code === 'create-unconfirmed')
      return this.unconfirmedView(op);
    return op.kind === 'create'
      ? this.notCreatedView(op)
      : this.notCopiedView(op);
  });

  /** Moves the focus to the result heading after the next render. */
  public focusHeading(): void {
    this.focusAfterRender('h2');
  }

  /** Moves the focus to this action, else to the first one, else to the heading. */
  public focusAction(action?: OperationAction): void {
    this.focusAfterRender(
      ...(action ? [`[data-action="${action}"]`] : []),
      '.actions [data-action]',
      '[data-action]',
      'h2',
    );
  }

  private focusAfterRender(...selectors: readonly string[]): void {
    afterNextRender(
      () => {
        for (const selector of selectors) {
          const target = findStepControl(this.host.nativeElement, selector);
          if (target) return target.focus();
        }
      },
      { injector: this.injector },
    );
  }

  private openingPath(op: GithubOperationSnapshot): string {
    return op.state === 'succeeded'
      ? op.childPath
      : (op.failure?.childPath ?? op.childPath);
  }

  private openAction(): OperationButton {
    return {
      label: this.openFailed() ? 'Open again' : 'Open it',
      action: 'open',
    };
  }

  /** What is left on this computer. Empty when the host keeps nothing. */
  private left(op: GithubOperationSnapshot): string {
    return op.retainedPath
      ? ` Some files are still in ${op.retainedPath}.`
      : '';
  }

  private workView(op: GithubOperationSnapshot): OperationView {
    const verb = op.kind === 'create' ? 'Creating' : 'Cloning';
    const title = `${verb} ${this.repository()}`;
    const detached = this.deferred();
    const frame = {
      heading: detached ? 'Running operation' : title,
      headingHidden: detached,
      compact: detached,
    };
    if (op.state === 'stop-failed') {
      const path =
        op.retainedPath ?? (op.stage === 'clone' ? op.childPath : null);
      return {
        ...frame,
        message: `Ptah could not stop it. Work may still be running${path ? ' in ' + path : ''}.`,
        error: true,
        actions: [{ label: 'Try to stop again', action: 'retry-stop' }],
      };
    }
    if (op.state === 'cancelling')
      return {
        ...frame,
        message: 'Stopping...',
        busy: true,
        stages: !detached,
        actions: [],
      };
    return {
      ...frame,
      message: detached
        ? `${title}. It will not open by itself.`
        : (this.stages().find((stage) => stage.state === 'in progress')
            ?.label ?? ''),
      messageHidden: !detached,
      busy: true,
      stages: !detached,
      actions: [
        {
          label: 'Cancel',
          action: 'cancel',
          name: `Cancel ${verb.toLowerCase()} ${op.repository.name}`,
        },
      ],
    };
  }

  private deferredView(op: GithubOperationSnapshot): OperationView {
    const repository = this.repository();
    if (op.opened && !SETTLED_ACCESS.has(op.access))
      return {
        heading: 'Git access not settled',
        headingHidden: true,
        compact: true,
        message: `${repository} in ${op.childPath}: Git access is not settled.`,
        actions: [
          {
            label: 'Review',
            action: 'review',
            name: `Review Git access for ${op.repository.name}`,
          },
        ],
      };
    const copied = op.state === 'succeeded' && !op.opened;
    return {
      heading: 'Last operation',
      headingHidden: true,
      compact: true,
      message: this.deferredMessage(op),
      error: copied && this.openFailed(),
      actions: [
        copied ? this.openAction() : { label: 'Review', action: 'review' },
        {
          label: 'Dismiss',
          action: 'dismiss',
          name: `Dismiss this result for ${repository}`,
        },
      ],
    };
  }

  private deferredMessage(op: GithubOperationSnapshot): string {
    const repository = this.repository();
    if (op.state === 'succeeded')
      return op.opened
        ? `${repository} was copied to ${op.childPath} and opened.`
        : `${repository} is copied to ${op.childPath}. It is not open.${this.openFailed() ? " Ptah couldn't open the folder." : ''}`;
    if (op.remote)
      return `${repository} is on GitHub, not copied to ${op.childPath}.${this.left(op)}`;
    if (op.state === 'unconfirmed')
      return op.createCheck === 'retry-allowed'
        ? `GitHub has no ${repository}.`
        : `${repository} may exist on GitHub. Ptah could not confirm it. Chosen folder: ${op.childPath}.`;
    if (op.kind === 'create')
      return `Ptah did not create ${repository}.${this.left(op)}`;
    return `${repository} was not ${op.retainedPath ? 'fully ' : ''}copied to ${op.childPath}.${this.left(op)}`;
  }

  /** The start was refused because GitHub has another name or case for this repository. */
  private changedView(op: GithubOperationSnapshot): OperationView {
    const target = op.failure?.repository;
    const path = op.failure?.childPath;
    const created = op.remote?.createdByPtah === true;
    return {
      heading: 'The target changed',
      message: `${created ? `${this.createdText()} ` : ''}${
        target && path
          ? `The target changed to ${target.owner}/${target.name} in ${path}.`
          : 'The target changed.'
      } Nothing was copied.${created ? ' Ptah will not create it again.' : ''}`,
      error: true,
      // "Clone again" repeats the old name, which ends in this state again.
      actions: [
        ...(target && path
          ? [
              {
                label: 'Review the new target',
                action: 'review-target',
              } as const,
            ]
          : []),
        CHANGE,
        ...(created ? [VIEW, LEAVE] : []),
      ],
    };
  }

  private createdText(): string {
    const visibility = this.visibility();
    return `${this.repository()} was created${visibility ? ` (${visibility})` : ''}.`;
  }

  /** Ptah created the repository: no result may hide this or offer to create it again. */
  private createdView(op: GithubOperationSnapshot): OperationView {
    const code = op.failure?.code;
    const outcome =
      op.state === 'cancelled'
        ? 'The copy was cancelled.'
        : op.state === 'unconfirmed'
          ? 'The copy did not start.'
          : 'The copy failed.';
    const reason =
      code === 'target-exists'
        ? `Ptah did not change ${op.failure?.childPath ?? op.childPath}.`
        : code === 'no-access'
          ? `Can't access ${this.repository()}.`
          : code
            ? (REASONS[code] ?? '')
            : '';
    return {
      heading: 'On GitHub, not on this computer',
      message: `${this.createdText()} ${outcome}${reason && ' ' + reason}${this.left(op)} Ptah will not create it again.`,
      error: op.state === 'failed',
      saveIn: true,
      actions: [
        ...(code === 'no-access' ||
        code === 'signed-out' ||
        code === 'identity-changed'
          ? [SIGN_IN]
          : []),
        // A new copy never starts without a folder.
        ...(this.clonePath() ? [CLONE_AGAIN] : []),
        VIEW,
        ...(op.retainedPath ? [SHOW_FOLDER] : []),
        LEAVE,
      ],
    };
  }

  private notCreatedView(op: GithubOperationSnapshot): OperationView {
    const show = op.retainedPath ? [SHOW_FOLDER] : [];
    if (op.state === 'cancelled')
      return {
        heading: 'Creation cancelled',
        message: `Ptah did not create ${this.repository()} on GitHub.${this.left(op) || ` Nothing was written to ${op.childPath}.`}`,
        actions: [BACK, ...show],
      };
    const code = op.failure?.code;
    if (code === 'target-exists') return this.existsView(op);
    return {
      heading: 'Not created',
      message: `Ptah did not create ${this.repository()} on GitHub.${code && REASONS[code] ? ' ' + REASONS[code] : ''}${this.left(op)}`,
      error: true,
      actions: [
        BACK,
        ...(code === 'signed-out' || code === 'identity-changed'
          ? [SIGN_IN]
          : []),
        ...show,
      ],
    };
  }

  private existsView(op: GithubOperationSnapshot): OperationView {
    return {
      heading: 'That folder already exists',
      message: `Ptah did not change ${op.failure?.childPath ?? op.childPath}.${this.left(op)}`,
      error: true,
      actions: [
        CHOOSE_PLACE,
        { label: 'Open that folder', action: 'open-existing' },
      ],
    };
  }

  private notCopiedView(op: GithubOperationSnapshot): OperationView {
    if (op.state === 'cancelled')
      return op.retainedPath
        ? {
            heading: 'Clone cancelled',
            message: this.left(op).trim(),
            actions: [CHOOSE_PLACE, SHOW_FOLDER],
          }
        : {
            heading: 'Clone cancelled',
            message: `Nothing was written to ${op.childPath}.`,
            actions: [CLONE_AGAIN],
          };
    const code = op.failure?.code;
    if (code === 'target-exists') return this.existsView(op);
    const heading = 'Clone from GitHub';
    if (code === 'no-access')
      return {
        heading,
        message: `Can't access ${this.repository()}. Check the address or sign in again.`,
        error: true,
        actions: [CHANGE, SIGN_IN],
      };
    if (code === 'disk-full')
      return {
        heading,
        message: `Not enough disk space.${this.left(op) || ` Nothing is left in ${op.childPath}.`}`,
        error: true,
        actions: [CHOOSE_PLACE],
      };
    return {
      heading,
      message: `${this.repository()} was not copied. ${
        (code && REASONS[code]) ||
        'Check the repository and choose another place before trying again.'
      }${this.left(op)}`,
      error: true,
      actions: PLACE_CODES.has(code)
        ? [CHOOSE_PLACE]
        : code === 'signed-out' || code === 'identity-changed'
          ? [SIGN_IN, CHANGE]
          : RETRY_CODES.has(code) && !op.retainedPath
            ? [CLONE_AGAIN, CHANGE]
            : [CHANGE, CHOOSE_PLACE],
    };
  }

  private unconfirmedView(op: GithubOperationSnapshot): OperationView {
    if (op.createCheck === 'namesake')
      return {
        heading: 'Result not confirmed',
        message: `A repository named ${this.repository()} exists, but Ptah can't tell if it made it. Open it on GitHub to check.`,
        actions: [
          VIEW,
          { label: 'Clone it instead', action: 'clone-instead' },
          LEAVE,
        ],
      };
    // The host accepts a second creation only with this grant.
    if (op.createCheck === 'retry-allowed' && op.retryId)
      return {
        heading: 'Not created',
        message: `GitHub has no ${this.repository()}. You can create it again.`,
        actions: [BACK],
      };
    return {
      heading: 'Result not confirmed',
      message: `${this.repository()} may exist on GitHub. Check before you try again.`,
      actions: [{ label: 'Check GitHub', action: 'check-github' }, LEAVE],
    };
  }
}
