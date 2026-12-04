import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type {
  SessionBudgetStage,
  SessionBudgetState,
} from '@ptah-extension/shared';
import { SessionBudgetBannerComponent } from './session-budget-banner.component';

const BASE: SessionBudgetState = {
  sessionId: '11111111-1111-4111-8111-111111111111',
  stage: 'handoff',
  unit: 'tokens',
  measure: 'tokens',
  used: 41_200_000,
  limit: 50_000_000,
  percent: 82.4,
  lowerBound: false,
  revision: 7,
  compactions: 0,
  autoHandoff: false,
};

describe('SessionBudgetBannerComponent', () => {
  let fixture: ComponentFixture<SessionBudgetBannerComponent>;

  function render(
    budget: SessionBudgetState | null,
    extra: {
      dismissedStage?: SessionBudgetStage | null;
      wrapUpSent?: boolean;
      autoHandoffQueued?: boolean;
      handoffLabel?: string;
    } = {},
  ): HTMLElement {
    TestBed.configureTestingModule({ imports: [SessionBudgetBannerComponent] });
    fixture = TestBed.createComponent(SessionBudgetBannerComponent);
    fixture.componentRef.setInput('budget', budget);
    fixture.componentRef.setInput('displayStage', budget?.stage ?? null);
    if (extra.dismissedStage !== undefined) {
      fixture.componentRef.setInput('dismissedStage', extra.dismissedStage);
    }
    if (extra.wrapUpSent !== undefined) {
      fixture.componentRef.setInput('wrapUpSent', extra.wrapUpSent);
    }
    if (extra.handoffLabel !== undefined) fixture.componentRef.setInput('handoffLabel', extra.handoffLabel);
    if (extra.autoHandoffQueued !== undefined) {
      fixture.componentRef.setInput(
        'autoHandoffQueued',
        extra.autoHandoffQueued,
      );
    }
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function byTestId<T extends HTMLElement = HTMLElement>(
    host: HTMLElement,
    id: string,
  ): T | null {
    return host.querySelector<T>(`[data-testid="${id}"]`);
  }

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  describe('automatic hand-off', () => {
    const LIMIT: SessionBudgetState = { ...BASE, stage: 'limit' };

    it.each(['Wrap-up requested', 'Handoff recorded', 'Handoff completed', 'Handoff failed'])('shows %s', (label) => {
      const host = render(LIMIT, { handoffLabel: label });
      expect(byTestId(host, 'session-budget-wrap-up')?.textContent?.trim()).toBe(label);
      expect(Boolean(byTestId(host, 'session-budget-retry'))).toBe(label === 'Handoff failed');
    });

    it('explains a failed hand-off with Ptah-labeled copy that names the retry control and does not claim the cause', () => {
      const failed = render(LIMIT, { handoffLabel: 'Handoff failed' });
      expect(byTestId(failed, 'session-budget-handoff-failed')?.textContent).toContain(
        'Ptah budget monitor could not complete the session handoff. Check the transcript, then use Retry handoff to try again.',
      );
      expect(byTestId(failed, 'session-budget-retry')).not.toBeNull();
    });

    it('shows no failure copy for a recorded hand-off', () => {
      const host = render(LIMIT, { handoffLabel: 'Handoff recorded' });
      expect(byTestId(host, 'session-budget-handoff-failed')).toBeNull();
    });

    it('shows nothing about it unless it is queued', () => {
      const host = render(LIMIT);
      expect(byTestId(host, 'session-budget-auto-queued')).toBeNull();
    });

    it('says it is queued inside the alert and emits Cancel', () => {
      const host = render(LIMIT, { autoHandoffQueued: true, wrapUpSent: true });
      const notice = byTestId(host, 'session-budget-auto-queued');
      expect(notice?.textContent).toContain('Automatic handoff queued');
      expect(
        byTestId(host, 'session-budget-banner')?.getAttribute('role'),
      ).toBe('alert');
      const cancel = byTestId<HTMLButtonElement>(
        host,
        'session-budget-auto-cancel',
      );
      expect(cancel?.getAttribute('aria-label')).toBe(
        'Cancel the automatic hand-off',
      );
      let cancelled = 0;
      fixture.componentInstance.cancelAutoHandoff.subscribe(() => cancelled++);
      cancel?.click();
      expect(cancelled).toBe(1);
    });

    it('shows waiting work and emits manual Cancel', () => {
      const host = render(LIMIT, { wrapUpSent: true });
      fixture.componentRef.setInput('manualWrapUpQueued', true);
      fixture.componentRef.setInput('advisoryWait', 'Waiting for 2 background tasks: task-a, task-b');
      fixture.detectChanges();
      expect(byTestId(host, 'session-budget-wait')?.textContent).toBe('Waiting for 2 background tasks: task-a, task-b');
      let cancelled = 0;
      fixture.componentInstance.cancelManualWrapUp.subscribe(() => cancelled++);
      byTestId<HTMLButtonElement>(host, 'session-budget-manual-cancel')?.click();
      expect(cancelled).toBe(1);
    });

    it('shows the deferred retirement notice', () => {
      const host = render(LIMIT, { handoffLabel: 'Handoff recorded' });
      fixture.componentRef.setInput('handoffNotice', 'Previous session stays open until 2 tasks finish');
      fixture.detectChanges();
      expect(byTestId(host, 'session-budget-handoff-notice')?.textContent).toBe('Previous session stays open until 2 tasks finish');
    });

    it('stays visible while queued even when the limit notice was dismissed', () => {
      const host = render(LIMIT, {
        dismissedStage: 'limit',
        autoHandoffQueued: true,
      });
      expect(byTestId(host, 'session-budget-auto-cancel')).not.toBeNull();
    });
  });

  it.each(['normal', 'tighten', 'unknown'] as const)(
    'shows nothing at the %s stage',
    (stage) => {
      const host = render({ ...BASE, stage });
      expect(byTestId(host, 'session-budget-banner')).toBeNull();
    },
  );

  it('shows nothing without a budget', () => {
    const host = render(null);
    expect(byTestId(host, 'session-budget-banner')).toBeNull();
  });

  it('shows a live handoff over a lower authoritative stage', () => {
    const host = render({ ...BASE, stage: 'tighten' });
    expect(byTestId(host, 'session-budget-banner')).toBeNull();
    fixture.componentRef.setInput('displayStage', 'handoff');
    fixture.detectChanges();
    expect(byTestId(host, 'session-budget-banner')).not.toBeNull();
  });

  it('shows the handoff banner with the usage title, body, meter and two buttons', () => {
    const host = render(BASE);
    const banner = byTestId(host, 'session-budget-banner');
    expect(banner).not.toBeNull();
    expect(banner?.getAttribute('role')).toBe('status');
    expect(banner?.classList).toContain('border-warning/30');
    expect(byTestId(host, 'session-budget-title')?.textContent?.trim()).toBe(
      'Session used 41.2M of 50.0M Raw session tokens',
    );
    expect(byTestId(host, 'session-budget-body')?.textContent?.trim()).toBe(
      'Ask the agent to finish its running work, write a handoff document and give you a prompt for a new session. This is a lifetime figure for the session, not the current context size. Weighted session tokens are recommended; choose Weighted session tokens in Session budget settings.',
    );
    expect(
      byTestId(host, 'session-budget-meter')?.getAttribute('aria-valuenow'),
    ).toBe('82.4');
    expect(
      byTestId<HTMLElement>(host, 'session-budget-meter')?.style.width,
    ).toBe('82.4%');
    const wrapUp = byTestId<HTMLButtonElement>(host, 'session-budget-wrap-up');
    expect(wrapUp?.textContent?.trim()).toBe('Wrap up & hand off');
    expect(wrapUp?.disabled).toBe(false);
    expect(byTestId(host, 'session-budget-dismiss')?.textContent?.trim()).toBe(
      'Dismiss',
    );
    expect(host.querySelectorAll('button')).toHaveLength(2);
  });

  it('labels weighted session tokens and omits the raw recommendation', () => {
    const host = render({ ...BASE, measure: 'weighted-tokens' });
    expect(byTestId(host, 'session-budget-title')?.textContent).toContain('Weighted session tokens');
    const tooltip = byTestId(host, 'session-budget-banner')?.getAttribute('title');
    expect(tooltip).toContain('lifetime figure for the session');
    expect(tooltip).not.toContain('recommended');
  });

  it('keeps the advice reachable: tooltip, description and a meter with a range', () => {
    const host = render(BASE, { wrapUpSent: true });
    const banner = byTestId(host, 'session-budget-banner');
    const body = byTestId(host, 'session-budget-body');
    const bodyId = body?.id ?? '';
    expect(bodyId).not.toBe('');
    expect(banner?.getAttribute('aria-live')).toBe('polite');
    expect(banner?.getAttribute('title')).toBe(body?.textContent?.trim());
    expect(banner?.getAttribute('aria-describedby')).toBe(bodyId);
    // The disabled wrap-up keeps the link, and Dismiss stays focusable with it.
    expect(
      byTestId(host, 'session-budget-wrap-up')?.getAttribute(
        'aria-describedby',
      ),
    ).toBe(bodyId);
    const dismiss = byTestId<HTMLButtonElement>(host, 'session-budget-dismiss');
    expect(dismiss?.disabled).toBe(false);
    expect(dismiss?.getAttribute('aria-describedby')).toBe(bodyId);
    const meter = byTestId(host, 'session-budget-meter');
    expect(meter?.getAttribute('role')).toBe('meter');
    expect(meter?.getAttribute('aria-valuemin')).toBe('0');
    expect(meter?.getAttribute('aria-valuemax')).toBe('100');
  });

  it('lets the actions wrap under the text in a narrow pane', () => {
    const host = render(BASE, { autoHandoffQueued: true });
    const actions = byTestId(host, 'session-budget-wrap-up')?.parentElement;
    expect(actions?.classList).toContain('flex-shrink-0');
    expect(actions?.parentElement?.classList).toContain('flex-wrap');
    expect(host.querySelectorAll('button')).toHaveLength(3);
  });

  it('emits wrapUp on the primary button', () => {
    const host = render(BASE);
    const emitted = jest.fn();
    fixture.componentInstance.wrapUp.subscribe(emitted);

    byTestId<HTMLButtonElement>(host, 'session-budget-wrap-up')?.click();

    expect(emitted).toHaveBeenCalledTimes(1);
  });

  it('disables the primary button once the wrap-up was sent', () => {
    const host = render(BASE, { wrapUpSent: true });
    const wrapUp = byTestId<HTMLButtonElement>(host, 'session-budget-wrap-up');
    expect(wrapUp?.disabled).toBe(true);
    expect(wrapUp?.textContent?.trim()).toBe('Wrap-up requested');
  });

  it('emits dismiss and hides once the parent records the dismissed stage', () => {
    const host = render(BASE);
    const emitted = jest.fn();
    fixture.componentInstance.dismiss.subscribe(emitted);

    byTestId<HTMLButtonElement>(host, 'session-budget-dismiss')?.click();
    expect(emitted).toHaveBeenCalledTimes(1);

    fixture.componentRef.setInput('dismissedStage', 'handoff');
    fixture.detectChanges();
    expect(byTestId(host, 'session-budget-banner')).toBeNull();
  });

  it('reappears at the limit stage with the error tone after a handoff dismissal', () => {
    const host = render(BASE, { dismissedStage: 'handoff' });
    expect(byTestId(host, 'session-budget-banner')).toBeNull();

    fixture.componentRef.setInput('budget', {
      ...BASE,
      stage: 'limit',
      used: 50_100_000,
      percent: 100.2,
    });
    fixture.componentRef.setInput('displayStage', 'limit');
    fixture.detectChanges();

    const banner = byTestId(host, 'session-budget-banner');
    expect(banner).not.toBeNull();
    expect(banner?.getAttribute('role')).toBe('alert');
    expect(banner?.classList).toContain('border-error/40');
    expect(
      byTestId(host, 'session-budget-meter')?.getAttribute('aria-valuenow'),
    ).toBe('100');
    expect(
      byTestId<HTMLElement>(host, 'session-budget-meter')?.style.width,
    ).toBe('100%');
  });

  it('stays hidden at the limit once the limit stage was dismissed', () => {
    const host = render(
      { ...BASE, stage: 'limit' },
      { dismissedStage: 'limit' },
    );
    expect(byTestId(host, 'session-budget-banner')).toBeNull();
  });
});
