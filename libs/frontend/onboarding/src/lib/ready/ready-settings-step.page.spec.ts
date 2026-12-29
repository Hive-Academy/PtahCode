import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { OnboardingFlagService } from '../first-run/onboarding-flag.service';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';
import { ConnectionLiveStore } from './connection-live.store';
import { deriveChosen } from './provider-readiness.derive';
import type { ProviderReadinessView } from './provider-readiness.derive';
import { ProviderReadinessStore } from './provider-readiness.store';
import { ReadyCliToolsComponent } from './ready-cli-tools.component';
import { ReadySettingsStepPage } from './ready-settings-step.page';

@Component({
  selector: 'ptah-ready-cli-tools',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
class CliToolsStubComponent {}

const view = (
  provider: ProviderReadinessView['provider'],
): ProviderReadinessView => ({
  provider,
  state: 'ready',
  errorCause: null,
  failedFact: null,
  path: null,
  version: null,
  source: null,
});

it('shows the CLI tools step in the frame, without tabs', () => {
  const refresh = jest.fn().mockResolvedValue(undefined);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      {
        provide: ProviderReadinessStore,
        useValue: {
          available: true,
          refresh,
          chosen: signal(
            deriveChosen(
              { kind: 'claude-cli' },
              view('claude-cli'),
              view('openai-codex'),
            ),
          ),
        },
      },
      {
        provide: ConnectionLiveStore,
        useValue: { name: signal('Claude'), state: signal('Ready') },
      },
      {
        provide: OnboardingWorkspaceStore,
        useValue: { active: signal({ name: 'sample-app', path: '/s' }) },
      },
      {
        provide: OnboardingFlagService,
        useValue: { flag: signal({}), markStep: jest.fn() },
      },
    ],
  });
  TestBed.overrideComponent(ReadySettingsStepPage, {
    remove: { imports: [ReadyCliToolsComponent] },
    add: { imports: [CliToolsStubComponent] },
  });
  const fixture = TestBed.createComponent(ReadySettingsStepPage);
  fixture.detectChanges();
  const el: HTMLElement = fixture.nativeElement;
  expect(el.querySelectorAll('h1')).toHaveLength(1);
  expect(el.querySelector('h1')?.textContent?.trim()).toBe('CLI tools');
  expect(el.querySelector('[role="tablist"]')).toBeNull();
  expect(el.querySelector('ptah-ready-cli-tools')).not.toBeNull();
  expect(el.querySelector('footer')?.textContent).toContain('Continue');
  expect(refresh).toHaveBeenCalledWith('mount');
});
