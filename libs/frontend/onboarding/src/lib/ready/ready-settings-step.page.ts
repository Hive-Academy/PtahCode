import {
  ChangeDetectionStrategy,
  Component,
  inject,
  type Provider,
} from '@angular/core';
import {
  ProvidersModelsLoader,
  SettingsSaveFeedbackService,
} from '@ptah-extension/chat/settings-embed';
import { PROVIDER_MODELS_LOADER } from '@ptah-extension/ui';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';
import { ConnectionLiveStore } from './connection-live.store';
import { ConnectionReadinessBannerComponent } from './connection-readiness-banner.component';
import { ProviderReadinessStore } from './provider-readiness.store';
import { ReadyCliToolsComponent } from './ready-cli-tools.component';
import { ReadyStepFrameComponent } from './ready-step-frame.component';

/**
 * The page scope the embedded lane controls need (the same contract
 * `settings.component.ts` fulfils): save feedback for the toast and the
 * models loader. Provided on the `ready/settings` route, so they live exactly
 * as long as this page.
 */
export const READY_SETTINGS_PROVIDERS: Provider[] = [
  SettingsSaveFeedbackService,
  { provide: PROVIDER_MODELS_LOADER, useClass: ProvidersModelsLoader },
];

/** Get ready, step 3: the optional CLI tools. Provider links open Settings. */
@Component({
  selector: 'ptah-ready-settings-step',
  standalone: true,
  imports: [
    ConnectionReadinessBannerComponent,
    ReadyCliToolsComponent,
    ReadyStepFrameComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block', 'data-testid': 'ready-settings-step' },
  template: `
    <ptah-ready-step-frame
      step="cli"
      heading="CLI tools"
      lead="Optional. Ptah can hand work to these agents."
      [connectionName]="live.name()"
      [connectionState]="live.state()"
      [folder]="workspace.active()?.name ?? null"
      [canContinue]="true"
    >
      <ptah-connection-readiness-banner
        placement="settings"
        [chosen]="readiness.chosen()"
      />
      <ptah-ready-cli-tools />
    </ptah-ready-step-frame>
  `,
})
export class ReadySettingsStepPage {
  protected readonly readiness = inject(ProviderReadinessStore);
  protected readonly live = inject(ConnectionLiveStore);
  protected readonly workspace = inject(OnboardingWorkspaceStore);

  public constructor() {
    void this.readiness.refresh('mount');
  }
}
