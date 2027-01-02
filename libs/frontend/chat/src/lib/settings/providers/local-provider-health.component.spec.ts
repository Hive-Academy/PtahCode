import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  createMockRpcService,
  rpcError,
  rpcSuccess,
} from '@ptah-extension/core/testing';
import type {
  LocalProviderHealthState,
  ProviderLocalHealthResult,
} from '@ptah-extension/shared';
import {
  LocalProviderHealthComponent,
  localHealthMessage,
} from './local-provider-health.component';

const ADDRESS = 'http://127.0.0.1:8888';

function health(
  state: LocalProviderHealthState,
  patch: Partial<ProviderLocalHealthResult> = {},
): ProviderLocalHealthResult {
  return {
    providerId: 'unsloth-studio',
    state,
    address: ADDRESS,
    checkedAt: '2027-01-02T10:00:00.000Z',
    ...patch,
  };
}

async function mount(
  first: ReturnType<typeof rpcSuccess> | Error,
  showSetup = false,
) {
  const rpc = createMockRpcService();
  if (first instanceof Error) rpc.call.mockRejectedValueOnce(first);
  // The mock types `call` for every method; this spec answers one.
  else rpc.call.mockResolvedValueOnce(first as never);
  TestBed.configureTestingModule({
    imports: [LocalProviderHealthComponent],
    providers: [{ provide: ClaudeRpcService, useValue: rpc }],
  });
  const fixture = TestBed.createComponent(LocalProviderHealthComponent);
  fixture.componentRef.setInput('providerId', 'unsloth-studio');
  fixture.componentRef.setInput('showSetup', showSetup);
  const root: HTMLElement = fixture.nativeElement;
  const settle = async () => {
    fixture.detectChanges();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  const text = (id: string) =>
    root.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? '';
  return { root, rpc, settle, text };
}

describe('LocalProviderHealthComponent', () => {
  it('checks once on open and lists the loaded models', async () => {
    const { rpc, root, text } = await mount(
      rpcSuccess(
        health('ready', {
          models: [
            { id: 'qwen3', loaded: true },
            { id: 'gemma', loaded: false },
          ],
        }),
      ),
    );
    expect(rpc.call).toHaveBeenCalledTimes(1);
    expect(rpc.call).toHaveBeenCalledWith('provider:localHealth', {
      providerId: 'unsloth-studio',
    });
    expect(text('local-health-badge')).toBe('Ready');
    expect(text('local-health-message')).toBe(
      `Unsloth is running at ${ADDRESS} with 1 model loaded.`,
    );
    expect(text('local-health-models')).toBe('qwen3');
    expect(root.querySelector('[role="status"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="local-health-setup"]')).toBeNull();
  });

  it('shows the setup steps and checks again on demand', async () => {
    const { rpc, root, settle, text } = await mount(
      rpcSuccess(health('unreachable')),
      true,
    );
    expect(text('local-health-setup')).toContain(ADDRESS);
    expect(text('local-health-badge')).toBe('Not running');
    rpc.call.mockResolvedValueOnce(rpcSuccess(health('no-model')));
    root
      .querySelector<HTMLButtonElement>('[data-testid="local-health-check"]')
      ?.click();
    await settle();
    expect(rpc.call).toHaveBeenCalledTimes(2);
    expect(text('local-health-badge')).toBe('No model loaded');
    expect(
      root
        .querySelector('[data-testid="local-health-check"]')
        ?.getAttribute('aria-label'),
    ).toBe('Check Unsloth again');
  });

  it.each([[rpcError('boom')], [new Error('transport')]])(
    'shows a failed check without inventing a state',
    async (first) => {
      const { text } = await mount(first as ReturnType<typeof rpcSuccess>);
      expect(text('local-health-badge')).toBe('Check failed');
      expect(text('local-health-message')).toBe(
        'Ptah could not run the check. Try again.',
      );
    },
  );

  it('has one sentence with an action for every state', () => {
    const states: LocalProviderHealthState[] = [
      'ready',
      'no-model',
      'missing-key',
      'bad-key',
      'unreachable',
      'unavailable',
    ];
    const lines = states.map((state) =>
      localHealthMessage(health(state), 'Unsloth'),
    );
    expect(new Set(lines).size).toBe(states.length);
    expect(
      localHealthMessage(
        health('unavailable', { notLocal: true, address: 'http://10.0.0.2' }),
        'Unsloth',
      ),
    ).toContain('not on this computer');
    expect(lines[1]).toContain('Load a model');
    expect(lines[2]).toContain('save it in Ptah');
    expect(lines[3]).toContain('replace the saved key');
    expect(lines[4]).toContain('Start Unsloth');
  });
});
