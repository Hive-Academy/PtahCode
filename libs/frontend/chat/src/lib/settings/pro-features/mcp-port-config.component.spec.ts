import { OverlayContainer } from '@angular/cdk/overlay';
import { AdvancedOverviewStore } from '../advanced/advanced-overview.store';
import { By } from '@angular/platform-browser';
import { PtahRichSelectComponent } from '@ptah-extension/ui';
import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ClaudeRpcService,
  ProvidersSettingsStateService,
  RpcResult,
  VSCodeService,
} from '@ptah-extension/core';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import {
  McpPortConfigComponent,
  COULD_NOT_SAVE_PORT,
  COULD_NOT_UPDATE_NAMESPACES,
  COULD_NOT_UPDATE_LOCALHOST,
  COULD_NOT_UPDATE_EXTERNAL_CALLER_ACCESS,
  COULD_NOT_LOAD_MCP_CONFIG,
} from './mcp-port-config.component';
import { isDisabledControl } from '../feedback/busy-disabled.testing';

type Responder = () => RpcResult<unknown> | Promise<RpcResult<unknown>>;

const ok = <T>(data: T) => new RpcResult<T>(true, data);
const fail = (message: string) =>
  new RpcResult<unknown>(false, undefined, message);

describe('McpPortConfigComponent', () => {
  let fixture: ComponentFixture<McpPortConfigComponent>;
  let component: McpPortConfigComponent;
  let feedback: SettingsSaveFeedbackService;
  let element: HTMLElement;
  let responses: Record<string, Responder>;
  const call = jest.fn();

  beforeEach(() => {
    responses = {
      'agent:getConfig': () =>
        ok({
          mcpPort: 51820,
          disabledMcpNamespaces: [],
          browserAllowLocalhost: false,
        }),
      'agent:setConfig': () => ok({ success: true }),
    };
    call.mockReset();
    call.mockImplementation(async (method: string) => {
      const respond = responses[method];
      if (!respond) throw new Error(`unexpected RPC ${method}`);
      return respond();
    });
  });

  it('shows the safe reason for a remote save refusal', async () => {
    await render(true, true);
    const message = 'Change this setting on the desktop.';
    responses['agent:setConfig'] = () =>
      new RpcResult(false, undefined, message, 'REMOTE_FORBIDDEN');
    component.portValue.set(52001);
    await component.savePort();
    await settle();
    expect(feedback.toast()?.message).toContain(message);
    expect(component.saveError()).toBe(message);
  });
  afterEach(() => {
    feedback?.dismiss();
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  async function settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      fixture.detectChanges();
    }
  }

  async function render(
    isRemoteClient = false,
    canWrite = !isRemoteClient,
    fullAutoAvailable = !isRemoteClient,
  ): Promise<void> {
    TestBed.configureTestingModule({
      imports: [McpPortConfigComponent],
      providers: [
        AdvancedOverviewStore,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: ProvidersSettingsStateService,
          useValue: { commit: signal({ status: 'idle' }) },
        },
        {
          provide: VSCodeService,
          useValue: {
            isRemoteClient,
            fullAutoAvailable,
            isAvailableRemotely: () => canWrite,
            isElectron: false,
            config: signal({}),
          },
        },
        SettingsSaveFeedbackService,
      ],
    });
    await TestBed.compileComponents();
    fixture = TestBed.createComponent(McpPortConfigComponent);
    component = fixture.componentInstance;
    element = fixture.nativeElement as HTMLElement;
    feedback = TestBed.inject(SettingsSaveFeedbackService);
    fixture.detectChanges();
    await fixture.whenStable();
    await settle();
  }

  const byTestId = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el = element.querySelector<T>(`[data-testid="${id}"]`);
    if (!el) throw new Error(`missing [data-testid="${id}"]`);
    return el;
  };

  const queryTestId = (id: string) =>
    element.querySelector(`[data-testid="${id}"]`);

  describe('Configuration Loading', () => {
    it('loads port, namespaces, and browserAllowLocalhost on init', async () => {
      responses['agent:getConfig'] = () =>
        ok({
          mcpPort: 52000,
          mcpExternalCallerAccess: 'full',
          disabledMcpNamespaces: ['git'],
          browserAllowLocalhost: true,
        });

      await render();
      expect(
        element.querySelector('section')?.getAttribute('data-glass-surface'),
      ).toBe('content');

      expect(component.portValue()).toBe(52000);
      expect(component.savedPort()).toBe(52000);
      expect(component.isNamespaceEnabled('git')).toBe(false);
      expect(component.isNamespaceEnabled('browser')).toBe(true);
      expect(component.browserAllowLocalhost()).toBe(true);
      expect(component.externalCallerAccess()).toBe('full');
      for (const testId of ['mcp-port-input', 'mcp-external-caller-access']) {
        const field = byTestId(testId).closest('ptah-field');
        expect(
          field
            ?.querySelector('[data-ptah-field]')
            ?.getAttribute('data-appearance'),
        ).toBe('floating');
      }
    });

    it.each<[string, Responder]>([
      ['an RPC failure', () => fail('host detail: load failed')],
      [
        'a throw',
        () => {
          throw new Error('host detail: socket');
        },
      ],
    ])(
      'Serious 3: %s shows a fixed load error with Retry and disables every control',
      async (_, respond) => {
        responses['agent:getConfig'] = respond;
        await render();

        const alert = byTestId('mcp-config-load-error');
        expect(alert.getAttribute('role')).toBe('alert');
        expect(alert.textContent).toContain(COULD_NOT_LOAD_MCP_CONFIG);
        expect(alert.textContent).not.toContain('host detail');
        expect(
          isDisabledControl(byTestId<HTMLInputElement>('mcp-port-input')),
        ).toBe(true);
        expect(
          isDisabledControl(byTestId<HTMLButtonElement>('mcp-port-save-btn')),
        ).toBe(true);
        expect(
          byTestId<HTMLElement>(
            'mcp-external-caller-access',
          ).querySelector<HTMLButtonElement>('button')?.disabled,
        ).toBe(true);
        expect(
          isDisabledControl(
            byTestId<HTMLInputElement>('settings-toggle-mcp-namespace-git'),
          ),
        ).toBe(true);
        expect(
          isDisabledControl(
            byTestId<HTMLInputElement>(
              'settings-toggle-browser-allow-localhost',
            ),
          ),
        ).toBe(true);
      },
    );

    it('Serious 3: never writes defaults over the stored list while the config is not loaded', async () => {
      responses['agent:getConfig'] = () => fail('load failed');
      await render();

      await component.toggleNamespace('git');
      component.onAllowLocalhostToggle();
      component.onPortInput(52000);
      await component.savePort();
      await component.onExternalCallerAccessChange('full');
      await settle();

      expect(call).not.toHaveBeenCalledWith(
        'agent:setConfig',
        expect.anything(),
      );
      expect(queryTestId('allow-localhost-confirm')).toBeNull();
    });

    it('Serious 3: Retry reloads the stored config and enables the controls', async () => {
      responses['agent:getConfig'] = () => fail('load failed');
      await render();

      responses['agent:getConfig'] = () =>
        ok({
          mcpPort: 52000,
          disabledMcpNamespaces: ['browser'],
          browserAllowLocalhost: false,
        });
      byTestId<HTMLButtonElement>('mcp-config-load-retry').click();
      await settle();

      expect(queryTestId('mcp-config-load-error')).toBeNull();
      expect(component.isNamespaceEnabled('browser')).toBe(false);
      expect(
        isDisabledControl(
          byTestId<HTMLInputElement>('settings-toggle-mcp-namespace-git'),
        ),
      ).toBe(false);

      await component.toggleNamespace('git');
      await settle();
      expect(call).toHaveBeenCalledWith('agent:setConfig', {
        disabledMcpNamespaces: ['browser', 'git'],
      });
    });

    it('keeps the controls disabled until the read answers', async () => {
      let answer: (value: RpcResult<unknown>) => void = () => undefined;
      responses['agent:getConfig'] = () =>
        new Promise<RpcResult<unknown>>((resolve) => (answer = resolve));
      await render();

      expect(
        isDisabledControl(
          byTestId<HTMLInputElement>('settings-toggle-mcp-namespace-git'),
        ),
      ).toBe(true);
      answer(
        ok({
          mcpPort: 51820,
          disabledMcpNamespaces: [],
          browserAllowLocalhost: false,
        }),
      );
      await settle();
      expect(
        isDisabledControl(
          byTestId<HTMLInputElement>('settings-toggle-mcp-namespace-git'),
        ),
      ).toBe(false);
    });
  });

  describe('External MCP callers', () => {
    it('renders the control and saves the selected value through the RPC', async () => {
      await render();

      const select = byTestId<HTMLElement>('mcp-external-caller-access');
      expect(select.textContent).toContain('Read-only (recommended)');
      const info = element.querySelector(
        '[aria-label="About external MCP caller access"]',
      );
      expect(info).not.toBeNull();
      expect(info?.closest('ptah-field')).toBeNull();
      expect(element.textContent).toContain('External MCP callers');
      expect(element.textContent).toContain('Read-only (recommended)');
      component.callerInfoOpen.set(true);
      fixture.detectChanges();
      expect(
        TestBed.inject(OverlayContainer).getContainerElement().textContent,
      ).toContain('execute_code');

      fixture.debugElement
        .query(By.directive(PtahRichSelectComponent))
        .injector.get(PtahRichSelectComponent)
        .choose({ value: 'full', label: 'Full access' });
      await settle();

      expect(call).toHaveBeenCalledWith('agent:setConfig', {
        mcpExternalCallerAccess: 'full',
      });
      expect(component.externalCallerAccess()).toBe('full');
      expect(component.savedExternalCallerAccess()).toBe('full');
      expect(byTestId('mcp-external-caller-access-hint').classList).toContain(
        'text-warning',
      );
    });

    it.each<[string, Responder]>([
      [
        'a rejected RPC',
        () => Promise.reject(new Error('host detail: rejected')),
      ],
      [
        'a success:false result',
        () => ok({ success: false, error: 'host detail: refused' }),
      ],
    ])(
      'restores the saved value and shows an error after %s',
      async (_, respond) => {
        responses['agent:setConfig'] = respond;
        await render();

        const select = byTestId<HTMLElement>('mcp-external-caller-access');
        fixture.debugElement
          .query(By.directive(PtahRichSelectComponent))
          .injector.get(PtahRichSelectComponent)
          .choose({ value: 'full', label: 'Full access' });
        fixture.detectChanges();
        await settle();

        expect(component.externalCallerAccess()).toBe('read-only');
        expect(component.savedExternalCallerAccess()).toBe('read-only');
        expect(select.textContent).toContain('Read-only (recommended)');
        expect(feedback.toast()?.tone).toBe('alert');
        expect(feedback.toast()?.message).toBe(
          COULD_NOT_UPDATE_EXTERNAL_CALLER_ACCESS,
        );
        expect(feedback.toast()?.message).not.toContain('host detail');
      },
    );
  });

  describe('MCP Port Policy Bar (A30, R4)', () => {
    it('validates integer range and enables save only when dirty and valid', async () => {
      await render();

      const saveBtn = byTestId<HTMLButtonElement>('mcp-port-save-btn');
      expect(isDisabledControl(saveBtn)).toBe(true); // not dirty

      // Float input
      component.onPortInput(51820.5);
      fixture.detectChanges();
      expect(component.validationError()).toBe('Port must be a valid integer');
      expect(isDisabledControl(saveBtn)).toBe(true);

      // Under range
      component.onPortInput(1000);
      fixture.detectChanges();
      expect(component.validationError()).toBe(
        'Port must be between 1024 and 65535',
      );
      expect(isDisabledControl(saveBtn)).toBe(true);

      // Over range
      component.onPortInput(70000);
      fixture.detectChanges();
      expect(component.validationError()).toBe(
        'Port must be between 1024 and 65535',
      );
      expect(isDisabledControl(saveBtn)).toBe(true);
      // F1: the error never hides the range and restart note.
      expect(byTestId('mcp-port-validation-error').textContent).toContain(
        'Port must be between 1024 and 65535',
      );
      expect(byTestId('mcp-port-hint').textContent).toContain(
        'Range 1024 to 65535',
      );

      // Valid and dirty
      component.onPortInput(51999);
      fixture.detectChanges();
      expect(component.validationError()).toBeNull();
      expect(isDisabledControl(saveBtn)).toBe(false);
    });

    it('saves port explicitly with restart information in the field popover and supports Undo (R4)', async () => {
      await render();

      expect(byTestId('mcp-port-hint').textContent?.trim()).toBe(
        'Default 51820. Range 1024 to 65535.',
      );
      const info = element.querySelector<HTMLButtonElement>(
        'button[aria-label="More about MCP port"]',
      );
      expect(info).not.toBeNull();
      info?.click();
      await settle();
      expect(
        TestBed.inject(OverlayContainer)
          .getContainerElement()
          .querySelector('[role="dialog"]')?.textContent,
      ).toContain('Changes apply after the MCP server restarts.');
      info?.click();
      await settle();
      // Restart information stays accessible before saving.
      expect(element.textContent).toContain(
        'Changes apply after the MCP server restarts.',
      );

      component.onPortInput(52000);
      fixture.detectChanges();
      const saveBtn = byTestId<HTMLButtonElement>('mcp-port-save-btn');
      saveBtn.click();
      await settle();

      expect(call).toHaveBeenCalledWith('agent:setConfig', { mcpPort: 52000 });
      expect(component.savedPort()).toBe(52000);
      expect(component.isDirty()).toBe(false);

      const toast = feedback.toast();
      expect(toast?.tone).toBe('status');
      expect(toast?.message).toBe('Saved MCP port.');
      expect(toast?.canUndo).toBe(true);

      // Trigger Undo
      await feedback.undo();
      await settle();

      expect(call).toHaveBeenCalledWith('agent:setConfig', { mcpPort: 51820 });
      expect(component.savedPort()).toBe(51820);
      expect(component.portValue()).toBe(51820);
    });

    it('handles port save failure (RPC failure, success:false, missing flag, throw) without leaking host error text (R5)', async () => {
      responses['agent:setConfig'] = () => fail('host detail error message');
      await render();

      component.onPortInput(52000);
      fixture.detectChanges();
      await component.savePort();
      await settle();

      expect(component.saveError()).toBe(COULD_NOT_SAVE_PORT);
      expect(byTestId('mcp-port-validation-error').textContent).toContain(
        COULD_NOT_SAVE_PORT,
      );
      expect(byTestId('mcp-port-hint').textContent).toContain(
        'Default 51820. Range 1024 to 65535.',
      );
      expect(feedback.toast()?.tone).toBe('alert');
      expect(feedback.toast()?.message).toBe(COULD_NOT_SAVE_PORT);
      expect(feedback.toast()?.message).not.toContain('host detail');
      expect(component.savedPort()).toBe(51820);

      // Test success:false payload (strict R5)
      responses['agent:setConfig'] = () =>
        ok({ success: false, error: 'host detail in payload' });
      await component.savePort();
      await settle();

      expect(component.saveError()).toBe(COULD_NOT_SAVE_PORT);
      expect(feedback.toast()?.message).toBe(COULD_NOT_SAVE_PORT);
      expect(feedback.toast()?.message).not.toContain('host detail');

      // Test missing flag (success is not true)
      responses['agent:setConfig'] = () => ok({});
      await component.savePort();
      await settle();

      expect(component.saveError()).toBe(COULD_NOT_SAVE_PORT);
      expect(feedback.toast()?.message).toBe(COULD_NOT_SAVE_PORT);

      // Test thrown error
      responses['agent:setConfig'] = () => {
        throw new Error('host detail exception');
      };
      await component.savePort();
      await settle();

      expect(component.saveError()).toBe(COULD_NOT_SAVE_PORT);
      expect(feedback.toast()?.message).toBe(COULD_NOT_SAVE_PORT);
      expect(feedback.toast()?.message).not.toContain('host detail');
    });

    it('Moderate 5: a failed save leaves Save enabled, so the same port can be retried at once', async () => {
      responses['agent:setConfig'] = () => fail('transient');
      await render();

      component.onPortInput(8080);
      fixture.detectChanges();
      await component.savePort();
      await settle();

      const saveBtn = byTestId<HTMLButtonElement>('mcp-port-save-btn');
      expect(component.validationError()).toBeNull();
      expect(isDisabledControl(saveBtn)).toBe(false);

      responses['agent:setConfig'] = () => ok({ success: true });
      feedback.dismiss();
      saveBtn.click();
      await settle();

      expect(component.savedPort()).toBe(8080);
      expect(component.saveError()).toBeNull();
      expect(queryTestId('mcp-port-validation-error')).toBeNull();
    });
  });

  describe('MCP Tool Namespaces Matrix (A31)', () => {
    it('renders all 5 namespaces with correct tool counts', async () => {
      await render();

      for (const ns of component.namespaceOptions) {
        const checkbox = byTestId<HTMLInputElement>(
          `settings-toggle-mcp-namespace-${ns.id}`,
        );
        expect(checkbox.checked).toBe(true);
      }
      expect(element.textContent).toContain('Browser Automation');
      expect(element.textContent).toContain('12');
      expect(element.textContent).toContain('CLI Agents');
      expect(element.textContent).toContain('6');
      expect(element.textContent).toContain('Git Worktree');
      expect(element.textContent).toContain('3');
      expect(element.textContent).toContain('IDE / LSP');
      expect(element.textContent).toContain('3');
      expect(element.textContent).toContain('JSON Validation');
      expect(element.textContent).toContain('1');
    });

    it('toggles namespace on selection with toast and Undo', async () => {
      await render();

      await component.toggleNamespace('browser');
      await settle();

      expect(call).toHaveBeenCalledWith('agent:setConfig', {
        disabledMcpNamespaces: ['browser'],
      });
      expect(component.isNamespaceEnabled('browser')).toBe(false);

      const toast = feedback.toast();
      expect(toast?.tone).toBe('status');
      expect(toast?.message).toBe('Saved Browser Automation namespace.');
      expect(toast?.canUndo).toBe(true);

      // Undo
      await feedback.undo();
      await settle();

      expect(call).toHaveBeenCalledWith('agent:setConfig', {
        disabledMcpNamespaces: [],
      });
      expect(component.isNamespaceEnabled('browser')).toBe(true);
    });

    it('reverts namespace and shows fixed error sentence on write failure without leaking host text', async () => {
      responses['agent:setConfig'] = () => fail('host detail error');
      await render();

      await component.toggleNamespace('git');
      await settle();

      expect(component.isNamespaceEnabled('git')).toBe(true);
      expect(feedback.toast()?.tone).toBe('alert');
      expect(feedback.toast()?.message).toBe(COULD_NOT_UPDATE_NAMESPACES);
      expect(feedback.toast()?.message).not.toContain('host detail');
    });
  });

  describe('Allow Localhost (A32, R3)', () => {
    it('keeps checkbox unticked while confirm is open, when cancelled, and on failure (R3)', async () => {
      await render();

      const checkbox = byTestId<HTMLInputElement>(
        'settings-toggle-browser-allow-localhost',
      );
      expect(checkbox.checked).toBe(false);
      expect(component.browserAllowLocalhost()).toBe(false);

      // Trigger change on the checkbox
      checkbox.click();
      fixture.detectChanges();

      // Checkbox MUST remain unticked while confirmation is open!
      expect(checkbox.checked).toBe(false);
      expect(queryTestId('allow-localhost-confirm')).not.toBeNull();
      expect(call).not.toHaveBeenCalledWith('agent:setConfig', {
        browserAllowLocalhost: true,
      });

      // Cancel leaves it unticked
      byTestId<HTMLButtonElement>('allow-localhost-cancel-btn').click();
      fixture.detectChanges();
      expect(checkbox.checked).toBe(false);
      expect(queryTestId('allow-localhost-confirm')).toBeNull();

      // Re-open confirm and test failed write leaves it unticked
      responses['agent:setConfig'] = () =>
        ok({ success: false, error: 'host detail' });
      checkbox.click();
      fixture.detectChanges();
      expect(checkbox.checked).toBe(false);
      byTestId<HTMLButtonElement>('allow-localhost-confirm-btn').click();
      await settle();

      expect(checkbox.checked).toBe(false);
      expect(component.browserAllowLocalhost()).toBe(false);
      expect(feedback.toast()?.tone).toBe('alert');
      expect(feedback.toast()?.message).toBe(COULD_NOT_UPDATE_LOCALHOST);
      expect(feedback.toast()?.message).not.toContain('host detail');

      // Now test successful confirm & write ticks the checkbox
      responses['agent:setConfig'] = () => ok({ success: true });
      checkbox.click();
      fixture.detectChanges();
      expect(checkbox.checked).toBe(false);
      byTestId<HTMLButtonElement>('allow-localhost-confirm-btn').click();
      await settle();

      expect(checkbox.checked).toBe(true);
      expect(component.browserAllowLocalhost()).toBe(true);
      expect(feedback.toast()?.tone).toBe('status');
      expect(feedback.toast()?.message).toBe('Saved Allow localhost.');
      expect(feedback.toast()?.canUndo).toBe(false); // S-confirm has NO Undo
    });

    it('opens the confirm with Cancel focused; Esc cancels, returns focus to the checkbox and stops there (Batch 49b)', async () => {
      await render();
      document.body.appendChild(element);
      const outer = jest.fn();
      document.body.addEventListener('keydown', outer);
      try {
        const checkbox = byTestId<HTMLInputElement>(
          'settings-toggle-browser-allow-localhost',
        );
        checkbox.click();
        fixture.detectChanges();
        fixture.detectChanges();
        expect(document.activeElement).toBe(
          byTestId('allow-localhost-cancel-btn'),
        );

        document.activeElement?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
        fixture.detectChanges();
        await fixture.whenStable();

        expect(queryTestId('allow-localhost-confirm')).toBeNull();
        expect(checkbox.checked).toBe(false);
        expect(document.activeElement).toBe(checkbox);
        expect(outer).not.toHaveBeenCalled();
        expect(call).not.toHaveBeenCalledWith('agent:setConfig', {
          browserAllowLocalhost: true,
        });
      } finally {
        document.body.removeEventListener('keydown', outer);
        element.remove();
      }
    });

    it('m3: the Allow localhost confirm uses the same danger tone as the other confirms', async () => {
      await render();
      byTestId<HTMLInputElement>(
        'settings-toggle-browser-allow-localhost',
      ).click();
      fixture.detectChanges();

      const button = byTestId<HTMLButtonElement>('allow-localhost-confirm-btn');
      expect(button.classList).toContain('btn-error');
      expect(button.classList).not.toContain('btn-warning');
      const panel = queryTestId('allow-localhost-confirm')?.querySelector(
        '[data-testid="inline-confirm"]',
      );
      expect(panel?.classList).toContain('border-state-err');
    });

    it('disabling saves immediately with Undo (S-sel)', async () => {
      responses['agent:getConfig'] = () =>
        ok({
          mcpPort: 51820,
          disabledMcpNamespaces: [],
          browserAllowLocalhost: true,
        });
      await render();

      const checkbox = byTestId<HTMLInputElement>(
        'settings-toggle-browser-allow-localhost',
      );
      expect(component.browserAllowLocalhost()).toBe(true);
      expect(checkbox.checked).toBe(true);

      // Click to disable
      checkbox.click();
      await settle();

      expect(call).toHaveBeenCalledWith('agent:setConfig', {
        browserAllowLocalhost: false,
      });
      expect(component.browserAllowLocalhost()).toBe(false);
      expect(checkbox.checked).toBe(false);
      expect(feedback.toast()?.tone).toBe('status');
      expect(feedback.toast()?.message).toBe('Saved Allow localhost.');
      expect(feedback.toast()?.canUndo).toBe(true);

      // Undo re-enables
      await feedback.undo();
      await settle();

      expect(call).toHaveBeenCalledWith('agent:setConfig', {
        browserAllowLocalhost: true,
      });
      expect(component.browserAllowLocalhost()).toBe(true);
      expect(checkbox.checked).toBe(true);
    });

    it('reverts allow localhost and displays fixed error on failure without leaking host text', async () => {
      responses['agent:setConfig'] = () => fail('host detail error message');
      await render();

      await component.confirmEnableLocalhost();
      await settle();

      expect(component.browserAllowLocalhost()).toBe(false);
      expect(feedback.toast()?.tone).toBe('alert');
      expect(feedback.toast()?.message).toBe(COULD_NOT_UPDATE_LOCALHOST);
      expect(feedback.toast()?.message).not.toContain('host detail');
    });
  });
  it('reports the saved port and access and clears the overview on a load error', async () => {
    await render();
    const overview = TestBed.inject(AdvancedOverviewStore);
    expect(
      overview.segments().find((segment) => segment.id === 'mcp-server'),
    ).toMatchObject({ value: 'Port 51820', meta: 'Read-only', tone: 'ok' });
    responses['agent:getConfig'] = () => fail('unavailable');
    await component.loadConfig();
    await settle();
    expect(
      overview.segments().find((segment) => segment.id === 'mcp-server'),
    ).toMatchObject({ value: 'Not loaded', tone: 'idle' });
  });

  const WRITE_CONTROLS = [
    'mcp-port-input',
    'mcp-port-save-btn',
    'settings-toggle-mcp-namespace-git',
    'settings-toggle-browser-allow-localhost',
  ] as const;

  it('a paired device changes the port, but not the external caller access', async () => {
    await render(true, true);
    expect(byTestId<HTMLInputElement>('mcp-port-input').disabled).toBe(false);
    expect(
      isDisabledControl(
        byTestId('mcp-external-caller-access').querySelector('button'),
      ),
    ).toBe(true);
    await component.onExternalCallerAccessChange('full');
    expect(component.externalCallerAccess()).toBe('read-only');
  });

  it('lets a capable device change external caller access', async () => {
    await render(true, true, true);
    await component.onExternalCallerAccessChange('full');
    await settle();
    expect(call).toHaveBeenCalledWith('agent:setConfig', {
      mcpExternalCallerAccess: 'full',
    });
  });

  it('B9c: a remote client without write access reads every value, but no control writes', async () => {
    responses['agent:getConfig'] = () =>
      ok({
        mcpPort: 52000,
        disabledMcpNamespaces: ['git'],
        browserAllowLocalhost: true,
      });
    await render(true);

    expect(byTestId('mcp-desktop-only').textContent?.trim()).toBe(
      'Change access for external MCP callers in the desktop app.',
    );
    expect(byTestId<HTMLInputElement>('mcp-port-input').value).toBe('52000');
    expect(
      byTestId<HTMLInputElement>('settings-toggle-browser-allow-localhost')
        .checked,
    ).toBe(true);
    for (const id of WRITE_CONTROLS)
      expect([id, isDisabledControl(byTestId(id))]).toEqual([id, true]);
    expect(
      isDisabledControl(
        byTestId('mcp-external-caller-access').querySelector('button'),
      ),
    ).toBe(true);

    component.onPortInput(52001);
    await component.savePort();
    await component.onExternalCallerAccessChange('full');
    await component.toggleNamespace('git');
    component.onAllowLocalhostToggle();
    await component.confirmEnableLocalhost();
    await settle();
    expect(component.externalCallerAccess()).toBe('read-only');
    expect(component.isNamespaceEnabled('git')).toBe(false);
    expect(component.browserAllowLocalhost()).toBe(true);
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'agent:getConfig',
    ]);
    // The explanations stay reachable.
    expect(
      element.querySelector<HTMLButtonElement>(
        '[aria-label="About localhost access"]',
      )?.disabled,
    ).toBe(false);
  });

  it('B9c: the desktop shows no notice and keeps the controls enabled', async () => {
    await render();
    component.onPortInput(52001);
    fixture.detectChanges();
    expect(element.querySelector('[data-desktop-only-notice]')).toBeNull();
    for (const id of WRITE_CONTROLS)
      expect([id, isDisabledControl(byTestId(id))]).toEqual([id, false]);
    expect(
      byTestId('settings-toggle-browser-allow-localhost').hasAttribute(
        'aria-describedby',
      ),
    ).toBe(false);
  });
});
