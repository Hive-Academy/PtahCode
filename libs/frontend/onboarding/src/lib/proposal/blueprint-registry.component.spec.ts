import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { BlueprintRegistryComponent } from './blueprint-registry.component';

describe('BlueprintRegistryComponent', () => {
  let navigate: jest.Mock;

  function setup() {
    navigate = jest.fn().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [{ provide: Router, useValue: { navigate } }],
    });
    const fixture = TestBed.createComponent(BlueprintRegistryComponent);
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('lists the three blueprints, each with Draft, who it is for and not for, and the estimate note', () => {
    const { el } = setup();
    const cards = el.querySelectorAll('[data-testid^="blueprint-card-"]');
    expect(cards).toHaveLength(3);
    expect(el.querySelectorAll('[data-testid="draft-badge"]')).toHaveLength(3);
    expect(el.querySelectorAll('[data-testid="estimate-note"]')).toHaveLength(
      3,
    );
    expect(el.textContent).toContain('Good for');
    expect(el.textContent).toContain('Not for');
    expect(el.textContent).toMatch(/\d+ parts/);
    expect(el.querySelector('h1')?.getAttribute('tabindex')).toBe('-1');
  });

  it('opens a blueprint only when the user presses its button', () => {
    const { el } = setup();
    expect(navigate).not.toHaveBeenCalled();
    (
      el.querySelector('[data-testid="open-paid-community"]') as HTMLElement
    ).click();
    expect(navigate).toHaveBeenCalledWith([
      '/onboarding/new-project/blueprints',
      'paid-community',
    ]);
  });
});
