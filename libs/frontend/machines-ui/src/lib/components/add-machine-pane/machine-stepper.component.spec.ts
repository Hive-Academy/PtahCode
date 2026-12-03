import { TestBed } from '@angular/core/testing';
import {
  MachineStepperComponent,
  type MachineWizardStep,
} from './machine-stepper.component';

function render() {
  const fixture = TestBed.createComponent(MachineStepperComponent);
  fixture.componentRef.setInput('currentStep', 'tunnel-key');
  fixture.componentRef.setInput('completedSteps', [
    'alias',
    'profile',
    'workspaces',
  ]);
  fixture.componentRef.setInput('skippedSteps', ['alias', 'host-key']);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  return { fixture, root };
}

describe(MachineStepperComponent.name, () => {
  it('renders seven ordered steps with a current step and accessible completion and skip labels', () => {
    const { root } = render();
    const nav = root.querySelector('nav[aria-label="Add machine progress"]');
    const steps = nav?.querySelectorAll('ol > li');
    expect(steps).toHaveLength(7);
    expect(steps?.[0].textContent?.replace(/\s+/g, ' ')).toContain(
      'Machine (skipped)',
    );
    expect(steps?.[1].textContent?.replace(/\s+/g, ' ')).toContain(
      'Profile (completed)',
    );
    expect(steps?.[2].textContent?.replace(/\s+/g, ' ')).toContain(
      'Host key (skipped)',
    );
    expect(steps?.[3].getAttribute('aria-current')).toBe('step');
    expect(nav?.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
    expect(steps?.[6].textContent).toContain('Summary');
    expect(nav?.querySelectorAll('li [aria-hidden="true"]')).toHaveLength(7);
  });

  it('only requests enabled revisits to previously completed steps', () => {
    const { fixture, root } = render();
    const requests: MachineWizardStep[] = [];
    fixture.componentInstance.stepRequested.subscribe((step) =>
      requests.push(step),
    );
    const buttons = root.querySelectorAll('button');

    expect(buttons).toHaveLength(1);
    expect(buttons[0].type).toBe('button');
    expect(buttons[0].classList.contains('motion-reduce:transition-none')).toBe(
      true,
    );
    buttons[0].click();
    expect(requests).toEqual(['profile']);

    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    expect(buttons[0].disabled).toBe(true);
    buttons[0].click();
    expect(requests).toEqual(['profile']);
  });
});
