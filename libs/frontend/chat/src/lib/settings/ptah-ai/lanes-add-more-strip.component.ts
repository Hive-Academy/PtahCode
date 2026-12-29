import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  untracked,
  inject,
  Injector,
  input,
  output,
  signal,
  type OnInit,
} from '@angular/core';
import {
  AppStateManager,
  CliSetupService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  CliInstallStateStore,
  CliSetupActionComponent,
} from '../providers/cli-setup/cli-setup-action.component';
import { CliSetupGuideComponent } from '../providers/cli-setup/cli-setup-guide.component';
import {
  CLI_SETUP_PROVIDER_IDS,
  cliSetupEntry,
  type CliSetupProviderId,
  type CliType,
} from '@ptah-extension/shared';
import {
  NativePopoverComponent,
  ProviderMarkComponent,
  PtahButtonDirective,
  PtahDisclosureComponent,
} from '@ptah-extension/ui';
import {
  BookOpen,
  CircleDashed,
  LucideAngularModule,
  PackagePlus,
} from 'lucide-angular';
import { laneInstaller, type SystemCliMatrixRow } from './cli-matrix-rows';
import { CliCapabilityDetailComponent } from './cli-capability-detail.component';
import { CliProviderCardPopoversComponent } from './cli-provider-card-popovers.component';
import { LanesRedetectButtonComponent } from './lanes-redetect-button.component';

let nextStripId = 0;

/**
 * "Add more CLI agents" (decision 8): the system CLIs that detection reports as not installed, as small cards
 * under the Lanes table. Each card has an Install guide popover (command, note, Re-detect; U-2..U-7) and a
 * read-only "Details" disclosure (provider, native behavior, capabilities; decision 20, U-8, U-10, U-14).
 * The strip owns which popover is open and the focus return when it closes without a successful re-detect.
 * The host hides the strip in Reorder mode.
 */
@Component({
  selector: 'ptah-lanes-add-more-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CliSetupActionComponent,
    CliSetupGuideComponent,
    ProviderMarkComponent,
    LucideAngularModule,
    NativePopoverComponent,
    PtahButtonDirective,
    PtahDisclosureComponent,
    CliCapabilityDetailComponent,
    CliProviderCardPopoversComponent,
    LanesRedetectButtonComponent,
  ],
  host: { class: 'block' },
  styles: `
    .lanes-strip {
      display: flex;
      flex-direction: column;
      gap: var(--ptah-gap-controls);
      padding-block-start: var(--ptah-gap-controls);
      border-top: var(--ptah-border-width) solid var(--ptah-card-border);
    }
    .lanes-strip-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--ptah-gap-inline);
      margin: 0;
      font-size: var(--ptah-text-group-title-size);
      font-weight: 600;
    }
    .lanes-strip-count {
      color: var(--color-base-content-muted);
      font-weight: 400;
    }
    .lanes-strip-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
      gap: var(--ptah-gap-inline);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .lanes-strip-card {
      display: flex;
      flex-direction: column;
      gap: var(--ptah-gap-inline);
      min-width: 0;
      padding: var(--ptah-gap-controls);
      background: var(--ptah-card-bg-inset);
      border: var(--ptah-border-width) solid var(--ptah-card-border);
      border-radius: var(--ptah-card-radius-inset);
    }
    .lanes-strip-identity {
      display: flex;
      align-items: center;
      gap: var(--ptah-gap-inline);
      min-width: 0;
    }
    .lanes-strip-name {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
    }
    .lanes-strip-state {
      display: inline-flex;
      align-items: center;
      gap: var(--ptah-gap-inline);
      font-size: max(0.75rem, var(--ptah-text-caption-size));
      color: var(--color-base-content-muted);
    }
    .lanes-strip-icon {
      display: inline-flex;
      flex-shrink: 0;
      width: 0.875rem;
      height: 0.875rem;
    }
    .lanes-strip-details {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--ptah-gap-inline);
      margin: 0;
      font-size: max(0.75rem, var(--ptah-text-caption-size));
    }
    .lanes-strip-details dt {
      color: var(--color-base-content-muted);
    }
    .lanes-strip-details dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .lanes-strip-capabilities {
      position: static;
      max-width: none;
    }
  `,
  template: `
    @if (rows().length > 0) {
      <section
        class="lanes-strip"
        data-testid="lanes-strip"
        [attr.aria-labelledby]="headingId"
      >
        <h3 [id]="headingId" class="lanes-strip-header">
          <lucide-angular
            [img]="PackageIcon"
            class="lanes-strip-icon"
            aria-hidden="true"
          />
          Add more CLI agents
          <span class="lanes-strip-count" data-testid="lanes-strip-count">{{
            rows().length
          }}</span>
          <ptah-lanes-redetect-button testId="lanes-strip-redetect" />
        </h3>
        <ul class="lanes-strip-grid">
          @for (row of rows(); track row.id) {
            <li
              class="lanes-strip-card"
              data-glass-surface="tile"
              [attr.data-testid]="'cli-provider-card-' + row.id"
            >
              <div class="lanes-strip-identity">
                <ptah-provider-mark
                  [providerId]="installer(row.cli) ?? row.cli"
                  size="sm"
                />
                <span class="lanes-strip-name" [title]="row.name">{{
                  row.name
                }}</span>
              </div>
              <span class="lanes-strip-state">
                <lucide-angular
                  [img]="DashedIcon"
                  class="lanes-strip-icon"
                  aria-hidden="true"
                />
                {{
                  row.cli === 'codex'
                    ? 'Also runs Codex (API)'
                    : 'Not installed'
                }}
              </span>
              <div
                class="flex flex-wrap items-start gap-[var(--ptah-gap-inline)]"
              >
                @if (installer(row.cli); as id) {
                  @if (installStore.isRefused(id)) {
                    <p class="text-sm" role="status">
                      Ptah cannot install {{ entry(id).displayName }} on this
                      system. To install it yourself, choose Guide.
                    </p>
                  } @else if (vscode.isAvailableRemotely('agent:installCli')) {
                    <ptah-cli-setup-action
                      [providerId]="id"
                      phase="missing"
                      [primary]="false"
                      manualLabel="Guide"
                      [checking]="busy()"
                      (recheck)="autoRecheck(id, row.id)"
                      (manualRecheck)="manualRecheck(id, row.id)"
                      (refused)="focusGuide(row.id)"
                    />
                  }
                }
                @if (row.cli === 'claude') {
                  <button
                    class="compact:!min-h-11 compact:!min-w-11"
                    ptahButton
                    type="button"
                    size="sm"
                    [attr.data-focus-key]="claudeFocusKey"
                    (click)="checkClaude()"
                  >
                    Check Claude account
                  </button>
                }
                <ptah-native-popover
                  [restoreFocus]="false"
                  [isOpen]="openId() === row.id"
                  [keepInViewport]="true"
                  placement="bottom-start"
                  [hasBackdrop]="true"
                  backdropClass="transparent"
                  (closed)="close(row.id)"
                >
                  <button
                    class="compact:!min-h-11 compact:!min-w-11"
                    trigger
                    type="button"
                    ptahButton
                    variant="outline"
                    size="sm"
                    data-popover-kind="install"
                    [attr.data-testid]="'lanes-strip-install-' + row.id"
                    [attr.aria-label]="'Guide for ' + row.name"
                    [attr.aria-expanded]="openId() === row.id"
                    (click)="toggle(row.id)"
                  >
                    <lucide-angular
                      [img]="InstallIcon"
                      class="lanes-strip-icon"
                      aria-hidden="true"
                    />
                    Guide
                  </button>
                  @if (openId() === row.id) {
                    <div content>
                      @if (installer(row.cli); as id) {
                        <div class="grid gap-[var(--ptah-space-2)]">
                          <div
                            class="flex items-center justify-between gap-[var(--ptah-space-2)]"
                          >
                            <span
                              class="min-w-0 truncate text-sm font-semibold"
                              [title]="row.name"
                              >{{ row.name }}</span
                            >
                            <button
                              class="compact:!min-h-11 compact:!min-w-11"
                              ptahButton
                              type="button"
                              size="sm"
                              (click)="close(row.id)"
                              [attr.aria-label]="'Close guide for ' + row.name"
                            >
                              Close
                            </button>
                          </div>
                          @if (vscode.isAvailableRemotely('agent:installCli')) {
                            <ptah-cli-setup-guide
                              [providerId]="id"
                              mode="manual"
                              phase="missing"
                              [besideAction]="!installStore.isRefused(id)"
                            />
                          } @else {
                            <p>{{ guides()[row.cli]?.note }}</p>
                            <a
                              [href]="entry(id).docsUrl"
                              target="_blank"
                              rel="noopener noreferrer"
                              >Install guide</a
                            >
                          }
                          <button
                            ptahButton
                            type="button"
                            size="sm"
                            class="compact:!min-h-11 compact:!min-w-11 justify-self-start"
                            [disabled]="busy()"
                            (click)="redetect.emit(row.id)"
                          >
                            Check again
                          </button>
                        </div>
                      } @else {
                        @if (row.cli === 'opencode') {
                          <a
                            href="https://opencode.ai/docs/"
                            target="_blank"
                            rel="noopener noreferrer"
                            >OpenCode install guide</a
                          >
                        }
                        <ptah-cli-provider-card-popovers
                          [row]="row"
                          kind="install"
                          [guide]="guides()[row.cli]"
                          [busy]="busy()"
                          (redetectRequested)="redetect.emit($event)"
                          (closed)="close(row.id)"
                        />
                      }
                    </div>
                  }
                </ptah-native-popover>
              </div>
              <ptah-disclosure
                class="[&_button[aria-controls]]:min-h-6"
                label="Details"
                size="sm"
                [attr.data-strip-details]="row.id"
              >
                <dl class="lanes-strip-details">
                  <dt>Provider</dt>
                  <dd>{{ row.provider ?? 'CLI default' }}</dd>
                  <dt>Native behavior</dt>
                  <dd>{{ row.permission.detail }}</dd>
                </dl>
                <ptah-cli-capability-detail
                  class="lanes-strip-capabilities"
                  [manifest]="row.manifest"
                />
              </ptah-disclosure>
            </li>
          }
        </ul>
      </section>
    }
  `,
})
export class LanesAddMoreStripComponent implements OnInit {
  protected readonly headingId = 'lanes-strip-title-' + nextStripId++;
  protected readonly vscode = inject(VSCodeService);
  protected readonly installer = laneInstaller;
  protected readonly installStore = inject(CliInstallStateStore);
  protected readonly entry = cliSetupEntry;
  readonly installRecheck = output<string>();

  protected readonly claudeFocusKey = 'cli-claude-account';

  /** The matrix is also on the setup page: from there Settings must offer the way back. */
  protected checkClaude(): void {
    const appState = this.injector.get(AppStateManager);
    appState.openSettingsTab(
      'providers',
      'claude-cli',
      appState.currentView() === 'onboarding'
        ? { step: 'cli', focusKey: this.claudeFocusKey }
        : null,
    );
  }

  protected readonly PackageIcon = PackagePlus;
  protected readonly DashedIcon = CircleDashed;
  protected readonly InstallIcon = BookOpen;

  /** System CLIs with `status.kind === 'not-installed'`, in detection order (`CliMatrixRows.uninstalled`). */
  readonly rows = input.required<readonly SystemCliMatrixRow[]>();
  readonly guides =
    input.required<
      Readonly<
        Partial<
          Record<
            CliType,
            { readonly command: string | null; readonly note: string }
          >
        >
      >
    >();
  readonly busy = input(false);
  /** Row id, from the install popover's Re-detect (U-6). */
  readonly redetect = output<string>();

  /** The card whose install popover is open (one at a time). */
  protected readonly openId = signal<string | null>(null);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  private readonly checkedRuns = new Set<string>();
  private readonly finishedAtMount = new Set<string>();
  private readonly recheckMode = new Map<string, 'focus' | 'cancelled'>();

  constructor() {
    // Connect can consume the action's automatic recheck first. Each mounted
    // matrix still needs to refresh its own rows when the shared run succeeds.
    effect(() => {
      for (const row of this.rows()) {
        const id = laneInstaller(row.cli);
        if (!id) continue;
        const run = this.injector.get(CliSetupService).installState(id)();
        if (run?.status === 'succeeded')
          untracked(() => this.autoRecheck(id, row.id));
      }
    });
  }

  ngOnInit(): void {
    const setup = this.injector.get(CliSetupService);
    for (const id of CLI_SETUP_PROVIDER_IDS) {
      const run = untracked(() => setup.installState(id)());
      if (run && run.status !== 'running') {
        this.finishedAtMount.add(run.runId);
      }
    }
  }

  /** `none`: the check ran, but focus must stay where it is. */
  consumeRecheckMode(rowId: string): 'focus' | 'cancelled' | 'none' {
    const mode = this.recheckMode.get(rowId) ?? 'none';
    this.recheckMode.delete(rowId);
    return mode;
  }

  private canMoveInstallFocus(rowId: string): boolean {
    const doc = this.element.nativeElement.ownerDocument;
    const active = doc.activeElement;
    const cardAction = this.element.nativeElement.querySelector(
      `[data-testid="cli-provider-card-${rowId}"] ptah-cli-setup-action`,
    );
    return (
      !active || active === doc.body || Boolean(cardAction?.contains(active))
    );
  }

  protected focusGuide(rowId: string): void {
    if (!this.canMoveInstallFocus(rowId)) return;
    const doc = this.element.nativeElement.ownerDocument;
    afterNextRender(
      () => {
        const nowActive = doc.activeElement;
        if (nowActive && nowActive !== doc.body) return;
        this.element.nativeElement
          .querySelector<HTMLButtonElement>(
            `[data-testid="lanes-strip-install-${rowId}"]`,
          )
          ?.focus();
      },
      { injector: this.injector },
    );
  }

  protected autoRecheck(id: CliSetupProviderId, rowId: string): void {
    const run = this.injector.get(CliSetupService).installState(id)();
    if (run && (run.status === 'succeeded' || run.status === 'cancelled')) {
      if (this.checkedRuns.has(run.runId)) return;
      this.checkedRuns.add(run.runId);
    }
    if (run?.status === 'cancelled') {
      this.recheckMode.set(rowId, 'cancelled');
    } else if (
      !(run && this.finishedAtMount.has(run.runId)) &&
      this.canMoveInstallFocus(rowId)
    ) {
      this.recheckMode.set(rowId, 'focus');
    } else {
      this.recheckMode.delete(rowId);
    }
    this.installRecheck.emit(rowId);
  }

  protected manualRecheck(id: CliSetupProviderId, rowId: string): void {
    const run = this.injector.get(CliSetupService).installState(id)();
    if (run && (run.status === 'succeeded' || run.status === 'cancelled')) {
      this.checkedRuns.add(run.runId);
    }
    if (this.canMoveInstallFocus(rowId)) {
      this.recheckMode.set(rowId, 'focus');
    } else {
      this.recheckMode.delete(rowId);
    }
    this.installRecheck.emit(rowId);
  }

  /** Closes the popover of that card when it is open (U-7: the host calls it after a successful re-detect). */
  closeGuide(rowId: string): void {
    if (this.openId() === rowId) this.openId.set(null);
  }

  protected toggle(rowId: string): void {
    if (this.openId() === rowId) this.close(rowId);
    else this.openId.set(rowId);
  }

  /** Close without a re-detect (Close, Esc, backdrop): focus returns to the card's Install button. */
  protected close(rowId: string): void {
    if (this.openId() !== rowId) return;
    this.openId.set(null);
    afterNextRender(
      () =>
        this.element.nativeElement
          .querySelector<HTMLElement>(
            `[data-testid="lanes-strip-install-${rowId}"]`,
          )
          ?.focus(),
      { injector: this.injector },
    );
  }
}
