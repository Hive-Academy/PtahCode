import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { Clipboard } from '@angular/cdk/clipboard';
import {
  Copy,
  ExternalLink,
  LucideAngularModule,
  Wrench,
} from 'lucide-angular';
import { CliSetupService, VSCodeService } from '@ptah-extension/core';
import { CopyTextButtonComponent } from '@ptah-extension/chat-ui';
import {
  cliSetupEntry,
  isCliSetupPlatform,
  nativeInstallerFor,
  troubleshootingFor,
  type CliSetupPlatform,
  type CliSetupProviderId,
} from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';

import {
  CliSetupActionComponent,
  type CliSetupGuidePhase,
} from './cli-setup-action.component';
export type { CliSetupGuidePhase } from './cli-setup-action.component';

let nextGuideId = 0;

@Component({
  selector: 'ptah-cli-setup-guide',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahButtonDirective,
    CopyTextButtonComponent,
    CliSetupActionComponent,
    LucideAngularModule,
    PtahIconButtonDirective,
  ],
  template: `
    <section
      class="flex flex-col gap-[var(--ptah-space-3)] text-sm"
      data-testid="cli-setup-guide"
    >
      @if (mode() === 'manual') {
        <section
          data-glass-surface="content"
          class="grid gap-[var(--ptah-space-2)] rounded border border-base-300 p-[var(--ptah-space-3)]"
          [attr.aria-labelledby]="headingId"
        >
          <div class="flex flex-wrap items-center justify-between gap-[var(--ptah-space-2)]">
            @if (headingLevel() === 2) {
              <h2 [id]="headingId" class="text-sm font-semibold">
                Do it myself
              </h2>
            } @else {
              <h3 [id]="headingId" class="text-sm font-semibold">
                Do it myself
              </h3>
            }
            <div
              role="group"
              [attr.aria-label]="'Install method for ' + entry().displayName"
              class="flex flex-wrap gap-[var(--ptah-space-1)]"
            >
              @for (method of methods(); track method.id) {
                <button
                  ptahButton
                  size="xs"
                  type="button"
                  class="text-xs"
                  [variant]="method === selected() ? 'secondary' : 'ghost'"
                  [attr.aria-pressed]="method === selected()"
                  (click)="selected.set(method); copyResult.set('')"
                >
                  {{ methodLabels[method.tab] }}
                </button>
              }
            </div>
          </div>
          <div
            class="flex items-center gap-[var(--ptah-space-2)] rounded border border-base-300 bg-base-200 p-[var(--ptah-space-2)]"
          >
            <code
              class="min-w-0 flex-1 break-all select-all font-mono text-xs"
              >{{ selected().command }}</code
            >
            <button
              ptahIconButton
              type="button"
              size="xs"
              variant="ghost"
              [label]="'Copy the ' + entry().displayName + ' install command'"
              (click)="copy()"
            >
              <lucide-angular
                [img]="copyIcon"
                class="size-3.5"
                aria-hidden="true"
              />
            </button>
          </div>
          <p
            role="status"
            aria-live="polite"
            class="text-sm empty:sr-only"
            [textContent]="copyResult()"
          ></p>
          @for (method of alternatives(); track method.id) {
            <details class="text-xs">
              <summary class="link cursor-pointer leading-6">
                {{ method.label }}
              </summary>
              <div
                class="flex items-center gap-[var(--ptah-space-2)] rounded border border-base-300 bg-base-200 p-[var(--ptah-space-2)]"
              >
                <code
                  class="min-w-0 flex-1 break-all select-all font-mono text-xs"
                  >{{ method.command }}</code
                >
                <ptah-copy-text-button
                  [text]="method.command"
                  [label]="'Copy ' + method.label + ' command'"
                />
              </div>
            </details>
          }
          <p>
            Then run
            <code class="font-mono text-xs">{{
              providerId() === 'openai-codex'
                ? 'codex login'
                : entry().startCommand
            }}</code>
            to sign in. Restart Ptah if it does not find the tool.
          </p>
          <div class="flex flex-wrap gap-[var(--ptah-space-2)] text-xs">
            <a
              class="link link-primary inline-flex min-h-6 items-center gap-[var(--ptah-space-1)]"
              [href]="entry().docsUrl"
              target="_blank"
              rel="noopener noreferrer"
            >
              <lucide-angular
                [img]="externalIcon"
                class="size-3.5"
                aria-hidden="true"
              />Install guide</a
            >
            <details>
              <summary class="link link-primary cursor-pointer leading-6">
                <lucide-angular
                  [img]="wrenchIcon"
                  class="inline-block size-3.5"
                  aria-hidden="true"
                />
                Troubleshooting
              </summary>
              <p class="text-sm">{{ entry().accountRequirement }}</p>
              <p class="text-sm">{{ selected().label }}</p>
              <ul class="list-disc pl-[var(--ptah-space-4)] text-sm">
                @for (tip of tips(); track $index) {
                  <li>{{ tip }}</li>
                }
              </ul>
            </details>
          </div>
          @if (service.available && lines().length && !logInAction()) {
            <details class="text-xs">
              <summary class="link link-primary cursor-pointer leading-6">
                Show details
              </summary>
              <div
                role="log"
                aria-live="off"
                [attr.aria-label]="
                  'Installer output for ' + entry().displayName
                "
                class="font-mono break-all"
              >
                @for (line of lines(); track $index) {
                  <div>{{ line.text }}</div>
                }
              </div>
            </details>
          }
        </section>
      } @else {
        <p class="text-base-content-muted" data-testid="cli-setup-account">
          {{ entry().accountRequirement }}
        </p>

        <ptah-cli-setup-action
          [legacy]="true"
          [providerId]="providerId()"
          [phase]="phase()"
          [platform]="platform()"
          [signInCheck]="signInCheck()"
          (recheck)="recheck.emit()"
          class="contents"
        />
        @if (phase() === 'missing') {
          <div data-testid="cli-setup-manual">
            <p class="font-semibold">
              {{
                canInstall() ? 'Or install it yourself' : 'Install it yourself'
              }}
            </p>
            <p class="text-base-content-muted">
              Open a terminal, paste the command for your system and press
              Enter.
            </p>
            <ul
              class="mt-[var(--ptah-gap-label)] flex flex-col gap-[var(--ptah-gap-controls)]"
            >
              @for (row of entry().manualCommands; track row.id) {
                <li
                  class="rounded border border-base-300 p-[var(--ptah-gap-controls)]"
                >
                  <p class="text-xs text-base-content-muted">{{ row.label }}</p>
                  <div class="flex items-center gap-[var(--ptah-gap-controls)]">
                    <code class="min-w-0 flex-1 break-all">{{
                      row.command
                    }}</code>
                    <ptah-copy-text-button
                      [text]="row.command"
                      [label]="'Copy ' + row.label + ' command'"
                    />
                  </div>
                </li>
              }
            </ul>
          </div>
        }

        @if (phase() !== 'ready') {
          <a
            class="link link-primary inline-flex min-h-6 items-center self-start"
            [href]="entry().docsUrl"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="cli-setup-docs"
            >Open the official {{ entry().displayName }} guide</a
          >
          <details
            class="rounded border border-base-300 p-[var(--ptah-gap-controls)]"
            data-testid="cli-setup-troubleshooting"
          >
            <summary class="cursor-pointer leading-6">Troubleshooting</summary>
            <ul
              class="mt-[var(--ptah-gap-label)] list-disc space-y-[var(--ptah-gap-label)] pl-[var(--ptah-space-6)]"
            >
              @for (tip of tips(); track $index) {
                <li>{{ tip }}</li>
              }
            </ul>
          </details>
        }
      }
    </section>
  `,
})
export class CliSetupGuideComponent {
  protected readonly service = inject(CliSetupService);
  private readonly vscode = inject(VSCodeService);

  readonly providerId = input.required<CliSetupProviderId>();
  readonly phase = input.required<CliSetupGuidePhase>();
  /** The host OS; defaults to the platform the Electron host reports. */
  readonly platform = input<CliSetupPlatform | null | undefined>(undefined);
  /** Resolves true once the user is signed in; enables the automatic re-check. */
  readonly signInCheck = input<(() => Promise<boolean>) | undefined>(undefined);
  readonly recheck = output<void>();

  readonly mode = input<'full' | 'manual'>('full');
  /** Manual view: the level that follows the heading above it in the host. */
  readonly headingLevel = input<2 | 3>(3);
  /** Manual view: the host shows the install action of the same provider next to it. */
  readonly besideAction = input(false);
  private readonly run = computed(() =>
    this.service.installState(this.providerId())(),
  );
  protected readonly lines = computed(() => this.run()?.lines ?? []);
  /** The action has its own log for these runs; one log is enough. */
  protected readonly logInAction = computed(
    () =>
      this.besideAction() &&
      ['running', 'failed', 'timeout'].includes(this.run()?.status ?? ''),
  );
  protected readonly headingId = 'cli-manual-heading-' + nextGuideId++;
  protected readonly copyIcon = Copy;
  protected readonly externalIcon = ExternalLink;
  protected readonly wrenchIcon = Wrench;
  private readonly clipboard = inject(Clipboard);
  protected readonly methodLabels: Readonly<Record<string, string>> = {
    unix: 'macOS, Linux',
    windows: 'Windows',
    npm: 'npm',
    brew: 'Homebrew',
  };
  protected readonly methods = computed(() =>
    Object.keys(this.methodLabels).flatMap(
      (tab) =>
        this.entry().manualCommands.find((method) => method.tab === tab) ?? [],
    ),
  );
  protected readonly selected = linkedSignal(() => this.methods()[0]);
  /** Other commands of the chosen method, such as Windows CMD next to PowerShell. */
  protected readonly alternatives = computed(() =>
    this.entry().manualCommands.filter(
      (method) =>
        method.tab === this.selected().tab && method.id !== this.selected().id,
    ),
  );
  protected readonly copyResult = signal('');
  protected copy(): void {
    let copied = false;
    try {
      copied = this.clipboard.copy(this.selected().command);
    } catch {
      // Clipboard permission can be denied by the host.
    }
    this.copyResult.set(
      copied
        ? 'Copied'
        : 'Could not copy. Select the command and copy it yourself.',
    );
  }

  protected readonly entry = computed(() => cliSetupEntry(this.providerId()));
  private readonly resolvedPlatform = computed<CliSetupPlatform | null>(() => {
    const explicit = this.platform();
    if (explicit !== undefined) return explicit;
    const reported = this.vscode.config().platform;
    return isCliSetupPlatform(reported) ? reported : null;
  });
  protected readonly canInstall = computed(() => {
    const platform = this.resolvedPlatform();
    return (
      this.service.available &&
      platform !== null &&
      nativeInstallerFor(this.providerId(), platform) !== null
    );
  });
  protected readonly tips = computed(() =>
    troubleshootingFor(this.providerId(), this.resolvedPlatform()),
  );
}
