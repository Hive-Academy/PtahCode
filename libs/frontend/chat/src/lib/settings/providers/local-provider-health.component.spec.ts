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
  shownHealthModels,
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
  wizard = false,
  keyField = true,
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
  fixture.componentRef.setInput('wizard', wizard);
  fixture.componentRef.setInput('keyField', keyField);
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
    expect(
      root.querySelector('[data-testid="local-health-models"]')?.className,
    ).toContain('space-y-[var(--ptah-gap-label)]');
    expect(root.querySelector('[role="status"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="local-health-setup"]')).toBeNull();
  });

  it('shows wizard setup steps without a "Check again" for the typed key', async () => {
    const { root, text } = await mount(rpcSuccess(health('missing-key')), true);
    expect(text('local-health-setup')).toContain(ADDRESS);
    expect(text('local-health-setup')).toContain('API key field');
    expect(text('local-health-setup')).not.toContain('change the address');
    expect(root.textContent).toContain('The check below uses the saved key.');
    expect(
      root.textContent?.split(
        'You can check the server after you finish setup.',
      ).length,
    ).toBe(2);
    expect(text('local-health-message')).toContain(
      'You can check the server after you finish setup.',
    );
    expect(text('local-health-message')).not.toContain('check again');
    expect(root.querySelector('[data-testid="local-health-check"]')).toBeNull();
  });

  it('points to Replace key when the wizard shows no key field', async () => {
    const { text } = await mount(rpcSuccess(health('bad-key')), true, false);
    expect(text('local-health-setup')).toContain('choose Replace key');
    expect(text('local-health-setup')).not.toContain('paste it');
    expect(text('local-health-message')).toContain('Choose Replace key');
  });

  it('checks again on demand outside the wizard', async () => {
    const { rpc, root, settle, text } = await mount(
      rpcSuccess(health('unreachable')),
    );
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

  it('does not count a model without a loaded flag as loaded', () => {
    const mixed = health('ready', {
      models: [
        { id: 'a', loaded: true },
        { id: 'b' },
        { id: 'c', loaded: false },
      ],
    });
    expect(shownHealthModels(mixed)).toEqual(['a']);
    expect(localHealthMessage(mixed, 'Unsloth')).toContain('1 model loaded');
    const plain = health('ready', { models: [{ id: 'a' }, { id: 'b' }] });
    expect(shownHealthModels(plain)).toEqual(['a', 'b']);
    expect(localHealthMessage(plain, 'Unsloth')).toBe(
      `Unsloth is running at ${ADDRESS} and lists 2 models.`,
    );
  });

  it('has one sentence with an action for every state', () => {
    const states: LocalProviderHealthState[] = [
      'ready',
      'no-model',
      'missing-key',
      'bad-key',
      'unreachable',
      'unavailable',
      'check-failed',
      'models-unrecognised',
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
    expect(lines[2]).toContain('no API key is saved for Unsloth');
    expect(lines[2]).toContain('save it in Ptah');
    expect(lines[3]).toContain('save it in Ptah');
    expect(lines[4]).toContain(
      'Start Unsloth on this computer, using that address and port.',
    );
    expect(lines[6]).not.toContain('Something answered');
    expect(lines[6]).toContain('could not use the saved key');
    expect(lines[7]).toContain('cannot read the names');
    for (const line of lines) expect(line).not.toMatch(/change the address/i);
  });
});
