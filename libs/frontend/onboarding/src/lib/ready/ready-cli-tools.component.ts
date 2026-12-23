import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  CliOrchestrationMatrixComponent,
  SettingsToastComponent,
} from '@ptah-extension/chat/settings-embed';
import {
  AppStateManager,
  ProvidersSettingsStateService,
  type PendingSettingsTab,
} from '@ptah-extension/core';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { LucideAngularModule, RotateCw } from 'lucide-angular';

@Component({
  selector: 'ptah-ready-cli-tools',
  standalone: true,
  imports: [
    CliOrchestrationMatrixComponent,
    SettingsToastComponent,
    PtahButtonDirective,
    LucideAngularModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block min-w-0',
    tabindex: '-1',
    'data-focus-key': 'cli-tools',
    'data-testid': 'ready-cli-tools',
  },
  template: `
    @defer (on immediate) {
      <ptah-cli-orchestration-matrix
        (codexSettingsRequested)="openCodexSettings()"
      />
    } @placeholder {
      <!-- No aria-busy: it holds back the announcement of a live region. -->
      <div class="min-h-24" role="status">
        <span class="sr-only">Loading CLI tools</span>
      </div>
    } @error {
      <div
        class="flex flex-col items-start gap-3 rounded-lg border border-base-300 p-4"
        data-testid="ready-cli-load-error"
        role="alert"
      >
        <p class="text-sm leading-5 text-base-content">
          The CLI tools page could not load. Reload the window to try again.
        </p>
        <button
          ptahButton
          variant="primary"
          type="button"
          (click)="reloadWindow()"
        >
          <lucide-angular
            [img]="reloadIcon"
            class="size-3.5"
            aria-hidden="true"
          />
          Reload
        </button>
      </div>
    }
    <ptah-settings-toast />
  `,
})
export class ReadyCliToolsComponent {
  private readonly document = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly appState = inject(AppStateManager);
  protected readonly reloadIcon = RotateCw;

  public constructor() {
    void inject(ProvidersSettingsStateService).open();
  }

  protected openCodexSettings(): void {
    const request: PendingSettingsTab = {
      tab: 'providers',
      providerId: 'openai-codex',
    };
    this.appState.requestSettingsTab(request, {
      step: 'cli',
      focusKey: 'cli-tools',
    });
    void this.router.navigate(['/settings']).then(
      (landed) => {
        if (!landed) this.appState.cancelSettingsTabRequest(request);
      },
      () => this.appState.cancelSettingsTabRequest(request),
    );
  }

  protected reloadWindow(): void {
    this.document.defaultView?.location.reload();
  }
}
