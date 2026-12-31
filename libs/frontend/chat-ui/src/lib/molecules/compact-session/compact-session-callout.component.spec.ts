import { TestBed } from '@angular/core/testing';
import { VSCodeService } from '@ptah-extension/core';
import { CompactSessionCalloutComponent } from './compact-session-callout.component';

describe(CompactSessionCalloutComponent.name, () => {
  it.each([true, false])(
    'uses the remote always-allow capability (%s) for an eligible session',
    (available) => {
      TestBed.configureTestingModule({
        imports: [CompactSessionCalloutComponent],
        providers: [
          {
            provide: VSCodeService,
            useValue: { isRemoteClient: true, alwaysAllowAvailable: available },
          },
        ],
      });
      const fixture = TestBed.createComponent(CompactSessionCalloutComponent);
      fixture.componentRef.setInput('callout', {
        kind: 'permission',
        source: 'session',
        requestId: 'request-1',
        tabId: 'tab-1',
        text: 'Approve tool',
        canAlwaysAllow: true,
      });
      fixture.detectChanges();
      expect(
        fixture.componentInstance
          .permissionItem()
          ?.actions.map((action) => action.id),
      ).toEqual(
        available
          ? ['allow', 'always_allow', 'deny', 'deny_with_message']
          : ['allow', 'deny', 'deny_with_message'],
      );
    },
  );

  it('offers Always only when the session permission supports persistence', () => {
    TestBed.configureTestingModule({
      imports: [CompactSessionCalloutComponent],
    });
    const fixture = TestBed.createComponent(CompactSessionCalloutComponent);
    const permission = {
      kind: 'permission',
      source: 'session',
      requestId: 'request-1',
      tabId: 'tab-1',
      text: 'Approve tool',
      canAlwaysAllow: false,
    };
    fixture.componentRef.setInput('callout', permission);
    fixture.detectChanges();
    expect(
      fixture.componentInstance
        .permissionItem()
        ?.actions.map((action) => action.id),
    ).not.toContain('always_allow');
    fixture.componentRef.setInput('callout', {
      ...permission,
      canAlwaysAllow: true,
    });
    fixture.detectChanges();
    expect(
      fixture.componentInstance
        .permissionItem()
        ?.actions.map((action) => action.id),
    ).toContain('always_allow');
  });

  it('sends a request that needs its full text to the full card', () => {
    TestBed.configureTestingModule({
      imports: [CompactSessionCalloutComponent],
    });
    const fixture = TestBed.createComponent(CompactSessionCalloutComponent);
    fixture.componentRef.setInput('callout', {
      kind: 'permission',
      source: 'session',
      requestId: 'request-1',
      tabId: 'tab-1',
      text: 'Run a script',
      canAlwaysAllow: true,
      needsFullCard: true,
    });
    const opened = jest.fn();
    fixture.componentInstance.openRequest.subscribe(opened);
    fixture.detectChanges();
    expect(
      fixture.componentInstance
        .permissionItem()
        ?.actions.map((action) => action.id),
    ).toEqual(['deny', 'deny_with_message']);
    const open = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
    ).find((button) => button.textContent?.trim() === 'Open to read');
    open?.click();
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('keeps a fixed height and emits Answer for a question', () => {
    TestBed.configureTestingModule({
      imports: [CompactSessionCalloutComponent],
    });
    const fixture = TestBed.createComponent(CompactSessionCalloutComponent);
    const answer = jest.fn();
    fixture.componentInstance.answer.subscribe(answer);
    fixture.componentRef.setInput('callout', {
      kind: 'question',
      text: 'Which target?',
      moreCount: 1,
    });
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(
      root.querySelector('[data-testid="cs-callout-question"]')?.className,
    ).toContain('h-20');
    expect(root.textContent).toContain('+1 more');
    (root.querySelector('button') as HTMLButtonElement).click();
    expect(answer).toHaveBeenCalledTimes(1);
  });
});
