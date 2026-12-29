import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ComposerRestoreService } from '@ptah-extension/chat';
import type { ProjectState } from '@ptah-extension/shared';
import { CreateGateComponent } from '../sections/create-gate.component';
import { JourneysComponent } from '../sections/journeys.component';
import { SectionFrameComponent } from '../sections/section-frame.component';
import {
  makeDecision,
  makePart,
  makeState,
  ROOT,
} from '../sections/section-test-data';
import { SystemMapComponent } from '../sections/system-map.component';
import { WaitingPanelComponent } from '../decisions/waiting-panel.component';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { ProjectStateStore } from '../state/project-state.store';
import { ASK_FIX_SENTENCE } from './project-banners.component';
import {
  fakeTab,
  pageTestProviders,
  rpcResponse,
  type FakeTab,
  type PullAnswer,
} from './page-test-data';
import { ProjectPageComponent, STALL_AFTER_MS } from './project-page.component';

const TAB = 'tab-1';

interface Setup {
  fixture: ComponentFixture<ProjectPageComponent>;
  root: HTMLElement;
  call: jest.Mock;
  tab: ReturnType<typeof signal<FakeTab | null>>;
  focus: jest.Mock;
}

async function flush(fixture: ComponentFixture<ProjectPageComponent>): Promise<void> {
  for (let i = 0; i < 4; i++) {
    fixture.detectChanges();
    await Promise.resolve();
  }
  fixture.detectChanges();
}

async function setup(
  answer: PullAnswer,
  tabOver: Partial<FakeTab> | null = {},
): Promise<Setup> {
  const call = jest.fn(() => Promise.resolve(rpcResponse(answer)));
  const tab = signal<FakeTab | null>(tabOver === null ? null : fakeTab(tabOver));
  TestBed.configureTestingModule({ providers: pageTestProviders(tab, call) });
  const fixture = TestBed.createComponent(ProjectPageComponent);
  fixture.componentRef.setInput('tabId', TAB);
  fixture.componentRef.setInput('workspaceRoot', ROOT);
  const focus = jest.fn();
  fixture.componentInstance.focusComposer.subscribe(focus);
  await flush(fixture);
  return { fixture, root: fixture.nativeElement as HTMLElement, call, tab, focus };
}

/** The stall timer is the only timer of the page that waits minutes. Counts those. */
function watchStallTimers() {
  const set = jest.spyOn(globalThis, 'setTimeout');
  const clear = jest.spyOn(globalThis, 'clearTimeout');
  const isStall = (delay: unknown): boolean =>
    typeof delay === 'number' && delay > 60_000;
  return {
    created: () =>
      set.mock.calls
        .map((call, i) => ({ delay: call[1], id: set.mock.results[i].value }))
        .filter((t) => isStall(t.delay))
        .map((t) => t.id),
    cleared: () => clear.mock.calls.map(([id]) => id),
    active(): unknown[] {
      const cleared = this.cleared();
      return this.created().filter((id) => !cleared.includes(id));
    },
  };
}

function text(root: HTMLElement, testId: string): string {
  return root.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

function stateOf(over: Partial<ProjectState> = {}): ProjectState {
  return makeState({ updatedAt: new Date().toISOString(), ...over });
}

describe('ProjectPageComponent', () => {
  afterEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
    jest.useRealTimers();
    TestBed.resetTestingModule();
  });

  describe('header and states', () => {
    it('shows the title, the stage, the status as text and the draft label', async () => {
      const { root } = await setup({
        kind: 'state',
        state: stateOf({
          title: 'Paid community',
          blueprint: { id: 'b', version: '1', status: 'draft', estimateNote: 'Numbers are rough.' },
        }),
      });
      expect(text(root, 'page-title')).toBe('Paid community');
      expect(text(root, 'page-stage')).toBe('Stage 1 of 4');
      expect(text(root, 'page-status')).toBe('Waiting: costly decision');
      expect(text(root, 'page-draft')).toBe('Draft estimate');
      expect(text(root, 'page-estimate-note')).toBe('Numbers are rough.');
    });

    it('says plainly when no deadline is set', async () => {
      const { root } = await setup({ kind: 'state', state: stateOf() });
      expect(text(root, 'dh-no-deadline')).toContain('No deadline set');
    });

    it('shows a deadline as an estimate', async () => {
      const { root } = await setup({
        kind: 'state',
        state: stateOf({ deadline: { label: 'Launch', weeks: 12, source: 'blueprint' } }),
      });
      expect(text(root, 'dh-deadline')).toBe('Launch: 12 weeks (estimate)');
    });

    it('shows "Ptah is reading your brief" while the file is missing and the agent runs', async () => {
      const { root } = await setup({ kind: 'missing' }, { status: 'streaming' });
      expect(text(root, 'page-empty')).toContain('Ptah is reading your brief');
      expect(root.querySelector('[data-testid="page-empty"]')?.getAttribute('role')).toBe('status');
    });

    it('does not claim reading when the agent is idle', async () => {
      const { root } = await setup({ kind: 'missing' });
      expect(root.querySelector('[data-testid="page-empty"]')).toBeNull();
      expect(text(root, 'page-missing')).toContain('no project page yet');
    });

    it('shows "Working" for a state with nothing waiting', async () => {
      const { root } = await setup({
        kind: 'state',
        state: stateOf({ status: 'working', decisions: [] }),
      });
      expect(text(root, 'page-status')).toBe('Working');
    });

    it('pulls again when the window gets focus', async () => {
      const { call, fixture } = await setup({ kind: 'state', state: stateOf() });
      const before = call.mock.calls.length;
      window.dispatchEvent(new Event('focus'));
      await flush(fixture);
      expect(call.mock.calls.length).toBe(before + 1);
    });
  });

  describe('banners', () => {
    it('shows a refused change as an alert and the status "Page not updated"', async () => {
      const { fixture, root } = await setup({ kind: 'state', state: stateOf() });
      TestBed.inject(ProjectStateStore).applyPush(ROOT, {
        kind: 'rejected',
        issues: [{ path: 'decisions[0]', message: 'Unknown option' }],
        at: new Date().toISOString(),
      });
      await flush(fixture);
      const banner = root.querySelector('[data-testid="banner-rejected"]');
      expect(banner?.getAttribute('role')).toBe('alert');
      expect(banner?.textContent).toContain('Unknown option');
      expect(text(root, 'page-status')).toBe('Page not updated');
    });

    it('shows a failed read as an alert with Retry', async () => {
      const { root, call, fixture } = await setup({ kind: 'failed' });
      const banner = root.querySelector('[data-testid="banner-read-failed"]');
      expect(banner?.getAttribute('role')).toBe('alert');
      const before = call.mock.calls.length;
      (banner?.querySelector('button') as HTMLButtonElement).click();
      await flush(fixture);
      expect(call.mock.calls.length).toBe(before + 1);
    });

    it('does not say it is loading after the first read failed', async () => {
      const { root } = await setup({ kind: 'failed' });
      expect(root.querySelector('[data-testid="banner-read-failed"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="page-loading"]')).toBeNull();
    });

    it('"Ask Ptah to fix it" puts the sentence in the chat box and never sends', async () => {
      const { fixture, root, call, focus } = await setup({ kind: 'state', state: stateOf() });
      const restore = jest.spyOn(TestBed.inject(ComposerRestoreService), 'restore');
      TestBed.inject(ProjectStateStore).applyPush(ROOT, {
        kind: 'rejected',
        issues: [],
        at: new Date().toISOString(),
      });
      await flush(fixture);
      const button = Array.from(
        root.querySelectorAll<HTMLButtonElement>('[data-testid="banner-rejected"] button'),
      ).find((b) => b.textContent?.includes('Ask Ptah to fix it'));
      button?.click();
      expect(restore).toHaveBeenCalledWith(TAB, [ASK_FIX_SENTENCE]);
      expect(focus).toHaveBeenCalledTimes(1);
      expect(call.mock.calls.every(([method]) => method === 'harness:get-project-state')).toBe(true);
    });

    describe('resumed', () => {
      it('shows for a tab this run did not launch while the project is not ready', async () => {
        const { root } = await setup(
          { kind: 'state', state: stateOf({ status: 'working' }) },
          { lastActivityAt: 1 },
        );
        const banner = root.querySelector('[data-testid="banner-resumed"]');
        expect(banner?.getAttribute('role')).toBe('status');
        expect(text(root, 'page-status')).toBe('Resumed');
      });

      it('"Catch me up" fills the chat box and hides the banner', async () => {
        const { fixture, root, focus } = await setup(
          { kind: 'state', state: stateOf({ status: 'working' }) },
          { lastActivityAt: 1 },
        );
        const restore = jest.spyOn(TestBed.inject(ComposerRestoreService), 'restore');
        const catchUp = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
          (b) => b.textContent?.includes('Catch me up'),
        );
        catchUp?.click();
        await flush(fixture);
        expect(restore).toHaveBeenCalledTimes(1);
        expect(focus).toHaveBeenCalledTimes(1);
        expect(root.querySelector('[data-testid="banner-resumed"]')).toBeNull();
      });

      it('does not show for a tab launched in this run', async () => {
        const { root } = await setup({ kind: 'state', state: stateOf({ status: 'working' }) });
        expect(root.querySelector('[data-testid="banner-resumed"]')).toBeNull();
      });

      it('does not show when the project is ready', async () => {
        const { root } = await setup(
          { kind: 'state', state: stateOf({ status: 'ready' }) },
          { lastActivityAt: 1 },
        );
        expect(root.querySelector('[data-testid="banner-resumed"]')).toBeNull();
      });
    });

    describe('stalled', () => {
      let timers: ReturnType<typeof watchStallTimers>;
      async function running(): Promise<Setup> {
        jest.useFakeTimers();
        timers = watchStallTimers();
        return setup({ kind: 'state', state: stateOf() }, {
          status: 'streaming',
          lastActivityAt: Date.now(),
        });
      }
      const stalledBanner = (root: HTMLElement) =>
        root.querySelector('[data-testid="banner-stalled"]');

      it('appears after four minutes without a change, as a status', async () => {
        const { fixture, root } = await running();
        expect(stalledBanner(root)).toBeNull();
        jest.advanceTimersByTime(STALL_AFTER_MS - 1000);
        await flush(fixture);
        expect(stalledBanner(root)).toBeNull();
        jest.advanceTimersByTime(1000);
        await flush(fixture);
        expect(stalledBanner(root)?.getAttribute('role')).toBe('status');
        expect(text(root, 'page-status')).toBe('Stalled');
      });

      it('keeps one timer and clears it when the page is destroyed', async () => {
        const { fixture } = await running();
        expect(timers.active()).toHaveLength(1);
        fixture.destroy();
        expect(timers.active()).toHaveLength(0);
      });

      it('is reset by activity of the tab and re-arms a single timer', async () => {
        const { fixture, root, tab } = await running();
        jest.advanceTimersByTime(STALL_AFTER_MS - 1000);
        tab.update((t) => (t ? { ...t, lastActivityAt: Date.now() } : t));
        await flush(fixture);
        jest.advanceTimersByTime(2000);
        await flush(fixture);
        expect(stalledBanner(root)).toBeNull();
        expect(timers.created()).toHaveLength(2);
        expect(timers.active()).toHaveLength(1);
        jest.advanceTimersByTime(STALL_AFTER_MS);
        await flush(fixture);
        expect(stalledBanner(root)).not.toBeNull();
      });

      it('is reset by Retry, which pulls the file and posts nothing', async () => {
        const { fixture, root, call } = await running();
        jest.advanceTimersByTime(STALL_AFTER_MS);
        await flush(fixture);
        const restore = jest.spyOn(TestBed.inject(ComposerRestoreService), 'restore');
        const before = call.mock.calls.length;
        const retry = Array.from(
          root.querySelectorAll<HTMLButtonElement>('[data-testid="banner-stalled"] button'),
        ).find((b) => b.textContent?.includes('Retry'));
        retry?.click();
        await flush(fixture);
        expect(stalledBanner(root)).toBeNull();
        expect(call.mock.calls.length).toBe(before + 1);
        expect(call.mock.calls.every(([method]) => method === 'harness:get-project-state')).toBe(true);
        expect(restore).not.toHaveBeenCalled();
        // The first timer fired; Retry armed exactly one new one.
        expect(timers.created()).toHaveLength(2);
        jest.advanceTimersByTime(STALL_AFTER_MS);
        await flush(fixture);
        expect(stalledBanner(root)).not.toBeNull();
      });

      it('"Stop and keep the page" hides the banner until the next activity', async () => {
        const { fixture, root, tab } = await running();
        jest.advanceTimersByTime(STALL_AFTER_MS);
        await flush(fixture);
        const stop = Array.from(
          root.querySelectorAll<HTMLButtonElement>('[data-testid="banner-stalled"] button'),
        ).find((b) => b.textContent?.includes('Stop and keep the page'));
        stop?.click();
        await flush(fixture);
        expect(stalledBanner(root)).toBeNull();
        tab.update((t) => (t ? { ...t, lastActivityAt: Date.now() } : t));
        jest.advanceTimersByTime(STALL_AFTER_MS);
        await flush(fixture);
        expect(stalledBanner(root)).not.toBeNull();
      });

      it('never shows while the agent is idle', async () => {
        jest.useFakeTimers();
        timers = watchStallTimers();
        const { fixture, root } = await setup(
          { kind: 'state', state: stateOf() },
          { status: 'loaded', lastActivityAt: Date.now() },
        );
        expect(timers.created()).toHaveLength(0);
        jest.advanceTimersByTime(STALL_AFTER_MS * 2);
        await flush(fixture);
        expect(stalledBanner(root)).toBeNull();
      });
    });
  });

  describe('answers and chat box', () => {
    it('asks the host to focus the chat box when an answer reaches it', async () => {
      const { fixture, focus } = await setup({ kind: 'state', state: stateOf() });
      const outbox = TestBed.inject(ProjectOutboxService);
      const decision = makeDecision();
      expect(outbox.draftDecision(ROOT, decision, 'sso')).toBe(true);
      await flush(fixture);
      expect(focus).not.toHaveBeenCalled();
      outbox.composeDrafted(ROOT, TAB);
      await flush(fixture);
      expect(focus).toHaveBeenCalledTimes(1);
    });

    it('asks the host to focus the chat box when a part removal reaches it', async () => {
      const { fixture, focus } = await setup({
        kind: 'state',
        state: stateOf({ parts: [makePart({ id: 'api', name: 'API' })] }),
      });
      const outbox = TestBed.inject(ProjectOutboxService);
      expect(outbox.draftPartRemoval(ROOT, { id: 'api', name: 'API' })).toBe(true);
      await flush(fixture);
      expect(focus).not.toHaveBeenCalled();
      outbox.composeDrafted(ROOT, TAB);
      await flush(fixture);
      expect(focus).toHaveBeenCalledTimes(1);
    });

    it('asks the host to focus the chat box again when an answer is put back', async () => {
      const { fixture, focus } = await setup({ kind: 'state', state: stateOf() });
      const outbox = TestBed.inject(ProjectOutboxService);
      const now = jest.spyOn(Date, 'now');
      now.mockReturnValue(10_000_000_000_000);
      outbox.draftDecision(ROOT, makeDecision(), 'sso');
      outbox.composeDrafted(ROOT, TAB);
      await flush(fixture);
      expect(focus).toHaveBeenCalledTimes(1);
      const id = outbox.recordFor(ROOT)().entries[0].id;
      now.mockReturnValue(10_000_000_005_000);
      // The chat box took the text, so putting it back is a real action.
      TestBed.inject(ComposerRestoreService).consume(TAB);
      expect(outbox.putBack(ROOT, TAB, id)).toBe(true);
      await flush(fixture);
      expect(focus).toHaveBeenCalledTimes(2);
    });

    it('does not ask for focus when an answer leaves the chat box', async () => {
      const { fixture, focus } = await setup({ kind: 'state', state: stateOf() });
      const outbox = TestBed.inject(ProjectOutboxService);
      outbox.draftDecision(ROOT, makeDecision(), 'sso');
      outbox.composeDrafted(ROOT, TAB);
      await flush(fixture);
      focus.mockClear();
      outbox.withdraw(ROOT, outbox.recordFor(ROOT)().entries[0].id);
      await flush(fixture);
      expect(focus).not.toHaveBeenCalled();
    });

    it('asks the host to focus the chat box when a decision view reports a filled chat box', async () => {
      const { fixture, focus } = await setup({ kind: 'state', state: stateOf() });
      const panel = fixture.debugElement.query(By.directive(WaitingPanelComponent));
      panel.componentInstance.openDecision.emit('auth');
      await flush(fixture);
      fixture.debugElement.query(By.css('ptah-decision-view')).componentInstance.composerFilled.emit();
      expect(focus).toHaveBeenCalledTimes(1);
    });

    it('asks the host to focus the chat box when the system map reports a filled chat box', async () => {
      const { fixture, focus } = await setup({ kind: 'state', state: stateOf() });
      fixture.debugElement.query(By.directive(SystemMapComponent)).componentInstance.composerFilled.emit();
      expect(focus).toHaveBeenCalledTimes(1);
    });

    it('opens the decision that blocks the create gate', async () => {
      const { fixture } = await setup({ kind: 'state', state: stateOf() });
      fixture.debugElement
        .query(By.directive(CreateGateComponent))
        .componentInstance.blockerRequested.emit({ kind: 'decision', decisionId: 'auth' });
      await flush(fixture);
      expect(fixture.debugElement.query(By.css('ptah-decision-view'))).not.toBeNull();
    });

    it('does not ask for focus on a plain draft that stays on the page', async () => {
      const { fixture, focus } = await setup({ kind: 'state', state: stateOf() });
      TestBed.inject(ProjectOutboxService).draftDecision(ROOT, makeDecision(), 'sso');
      await flush(fixture);
      expect(focus).not.toHaveBeenCalled();
    });
  });

  describe('sections and wiring', () => {
    const rich = () =>
      stateOf({
        parts: [
          makePart({ id: 'api', name: 'API' }),
          makePart({ id: 'web', name: 'Web', glyph: 'W', grid: { col: 2, row: 1 } }),
        ],
        roadmap: [
          { id: 'r1', label: 'Start', weeks: '1', items: [], dependsOnDecisions: [], dependsOnParts: [] },
        ],
        risks: [{ id: 'k1', label: 'Late', kind: 'time', level: 'high', why: 'Tight.' }],
        journeys: [{ id: 'j1', label: 'Join', steps: [{ label: 'Open', partId: 'api' }] }],
      });

    it('opens only the first two collapsible sections at narrow width', async () => {
      const { fixture } = await setup({ kind: 'state', state: rich() });
      const frames = fixture.debugElement
        .queryAll(By.directive(SectionFrameComponent))
        .map((d) => d.componentInstance as SectionFrameComponent);
      const flags = frames.map((f) => f.startOpen());
      expect(flags.length).toBeGreaterThanOrEqual(4);
      expect(flags.slice(0, 2)).toEqual([true, true]);
      expect(flags.slice(2).every((f) => !f)).toBe(true);
    });

    it('sends a journey step to the map', async () => {
      const { fixture } = await setup({ kind: 'state', state: rich() });
      const show = jest.spyOn(SystemMapComponent.prototype, 'showPart');
      fixture.debugElement
        .query(By.directive(JourneysComponent))
        .componentInstance.partRequested.emit('api');
      expect(show).toHaveBeenCalledWith('api');
    });

    it('opens the decision a risk links to and comes back', async () => {
      const { fixture, root } = await setup({
        kind: 'state',
        state: rich(),
      });
      const panel = fixture.debugElement.query(By.directive(WaitingPanelComponent));
      panel.componentInstance.openDecision.emit('auth');
      await flush(fixture);
      expect(root.querySelector('ptah-decision-view')).not.toBeNull();
      expect(root.querySelector('ptah-dashboard-header')).toBeNull();
      root.querySelector('ptah-decision-view')?.dispatchEvent(new Event('x'));
      const back = fixture.debugElement.query(By.css('ptah-decision-view')).componentInstance;
      back.back.emit();
      await flush(fixture);
      expect(root.querySelector('ptah-decision-view')).toBeNull();
      expect(root.querySelector('ptah-dashboard-header')).not.toBeNull();
    });

    it('does not render the open-questions section: the waiting panel lists them', async () => {
      const { root } = await setup({
        kind: 'state',
        state: stateOf({
          questions: [{ id: 'q1', label: 'Who pays?', answer: null, source: 'agent' }],
        }),
      });
      expect(root.querySelector('ptah-open-questions')).toBeNull();
      expect(root.querySelector('ptah-waiting-questions')).not.toBeNull();
    });

    it('lets the left navigation scroll to a section', async () => {
      const { root } = await setup({ kind: 'state', state: rich() });
      const target = root.querySelector('[data-section="risks"]') as HTMLElement;
      target.scrollIntoView = jest.fn();
      const button = Array.from(
        root.querySelectorAll<HTMLButtonElement>('nav[aria-label="Page sections"] button'),
      ).find((b) => b.textContent?.trim() === 'Risks');
      button?.click();
      expect(target.scrollIntoView).toHaveBeenCalled();
    });

    it('opens the settled section when search picks an answered question, and scrolls to decisions for an open one', async () => {
      const { fixture, root } = await setup({
        kind: 'state',
        state: stateOf({
          questions: [
            { id: 'q-done', label: 'Who pays?', answer: 'Members', source: 'agent' },
            { id: 'q-open', label: 'When launch?', answer: null, source: 'agent' },
          ],
        }),
      });
      const field = root.querySelector('ptah-project-search input') as HTMLInputElement;
      field.value = 'who pays';
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      const settledButton = root.querySelector('ptah-settled-facts button') as HTMLButtonElement;
      expect(settledButton.getAttribute('aria-expanded')).toBe('false');
      (root.querySelector('ptah-project-search button[data-id="q-done"]') as HTMLButtonElement).click();
      await flush(fixture);
      expect(settledButton.getAttribute('aria-expanded')).toBe('true');

      const decisionsSection = root.querySelector('[data-section="decisions"]') as HTMLElement;
      decisionsSection.scrollIntoView = jest.fn();
      field.value = 'when launch';
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      (root.querySelector('ptah-project-search button[data-id="q-open"]') as HTMLButtonElement).click();
      await flush(fixture);
      expect(decisionsSection.scrollIntoView).toHaveBeenCalled();
    });
  });
});
