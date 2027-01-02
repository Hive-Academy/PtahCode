import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ThemeService } from '@ptah-extension/core';
import {
  FakeApp,
  FakeSpaceHostPort,
  LAUNCH_RESULT,
  ORIGIN,
  SPACE_KEY,
  flush,
  makeLaunch,
} from '../../testing/fake-space-host';
import { SPACE_HOST_PORT } from '../bridge/space-host-port';
import { SpaceFrameHostComponent } from './space-frame-host.component';

const VISIBILITY = 'ptah/space/visibility-changed';
const CONTEXT_CHANGED = 'ui/notifications/host-context-changed';

describe('SpaceFrameHostComponent', () => {
  let fixture: ComponentFixture<SpaceFrameHostComponent>;
  let port: FakeSpaceHostPort;
  const currentTheme = signal('anubis');
  const isDarkMode = signal(true);

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const frame = (): HTMLIFrameElement | null => root().querySelector('iframe');
  const appOf = (element: HTMLIFrameElement | null): FakeApp => {
    if (!element?.contentWindow) throw new Error('No frame');
    return new FakeApp(element.contentWindow);
  };
  const load = (): void => {
    frame()?.dispatchEvent(new Event('load'));
    fixture.detectChanges();
  };

  beforeEach(() => {
    port = new FakeSpaceHostPort();
    currentTheme.set('anubis');
    isDarkMode.set(true);
    document.documentElement.style.setProperty('--b1', '10% 0 0');
    TestBed.configureTestingModule({
      imports: [SpaceFrameHostComponent],
      providers: [
        { provide: SPACE_HOST_PORT, useValue: port },
        { provide: ThemeService, useValue: { currentTheme, isDarkMode } },
      ],
    });
    fixture = TestBed.createComponent(SpaceFrameHostComponent);
    fixture.componentRef.setInput('launch', makeLaunch());
    fixture.componentRef.setInput('locale', 'en-US');
    // jsdom does not load the custom scheme, so the frame never fires `load`
    // by itself. The tests fire it.
    document.body.append(root());
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    document.documentElement.removeAttribute('style');
    jest.restoreAllMocks();
  });

  it('mounts one sandboxed frame with the document of the Space', () => {
    const element = frame();
    expect(root().querySelectorAll('iframe')).toHaveLength(1);
    expect(element?.getAttribute('src')).toBe(
      `${ORIGIN}/s/${SPACE_KEY}/index.html`,
    );
    expect(element?.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin',
    );
    expect(element?.getAttribute('allow')).toBe('');
    expect(element?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(element?.title).toBe('Sample dashboard');
  });

  it('sets every attribute before the frame enters the page', () => {
    const seen: (string | null)[] = [];
    const append = Element.prototype.append;
    jest.spyOn(Element.prototype, 'append').mockImplementation(function (
      this: Element,
      ...nodes
    ) {
      for (const node of nodes) {
        if (node instanceof HTMLIFrameElement)
          seen.push(node.getAttribute('sandbox'), node.getAttribute('src'));
      }
      append.apply(this, nodes);
    });
    fixture.componentRef.setInput('launch', makeLaunch());
    fixture.detectChanges();
    expect(seen).toEqual([
      'allow-scripts allow-same-origin',
      `${ORIGIN}/s/${SPACE_KEY}/index.html`,
    ]);
  });

  it('runs the handshake after the first load', () => {
    const app = appOf(frame());
    load();
    app.open();
    expect(app.lastOf('ui/notifications/tool-result')?.params).toEqual(
      LAUNCH_RESULT,
    );
    expect(app.reply('init')?.result).toMatchObject({
      hostContext: {
        theme: 'dark',
        locale: 'en-US',
        chatOpen: false,
        styles: {
          variables: { '--color-background-primary': 'oklch(10% 0 0)' },
        },
      },
    });
    expect(frame()).not.toBeNull();
  });

  describe('teardown (rule 8)', () => {
    const cases: [string, string, (app: FakeApp) => void][] = [
      ['a second load', 'The app reloaded', () => load()],
      [
        'a notice from main',
        'The app reloaded',
        () => port.teardownListeners.forEach((listener) => listener()),
      ],
      ['a second ui/initialize', 'The app reloaded', (app) => app.initialize()],
      [
        'a flood',
        'The app sent too many messages',
        (app) => {
          for (let i = 0; i < 1001; i++) app.send(new ArrayBuffer(1));
        },
      ],
    ];

    it.each(cases)('removes the frame on %s', async (_name, text, act) => {
      const app = appOf(frame());
      load();
      app.open();
      const rejected = expect(
        fixture.componentInstance.navigate({ path: '/records' }),
      ).rejects.toMatchObject({ reason: 'closed' });
      const count = app.received.length;

      act(app);
      fixture.detectChanges();
      await rejected;

      expect(frame()).toBeNull();
      expect(port.teardownListeners.size).toBe(0);
      const alert = root().querySelector('[role="alert"]');
      expect(alert?.textContent).toContain(text);
      expect(alert?.querySelector('button')?.textContent?.trim()).toBe('Retry');
      app.request('late', 'ping');
      expect(app.received).toHaveLength(count);
    });

    it('starts again only with a new launch', () => {
      const retry = jest.fn();
      fixture.componentInstance.retry.subscribe(retry);
      load();
      load();
      root().querySelector('button')?.click();
      expect(retry).toHaveBeenCalledTimes(1);
      expect(frame()).toBeNull();

      fixture.componentRef.setInput('launch', makeLaunch());
      fixture.detectChanges();
      expect(root().querySelector('[role="alert"]')).toBeNull();
      const app = appOf(frame());
      load();
      app.open();
      expect(app.methods()).toContain('ui/notifications/tool-result');
      expect(frame()).not.toBeNull();
    });
  });

  it('feeds the theme and the locale', () => {
    const app = appOf(frame());
    app.open();

    document.documentElement.style.setProperty('--b1', '95% 0 0');
    currentTheme.set('anubis-light');
    isDarkMode.set(false);
    fixture.detectChanges();
    expect(app.lastOf(CONTEXT_CHANGED)?.params).toMatchObject({
      theme: 'light',
      styles: {
        variables: { '--color-background-primary': 'oklch(95% 0 0)' },
      },
    });

    fixture.componentRef.setInput('locale', 'ar-EG');
    fixture.detectChanges();
    expect(app.lastOf(CONTEXT_CHANGED)?.params).toEqual({ locale: 'ar-EG' });
    expect(root().querySelectorAll('iframe')).toHaveLength(1);
  });

  it('feeds the visibility of the Space and of the window', () => {
    const app = appOf(frame());
    app.open();
    expect(app.lastOf(VISIBILITY)?.params).toEqual({ visible: true });

    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();
    expect(app.lastOf(VISIBILITY)?.params).toEqual({ visible: false });

    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    expect(app.lastOf(VISIBILITY)?.params).toEqual({ visible: true });

    const state = jest
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    fixture.detectChanges();
    expect(app.lastOf(VISIBILITY)?.params).toEqual({ visible: false });
    state.mockRestore();
  });

  it('feeds the visibility also after a change while no frame was there', () => {
    load();
    load();
    fixture.componentRef.setInput('visible', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('launch', makeLaunch());
    fixture.detectChanges();
    const app = appOf(frame());
    app.open();
    expect(app.lastOf(VISIBILITY)?.params).toEqual({ visible: false });
    fixture.componentRef.setInput('visible', true);
    fixture.detectChanges();
    expect(app.lastOf(VISIBILITY)?.params).toEqual({ visible: true });
  });

  it('close asks the app first, then removes the frame with no message', async () => {
    const app = appOf(frame());
    app.open();
    const closed = fixture.componentInstance.close();
    expect(frame()).not.toBeNull();
    const id = app.lastOf('ui/resource-teardown')?.id;
    app.send({ jsonrpc: '2.0', id, result: {} });
    await closed;
    fixture.detectChanges();
    expect(frame()).toBeNull();
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('a close that waits does not remove the frame of a newer launch', async () => {
    const app = appOf(frame());
    app.open();
    const closed = fixture.componentInstance.close();
    fixture.componentRef.setInput('launch', makeLaunch());
    fixture.detectChanges();
    await closed;
    fixture.detectChanges();
    expect(frame()).not.toBeNull();
  });

  it('releases the frame, the listeners and the notice on destroy', async () => {
    const app = appOf(frame());
    app.open();
    const count = app.received.length;
    fixture.destroy();
    app.request('late', 'ping');
    await flush();
    expect(app.received).toHaveLength(count);
    expect(port.teardownListeners.size).toBe(0);
    await expect(
      fixture.componentInstance.navigate({ path: '/a' }),
    ).rejects.toMatchObject({ reason: 'closed' });
  });

  it('feeds chatOpen in host context and announces flips', () => {
    expect(fixture.componentInstance['readContext']()).toMatchObject({
      chatOpen: false,
    });
    const app = appOf(frame());
    app.open();

    fixture.componentRef.setInput('chatOpen', true);
    fixture.detectChanges();
    expect(fixture.componentInstance['readContext']()).toMatchObject({
      chatOpen: true,
    });
    expect(app.lastOf(CONTEXT_CHANGED)?.params).toEqual({ chatOpen: true });

    fixture.componentRef.setInput('chatOpen', false);
    fixture.detectChanges();
    expect(app.lastOf(CONTEXT_CHANGED)?.params).toEqual({ chatOpen: false });
  });

  it('routes ui/message and ptah/space/submit-prompt to promptSink', () => {
    const sink = jest.fn().mockReturnValue(true);
    fixture.componentRef.setInput('promptSink', sink);
    fixture.detectChanges();
    const app = appOf(frame());
    app.open();

    app.request('msg-1', 'ui/message', {
      role: 'user',
      content: { type: 'text', text: 'Ask about this' },
    });
    expect(sink).toHaveBeenCalledWith({ prompt: 'Ask about this' });
    expect(app.reply('msg-1')).toMatchObject({ result: { delivered: true } });

    app.request('msg-2', 'ptah/space/submit-prompt', {
      prompt: 'Explain row',
      path: '/records',
      items: [{ type: 'record', id: '1', label: 'First' }],
    });
    expect(sink).toHaveBeenCalledWith({
      prompt: 'Explain row',
      path: '/records',
      items: [{ type: 'record', id: '1', label: 'First' }],
    });
    expect(app.reply('msg-2')).toMatchObject({ result: { delivered: true } });

    sink.mockReturnValueOnce(false);
    app.request('msg-3', 'ui/message', {
      role: 'user',
      content: { type: 'text', text: 'Closed' },
    });
    expect(app.reply('msg-3')).toMatchObject({ error: { code: -32002 } });
  });
});
