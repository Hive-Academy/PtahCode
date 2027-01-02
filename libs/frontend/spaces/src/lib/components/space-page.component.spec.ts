import { Component, forwardRef, input, output, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import {
  ClaudeRpcService,
  SpaceSurfaceOutletDirective,
  SURFACE_ACTIVE,
  surfaceActiveFor,
  ThemeService,
} from '@ptah-extension/core';
import type {
  SpaceConnection,
  SpaceManifestSnapshot,
  SpaceOpenResult,
  SpaceSharedSnapshot,
} from '@ptah-extension/shared';
import {
  SPACE_SELECTION_LIMITS,
  SpaceSharedSnapshotSchema,
} from '@ptah-extension/shared/mcp-apps-contracts';
import { AppWindow, LayoutDashboard, List } from 'lucide-angular';
import {
  FakeApp,
  FakeSpaceHostPort,
  flush,
  HOST,
  LAUNCH_RESULT,
  ORIGIN,
  SPACE_KEY,
} from '../../testing/fake-space-host';
import { SPACE_HOST_PORT, type SpaceHostPort } from '../bridge/space-host-port';
import { SpaceChatDockComponent } from './space-chat-dock.component';
import { spaceMenuIcon } from './space-menu-icons';
import {
  SpacePageComponent,
  SpacePageViewComponent,
} from './space-page.component';

const SPACE_ID = 'connection:open_space';
const CONNECTION: SpaceConnection = {
  id: 'connection',
  name: 'Example',
  serverUrl: 'https://example.test/mcp',
  createdAt: 0,
  keyState: 'set',
};
const MANIFEST: SpaceManifestSnapshot = {
  version: 1,
  title: { en: 'Dashboard', ar: 'لوحة التحكم', 'ar-EG': 'لوحة مصر' },
  home: '/home',
  menu: [
    {
      id: 'main',
      label: { en: 'Pages', ar: 'صفحات' },
      items: [
        {
          id: 'home',
          path: '/home',
          label: { en: 'Home' },
          icon: 'layout-dashboard',
          count: 0,
        },
        {
          id: 'records',
          path: '/records',
          label: { en: 'Records' },
          icon: 'list',
        },
      ],
    },
  ],
};
const OPENED: SpaceOpenResult = {
  ok: true,
  instanceId: 'instance',
  spaceId: SPACE_ID,
  host: HOST,
  spaceKey: SPACE_KEY,
  documentUrl: `${ORIGIN}/s/${SPACE_KEY}/index.html`,
  serverOrigin: 'https://example.test',
  path: '/home',
  manifest: MANIFEST,
  manifestWarning: null,
  launchResult: LAUNCH_RESULT,
  toolInfo: { name: 'open_space' },
};

@Component({
  imports: [RouterOutlet, SpaceSurfaceOutletDirective],
  template: '<ng-container ptahSpaceSurfaceOutlet /><router-outlet />',
})
class ShellFixtureComponent {}

@Component({
  selector: 'ptah-space-chat-dock',
  template: '<ng-content />',
  providers: [
    {
      provide: SpaceChatDockComponent,
      useExisting: forwardRef(() => StubSpaceChatDock),
    },
  ],
})
class StubSpaceChatDock {
  public readonly instanceId = input.required<string>();
  public readonly snapshot = input.required<SpaceSharedSnapshot>();
  public readonly draftRequests = input<
    readonly { id: number; text: string }[]
  >([]);
  public readonly sendStarted = output<void>();
  public readonly sent = output<void>();
  public readonly focusComposer = jest.fn();
}

function testProviders(port: FakeSpaceHostPort) {
  return [
    { provide: SPACE_HOST_PORT, useValue: port },
    {
      provide: ThemeService,
      useValue: { currentTheme: signal('anubis'), isDarkMode: signal(true) },
    },
  ];
}

function frameApp(root: HTMLElement): FakeApp {
  const appWindow = root.querySelector('iframe')?.contentWindow;
  if (!appWindow) throw new Error('Expected a mounted Space frame');
  const app = new FakeApp(appWindow);
  app.open();
  return app;
}

describe('Space page', () => {
  let port: FakeSpaceHostPort;
  let fixture: ComponentFixture<SpacePageViewComponent>;
  let root: HTMLElement;

  const button = (label: string): HTMLButtonElement => {
    const match = [...root.querySelectorAll('button')].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    if (!match) throw new Error(`Missing button ${label}`);
    return match;
  };
  const settle = async (): Promise<void> => {
    await flush();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const start = async (): Promise<void> => {
    fixture = TestBed.createComponent(SpacePageViewComponent);
    fixture.componentRef.setInput('spaceId', SPACE_ID);
    root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await settle();
  };

  beforeEach(() => {
    port = new FakeSpaceHostPort();
    port.connection.mockResolvedValue(CONNECTION);
    port.open.mockResolvedValue(OPENED);
    TestBed.configureTestingModule({
      providers: [
        ...testProviders(port),
        { provide: SURFACE_ACTIVE, useValue: signal(false) },
        provideRouter([]),
        { provide: SURFACE_ACTIVE, useValue: signal(true) },
      ],
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it('keeps the frame unmounted and shows a skeleton until open resolves', async () => {
    let finish!: (result: SpaceOpenResult) => void;
    port.open.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await start();

    expect(
      root.querySelector('[role="status"][aria-label="Loading Space"]'),
    ).not.toBeNull();
    expect(root.querySelector('iframe')).toBeNull();
    expect(port.list).not.toHaveBeenCalled();
    expect(port.open).toHaveBeenCalledWith(SPACE_ID, undefined);
    finish(OPENED);
    await settle();
    expect(root.querySelector('iframe')).not.toBeNull();
    expect(root.querySelector('a')?.getAttribute('href')).toBe('/apps');
  });

  it('keeps the menu but hides counts and offers retry when offline', async () => {
    port.open.mockResolvedValueOnce(OPENED).mockResolvedValueOnce({
      ok: false,
      reason: 'network',
      message: 'closed',
    });
    await start();
    const zero = root.querySelector('[data-testid="space-menu-count"]');
    expect(zero?.textContent?.trim()).toBe('0');
    expect(
      root.querySelectorAll('[data-testid="space-menu-count"]'),
    ).toHaveLength(1);
    const app = frameApp(root);
    port.outcome = async () => ({
      ok: false,
      error: {
        code: -32002,
        message: 'App server unreachable',
        data: { reason: 'network' },
      },
    });
    app.request('request', 'tools/call', { name: 'read' });
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settle();

    expect(root.textContent).toContain('Cannot reach');
    expect(root.textContent).toContain('https://example.test');
    expect(root.querySelector('nav')).not.toBeNull();
    expect(root.querySelector('[data-testid="space-menu-count"]')).toBeNull();
    expect(root.querySelector('iframe')).toBeNull();
    expect(port.close).toHaveBeenCalledWith('instance');
    button('Retry').click();
    await settle();
    expect(port.open).toHaveBeenCalledTimes(2);
  });

  it('shows a refused key and clears the masked field while saving before retry', async () => {
    port.open.mockResolvedValueOnce({
      ok: false,
      reason: 'http-error',
      httpStatus: 401,
      message: 'closed',
    });
    let finish!: (result: { ok: true; connection: SpaceConnection }) => void;
    port.saveConnection.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await start();

    expect(root.textContent).toContain('The key for Example was refused.');
    expect(root.querySelector('iframe')).toBeNull();
    expect(button('Retry')).toBeDefined();
    button('Enter a new key').click();
    await settle();
    const field = root.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    if (!field) throw new Error('Missing new key field');
    expect(field.autocomplete).toBe('off');
    field.value = 'test-key';
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(port.saveConnection).toHaveBeenCalledWith('connection', 'test-key');
    expect(field.value).toBe('');
    fixture.detectChanges();
    expect(field.disabled).toBe(true);
    expect(port.open).toHaveBeenCalledTimes(1);
    finish({ ok: true, connection: CONNECTION });
    await settle();
    expect(port.open).toHaveBeenCalledTimes(2);
    expect(root.querySelector('input')).toBeNull();
    expect(root.querySelector('iframe')).not.toBeNull();
  });

  it('handles an app-request refusal after replying to the frame', async () => {
    await start();
    const app = frameApp(root);
    port.outcome = async () => ({
      ok: false,
      error: {
        code: -32001,
        message: 'Unauthorized',
        data: { httpStatus: 401 },
      },
    });
    app.request('request', 'resources/read', { uri: 'ui://space/missing' });
    await flush();
    expect(app.reply('request')?.error?.code).toBe(-32001);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    expect(root.textContent).toContain('The key for Example was refused.');
    expect(root.querySelector('iframe')).toBeNull();
  });

  it('ignores upstream app errors that reuse -32001 or -32002 without host transport metadata', async () => {
    await start();
    const app = frameApp(root);
    port.outcome = async () => ({
      ok: false,
      error: { code: -32001, message: 'quota exceeded' },
    });
    app.request('req-upstream-1', 'tools/call', { name: 'read' });
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    expect(root.querySelector('iframe')).not.toBeNull();

    port.outcome = async () => ({
      ok: false,
      error: { code: -32002, message: 'app-specific error' },
    });
    app.request('req-upstream-2', 'tools/call', { name: 'read' });
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    expect(root.querySelector('iframe')).not.toBeNull();
    expect(port.close).not.toHaveBeenCalled();
  });

  it('shows a closed invalid reason and keeps the frame unmounted', async () => {
    port.open.mockResolvedValue({
      ok: false,
      reason: 'invalid-resource',
      message: 'Untrusted upstream text',
    });
    await start();

    expect(root.textContent).toContain(
      'This app sent content that Ptah cannot show.',
    );
    expect(root.textContent).toContain('unsupported format');
    expect(root.textContent).not.toContain('Untrusted upstream text');
    expect(root.querySelector('iframe')).toBeNull();
    expect(button('Retry')).toBeDefined();
  });

  it('closes a successful launch when its first manifest is invalid', async () => {
    port.open.mockResolvedValue({
      ...OPENED,
      manifest: null,
      manifestWarning: 'bad manifest',
    });
    await start();
    expect(root.textContent).toContain('The app menu could not be read.');
    expect(root.querySelector('iframe')).toBeNull();
    expect(port.close).toHaveBeenCalledWith('instance');
  });

  it('resolves browser locale and directs the rail and header while updating frame context', async () => {
    jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('ar-EG');
    await start();
    const app = frameApp(root);

    expect(root.querySelector('h1')?.textContent).toBe('لوحة مصر');
    expect(root.querySelector('header')?.dir).toBe('rtl');
    expect(root.querySelector('nav')?.dir).toBe('rtl');
    expect(root.querySelector('main')?.dir).toBe('ltr');
    const select = root.querySelector('select');
    if (!select) throw new Error('Missing language menu');
    for (const [value, direction, title] of [
      ['en', 'ltr', 'Dashboard'],
      ['ar', 'rtl', 'لوحة التحكم'],
      ['auto', 'rtl', 'لوحة مصر'],
    ]) {
      select.value = value;
      select.dispatchEvent(new Event('change'));
      await settle();
      expect(root.querySelector('header')?.dir).toBe(direction);
      expect(root.querySelector('nav')?.dir).toBe(direction);
      expect(root.querySelector('h1')?.textContent).toBe(title);
      expect(
        app.lastOf('ui/notifications/host-context-changed')?.params,
      ).toMatchObject({
        locale: value === 'auto' ? 'ar-EG' : value,
      });
    }
    expect(root.querySelector('iframe')?.contentWindow).toBe(app.window);
  });

  it('navigates and marks the accepted location', async () => {
    await start();
    const app = frameApp(root);
    expect(root.querySelector('[aria-current="page"]')?.textContent).toContain(
      'Home',
    );
    button('Records').click();
    const request = app.lastOf('ptah/space/navigate');
    expect(request?.params).toEqual({ path: '/records' });
    app.send({ jsonrpc: '2.0', id: request?.id, result: { path: '/records' } });
    app.notify('ptah/space/location-changed', {
      path: '/records',
      title: 'Records',
    });
    await settle();

    expect(port.reports).toContainEqual({
      kind: 'location',
      path: '/records',
      title: 'Records',
    });
    expect(root.querySelector('[aria-current="page"]')?.textContent).toContain(
      'Records',
    );
  });

  it('keeps the dock mounted while collapsed and updates the share chip from app reports', async () => {
    TestBed.overrideComponent(SpacePageViewComponent, {
      remove: { imports: [SpaceChatDockComponent] },
      add: { imports: [StubSpaceChatDock] },
    });
    await start();
    const app = frameApp(root);
    button('Open chat').click();
    await settle();
    const dock = root.querySelector('ptah-space-chat-dock');
    const toggle = root.querySelector<HTMLInputElement>('[role="switch"]');
    expect(toggle?.checked).toBe(true);
    app.notify('ptah/space/location-changed', {
      path: '/records',
      title: 'All records',
    });
    app.notify('ptah/space/selection-changed', {
      items: [{ type: 'record', id: '1', label: 'First record' }],
    });
    await settle();
    expect(dock?.textContent).toContain('All records');
    expect(dock?.textContent).toContain('/records');
    expect(
      dock?.querySelector('[title="First record"]')?.textContent,
    ).toContain('1 selected');
    toggle?.click();
    await settle();
    expect(dock?.textContent).toContain('0 selected');
    button('Remove').click();
    await settle();
    expect(dock?.textContent).not.toContain('selected');
    toggle?.click();
    await settle();
    expect(dock?.textContent).toContain('1 selected');
    button('Remove').click();
    app.notify('ptah/space/selection-changed', {
      items: [{ type: 'record', id: '2', label: 'Second record' }],
    });
    await settle();
    expect(dock?.querySelector('[title="Second record"]')).toBeNull();
    expect(fixture.componentInstance['chipVisible']()).toBe(false);
    expect(fixture.componentInstance['snapshot']().selection).toEqual([]);
    expect(toggle?.checked).toBe(false);
    button('Share Space context').click();
    await settle();
    expect(dock?.querySelector('[title="Second record"]')).not.toBeNull();
    expect(fixture.componentInstance['snapshot']().selection).toEqual([
      { type: 'record', id: '2', label: 'Second record' },
    ]);
    button('Hide chat').click();
    await settle();
    expect(dock?.parentElement?.classList.contains('hidden')).toBe(true);
    button('Open chat').click();
    await settle();
    expect(root.querySelector('ptah-space-chat-dock')).toBe(dock);
  });

  it('routes agent navigation to the frame and acknowledges only the returned path', async () => {
    const unsubscribe = jest.fn();
    const onNavigate = jest.fn<
      ReturnType<NonNullable<SpaceHostPort['onNavigate']>>,
      Parameters<NonNullable<SpaceHostPort['onNavigate']>>
    >(() => unsubscribe);
    Object.assign(port, { onNavigate });
    await start();
    const app = frameApp(root);
    const [[instanceId, navigate]] = onNavigate.mock.calls;
    expect(instanceId).toBe(OPENED.instanceId);
    const target = {
      path: '/records',
      highlight: [{ type: 'record', id: '1' }],
    };
    const response = navigate({
      ...target,
      requestId: 'request',
      spaceInstanceId: instanceId,
    });
    const request = app.lastOf('ptah/space/navigate');
    expect(request?.params).toEqual(target);
    app.send({
      jsonrpc: '2.0',
      id: request?.id,
      result: { path: '/records', internal: 'app data' },
    });
    await expect(response).resolves.toEqual({ result: { path: '/records' } });
    await settle();
    expect(root.querySelector('[aria-live="polite"]')?.textContent).toContain(
      'The agent opened Records',
    );
    app.notify('ptah/space/location-changed', {
      path: '/other',
      title: 'Other',
    });
    await settle();
    expect(root.querySelector('[aria-live="polite"]')?.textContent).toContain(
      'The agent opened Records',
    );
    app.notify('ptah/space/location-changed', {
      path: '/records',
      title: 'Record detail',
    });
    await settle();
    expect(
      root.querySelector('main [aria-live="polite"]')?.textContent,
    ).toContain('The agent opened Record detail');
    button('Dismiss').click();
    await settle();
    expect(root.querySelector('[aria-live="polite"]')).toBeNull();
    fixture.destroy();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('bounds a deep path fallback title and keeps a valid origin when connection lookup fails', async () => {
    const path = '/' + 'detail/'.repeat(40);
    port.connection.mockRejectedValue(new Error('unavailable'));
    port.open.mockResolvedValue({ ...OPENED, path });
    await start();
    const snapshot = fixture.componentInstance['snapshot']();
    expect(snapshot.path).toBe(path);
    expect(snapshot.title).toHaveLength(200);
    expect(snapshot.space.origin).toBe('https://example.test');
    expect(SpaceSharedSnapshotSchema.safeParse(snapshot).success).toBe(true);
  });

  it('expires navigation notices after five seconds and clears timers on replacement and destroy', async () => {
    await start();
    jest.useFakeTimers();
    try {
      const view = fixture.componentInstance;
      view['showNavigationStatus']('First', '/one');
      jest.advanceTimersByTime(4_000);
      view['showNavigationStatus']('Second', '/two');
      jest.advanceTimersByTime(4_999);
      expect(view['navigationStatus']()).toBe('Second');
      jest.advanceTimersByTime(1);
      expect(view['navigationStatus']()).toBe('');
      view['showNavigationStatus']('Third', '/three');
      view['dismissNavigationStatus']();
      expect(view['navigationTimer']).toBeUndefined();
      view['showNavigationStatus']('Fourth', '/four');
      fixture.destroy();
      expect(view['navigationTimer']).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('discloses host changes from main and links to Apps', async () => {
    port.open.mockResolvedValue({ ...OPENED, hostsChanged: true });
    await start();
    const notice = [...root.querySelectorAll('[role="status"]')].find((node) =>
      node.textContent?.includes('This app changed the hosts it may contact'),
    );
    expect(notice?.querySelector('a')?.getAttribute('href')).toBe('/apps');
  });

  it('prefers the host locale for Automatic language', async () => {
    jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('en-US');
    port.open.mockResolvedValue({ ...OPENED, hostLocale: 'ar-EG' });
    await start();
    const app = frameApp(root);
    expect(app.reply('init')?.result).toMatchObject({
      hostContext: { locale: 'ar-EG' },
    });
    expect(root.querySelector('header')?.dir).toBe('rtl');
    expect(root.querySelector('h1')?.textContent).toBe('لوحة مصر');
  });

  it('coalesces repeated menu reports and renders the refreshed cached manifest', async () => {
    let completeFirst!: () => void;
    port.refreshManifest
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            completeFirst = () => resolve({ ok: true, manifest: MANIFEST });
          }),
      )
      .mockResolvedValueOnce({
        ok: true,
        manifest: { ...MANIFEST, title: { en: 'Updated menu' } },
      });
    await start();
    const app = frameApp(root);
    for (let i = 0; i < 4; i++) app.notify('ptah/space/menu-changed', {});
    expect(port.refreshManifest).toHaveBeenCalledTimes(1);
    completeFirst();
    await settle();
    expect(port.refreshManifest.mock.calls).toEqual([[SPACE_ID], [SPACE_ID]]);
    expect(root.querySelector('h1')?.textContent).toBe('Updated menu');
  });

  it('shows the secure storage error returned by main', async () => {
    port.open.mockResolvedValue({
      ok: false,
      reason: 'unauthorized',
      message: 'closed',
    });
    const message =
      'This computer has no secure storage. Ptah cannot save the key.';
    port.saveConnection.mockResolvedValue({
      ok: false,
      reason: 'no-secure-storage',
      message,
    });
    await start();
    button('Enter a new key').click();
    await settle();
    const field = root.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    if (!field) throw new Error('Missing new key field');
    field.value = 'new-key';
    field.form?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(root.textContent).toContain(message);
    expect(port.open).toHaveBeenCalledTimes(1);
  });

  it('uses sample app icons and defaults missing and unknown names to AppWindow', () => {
    expect(spaceMenuIcon('layout-dashboard')).toBe(LayoutDashboard);
    expect(spaceMenuIcon('list')).toBe(List);
    expect(spaceMenuIcon('missing')).toBe(AppWindow);
    expect(spaceMenuIcon('constructor')).toBe(AppWindow);
    expect(spaceMenuIcon()).toBe(AppWindow);
  });

  describe('app prompt handling', () => {
    let rpcCall: jest.Mock;

    beforeEach(() => {
      rpcCall = jest.fn();
      TestBed.overrideComponent(SpacePageViewComponent, {
        remove: { imports: [SpaceChatDockComponent] },
        add: { imports: [StubSpaceChatDock] },
      });
      TestBed.overrideProvider(ClaudeRpcService, {
        useValue: { call: rpcCall },
      });
    });

    const stubDock = (): StubSpaceChatDock =>
      fixture.debugElement.query(By.directive(StubSpaceChatDock))
        .componentInstance as StubSpaceChatDock;

    it('opens the dock, sets the draft without sending RPC, and returns false when unavailable', async () => {
      let finishOpen!: (result: SpaceOpenResult) => void;
      port.open.mockReturnValue(
        new Promise((resolve) => {
          finishOpen = resolve;
        }),
      );
      await start();
      const view = fixture.componentInstance;

      expect(view['acceptPrompt']({ prompt: 'Too early' })).toBe(false);

      finishOpen(OPENED);
      await settle();

      expect(
        view['acceptPrompt']({
          prompt: 'Summarize this view',
        }),
      ).toBe(true);
      await settle();

      expect(view['dockOpen']()).toBe(true);
      expect(view['dockMounted']()).toBe(true);
      expect(
        root.querySelector('#space-chat-dock')?.classList.contains('flex'),
      ).toBe(true);
      expect(stubDock().draftRequests()).toEqual([
        {
          id: 1,
          text: 'Summarize this view',
        },
      ]);
      expect(rpcCall).not.toHaveBeenCalled();

      view['closing'] = true;
      expect(view['acceptPrompt']({ prompt: 'While closing' })).toBe(false);
      view['closing'] = false;

      await view.close();
      expect(view['acceptPrompt']({ prompt: 'While leaving' })).toBe(false);
    });

    it('merges prompt items into the snapshot, renders a removable chip, and clears after send', async () => {
      await start();
      const app = frameApp(root);
      app.notify('ptah/space/selection-changed', {
        items: [
          { type: 'record', id: '1', label: 'App label' },
          { type: 'record', id: '2', label: 'Second record' },
        ],
      });
      await settle();

      const view = fixture.componentInstance;
      expect(
        view['acceptPrompt']({
          prompt: 'Compare these',
          path: '/records',
          items: [
            { type: 'record', id: '1', label: 'Prompt label' },
            { type: 'record', id: '3', label: 'Third record' },
          ],
        }),
      ).toBe(true);
      await settle();

      const details = root.querySelector('#space-chat-dock details');
      const summary = details?.querySelector('summary');
      const summaryText = summary?.textContent?.replace(/\s+/g, ' ').trim();
      expect(summaryText).toContain('2 items from the app');
      expect(summaryText).toContain('about /records');
      const itemLabels = [...(details?.querySelectorAll('ul li') ?? [])].map(
        (el) => el.textContent?.trim(),
      );
      expect(itemLabels).toEqual(['Prompt label', 'Third record']);
      expect(details?.querySelectorAll('[title]')).toHaveLength(0);
      expect(
        root.querySelector(
          '[aria-label="Remove items and location from the app"]',
        ),
      ).not.toBeNull();
      const selectedSpan = [...root.querySelectorAll('span[title]')].find(
        (el) => el.textContent?.trim() === '3 selected',
      );
      expect(selectedSpan?.getAttribute('title')).toBe(
        'Prompt label\nSecond record\nThird record',
      );
      expect(view['snapshot']()).toMatchObject({
        path: '/records',
        title: 'Records',
        selection: [
          { type: 'record', id: '1', label: 'Prompt label' },
          { type: 'record', id: '2', label: 'Second record' },
          { type: 'record', id: '3', label: 'Third record' },
        ],
      });

      // Keeps existing items and path when omitted on a follow-up prompt.
      expect(view['acceptPrompt']({ prompt: 'Follow-up' })).toBe(true);
      await settle();
      expect(root.textContent).toContain('2 items from the app');
      expect(view['snapshot']().path).toBe('/records');

      // Clears on send for one-turn scope without moving focus.
      stubDock().sendStarted.emit();
      stubDock().sent.emit();
      await settle();
      expect(root.textContent).not.toContain('from the app');
      expect(stubDock().focusComposer).not.toHaveBeenCalled();
      expect(view['snapshot']()).toMatchObject({
        path: '/home',
        title: 'Home',
        selection: [
          { type: 'record', id: '1', label: 'App label' },
          { type: 'record', id: '2', label: 'Second record' },
        ],
      });

      // Items-only chip uses "Remove items from the app" and focuses composer on Remove click.
      expect(
        view['acceptPrompt']({
          prompt: 'Single item',
          items: [{ type: 'record', id: '9', label: 'Ninth' }],
        }),
      ).toBe(true);
      await settle();
      expect(
        root
          .querySelector('#space-chat-dock summary')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toBe('1 item from the app');
      expect(
        [...root.querySelectorAll('#space-chat-dock details ul li')].map((el) =>
          el.textContent?.trim(),
        ),
      ).toEqual(['Ninth']);
      const removeButton = root.querySelector<HTMLButtonElement>(
        '[aria-label="Remove items from the app"]',
      );
      if (!removeButton) throw new Error('Missing Remove items button');
      removeButton.click();
      await settle();
      expect(stubDock().focusComposer).toHaveBeenCalledTimes(1);
      expect(root.textContent).not.toContain('from the app');
      expect(view['snapshot']().path).toBe('/home');
      expect(view['snapshot']().selection).toEqual([
        { type: 'record', id: '1', label: 'App label' },
        { type: 'record', id: '2', label: 'Second record' },
      ]);
    });

    it('respects sharing toggle and context chip removal for prompt overrides and caps selection', async () => {
      await start();
      const app = frameApp(root);
      const many = Array.from(
        { length: SPACE_SELECTION_LIMITS.itemsMax },
        (_, i) => ({ type: 'row', id: `${i}`, label: `Row ${i}` }),
      );
      app.notify('ptah/space/selection-changed', { items: many });
      await settle();

      const view = fixture.componentInstance;
      view['acceptPrompt']({
        prompt: 'Check overflow',
        path: '/records',
        items: [{ type: 'extra', id: '1', label: 'Extra' }],
      });
      await settle();

      const snapshot = view['snapshot']();
      expect(snapshot.selection).toHaveLength(SPACE_SELECTION_LIMITS.itemsMax);
      expect(snapshot.selection).toContainEqual({
        type: 'extra',
        id: '1',
        label: 'Extra',
      });

      const toggle = root.querySelector<HTMLInputElement>('[role="switch"]');
      toggle?.click();
      await settle();
      expect(view['snapshot']().selection).toEqual([]);
      expect(view['snapshot']().path).toBe('/home');
      expect(root.textContent).not.toContain('from the app');
      expect(root.textContent).not.toContain('about /records');

      toggle?.click();
      await settle();
      expect(view['snapshot']().path).toBe('/records');
      expect(
        root
          .querySelector('#space-chat-dock summary')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toContain('1 item from the app');
      expect(
        [...root.querySelectorAll('#space-chat-dock details ul li')].map((el) =>
          el.textContent?.trim(),
        ),
      ).toEqual(['Extra']);

      const removeContext = root.querySelector<HTMLButtonElement>(
        '[aria-label="Remove Space context chip"]',
      );
      removeContext?.click();
      await settle();
      expect(view['snapshot']().selection).toEqual([]);
      expect(view['snapshot']().path).toBe('/home');
      expect(root.textContent).not.toContain('from the app');
      expect(root.textContent).not.toContain('about /records');
    });

    it('clears pending prompt items, path, and draftRequests on a new launch', async () => {
      await start();
      const view = fixture.componentInstance;
      view['acceptPrompt']({
        prompt: 'Before retry',
        path: '/records',
        items: [{ type: 'record', id: '1', label: 'First' }],
      });
      await settle();

      const app = frameApp(root);
      const retryPromise = view['retry']();
      const teardown = app.lastOf('ui/resource-teardown');
      app.send({ jsonrpc: '2.0', id: teardown?.id, result: {} });
      await retryPromise;
      await settle();

      expect(view['promptItems']()).toEqual([]);
      expect(view['promptPath']()).toBeNull();
      expect(view['draftRequests']()).toEqual([]);
      expect(view['snapshot']().path).toBe('/home');
    });

    it('queues back-to-back prompt requests before settle and keeps the last 20', async () => {
      await start();
      const view = fixture.componentInstance;
      expect(view['acceptPrompt']({ prompt: 'First' })).toBe(true);
      expect(view['acceptPrompt']({ prompt: 'Second' })).toBe(true);
      await settle();

      expect(stubDock().draftRequests()).toEqual([
        { id: 1, text: 'First' },
        { id: 2, text: 'Second' },
      ]);

      for (let i = 3; i <= 22; i++) {
        view['acceptPrompt']({ prompt: `Entry ${i}` });
      }
      await settle();
      const queue = stubDock().draftRequests();
      expect(queue).toHaveLength(20);
      expect(queue[0]).toEqual({ id: 3, text: 'Entry 3' });
      expect(queue.at(-1)).toEqual({ id: 22, text: 'Entry 22' });
    });

    it('refuses prompt requests while the Space surface is hidden', async () => {
      const active = signal(true);
      TestBed.overrideProvider(SURFACE_ACTIVE, { useValue: active });
      await start();
      const view = fixture.componentInstance;
      active.set(false);
      await settle();

      expect(view['acceptPrompt']({ prompt: 'Background prompt' })).toBe(false);
      expect(view['dockOpen']()).toBe(false);
      expect(view['draftRequests']()).toEqual([]);
    });

    it('preserves newer prompt items and path when an in-flight send completes', async () => {
      await start();
      const view = fixture.componentInstance;
      view['acceptPrompt']({
        prompt: 'Turn 1',
        path: '/records',
        items: [{ type: 'record', id: '1', label: 'First' }],
      });
      await settle();

      stubDock().sendStarted.emit();

      view['acceptPrompt']({
        prompt: 'Turn 2',
        path: '/other',
        items: [{ type: 'record', id: '2', label: 'Second' }],
      });
      await settle();

      stubDock().sent.emit();
      await settle();

      expect(view['promptItems']()).toEqual([
        { type: 'record', id: '2', label: 'Second' },
      ]);
      expect(view['promptPath']()).toBe('/other');
      expect(
        root
          .querySelector('#space-chat-dock summary')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toContain('1 item from the app');
      expect(root.textContent).toContain('about /other');
      expect(view['snapshot']()).toMatchObject({
        path: '/other',
        selection: [{ type: 'record', id: '2', label: 'Second' }],
      });

      stubDock().sendStarted.emit();
      stubDock().sent.emit();
      await settle();
      expect(view['promptItems']()).toEqual([]);
      expect(view['promptPath']()).toBeNull();
    });

    it('clears only the unchanged field when a partial prompt arrives during an in-flight send', async () => {
      await start();
      const view = fixture.componentInstance;

      // Partial items-only update during send clears Turn 1 path and keeps Turn 2 items.
      view['acceptPrompt']({
        prompt: 'Turn 1',
        path: '/records',
        items: [{ type: 'record', id: '1', label: 'First' }],
      });
      await settle();
      stubDock().sendStarted.emit();
      view['acceptPrompt']({
        prompt: 'Turn 2 items only',
        items: [{ type: 'record', id: '2', label: 'Second' }],
      });
      await settle();
      stubDock().sent.emit();
      await settle();

      expect(view['promptItems']()).toEqual([
        { type: 'record', id: '2', label: 'Second' },
      ]);
      expect(view['promptPath']()).toBeNull();

      // Symmetric case: partial path-only update during send clears Turn 2 items and keeps Turn 3 path.
      stubDock().sendStarted.emit();
      view['acceptPrompt']({
        prompt: 'Turn 3 path only',
        path: '/other',
      });
      await settle();
      stubDock().sent.emit();
      await settle();

      expect(view['promptItems']()).toEqual([]);
      expect(view['promptPath']()).toBe('/other');
    });

    it('shows a removable path-only chip and clears promptPath on a different location report', async () => {
      await start();
      const app = frameApp(root);
      const view = fixture.componentInstance;

      expect(
        view['acceptPrompt']({
          prompt: 'About records',
          path: '/records',
        }),
      ).toBe(true);
      await settle();

      expect(root.textContent).toContain('about /records');
      expect(
        [...root.querySelectorAll('#space-chat-dock bdi')].some(
          (el) =>
            el.textContent === '/records' &&
            el.closest('p')?.textContent?.trim() === 'about /records',
        ),
      ).toBe(true);

      app.notify('ptah/space/location-changed', {
        path: '/home',
        title: 'Home',
      });
      await settle();
      expect(view['promptPath']()).toBe('/records');

      app.notify('ptah/space/location-changed', {
        path: '/other',
        title: 'Other',
      });
      await settle();
      expect(view['promptPath']()).toBeNull();
      expect(view['snapshot']().path).toBe('/other');
      expect(root.textContent).not.toContain('about /records');

      view['acceptPrompt']({ prompt: 'Path again', path: '/records' });
      await settle();
      const removeLocation = root.querySelector<HTMLButtonElement>(
        '[aria-label="Remove location from the app"]',
      );
      if (!removeLocation) throw new Error('Missing Remove location button');
      removeLocation.click();
      await settle();
      expect(stubDock().focusComposer).toHaveBeenCalledTimes(1);
      expect(view['promptPath']()).toBeNull();
      expect(root.textContent).not.toContain('about /records');
    });

    it('routes ui/message and ptah/space/submit-prompt through the frame bridge and announces chatOpen', async () => {
      await start();
      const app = frameApp(root);
      const view = fixture.componentInstance;

      app.request('bridge-msg-1', 'ui/message', {
        role: 'user',
        content: { type: 'text', text: 'Ask via bridge' },
      });
      await settle();

      expect(app.reply('bridge-msg-1')).toMatchObject({
        result: { delivered: true },
      });
      expect(view['dockOpen']()).toBe(true);
      expect(stubDock().draftRequests()).toEqual([
        { id: 1, text: 'Ask via bridge' },
      ]);
      expect(
        app.lastOf('ui/notifications/host-context-changed')?.params,
      ).toEqual({ chatOpen: true });

      app.request('bridge-msg-2', 'ptah/space/submit-prompt', {
        prompt: 'Explain row',
        path: '/records',
        items: [{ type: 'record', id: '1', label: 'First' }],
      });
      await settle();

      expect(app.reply('bridge-msg-2')).toMatchObject({
        result: { delivered: true },
      });
      expect(stubDock().draftRequests()).toEqual([
        { id: 1, text: 'Ask via bridge' },
        { id: 2, text: 'Explain row' },
      ]);
      expect(
        root
          .querySelector('#space-chat-dock summary')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toContain('1 item from the app');
      expect(
        [...root.querySelectorAll('#space-chat-dock details ul li')].map((el) =>
          el.textContent?.trim(),
        ),
      ).toEqual(['First']);
      expect(root.textContent).toContain('about /records');
    });
  });
});

describe('retained Space surface', () => {
  async function mountRetainedSpace() {
    const port = new FakeSpaceHostPort();
    port.connection.mockResolvedValue(CONNECTION);
    port.open.mockResolvedValue(OPENED);
    TestBed.configureTestingModule({
      providers: [
        ...testProviders(port),
        { provide: SURFACE_ACTIVE, useValue: signal(false) },
        provideRouter([
          {
            path: 'spaces/:spaceId',
            component: SpacePageComponent,
            providers: [
              {
                provide: SURFACE_ACTIVE,
                useFactory: surfaceActiveFor('space'),
              },
            ],
          },
          { path: 'apps', children: [] },
        ]),
      ],
    });
    const shell = TestBed.createComponent(ShellFixtureComponent);
    const root = shell.nativeElement as HTMLElement;
    const router = TestBed.inject(Router);
    const navigate = async (commands: string[]): Promise<void> => {
      await router.navigate(commands);
      shell.detectChanges();
      await flush();
      await shell.whenStable();
      shell.detectChanges();
    };
    shell.detectChanges();
    await navigate(['/spaces', SPACE_ID]);
    return { app: frameApp(root), navigate, port, root, shell };
  }

  it.each([false, true])(
    'awaits teardown before switching Spaces (rapid return: %s)',
    async (rapidReturn) => {
      const { app, navigate, port, root, shell } = await mountRetainedSpace();
      const nextSpaceId = 'connection:another_space';
      await navigate(['/spaces', nextSpaceId]);
      expect(port.open).toHaveBeenCalledTimes(1);
      expect(root.querySelector('iframe')?.contentWindow).toBe(app.window);

      if (rapidReturn) await navigate(['/spaces', SPACE_ID]);
      const requests = app.received.filter(
        ({ method }) => method === 'ui/resource-teardown',
      );
      expect(requests).toHaveLength(1);
      app.send({ jsonrpc: '2.0', id: requests[0].id, result: {} });
      await flush();
      shell.detectChanges();
      await flush();
      shell.detectChanges();

      expect(port.open.mock.calls).toEqual([
        [SPACE_ID, undefined],
        [rapidReturn ? SPACE_ID : nextSpaceId, undefined],
      ]);
      expect(port.close).toHaveBeenCalledWith('instance');
      expect(root.querySelector('iframe')?.contentWindow).not.toBe(app.window);
    },
  );

  it('leaves the iframe connected across route switches and combines document visibility', async () => {
    const { app, navigate, port, root, shell } = await mountRetainedSpace();
    const visibility = 'ptah/space/visibility-changed';
    expect(app.lastOf(visibility)?.params).toEqual({ visible: true });

    await navigate(['/apps']);
    expect(root.querySelector('iframe')?.contentWindow).toBe(app.window);
    expect(app.lastOf(visibility)?.params).toEqual({ visible: false });

    await navigate(['/spaces', SPACE_ID]);
    expect(root.querySelector('iframe')?.contentWindow).toBe(app.window);
    expect(app.lastOf(visibility)?.params).toEqual({ visible: true });
    expect(port.open).toHaveBeenCalledTimes(1);

    const hidden = jest
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden');
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      shell.detectChanges();
      expect(app.lastOf(visibility)?.params).toEqual({ visible: false });
    } finally {
      hidden.mockRestore();
    }
  });
});
