import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import { createMockRpcService, rpcSuccess } from '@ptah-extension/core/testing';
import type { PiSettingsResult } from '@ptah-extension/shared';
import { PiSettingsComponent } from './pi-settings.component';

async function setup(patch: Partial<PiSettingsResult> = {}, failure?: string) {
  const rpc = createMockRpcService();
  const state: PiSettingsResult = {
    supported: true,
    status: 'ready',
    sources: [
      { sourceId: 'unsloth-local', connectionId: 'studio', name: 'Studio' },
    ],
    choice: {
      sourceId: 'unsloth-local',
      connectionId: 'studio',
      model: 'fixture',
      contextWindow: 8192,
      outputLimit: 2048,
      toolProfile: 'coding',
      promptProfile: 'small',
    },
    consent: false,
    ...patch,
  };
  rpc.call.mockResolvedValue(rpcSuccess(state));
  if (failure) rpc.call.mockRejectedValueOnce(Error(failure));
  TestBed.configureTestingModule({
    imports: [PiSettingsComponent],
    providers: [{ provide: ClaudeRpcService, useValue: rpc }],
  });
  const fixture = TestBed.createComponent(PiSettingsComponent);
  const root: HTMLElement = fixture.nativeElement;
  const settle = async () => {
    fixture.detectChanges();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  return { root, rpc, state, settle };
}
describe('Pi settings', () => {
  it('withdraws Anthropic while Studio remains the saved source', async () => {
    const sources = [
      {
        sourceId: 'anthropic' as const,
        connectionId: 'anthropic',
        name: 'Anthropic',
        consent: true,
      },
      {
        sourceId: 'unsloth-local' as const,
        connectionId: 'studio',
        name: 'Studio',
        consent: false,
      },
    ];
    const { root, rpc, state, settle } = await setup({ sources });
    const withdraw = root.querySelector<HTMLButtonElement>(
      '[aria-label="Withdraw consent for Anthropic"]',
    );
    expect(withdraw).not.toBeNull();
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({
        ...state,
        sources: sources.map((s) => ({ ...s, consent: false })),
      }),
    );
    withdraw?.click();
    await settle();
    expect(rpc.call).toHaveBeenLastCalledWith('provider:piSettings', {
      action: 'withdraw',
      connectionId: 'anthropic',
    });
    expect(root.querySelector('select')?.value).toBe('studio');
    expect(root.textContent).not.toContain('Withdraw');
  });
  it('names the model source and keeps the exact subscription guidance', async () => {
    const { root } = await setup();
    expect(root.querySelector('summary')?.textContent).toContain(
      'Pi, using Studio · fixture',
    );
    expect(root.textContent).toContain(
      'To use a Claude subscription, select the Claude Agent SDK. Pi needs an API key.',
    );
    expect(root.querySelector('[role=switch]')).toBeNull();
  });
  it('shows an incompatible saved source disabled with the address rule', async () => {
    const reason = 'Use http://127.0.0.1:<port>/v1';
    const { root } = await setup({
      choice: undefined,
      sources: [
        {
          name: 'Local',
          connectionId: 'local',
          sourceId: 'unsloth-local',
          reason,
        },
      ],
    });
    expect(
      root.querySelector<HTMLOptionElement>('option[value=local]')?.disabled,
    ).toBe(true);
    expect(root.textContent).toContain(reason);
  });
  it('reads the saved choice without discovery and announces cancellation calmly', async () => {
    const { root, rpc, state, settle } = await setup();
    root.querySelector('details')?.dispatchEvent(new Event('toggle'));
    await settle();
    expect(rpc.call).toHaveBeenCalledTimes(1);
    expect(root.querySelectorAll('select')[1].value).toBe('fixture');
    rpc.call.mockResolvedValueOnce(rpcSuccess({ ...state, cancelled: true }));
    root.querySelector('button')?.click();
    await settle();
    expect(root.textContent).toContain('cancelled');
    expect(root.querySelector('[role=alert]')).toBeNull();
  });
  it('keeps the saved model and both limits read-only with the offline reason', async () => {
    const { root, rpc, state, settle } = await setup();
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({
        ...state,
        status: 'unavailable',
        choice: undefined,
        reason: 'Check the server.',
      }),
    );
    root.querySelector('button')?.click();
    await settle();
    expect(root.textContent).toContain('not checked');
    expect(root.textContent).toContain('Check the server.');
    expect(root.textContent).toContain('Ready.');
    expect(root.textContent).toContain('Start the server');
    expect(root.textContent).not.toContain('Source unavailable.');
    expect(root.querySelectorAll('select')[1].value).toBe('fixture');
    const fields = Array.from(
      root.querySelectorAll<HTMLInputElement>('input[type=number]'),
    );
    expect(fields.map((field) => field.value)).toEqual(['8192', '2048']);
    expect(fields.every((field) => field.readOnly)).toBe(true);
  });
  it('keeps the saved status and choice when another source fails', async () => {
    const { root, rpc, state, settle } = await setup({
      sources: [
        { sourceId: 'unsloth-local', connectionId: 'studio', name: 'Studio' },
        { sourceId: 'unsloth-local', connectionId: 'other', name: 'Other' },
      ],
    });
    const source = root.querySelector('select');
    if (!source) throw Error('No source');
    source.value = 'other';
    source.dispatchEvent(new Event('change'));
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({
        ...state,
        status: 'missing-key',
        choice: undefined,
        reason: 'Missing key for Other.',
      }),
    );
    root.querySelector('button')?.click();
    await settle();
    expect(root.textContent).toContain('Ready.');
    expect(root.textContent).toContain('Missing key for Other.');
    expect(root.querySelector('summary')?.textContent).toContain(
      'Studio · fixture',
    );
    expect(source.value).toBe('other');
  });

  it('omits unsupported hosts and missing RPCs without alerts', async () => {
    const { root } = await setup({ supported: false, reason: 'platform' });
    expect(root.querySelector('details, [role=alert]')).toBeNull();
  });
  it('leaves no section on a host without the settings RPC', async () => {
    const { root } = await setup({}, 'Method not found: provider:piSettings');
    expect(root.querySelector('details, [role=alert]')).toBeNull();
    expect(root.querySelector('[role=switch]')).toBeNull();
  });
  it('retries failed reads and shows progress without accepting duplicate clicks', async () => {
    const { root, rpc, state, settle } = await setup({}, 'Disconnected');
    const retry = root.querySelector('button');
    expect(retry?.textContent).toContain('Reload Pi settings');
    expect(root.querySelector('[role=alert]')).toBeTruthy();
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({
        ...state,
        status: 'unavailable',
        reason: 'Pi settings are unavailable.',
      }),
    );
    retry?.click();
    await settle();
    expect(root.textContent).toContain('Pi settings are unavailable.');
    let finish!: () => void;
    rpc.call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(rpcSuccess(state));
        }),
    );
    retry?.click();
    retry?.click();
    await settle();
    expect(root.textContent).toContain('Loading Pi settings');
    expect(rpc.call).toHaveBeenCalledTimes(3);
    finish();
    await settle();
    expect(root.querySelector('fieldset')).toBeTruthy();
    expect(root.querySelector('[role=alert]')).toBeNull();
  });

  it('withdraws the saved source grant and shows native confirmation is required again', async () => {
    const { root, rpc, state, settle } = await setup({ consent: true });
    rpc.call.mockResolvedValueOnce(rpcSuccess({ ...state, consent: false }));
    const button = Array.from(root.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Withdraw',
    );
    expect(button).toBeDefined();
    button?.focus();
    button?.click();
    await settle();
    expect(rpc.call).toHaveBeenCalledWith('provider:piSettings', {
      action: 'withdraw',
      connectionId: 'studio',
    });
    expect(document.activeElement).toBe(root.querySelector('select'));
    expect(root.textContent).toContain('Consent for Studio');
    expect(root.textContent).toContain(
      'Short instructions for small local models',
    );
    expect(root.textContent).toContain('Required on first chat');
    expect(root.textContent).not.toContain('Withdraw');
  });
  it('keeps both selectors focused and ignores changes during a request', async () => {
    const { root, rpc, state, settle } = await setup();
    const load = root.querySelector('button');
    if (!load) throw Error('Missing load button');
    const response = rpcSuccess({ ...state, models: [{ id: 'fixture' }] });
    rpc.call.mockResolvedValueOnce(response);
    load.click();
    await settle();
    const [source, model] = root.querySelectorAll('select');
    for (const select of [source, model]) {
      let finish!: () => void;
      rpc.call.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(response);
          }),
      );
      select.focus();
      load.click();
      await settle();
      expect(select.disabled).toBe(false);
      expect(root.textContent).toContain(
        'Waiting for your answer in the dialog',
      );
      const count = rpc.call.mock.calls.length;
      load.click();
      expect(rpc.call).toHaveBeenCalledTimes(count);
      expect(select.getAttribute('aria-disabled')).toBe('true');
      select.value = '';
      select.dispatchEvent(new Event('change'));
      expect(select.value).toBe(select === source ? 'studio' : 'fixture');
      expect(document.activeElement).toBe(select);
      finish();
      await settle();
      expect(document.activeElement).toBe(select);
    }
  });
  it('explains invalid fields without replacing the saved status', async () => {
    const { root, rpc, state, settle } = await setup();
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({ ...state, models: [{ id: 'fixture' }] }),
    );
    root.querySelector('button')?.click();
    await settle();
    const fields =
      root.querySelectorAll<HTMLInputElement>('input[type=number]');
    const save = root.querySelectorAll('button')[1];
    for (const [index, name] of [
      [0, 'context window'],
      [1, 'output limit'],
    ] as const) {
      fields[index].value = '4096.5';
      fields[index].dispatchEvent(new Event('input'));
      await settle();
      save.click();
      await settle();
      expect(root.querySelector('[role=alert]')?.textContent).toContain(name);
      expect(rpc.call).toHaveBeenCalledTimes(2);
      fields[index].value = '8192';
      fields[index].dispatchEvent(new Event('input'));
    }
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({ ...state, reason: 'Lower the output limit.' }),
    );
    save.click();
    await settle();
    expect(root.textContent).toContain('Ready.');
    expect(root.textContent).toContain('Lower the output limit.');
  });
  it.each([8192, undefined])(
    'saves the selected model with reported or manual window (%s)',
    async (reportedWindow) => {
      const { root, rpc, state, settle } = await setup({ choice: undefined });
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({
          ...state,
          models: [{ id: 'fixture', contextWindow: reportedWindow }],
        }),
      );
      const [source] = root.querySelectorAll('select');
      source.value = 'studio';
      source.dispatchEvent(new Event('change'));
      await settle();
      expect(rpc.call).toHaveBeenCalledTimes(1);
      root.querySelector('button')?.click();
      await settle();
      const model = root.querySelectorAll('select')[1];
      model.value = 'fixture';
      model.dispatchEvent(new Event('change'));
      await settle();
      if (reportedWindow === undefined) {
        const [window] =
          root.querySelectorAll<HTMLInputElement>('input[type=number]');
        expect(window.value).toBe('');
        expect(root.textContent).toContain('value you loaded it with');
        window.value = '8192';
        window.dispatchEvent(new Event('input'));
        await settle();
      }
      Array.from(root.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('Save Pi model'))
        ?.click();
      await settle();
      expect(rpc.call).toHaveBeenCalledWith(
        'provider:piSettings',
        {
          action: 'save',
          connectionId: 'studio',
          model: 'fixture',
          contextWindow: 8192,
          outputLimit: 4096,
        },
        { timeout: 150_000 },
      );
    },
  );
  it.each(['saved', 'not saved', 'unknown'])(
    'reads the settings back when a save has no reply (%s)',
    async (result) => {
      const { root, rpc, state, settle } = await setup({
        choice: undefined,
        status: 'unconfigured',
      });
      const source = root.querySelector('select');
      if (!source) throw Error('Missing source');
      source.value = 'studio';
      source.dispatchEvent(new Event('change'));
      await settle();
      const button = (text: string) =>
        Array.from(root.querySelectorAll('button')).find((b) =>
          b.textContent?.includes(text),
        );
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({
          ...state,
          models: [{ id: 'fixture', contextWindow: 8192 }],
        }),
      );
      button('Load models')?.click();
      await settle();
      const model = root.querySelectorAll('select')[1];
      model.value = 'fixture';
      model.dispatchEvent(new Event('change'));
      await settle();
      rpc.call.mockRejectedValueOnce(Error('timeout'));
      if (result === 'unknown') rpc.call.mockRejectedValueOnce(Error());
      if (result === 'saved')
        rpc.call.mockImplementationOnce(async () => {
          const [, sent] = rpc.call.mock.calls[rpc.call.mock.calls.length - 2];
          const { contextWindow, outputLimit } =
            sent as PiSettingsResult['choice'] & object;
          return rpcSuccess({
            ...state,
            status: 'ready' as const,
            choice: {
              sourceId: 'unsloth-local' as const,
              connectionId: 'studio',
              model: 'fixture',
              contextWindow,
              outputLimit,
              toolProfile: 'coding' as const,
              promptProfile: 'small' as const,
            },
          });
        });
      button('Save Pi model')?.click();
      await settle();
      await settle();
      expect(rpc.call).toHaveBeenLastCalledWith('provider:piSettings', {
        action: 'read',
      });
      const alert = root.querySelector('[role=alert]')?.textContent?.trim();
      if (result === 'unknown') {
        expect(alert).toContain('Could not check whether the model was saved');
        expect(button('Reload Pi settings')).toBeTruthy();
        return;
      }
      expect(root.querySelectorAll('select')[1].value).toBe('fixture');
      if (result === 'saved') {
        expect(alert ?? '').toBe('');
        expect(root.textContent).toContain('Pi, using Studio · fixture');
      } else expect(alert).toContain('Try again');
    },
  );
  it('announces failed host writes', async () => {
    const { root, rpc, settle } = await setup({ consent: true });
    rpc.call.mockRejectedValueOnce(Error());
    Array.from(root.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Withdraw')
      ?.click();
    await settle();
    expect(root.querySelector('[role=alert]')?.textContent).toContain(
      'Try again',
    );
  });
});
