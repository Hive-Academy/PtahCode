import {
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  input,
  output,
  signal,
} from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { makeDecision, makeState, ROOT } from '../sections/section-test-data';
import {
  FakeResizeObserver,
  resizeObservers,
} from '../sections/section-test-observer';
import { ProjectStateStore } from '../state/project-state.store';
import { fakeTab, pageTestProviders, type FakeTab } from './page-test-data';
import { ProjectPageHostComponent } from './project-page-host.component';
import { ProjectPageComponent } from './project-page.component';

@Component({
  selector: 'ptah-project-page',
  standalone: true,
  template: '<input data-testid="page-field" />',
})
class PageStub {
  public readonly tabId = input.required<string>();
  public readonly workspaceRoot = input.required<string>();
  public readonly focusComposer = output<void>();
}

@Component({
  selector: 'ptah-session-embed',
  standalone: true,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <textarea data-testid="subagent-box"></textarea>
    <ptah-chat-input><textarea data-testid="chat-box"></textarea></ptah-chat-input>
  `,
})
class EmbedStub {}

@Component({
  standalone: true,
  imports: [ProjectPageHostComponent, EmbedStub],
  template: `<ptah-project-page-host tabId="tab-1"
    ><ptah-session-embed
  /></ptah-project-page-host>`,
})
class Wrapper {}

function setup(tab: FakeTab | null = fakeTab()): ComponentFixture<Wrapper> {
  FakeResizeObserver.install();
  TestBed.configureTestingModule({
    providers: pageTestProviders(signal(tab), () =>
      Promise.resolve({ isSuccess: () => false }),
    ),
  });
  TestBed.overrideComponent(ProjectPageHostComponent, {
    remove: { imports: [ProjectPageComponent] },
    add: { imports: [PageStub] },
  });
  const fixture = TestBed.createComponent(Wrapper);
  fixture.detectChanges();
  return fixture;
}

function widthIs(fixture: ComponentFixture<Wrapper>, width: number): void {
  const root = (fixture.nativeElement as HTMLElement).querySelector(
    '[data-testid="page-host"]',
  );
  FakeResizeObserver.fire(root as Element, width);
  fixture.detectChanges();
}

const q = (fixture: ComponentFixture<Wrapper>, sel: string) =>
  (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(sel);

describe('ProjectPageHostComponent', () => {
  afterEach(() => {
    FakeResizeObserver.uninstall();
    TestBed.resetTestingModule();
  });

  it('shows the page and the chat side by side when wide, with no tabs', () => {
    const fixture = setup();
    widthIs(fixture, 1200);
    expect(q(fixture, '[role="tablist"]')).toBeNull();
    expect(q(fixture, '[data-testid="pane-page"]')?.hidden).toBe(false);
    expect(q(fixture, '[data-testid="pane-chat"]')?.hidden).toBe(false);
    expect(q(fixture, 'ptah-project-page')).not.toBeNull();
  });

  describe('narrow', () => {
    it('offers Page and Chat tabs; the Page tab is selected first', () => {
      const fixture = setup();
      widthIs(fixture, 600);
      expect(q(fixture, '[role="tablist"]')).not.toBeNull();
      const tabs = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
          '[role="tab"]',
        ),
      );
      expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual([
        'true',
        'false',
      ]);
      expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1']);
      expect(q(fixture, '[data-testid="pane-chat"]')?.hidden).toBe(true);
      expect(
        q(fixture, '[data-testid="pane-page"]')?.getAttribute('role'),
      ).toBe('tabpanel');
    });

    it('keeps the chat mounted when the Page tab is shown, and the same element after a switch', () => {
      const fixture = setup();
      widthIs(fixture, 600);
      const box = q(fixture, '[data-testid="chat-box"]');
      expect(box?.isConnected).toBe(true);
      q(fixture, '[data-tab="chat"]')?.click();
      fixture.detectChanges();
      expect(q(fixture, '[data-testid="pane-chat"]')?.hidden).toBe(false);
      expect(q(fixture, '[data-testid="pane-page"]')?.hidden).toBe(true);
      q(fixture, '[data-tab="page"]')?.click();
      fixture.detectChanges();
      expect(q(fixture, '[data-testid="chat-box"]')).toBe(box);
    });

    it('moves between the tabs with the arrow keys, Home and End', async () => {
      const fixture = setup();
      widthIs(fixture, 600);
      const press = async (key: string) => {
        const current = q(
          fixture,
          '[role="tab"][aria-selected="true"]',
        ) as HTMLElement;
        current.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
        fixture.detectChanges();
        await fixture.whenStable();
      };
      await press('ArrowRight');
      expect(
        q(fixture, '[data-tab="chat"]')?.getAttribute('aria-selected'),
      ).toBe('true');
      expect(document.activeElement).toBe(q(fixture, '[data-tab="chat"]'));
      await press('ArrowRight');
      expect(
        q(fixture, '[data-tab="page"]')?.getAttribute('aria-selected'),
      ).toBe('true');
      await press('End');
      expect(
        q(fixture, '[data-tab="chat"]')?.getAttribute('aria-selected'),
      ).toBe('true');
      await press('Home');
      expect(
        q(fixture, '[data-tab="page"]')?.getAttribute('aria-selected'),
      ).toBe('true');
      await press('ArrowLeft');
      expect(
        q(fixture, '[data-tab="chat"]')?.getAttribute('aria-selected'),
      ).toBe('true');
    });

    it('says in text how many things wait, on the Chat tab', () => {
      const fixture = setup();
      TestBed.inject(ProjectStateStore).applyPull(ROOT, {
        kind: 'ok',
        state: makeState({
          decisions: [makeDecision(), makeDecision({ id: 'b', title: 'B?' })],
        }),
      });
      widthIs(fixture, 600);
      expect(q(fixture, '[data-tab="chat"]')?.textContent).toContain(
        '2 waiting',
      );
      expect(q(fixture, '[data-tab="page"]')?.textContent).not.toContain(
        'waiting',
      );
    });

    it('shows the Chat tab before it focuses the chat box', async () => {
      const fixture = setup();
      widthIs(fixture, 600);
      const box = q(fixture, '[data-testid="chat-box"]') as HTMLTextAreaElement;
      const subagentFocus = jest.spyOn(
        q(fixture, '[data-testid="subagent-box"]') as HTMLTextAreaElement,
        'focus',
      );
      const seenHidden: boolean[] = [];
      jest.spyOn(box, 'focus').mockImplementation(() => {
        // A missing pane counts as hidden.
        seenHidden.push(
          q(fixture, '[data-testid="pane-chat"]')?.hidden !== false,
        );
      });
      const stub = fixture.debugElement.query(
        (d) => d.componentInstance instanceof PageStub,
      );
      (stub.componentInstance as PageStub).focusComposer.emit();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(
        q(fixture, '[data-tab="chat"]')?.getAttribute('aria-selected'),
      ).toBe('true');
      expect(seenHidden).toEqual([false]);
      expect(subagentFocus).not.toHaveBeenCalled();
    });
  });

  it('focuses the chat box straight away when wide', () => {
    const fixture = setup();
    widthIs(fixture, 1200);
    const box = q(fixture, '[data-testid="chat-box"]') as HTMLTextAreaElement;
    const focus = jest.spyOn(box, 'focus');
    const subagentFocus = jest.spyOn(
      q(fixture, '[data-testid="subagent-box"]') as HTMLTextAreaElement,
      'focus',
    );
    const stub = fixture.debugElement.query(
      (d) => d.componentInstance instanceof PageStub,
    );
    (stub.componentInstance as PageStub).focusComposer.emit();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(subagentFocus).not.toHaveBeenCalled();
  });

  it('renders no page and no tabs when the tab is not found, and keeps the chat', () => {
    const fixture = setup(null);
    widthIs(fixture, 600);
    expect(q(fixture, 'ptah-project-page')).toBeNull();
    expect(q(fixture, '[role="tablist"]')).toBeNull();
    expect(q(fixture, '[data-testid="pane-chat"]')?.hidden).toBe(false);
    expect(q(fixture, '[data-testid="chat-box"]')).not.toBeNull();
  });

  it('releases its resize observer when it is destroyed', () => {
    const fixture = setup();
    expect(resizeObservers().some((o) => !o.disconnected)).toBe(true);
    fixture.destroy();
    expect(resizeObservers().every((o) => o.disconnected)).toBe(true);
  });
});
