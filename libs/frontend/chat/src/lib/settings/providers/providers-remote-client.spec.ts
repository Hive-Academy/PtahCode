import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { VSCodeService } from '@ptah-extension/core';
import { MainAgentScopeBadgesComponent } from './main-agent-scope-badges.component';
import { ProviderConnectionCardComponent } from './provider-connection-card.component';

/** What a paired phone sees of a connection: the state and the checks, without setup, key or sign-in actions. */
describe('Providers on a remote client', () => {
  const card = (canSetUp: boolean | undefined, status: string) => {
    const fixture = TestBed.createComponent(ProviderConnectionCardComponent);
    fixture.componentRef.setInput('providerId', 'openrouter');
    fixture.componentRef.setInput('providerName', 'OpenRouter');
    fixture.componentRef.setInput('authModality', 'apiKey');
    fixture.componentRef.setInput('status', status);
    if (canSetUp !== undefined)
      fixture.componentRef.setInput('canSetUp', canSetUp);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };
  const actions = (host: HTMLElement) =>
    [...host.querySelectorAll('[data-testid^="btn-"]')].map((node) =>
      node.getAttribute('data-testid'),
    );

  it('keeps the setup action on the desktop and leaves it out on a phone', () => {
    const desktop = card(undefined, 'unauthenticated');
    expect(actions(desktop)).toHaveLength(1);

    const phone = card(false, 'unauthenticated');
    expect(actions(phone)).toEqual([]);
    expect(
      phone.querySelector('[data-testid="provider-card-details-trigger"]'),
    ).not.toBeNull();
    expect(
      phone.querySelector('[data-testid="status-copy"]')?.textContent,
    ).toBe(desktop.querySelector('[data-testid="status-copy"]')?.textContent);
  });

  it('keeps a check action on a phone', () => {
    expect(actions(card(false, 'error'))).toEqual(actions(card(true, 'error')));
  });

  it('disables the clear actions of a scope badge and says why', () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: VSCodeService,
          useValue: { isElectron: true, config: signal({}) },
        },
      ],
    });
    const fixture = TestBed.createComponent(MainAgentScopeBadgesComponent);
    fixture.componentRef.setInput('fields', [
      {
        key: 'authMethod',
        fieldName: 'Main agent authentication',
        shortFieldName: 'Authentication',
        entry: { scope: 'workspace', hasOverride: true },
        supportedTargets: ['global', 'workspace'],
        fallbackValueLabel: null,
        disabled: true,
        disabledReason: 'Change this in the desktop app.',
      },
    ]);
    fixture.detectChanges();
    const click = (id: string) => {
      document
        .querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
        ?.click();
      fixture.detectChanges();
    };
    click('main-scope-layer');
    click('scope-badge');
    expect(
      document.querySelector<HTMLButtonElement>(
        '[data-testid="scope-clear-override"]',
      )?.disabled,
    ).toBe(true);
    expect(
      document.querySelector('[data-testid="scope-disabled-reason"]')
        ?.textContent,
    ).toContain('desktop app');
  });
});
