import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, WorkspaceScopeService } from '@ptah-extension/core';
import { createMockRpcService, rpcSuccess } from '@ptah-extension/core/testing';
import { VecEmbedderRecoveryService } from '@ptah-extension/memory-curator-ui/services';
import type { EmbedderSettingsResult } from '@ptah-extension/shared';
import { EmbeddingKeyComponent } from './embedding-key.component';
import { EmbeddingSettingsService } from './embedding-settings.service';

const endpoint =
  'https://example.org/' + 'project'.repeat(20) + '/v1/embeddings';
const destination = {
  workspaceRevision: 'binding',
  providerId: 'openai-compat',
  endpoint,
} as const;
async function setup(hasKey = false) {
  const rpc = createMockRpcService();
  const snapshot: EmbedderSettingsResult = {
    workspaceRevision: 'binding',
    revision: 3,
    config: {
      providerId: 'openai-compat',
      endpoint,
      model: 'example',
      dimension: 512,
    },
    effectiveProvider: 'local',
    consentRequired: true,
    optedIn: true,
    hasKey,
  };
  rpc.call.mockResolvedValue(rpcSuccess(snapshot));
  TestBed.configureTestingModule({
    imports: [EmbeddingKeyComponent],
    providers: [
      // The host (EmbeddingProviderComponent) provides the shared instance in the app.
      EmbeddingSettingsService,
      { provide: ClaudeRpcService, useValue: rpc },
      {
        provide: VecEmbedderRecoveryService,
        useValue: { embedderStatus: signal(null) },
      },
    ],
  });
  const scope = TestBed.inject(WorkspaceScopeService);
  scope.switchTo('/workspace');
  const fixture = TestBed.createComponent(EmbeddingKeyComponent);
  const root: HTMLElement = fixture.nativeElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  };
  await settle();
  const input = root.querySelector('input');
  if (!input) throw new Error('Missing password field');
  const enterKey = () => {
    input.value = 'test-value';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  function click(label: string) {
    const button = Array.from(root.querySelectorAll('button')).find((item) =>
      item.textContent?.includes(label),
    );
    if (!button) throw new Error(label);
    button.click();
    fixture.detectChanges();
  }
  return {
    scope,
    root,
    input,
    enterKey,
    click,
    rpc,
    settle,
    fixture,
    snapshot,
  };
}

describe('Embedding key', () => {
  it('writes only to the displayed destination on Enter and refreshes presence', async () => {
    const { root, input, enterKey, rpc, settle, snapshot } = await setup();
    expect(root.textContent).toContain(endpoint);
    expect(input.type).toBe('password');
    expect(input.value).toBe('');
    rpc.call
      .mockResolvedValueOnce(rpcSuccess({ hasKey: true }))
      .mockResolvedValueOnce(rpcSuccess({ ...snapshot, hasKey: true }));
    enterKey();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(input.value).toBe('');
    expect(rpc.call).toHaveBeenCalledWith(
      'embedder:key',
      { ...destination, action: 'set', value: 'test-value' },
      { timeout: 15000 },
    );
    await settle();
    expect(rpc.call).toHaveBeenLastCalledWith(
      'embedder:settings',
      {},
      { timeout: 15000 },
    );
    expect(root.textContent).toContain('Replace key');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('');
  });

  it('clears a rejected replacement and never renders the error payload', async () => {
    const { root, input, enterKey, click, rpc, settle } = await setup(true);
    expect(input.value).toBe('');
    rpc.call.mockRejectedValueOnce(new Error('test-value'));
    enterKey();
    click('Replace key');
    await settle();
    expect(input.value).toBe('');
    // The host renders the shared message once, below this card.
    expect(TestBed.inject(EmbeddingSettingsService).message()).toContain(
      'Enable and unlock your operating system keychain',
    );
    expect(root.textContent).not.toContain('test-value');
  });

  it('requires confirmation and omits the value for deletion', async () => {
    const { input, enterKey, click, rpc } = await setup(true);
    enterKey();
    click('Delete key');
    expect(rpc.call).toHaveBeenCalledTimes(1);
    click('Confirm deletion');
    expect(input.value).toBe('');
    expect(rpc.call).toHaveBeenCalledWith(
      'embedder:key',
      { ...destination, action: 'delete' },
      { timeout: 15000 },
    );
  });

  it('clears unsaved input on workspace change and teardown', async () => {
    const { input, enterKey, scope, settle, fixture, root } = await setup();
    enterKey();
    scope.switchTo('/next');
    await settle();
    expect(input.value).toBe('');
    const current = root.querySelector('input');
    if (!current) throw new Error('Missing key input');
    current.value = 'test-value';
    fixture.destroy();
    expect(current.value).toBe('');
  });
});
