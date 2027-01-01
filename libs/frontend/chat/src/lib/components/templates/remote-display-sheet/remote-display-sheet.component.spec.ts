import { Component, input, output, signal } from '@angular/core';
import {
  DeferBlockState,
  TestBed,
  type ComponentFixture,
} from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { DisplayFileItem } from '@ptah-extension/chat-ui';
import {
  DisplayPanelComponent,
  type DisplayPanelViewStateChange,
  type DisplaySurface,
} from '@ptah-extension/chat-ui/display-panel';
import {
  ClaudeRpcService,
  ThemeService,
  VSCodeService,
} from '@ptah-extension/core';
import type { SurfaceViewState } from '@ptah-extension/declarative-dashboard';
import type { ArtifactRecord } from '@ptah-extension/shared';
import { ActionBannerService } from '../../../services/action-banner.service';
import { ArtifactStore } from '../../../services/artifact.store';
import { DisplayDockState } from '../../../services/display-dock/display-dock.state';
import { DisplayWindowSync } from '../../../services/display-window/display-window-sync.service';
import {
  RemoteDisplaySheetComponent,
  type RemoteDisplayNeedsYou,
} from './remote-display-sheet.component';

@Component({ selector: 'ptah-display-panel', standalone: true, template: '' })
class StubPanel {
  readonly surfaces = input<readonly DisplaySurface[]>([]);
  readonly files = input<readonly DisplayFileItem[]>([]);
  readonly open = input(true);
  readonly selectedKey = input<string | null>(null);
  readonly scrollToSelectedOnMount = input(false);
  readonly pinned = input(false);
  readonly viewStates = input<ReadonlyMap<string, SurfaceViewState>>(new Map());
  readonly selectedKeyChange = output<string>();
  readonly fullscreenChange = output<boolean>();
  readonly viewStateChange = output<DisplayPanelViewStateChange>();
  readonly openExternal = output<string>();
  readonly retryArtifacts = output<void>();
}

/** A parent like ChatView: it mounts the sheet only while the dock is open. */
@Component({
  selector: 'ptah-test-host',
  standalone: true,
  imports: [RemoteDisplaySheetComponent],
  template: `
    <button id="opener" type="button">Open</button>
    @if (dock.tab(tabId()).open) {
      <ptah-remote-display-sheet
        [dock]="dock"
        [tabId]="tabId()"
        [overlay]="overlay()"
        [needsYou]="needsYou()"
      />
    }
  `,
})
class HostComponent {
  readonly dock = new DisplayDockState();
  readonly overlay = signal(true);
  readonly tabId = signal('tab-1');
  readonly needsYou = signal<RemoteDisplayNeedsYou>({
    questions: 0,
    permissions: 0,
  });
}

const surface: DisplaySurface = {
  key: 'id:chart',
  title: 'Chart',
  fenceKey: 'fence-1',
  createdSeq: 1,
  updatedSeq: 1,
  retainedViewStateIds: new Set(['table']),
} as unknown as DisplaySurface;

const artifact: ArtifactRecord = {
  id: 'abcdefghijklmnop',
  title: 'Report',
  revision: 1,
  sessionId: 'tab-1',
  viewerUrl: 'ptah-artifact://abcdefghijklmnop/index.html',
  createdAt: '2026-10-20T12:00:00.000Z',
};

describe('RemoteDisplaySheetComponent', () => {
  let call: jest.Mock;
  let openExternalLinkFallback: jest.Mock;
  let reload: jest.Mock;
  let artifacts: readonly ArtifactRecord[];
  let fixture: ComponentFixture<HostComponent>;
  let dock: DisplayDockState;

  beforeEach(() => {
    call = jest.fn();
    openExternalLinkFallback = jest.fn(() => true);
    reload = jest.fn();
    artifacts = [];
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [
        { provide: ActionBannerService, useValue: { showError: jest.fn() } },
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: {
            isElectron: true,
            isAvailableRemotely: () => false,
            openExternalLinkFallback,
          },
        },
        {
          provide: ThemeService,
          useValue: { currentTheme: () => 'x', isDarkMode: () => true },
        },
        {
          provide: ArtifactStore,
          useValue: { panelArtifacts: () => artifacts, reload },
        },
      ],
    });
    TestBed.overrideComponent(RemoteDisplaySheetComponent, {
      remove: { imports: [DisplayPanelComponent] },
      add: { imports: [StubPanel] },
    });
    fixture = TestBed.createComponent(HostComponent);
    document.body.appendChild(fixture.nativeElement);
    dock = fixture.componentInstance.dock;
    dock.setSurfaces('tab-1', { surfaces: [surface], statuses: new Map() });
    TestBed.inject(DisplayWindowSync).bindSource({
      tabId: signal('tab-1'),
      dock,
      focusVersion: signal(0),
    });
    fixture.detectChanges();
  });

  afterEach(() => fixture.nativeElement.remove());

  async function settle(): Promise<void> {
    for (let round = 0; round < 4; round += 1) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
    }
    fixture.detectChanges();
  }

  const find = <T extends HTMLElement>(selector: string): T | null =>
    (fixture.nativeElement as HTMLElement).querySelector<T>(selector);
  const panel = (): StubPanel | undefined =>
    fixture.debugElement.query(By.directive(StubPanel))?.componentInstance;
  const closeButton = (): HTMLButtonElement | null =>
    find('[aria-label="Close display"]');

  it('shows the opened surface in the page, without any RPC', async () => {
    dock.openSurface('tab-1', 'id:chart');
    await settle();
    expect(panel()?.selectedKey()).toBe('id:chart');
    expect(panel()?.surfaces()).toEqual([surface]);
    expect(find('[data-testid="remote-display-artifact-note"]')).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  describe('needs-you row', () => {
    const status = (): HTMLElement | null =>
      find('[data-testid="remote-display-needs-you"] [role="status"]');
    const goToChat = (): HTMLButtonElement | null =>
      find('[data-testid="remote-display-go-to-chat"]');

    async function open(needsYou?: RemoteDisplayNeedsYou): Promise<void> {
      if (needsYou) fixture.componentInstance.needsYou.set(needsYou);
      dock.openSurface('tab-1', 'id:chart');
      await settle();
    }

    it('is hidden with no request', async () => {
      await open();
      expect(status()?.textContent?.trim()).toBe('');
      expect(goToChat()).toBeNull();
      expect(status()?.parentElement?.className).toBe('');
    });

    it.each([
      [
        { questions: 1, permissions: 0 },
        'Ptah needs you: a question is waiting.',
      ],
      [
        { questions: 0, permissions: 1 },
        'Ptah needs you: a permission request is waiting.',
      ],
      [
        { questions: 1, permissions: 1 },
        'Ptah needs you: 2 requests are waiting.',
      ],
      [
        { questions: 3, permissions: 0 },
        'Ptah needs you: 3 requests are waiting.',
      ],
    ])('names the waiting requests %j', async (needsYou, text) => {
      await open(needsYou);
      expect(status()?.textContent?.trim()).toBe(text);
      expect(goToChat()?.classList).toContain('!min-h-11');
    });

    it('shows only while the sheet covers the chat', async () => {
      fixture.componentInstance.overlay.set(false);
      await open({ questions: 1, permissions: 0 });
      const region = status();
      expect(region?.textContent?.trim()).toBe('');
      expect(region?.parentElement?.className).toBe('');
      expect(goToChat()).toBeNull();

      fixture.componentInstance.overlay.set(true);
      await settle();
      expect(status()).toBe(region);
      expect(region?.textContent).toContain('a question is waiting');
      expect(goToChat()).not.toBeNull();
    });

    it('announces a request that arrives while the sheet is open', async () => {
      await open();
      const region = status();
      expect(region?.getAttribute('aria-live')).toBe('polite');
      closeButton()?.blur();
      fixture.componentInstance.needsYou.set({ questions: 1, permissions: 0 });
      await settle();
      // The same element must change: a new live region is not announced.
      expect(status()).toBe(region);
      expect(region?.textContent).toContain('a question is waiting');
      expect(document.activeElement).toBe(document.body);
    });

    it('closes the sheet with "Go to chat"', async () => {
      await open({ questions: 1, permissions: 0 });
      const close = jest.spyOn(dock, 'close');
      goToChat()?.click();
      await settle();
      expect(close).toHaveBeenCalledWith('tab-1');
      expect(find('ptah-remote-display-sheet')).toBeNull();
    });

    it('keeps the focus in the sheet when the request is settled elsewhere', async () => {
      await open({ questions: 1, permissions: 0 });
      goToChat()?.focus();
      expect(document.activeElement).toBe(goToChat());
      fixture.componentInstance.needsYou.set({ questions: 0, permissions: 0 });
      await settle();
      expect(goToChat()).toBeNull();
      expect(document.activeElement).toBe(closeButton());
    });
  });

  it('applies the panel actions to the dock', async () => {
    dock.openSurface('tab-1', 'id:chart');
    dock.requestFullscreenArtifact('tab-1', artifact.id);
    await settle();
    const viewState = {
      components: { table: {} },
      drafts: {},
    } as unknown as SurfaceViewState;
    panel()?.viewStateChange.emit({ surfaceKey: 'id:chart', viewState });
    panel()?.fullscreenChange.emit(false);
    panel()?.selectedKeyChange.emit('file:a');
    expect(dock.tab('tab-1').viewStates.get('id:chart')).toBe(viewState);
    expect(dock.fullscreenArtifact('tab-1')).toBeNull();
    expect(dock.tab('tab-1').selection).toEqual({
      kind: 'file',
      fileKey: 'file:a',
    });
    panel()?.retryArtifacts.emit();
    expect(reload).toHaveBeenCalledWith('tab-1');
  });

  it('opens a link on the device and reports a refused one', async () => {
    dock.openSurface('tab-1', 'id:chart');
    await settle();
    panel()?.openExternal.emit('https://example.com');
    await settle();
    expect(find('[role="alert"]')).toBeNull();
    openExternalLinkFallback.mockReturnValue(false);
    panel()?.openExternal.emit('javascript:void 0');
    await settle();
    expect(find('[role="alert"]')?.textContent).toContain(
      'Could not open the link.',
    );
  });

  async function refuseLink(): Promise<void> {
    dock.openSurface('tab-1', 'id:chart');
    dock.openSurface('tab-2', 'id:chart');
    await settle();
    openExternalLinkFallback.mockReturnValue(false);
    panel()?.openExternal.emit('javascript:void 0');
    fixture.detectChanges();
    expect(find('[role="alert"]')).not.toBeNull();
  }

  it('drops the link error when another tab is shown', async () => {
    await refuseLink();
    const sheet = find('ptah-remote-display-sheet');
    fixture.componentInstance.tabId.set('tab-2');
    fixture.detectChanges();
    expect(find('ptah-remote-display-sheet')).toBe(sheet);
    expect(find('[role="alert"]')).toBeNull();
  });

  it('clears the link error after 5 seconds', async () => {
    const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout');
    try {
      await refuseLink();
      const expire = setTimeoutSpy.mock.calls.find(
        ([, delay]) => delay === 5000,
      )?.[0] as (() => void) | undefined;
      expect(expire).toBeDefined();
      expire?.();
      fixture.detectChanges();
      expect(find('[role="alert"]')).toBeNull();
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('shows a note instead of an artifact, and a way to the other displays', async () => {
    artifacts = [artifact];
    dock.openArtifact('tab-1', artifact.id);
    await settle();
    expect(
      find('[data-testid="remote-display-artifact-note"]')?.textContent,
    ).toContain('This report is not available on this device yet.');
    expect(panel()).toBeUndefined();

    find('[data-testid="remote-display-show-others"]')?.click();
    await settle();
    expect(panel()?.selectedKey()).toBe('id:chart');
  });

  it('keeps the current view when the user pins it', async () => {
    dock.openSurface('tab-1', 'id:chart');
    await settle();
    const pin = find('[data-testid="remote-display-pin"]');
    expect(pin?.textContent?.trim()).toBe('Keep current view');
    expect(pin?.getAttribute('aria-pressed')).toBe('false');

    pin?.click();
    await settle();
    expect(pin?.getAttribute('aria-pressed')).toBe('true');
    dock.requestAutoOpen('tab-1', 'turn-1', 'id:other');
    await settle();
    expect(panel()?.selectedKey()).toBe('id:chart');

    pin?.click();
    await settle();
    expect(pin?.getAttribute('aria-pressed')).toBe('false');
    dock.requestAutoOpen('tab-1', 'turn-1', 'id:other');
    await settle();
    expect(panel()?.selectedKey()).toBe('id:other');
  });

  it('says how to recover when the panel does not load', async () => {
    dock.openSurface('tab-1', 'id:chart');
    await settle();
    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Error);
    expect(find('[role="alert"]')?.textContent?.trim()).toBe(
      'Display failed to load. Reload the page to try again.',
    );
  });

  it.each([
    ['cover', true],
    ['column', false],
  ])(
    'moves the focus to Close after "Show other displays" (%s)',
    async (_name, overlay) => {
      artifacts = [artifact];
      fixture.componentInstance.overlay.set(overlay);
      dock.openArtifact('tab-1', artifact.id);
      await settle();
      const others = find('[data-testid="remote-display-show-others"]');
      others?.focus();
      expect(document.activeElement).toBe(others);
      others?.click();
      // Already before the button goes away, so the focus never drops.
      expect(document.activeElement).toBe(closeButton());
      await settle();
      expect(panel()).toBeDefined();
      expect(document.activeElement).toBe(closeButton());
    },
  );

  it('moves the focus to Close when an agent display removes the focused button', async () => {
    artifacts = [artifact];
    dock.openArtifact('tab-1', artifact.id);
    await settle();
    const others = find('[data-testid="remote-display-show-others"]');
    others?.focus();
    expect(document.activeElement).toBe(others);
    dock.requestAutoOpen('tab-1', 'turn-1', 'id:chart');
    await settle();
    expect(others?.isConnected).toBe(false);
    expect(document.activeElement).toBe(closeButton());
  });

  it('never takes the focus from another pane', async () => {
    const other = document.createElement('textarea');
    document.body.appendChild(other);
    try {
      other.focus();
      dock.openSurface('tab-1', 'id:chart');
      await settle();
      expect(panel()).toBeDefined();
      expect(document.activeElement).toBe(other);

      fixture.componentInstance.overlay.set(false);
      await settle();
      fixture.componentInstance.overlay.set(true);
      await settle();
      expect(document.activeElement).toBe(other);
    } finally {
      other.remove();
    }
  });

  it('takes the focus as a sheet, closes on Escape and returns the focus', async () => {
    find('#opener')?.focus();
    dock.openSurface('tab-1', 'id:chart');
    await settle();
    expect(document.activeElement).toBe(closeButton());

    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    closeButton()?.dispatchEvent(escape);
    await settle();
    expect(escape.defaultPrevented).toBe(true);
    expect(dock.tab('tab-1').open).toBe(false);
    expect(find('ptah-remote-display-sheet')).toBeNull();
    expect(document.activeElement).toBe(find('#opener'));
  });

  it('closes with the Close button and opens again', async () => {
    dock.openSurface('tab-1', 'id:chart');
    await settle();
    closeButton()?.click();
    await settle();
    expect(panel()).toBeUndefined();
    dock.openSurface('tab-1', 'id:chart');
    await settle();
    expect(panel()?.selectedKey()).toBe('id:chart');
  });

  it('leaves the focus in the chat when the user opens it beside the chat', async () => {
    fixture.componentInstance.overlay.set(false);
    find('#opener')?.focus();
    dock.openSurface('tab-1', 'id:chart');
    await settle();
    expect(panel()).toBeDefined();
    expect(document.activeElement).toBe(find('#opener'));
  });

  it('takes the focus when the column turns into a cover', async () => {
    fixture.componentInstance.overlay.set(false);
    dock.openSurface('tab-1', 'id:chart');
    await settle();
    find('#opener')?.focus();
    fixture.componentInstance.overlay.set(true);
    await settle();
    expect(document.activeElement).toBe(closeButton());

    closeButton()?.click();
    await settle();
    expect(document.activeElement).toBe(find('#opener'));
  });

  it('keeps the focus inside the sheet when the column turns into a cover', async () => {
    artifacts = [artifact];
    fixture.componentInstance.overlay.set(false);
    dock.openArtifact('tab-1', artifact.id);
    await settle();
    const others = find('[data-testid="remote-display-show-others"]');
    others?.focus();
    fixture.componentInstance.overlay.set(true);
    await settle();
    expect(others).not.toBeNull();
    expect(document.activeElement).toBe(others);
  });

  it('leaves the focus in the chat when the agent opens it beside the chat', async () => {
    fixture.componentInstance.overlay.set(false);
    find('#opener')?.focus();
    dock.requestAutoOpen('tab-1', 'turn-1', 'id:chart');
    await settle();
    expect(panel()).toBeDefined();
    expect(document.activeElement).toBe(find('#opener'));
  });
});
