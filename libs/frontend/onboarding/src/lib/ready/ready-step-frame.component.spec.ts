import { TestBed } from '@angular/core/testing';
import { OnboardingFlagService } from '../first-run/onboarding-flag.service';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import { SetupProgressStore } from './setup-progress.store';
import { ReadyStepFrameComponent } from './ready-step-frame.component';

describe('ReadyStepFrameComponent', () => {
  function render(step: 'cli' | 'connect', allowed: boolean) {
    const goToStep = jest.fn();
    const announce = jest.fn();
    TestBed.configureTestingModule({
      imports: [ReadyStepFrameComponent],
      providers: [
        { provide: OnboardingAnnouncerService, useValue: { announce } },
        { provide: SetupProgressStore, useValue: { goToStep } },
        { provide: OnboardingFlagService, useValue: { flag: () => ({}) } },
      ],
    });
    const fixture = TestBed.createComponent(ReadyStepFrameComponent);
    const inputs = {
      step,
      heading: 'Connect your AI',
      lead: 'Pick one main connection for chat and agents.',
      connectionName: 'Claude Code',
      connectionState: 'Needs install',
      canContinue: allowed,
      reason: 'Claude Code is not ready yet.',
    };
    for (const [key, value] of Object.entries(inputs))
      fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    return {
      host,
      goToStep,
      announce,
      buttons: Array.from(
        host.querySelectorAll<HTMLButtonElement>('footer button'),
      ),
    };
  }
  it('keeps Skip available, hides Continue and gives the reason on Connect', () => {
    const { host, goToStep, buttons, announce } = render('connect', false);
    expect(announce).toHaveBeenCalledWith('Step 1 of 4: Connect');
    expect(host.querySelector('h1')?.getAttribute('tabindex')).toBe('-1');
    expect(host.querySelector('footer')?.textContent).toContain(
      'Claude Code is not ready yet.',
    );
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Skip']);
    buttons[0].click();
    expect(goToStep).toHaveBeenCalledWith('project', {
      step: 'connect',
      outcome: 'skipped',
    });
  });
  it('backs up without credit and continues to Home from CLI tools', () => {
    const { goToStep, buttons } = render('cli', true);
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([
      'Back',
      'Skip',
      'Continue',
    ]);
    buttons[0].click();
    expect(goToStep).toHaveBeenCalledWith('project');
    buttons[2].click();
    expect(goToStep).toHaveBeenCalledWith('home', {
      step: 'cli',
      outcome: 'done',
    });
  });

  it('renders no main landmark, because the app shell already has one', () => {
    const { host } = render('connect', false);
    expect(host.querySelector('main')).toBeNull();
    expect(host.querySelectorAll('h1')).toHaveLength(1);
  });
});
