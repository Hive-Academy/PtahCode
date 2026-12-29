import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  AppStateManager,
  ClaudeRpcService,
  ProvidersSettingsStateService,
  VSCodeService,
} from '@ptah-extension/core';
import { rpcError, rpcSuccess } from '@ptah-extension/core/testing';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import { isDisabledControl } from '../feedback/busy-disabled.testing';
import { HostRoutingSettingComponent } from './host-routing-setting.component';
import type { RoutingBadgeState } from '../providers/decision-model-row.view';

const KEY = 'agentOrchestration.hostRouting';
const TIMEOUT = { timeout: 5_000 };
const MODEL_SET = {
  selection: { kind: 'ollama', model: 'qwen3:4b' },
  locality: 'local',
  reportsConfidence: true,
  state: 'ready',
  detail: null,
};
const MODEL_UNSET = {
  selection: { kind: 'unset' },
  locality: null,
  reportsConfidence: false,
  state: 'unset',
  detail: null,
};

/** A fake host: `settings:get` returns `stored`; `settings:set` writes it unless told to fail. */
class Host {
  stored: unknown = undefined;
  decisionModel: unknown = MODEL_SET;
  readFails = false;
  writeFails = false;
  readonly call = jest.fn(async (method: string, params?: unknown) => {
    if (method === 'agent:getConfig') {
      return this.readFails
        ? rpcError('host offline')
        : rpcSuccess({ decisionModel: this.decisionModel });
    }
    if (method === 'settings:get') {
      return this.readFails
        ? rpcError('host offline')
        : rpcSuccess({ success: true, value: this.stored });
    }
    if (method === 'settings:set') {
      if (this.writeFails)
        return rpcSuccess({ success: false, error: 'disk full' });
      this.stored = (params as { value: unknown }).value;
      return rpcSuccess({ success: true });
    }
    throw new Error(`unexpected ${method}`);
  });
  writes(): unknown[] {
    return this.call.mock.calls
      .filter(([method]) => method === 'settings:set')
      .map(([, params]) => params);
  }
}

describe('HostRoutingSettingComponent', () => {
  let fixture: ComponentFixture<HostRoutingSettingComponent>;
  let host: Host;
  let feedback: SettingsSaveFeedbackService;

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const byTestId = <T extends HTMLElement = HTMLElement>(
    id: string,
  ): T | null => el().querySelector<T>(`[data-testid="${id}"]`);
  const toggle = () => byTestId<HTMLInputElement>('host-routing-toggle');
  async function settle(): Promise<void> {
    // A macrotask drains the whole RPC promise chain (write, re-read, toast).
    for (let i = 0; i < 2; i += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
      fixture.detectChanges();
    }
  }
  async function create(
    onBadge?: (badge: RoutingBadgeState) => void,
    onConfigured?: (configured: boolean | null) => void,
  ): Promise<void> {
    fixture = TestBed.createComponent(HostRoutingSettingComponent);
    if (onConfigured) {
      fixture.componentInstance.modelConfiguredChange.subscribe(onConfigured);
    }
    if (onBadge) {
      fixture.componentInstance.routingBadgeChange.subscribe(onBadge);
    }
    fixture.detectChanges();
    await settle();
  }

  beforeEach(() => {
    host = new Host();
    TestBed.configureTestingModule({
      imports: [HostRoutingSettingComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call: host.call } },
        {
          provide: ProvidersSettingsStateService,
          useValue: { commit: signal({ status: 'idle' }) },
        },
        SettingsSaveFeedbackService,
      ],
    });
    feedback = TestBed.inject(SettingsSaveFeedbackService);
  });
  afterEach(() => {
    feedback.dismiss();
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  it('reads the default (no stored value) as on when a decision model is configured', async () => {
    await create();
    const row = byTestId('host-routing-setting');
    expect(row).not.toBeNull();
    expect(row?.matches('ptah-form-section, [data-glass-surface]')).toBe(false);
    expect(host.call).toHaveBeenCalledWith(
      'settings:get',
      { key: KEY },
      TIMEOUT,
    );
    expect(host.call).toHaveBeenCalledWith(
      'agent:getConfig',
      undefined,
      TIMEOUT,
    );
    expect(toggle()?.checked).toBe(true);
    expect(toggle()?.disabled).toBe(false);
    expect(toggle()?.getAttribute('data-ptah-control')).toBe('toggle');
    expect(toggle()?.getAttribute('aria-label')).toBe('Routing suggestions');
    expect(toggle()?.labels?.[0]?.textContent?.trim()).toBe(
      'Suggest a lane for each task',
    );
    expect(toggle()?.getAttribute('aria-describedby')).toBe(
      'host-routing-help',
    );
    expect(byTestId('host-routing-needs-model')).toBeNull();
    expect(host.writes()).toEqual([]);
  });

  it('reads the saved decision model when returning from Background models', async () => {
    host.decisionModel = MODEL_UNSET;
    await create();
    expect(byTestId('host-routing-needs-model')).not.toBeNull();
    fixture.destroy();

    host.decisionModel = MODEL_SET;
    await create();
    expect(byTestId('host-routing-needs-model')).toBeNull();
    expect(toggle()?.checked).toBe(true);
    expect(
      host.call.mock.calls.filter(([method]) => method === 'agent:getConfig'),
    ).toHaveLength(2);
  });

  it('updates the computed badge and label after the status is retried', async () => {
    host.readFails = true;
    const onBadge = jest.fn();
    await create(onBadge);
    expect(fixture.componentInstance.routingBadge()).toBe('unknown');
    host.readFails = false;
    host.decisionModel = {
      ...MODEL_SET,
      locality: 'remote',
      routingStatus: {
        kind: 'cold',
        target: 'ollama-daemon',
        backoffRemainingMs: null,
      },
    };
    byTestId('host-routing-retry')?.click();
    await settle();
    expect(onBadge).toHaveBeenLastCalledWith('cold');
    expect(fixture.componentInstance.routingBadgeLabel()).toBe(
      'Cold — not loaded',
    );
    toggle()?.click();
    await settle();
    expect(onBadge).toHaveBeenLastCalledWith('off');
    expect(fixture.componentInstance.routingBadgeLabel()).toBe('Off');
  });

  it('reports off for a disabled setting with a configured model', async () => {
    host.stored = false;
    const onBadge = jest.fn();
    const onConfigured = jest.fn();
    await create(onBadge, onConfigured);
    expect(onConfigured.mock.calls).toEqual([[true]]);
    expect(toggle()?.checked).toBe(false);
    expect(toggle()?.disabled).toBe(false);
    expect(onBadge).toHaveBeenCalledWith('off');
  });

  it('parses a saved Gemini Decision selection and exposes its configured/unavailable routing badge', async () => {
    host.decisionModel = {
      selection: { kind: 'gemini-decision', model: 'gemini-decision-2' },
      locality: 'remote',
      reportsConfidence: true,
      state: 'ready',
      detail: null,
      routingStatus: {
        kind: 'configured',
        target: 'provider',
        backoffRemainingMs: null,
      },
    };
    const onBadge = jest.fn();
    const onConfigured = jest.fn();
    await create(onBadge, onConfigured);
    expect(onConfigured).toHaveBeenLastCalledWith(true);
    expect(onBadge).toHaveBeenLastCalledWith('configured');
    expect(fixture.componentInstance.routingBadgeLabel()).toBe('Configured');
  });

  it.each([
    [MODEL_UNSET, false],
    [{ ...MODEL_UNSET, state: 'unreachable' }, null],
    [undefined, null],
    [{ ...MODEL_SET, routingStatus: 'malformed' }, true],
  ] as const)(
    'preserves the configured output for model row %#',
    async (model, expected) => {
      host.decisionModel = model;
      const onConfigured = jest.fn();
      await create(undefined, onConfigured);
      expect(onConfigured.mock.calls).toEqual([[expected]]);
      if (expected === true) {
        expect(fixture.componentInstance.routingBadge()).toBe('unknown');
        toggle()?.click();
        await settle();
        expect(onConfigured).toHaveBeenCalledTimes(1);
      }
    },
  );

  it('turns routing off and on again, persisting each change and showing the read-back value', async () => {
    await create();
    toggle()?.click();
    await settle();
    expect(host.writes()).toEqual([{ key: KEY, value: false }]);
    expect(host.stored).toBe(false);
    expect(toggle()?.checked).toBe(false);
    expect(feedback.toast()).toEqual({
      tone: 'status',
      message: 'Saved routing suggestions.',
      canUndo: true,
    });

    toggle()?.click();
    await settle();
    expect(host.writes()).toEqual([
      { key: KEY, value: false },
      { key: KEY, value: true },
    ]);
    expect(host.stored).toBe(true);
    expect(toggle()?.checked).toBe(true);
    // Each write is followed by a re-read of the stored value.
    const reads = host.call.mock.calls.filter(([m]) => m === 'settings:get');
    expect(reads).toHaveLength(3);
  });

  it('opens Background models from the needs-model action', async () => {
    host.decisionModel = MODEL_UNSET;
    await create();
    const appState = TestBed.inject(AppStateManager);
    const request = jest.spyOn(appState, 'requestSettingsTab');
    byTestId('host-routing-needs-model')?.querySelector('button')?.click();
    expect(request).toHaveBeenCalledWith({
      tab: 'providers',
      section: 'background-models',
    });
  });

  it('shows routing as inactive without a decision model, and writes nothing on click', async () => {
    host.decisionModel = MODEL_UNSET;
    host.stored = true;
    await create();
    expect(toggle()?.checked).toBe(false);
    expect(toggle()?.disabled).toBe(true);
    expect(byTestId('host-routing-needs-model')?.textContent?.trim()).toContain(
      'Suggestions need a routing model. Choose one in Background models.',
    );
    expect(toggle()?.getAttribute('aria-describedby')).toBe(
      'host-routing-help host-routing-needs-model',
    );
    await fixture.componentInstance.toggle({
      target: toggle(),
    } as unknown as Event);
    await settle();
    expect(host.writes()).toEqual([]);
    expect(host.stored).toBe(true);
    expect(toggle()?.checked).toBe(false);
  });

  it('keeps the previous value after a failed save, then a later save can be undone', async () => {
    host.writeFails = true;
    await create();
    toggle()?.click();
    await settle();
    expect(host.writes()).toEqual([{ key: KEY, value: false }]);
    expect(toggle()?.checked).toBe(true);
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message:
        'Could not save routing suggestions. The saved setting is unchanged.',
      canUndo: false,
    });

    host.writeFails = false;
    toggle()?.click();
    await settle();
    expect(toggle()?.checked).toBe(false);
    expect(feedback.toast()?.canUndo).toBe(true);
    await feedback.undo();
    await settle();
    expect(host.writes()).toEqual([
      { key: KEY, value: false },
      { key: KEY, value: false },
      { key: KEY, value: true },
    ]);
    expect(host.stored).toBe(true);
    expect(toggle()?.checked).toBe(true);
  });

  it('treats an acknowledged write whose re-read failed as unconfirmed and offers Retry', async () => {
    await create();
    host.call.mockImplementation(async (method: string) => {
      if (method === 'settings:set') return rpcSuccess({ success: true });
      return rpcError('host offline');
    });
    toggle()?.click();
    await settle();
    expect(toggle()).toBeNull();
    expect(byTestId('host-routing-retry')).not.toBeNull();
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not confirm whether routing suggestions was saved.',
      canUndo: false,
    });
  });

  it('treats a refused write whose re-read failed as unconfirmed, never as unchanged', async () => {
    await create();
    host.call.mockImplementation(async (method: string) => {
      if (method === 'settings:set')
        return rpcSuccess({ success: false, error: 'disk full' });
      return rpcError('host offline');
    });
    toggle()?.click();
    await settle();
    expect(toggle()).toBeNull();
    expect(byTestId('host-routing-retry')).not.toBeNull();
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not confirm whether routing suggestions was saved.',
      canUndo: false,
    });
    expect(feedback.toast()?.message).not.toContain('unchanged');
  });

  it('never reports a refused write as saved, even when the read-back matches', async () => {
    await create();
    // The host refuses the write, but the read-back already holds the requested value.
    host.call.mockImplementation(async (method: string) => {
      if (method === 'settings:set')
        return rpcSuccess({ success: false, error: 'locked' });
      if (method === 'settings:get')
        return rpcSuccess({ success: true, value: false });
      return rpcSuccess({ decisionModel: MODEL_SET });
    });
    toggle()?.click();
    await settle();
    expect(toggle()?.checked).toBe(false);
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message:
        'Could not save routing suggestions. The switch shows the saved value.',
      canUndo: false,
    });
  });

  it('reports an acknowledged write whose read-back differs as not saved, without Undo', async () => {
    await create();
    // The host acknowledges the write but the read-back still holds the old value.
    host.call.mockImplementation(async (method: string) => {
      if (method === 'settings:set') return rpcSuccess({ success: true });
      if (method === 'settings:get')
        return rpcSuccess({ success: true, value: true });
      return rpcSuccess({ decisionModel: MODEL_SET });
    });
    toggle()?.click();
    await settle();
    expect(toggle()?.checked).toBe(true);
    expect(byTestId('host-routing-retry')).toBeNull();
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message:
        'Could not save routing suggestions. The switch shows the saved value.',
      canUndo: false,
    });
  });

  it('applies the read-back rule to Undo: a mismatched read-back fails without Undo', async () => {
    await create();
    toggle()?.click();
    await settle();
    expect(host.stored).toBe(false);
    expect(feedback.toast()?.canUndo).toBe(true);
    // The Undo write is acknowledged but the stored value stays off.
    const original = host.call.getMockImplementation();
    if (!original) throw new Error('Expected host mock implementation');
    host.call.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'settings:set') return rpcSuccess({ success: true });
      return original(method, params);
    });
    await feedback.undo();
    await settle();
    expect(host.writes()).toEqual([
      { key: KEY, value: false },
      { key: KEY, value: true },
    ]);
    expect(host.stored).toBe(false);
    expect(toggle()?.checked).toBe(false);
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message:
        'Could not save routing suggestions. The switch shows the saved value.',
      canUndo: false,
    });
  });

  it('shows Retry and no value when the read fails, and Retry reads again', async () => {
    host.readFails = true;
    await create();
    expect(toggle()).toBeNull();
    expect(byTestId('host-routing-load-error')?.textContent?.trim()).toBe(
      'The setting could not be read.',
    );
    expect(
      byTestId('host-routing-load-error')?.querySelector('[role="alert"]'),
    ).not.toBeNull();
    host.readFails = false;
    byTestId<HTMLButtonElement>('host-routing-retry')?.click();
    await settle();
    expect(byTestId('host-routing-retry')).toBeNull();
    expect(toggle()?.checked).toBe(true);
    expect(host.writes()).toEqual([]);
  });

  it('is busy-disabled while its write runs', async () => {
    await create();
    let release: () => void = () => undefined;
    const original = host.call.getMockImplementation();
    if (!original) throw new Error('Expected host mock implementation');
    host.call.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'settings:set') {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return original(method, params);
    });
    toggle()?.click();
    fixture.detectChanges();
    expect(isDisabledControl(toggle())).toBe(true);
    expect(toggle()?.checked).toBe(true);
    release();
    await settle();
    expect(isDisabledControl(toggle())).toBe(false);
  });

  it('reads only the routing model on a paired phone and shows no control, warning or error', async () => {
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isAvailableRemotely')
      .mockImplementation((method) => method !== 'settings:set');
    const badge = jest.fn();
    const configured = jest.fn();
    host.decisionModel = MODEL_UNSET;
    await create(badge, configured);

    expect(host.call.mock.calls.map(([method]) => method)).toEqual([
      'agent:getConfig',
    ]);
    expect(configured).toHaveBeenLastCalledWith(false);
    expect(badge).not.toHaveBeenCalledWith('unknown');
    expect(el().textContent).toContain('Suggest a lane for each task');
    expect(toggle()).toBeNull();
    expect(byTestId('host-routing-needs-model')).toBeNull();
    expect(byTestId('host-routing-load-error')).toBeNull();
    expect(byTestId('host-routing-retry')).toBeNull();
    expect(byTestId('host-routing-loading')).toBeNull();
  });
});
