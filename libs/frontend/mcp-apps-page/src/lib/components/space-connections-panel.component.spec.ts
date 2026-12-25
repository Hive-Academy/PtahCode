import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { SpaceCatalogService } from '@ptah-extension/core';
import type {
  SpaceConnection,
  SpaceRemoveConnectionResult,
  SpaceSaveConnectionParams,
  SpaceSaveConnectionResult,
} from '@ptah-extension/shared';
import { SpaceConnectionsPanelComponent } from './space-connections-panel.component';

describe('SpaceConnectionsPanelComponent', () => {
  let fixture: ComponentFixture<SpaceConnectionsPanelComponent>;
  let connectionsSignal = signal<readonly SpaceConnection[]>([]);
  let refreshMock: jest.Mock<Promise<void>, []>;
  let saveConnectionMock: jest.Mock<
    Promise<SpaceSaveConnectionResult>,
    [SpaceSaveConnectionParams]
  >;
  let removeConnectionMock: jest.Mock<
    Promise<SpaceRemoveConnectionResult>,
    [string]
  >;

  async function mount(initialConnections: readonly SpaceConnection[] = []) {
    connectionsSignal = signal(initialConnections);
    refreshMock = jest.fn(async () => undefined);
    saveConnectionMock = jest.fn(async () => ({
      ok: true as const,
      connection: {
        id: 'conn-1',
        name: 'Sample',
        serverUrl: 'http://127.0.0.1:4123/mcp',
        createdAt: 1,
        keyState: 'set' as const,
      },
    }));
    removeConnectionMock = jest.fn(async () => ({
      ok: true as const,
      warning: null,
    }));

    await TestBed.configureTestingModule({
      imports: [SpaceConnectionsPanelComponent],
      providers: [
        {
          provide: SpaceCatalogService,
          useValue: {
            connections: connectionsSignal.asReadonly(),
            spaces: signal([]).asReadonly(),
            loading: signal(false).asReadonly(),
            isDesktopAvailable: true,
            refresh: refreshMock,
            saveConnection: saveConnectionMock,
            removeConnection: removeConnectionMock,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SpaceConnectionsPanelComponent);
    fixture.detectChanges();
  }

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  function el(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  it('clears and disables the masked key input synchronously as soon as submit starts', async () => {
    await mount();
    let resolveSave!: (result: SpaceSaveConnectionResult) => void;
    saveConnectionMock.mockImplementation(
      () =>
        new Promise<SpaceSaveConnectionResult>((resolve) => {
          resolveSave = resolve;
        }),
    );

    const nameInput = el().querySelector<HTMLInputElement>(
      '[data-testid="space-connect-name"]',
    )!;
    const urlInput = el().querySelector<HTMLInputElement>(
      '[data-testid="space-connect-url"]',
    )!;
    const keyInput = el().querySelector<HTMLInputElement>(
      '[data-testid="space-connect-key"]',
    )!;
    const form = el().querySelector<HTMLFormElement>(
      '[data-testid="space-connect-form"]',
    )!;

    expect(keyInput.type).toBe('password');
    expect(keyInput.getAttribute('autocomplete')).toBe('off');

    nameInput.value = 'Sample App';
    urlInput.value = 'http://127.0.0.1:4123/mcp';
    keyInput.value = 'super-secret-app-key';

    form.dispatchEvent(new Event('submit'));
    // Synchronously cleared and disabled BEFORE saveConnection resolves!
    expect(keyInput.value).toBe('');
    expect(keyInput.disabled).toBe(true);
    expect(saveConnectionMock).toHaveBeenCalledWith({
      name: 'Sample App',
      serverUrl: 'http://127.0.0.1:4123/mcp',
      key: 'super-secret-app-key',
    });

    resolveSave({
      ok: true,
      connection: {
        id: 'conn-1',
        name: 'Sample App',
        serverUrl: 'http://127.0.0.1:4123/mcp',
        createdAt: 1,
        keyState: 'set',
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(keyInput.value).toBe('');
    expect(keyInput.disabled).toBe(false);
    expect(nameInput.value).toBe('');
    expect(urlInput.value).toBe('');
  });

  it('surfaces typed Q5 no-secure-storage failure message verbatim', async () => {
    await mount();
    const q5Message =
      'This computer has no secure storage. Ptah cannot save the key.';
    saveConnectionMock.mockResolvedValue({
      ok: false,
      reason: 'no-secure-storage',
      message: q5Message,
    });

    el().querySelector<HTMLInputElement>(
      '[data-testid="space-connect-name"]',
    )!.value = 'Secure App';
    el().querySelector<HTMLInputElement>(
      '[data-testid="space-connect-url"]',
    )!.value = 'https://app.example.com/mcp';
    el().querySelector<HTMLInputElement>(
      '[data-testid="space-connect-key"]',
    )!.value = 'secret-key';

    el()
      .querySelector<HTMLFormElement>('[data-testid="space-connect-form"]')!
      .dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      el()
        .querySelector('[data-testid="space-connect-error"]')
        ?.textContent?.trim(),
    ).toBe(q5Message);
  });

  it('updates a connection key without sending serverUrl and clears input synchronously', async () => {
    await mount([
      {
        id: 'conn-42',
        name: 'Dashboard',
        serverUrl: 'https://app.example.com/mcp',
        createdAt: 1,
        keyState: 'set',
      },
    ]);

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="space-update-key-toggle"]',
      )!
      .click();
    fixture.detectChanges();

    const updateInput = el().querySelector<HTMLInputElement>(
      '[data-testid="space-update-key-input"]',
    )!;
    expect(updateInput.type).toBe('password');
    expect(updateInput.getAttribute('autocomplete')).toBe('off');
    updateInput.value = 'rotated-secret-key';

    el()
      .querySelector<HTMLFormElement>('[data-testid="space-update-key-form"]')!
      .dispatchEvent(new Event('submit'));

    expect(updateInput.value).toBe('');
    expect(saveConnectionMock).toHaveBeenCalledWith({
      connectionId: 'conn-42',
      key: 'rotated-secret-key',
    });
  });

  it('removes a connection and surfaces any R3 non-fatal storage-clear warning', async () => {
    await mount([
      {
        id: 'conn-99',
        name: 'Dashboard',
        serverUrl: 'http://127.0.0.1:4123/mcp',
        createdAt: 1,
        keyState: 'set',
      },
    ]);
    const warningText = 'Ptah could not delete the stored data of this app';
    removeConnectionMock.mockResolvedValue({
      ok: true,
      warning: warningText,
    });

    el()
      .querySelector<HTMLButtonElement>(
        '[data-testid="space-remove-connection"]',
      )!
      .click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(removeConnectionMock).toHaveBeenCalledWith('conn-99');
    expect(
      el()
        .querySelector('[data-testid="space-connections-warning"]')
        ?.textContent?.trim(),
    ).toContain(warningText);
  });

  it('disables all update-key toggles while a key update is in flight', async () => {
    await mount([
      {
        id: 'conn-1',
        name: 'First',
        serverUrl: 'https://first.example.com/mcp',
        createdAt: 1,
        keyState: 'set',
      },
      {
        id: 'conn-2',
        name: 'Second',
        serverUrl: 'https://second.example.com/mcp',
        createdAt: 2,
        keyState: 'set',
      },
    ]);

    let resolveUpdate!: (result: SpaceSaveConnectionResult) => void;
    saveConnectionMock.mockImplementation(
      () =>
        new Promise<SpaceSaveConnectionResult>((resolve) => {
          resolveUpdate = resolve;
        }),
    );

    const toggles = Array.from(
      el().querySelectorAll<HTMLButtonElement>(
        '[data-testid="space-update-key-toggle"]',
      ),
    );
    expect(toggles).toHaveLength(2);
    toggles[0].click();
    fixture.detectChanges();

    const input = el().querySelector<HTMLInputElement>(
      '[data-testid="space-update-key-input"]',
    )!;
    input.value = 'new-key-value';
    el()
      .querySelector<HTMLFormElement>('[data-testid="space-update-key-form"]')!
      .dispatchEvent(new Event('submit'));
    fixture.detectChanges();

    for (const toggle of toggles) {
      expect(toggle.disabled).toBe(true);
    }

    resolveUpdate({
      ok: true,
      connection: {
        id: 'conn-1',
        name: 'First',
        serverUrl: 'https://first.example.com/mcp',
        createdAt: 1,
        keyState: 'set',
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    for (const toggle of toggles) {
      expect(toggle.disabled).toBe(false);
    }
    expect(
      el().querySelector('[data-testid="space-update-key-form"]'),
    ).toBeNull();
  });
});
