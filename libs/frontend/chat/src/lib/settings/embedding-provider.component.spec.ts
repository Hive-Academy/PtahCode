import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ClaudeRpcService,
  VSCodeService,
  WorkspaceScopeService,
} from '@ptah-extension/core';
import { createMockRpcService, rpcSuccess } from '@ptah-extension/core/testing';
import { VecEmbedderRecoveryService } from '@ptah-extension/memory-curator-ui/services';
import type {
  EmbedderSettingsResult,
  EmbedderStatusWire,
} from '@ptah-extension/shared';
import { EmbeddingProviderComponent } from './embedding-provider.component';

const local: EmbedderSettingsResult = {
  workspaceRevision: 'binding',
  revision: 3,
  config: { providerId: 'local' },
  consentRequired: false,
  optedIn: false,
  effectiveProvider: 'local',
  hasKey: false,
};
const hosted: EmbedderSettingsResult = {
  ...local,
  config: {
    providerId: 'voyage',
    endpoint: 'https://api.voyageai.com',
    model: 'voyage-4',
    dimension: 1024,
  },
  consentRequired: true,
  optedIn: true,
  reasonCode: 'missing-key',
};

async function setup(initial = local, keyAvailable = true) {
  const pushed = signal<EmbedderStatusWire | null>(null);
  const rpc = createMockRpcService();
  rpc.call.mockImplementation(async (method) =>
    method === 'embedder:status'
      ? rpcSuccess({ status: { ready: true, downloading: false } })
      : rpcSuccess(initial),
  );
  TestBed.configureTestingModule({
    imports: [EmbeddingProviderComponent],
    providers: [
      { provide: ClaudeRpcService, useValue: rpc },
      {
        provide: VecEmbedderRecoveryService,
        useValue: { embedderStatus: pushed },
      },
    ],
  });
  jest
    .spyOn(TestBed.inject(VSCodeService), 'isAvailableRemotely')
    .mockImplementation((method) => method !== 'embedder:key' || keyAvailable);
  const scope = TestBed.inject(WorkspaceScopeService);
  scope.switchTo('/projects/alpha');
  const fixture = TestBed.createComponent(EmbeddingProviderComponent);
  const root: HTMLElement = fixture.nativeElement;
  const detect = () => fixture.detectChanges();
  const settle = async () => {
    detect();
    await fixture.whenStable();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    detect();
  };
  await settle();
  function choose(id: EmbedderSettingsResult['effectiveProvider']) {
    fixture.componentInstance.choose(id);
    detect();
  }
  function input(label: string) {
    const field = Array.from(root.querySelectorAll('label'))
      .find((item) => item.textContent?.includes(label))
      ?.querySelector('input');
    if (!field) throw new Error(label);
    return field;
  }
  function change(label: string, value: string) {
    const field = input(label);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    detect();
  }
  function button(label: string) {
    const action = Array.from(root.querySelectorAll('button')).find((item) =>
      item.textContent?.includes(label),
    );
    if (!action) throw new Error(label);
    return action;
  }
  return {
    rpc,
    root,
    scope,
    pushed,
    choose,
    button,
    input,
    change,
    detect,
    settle,
  };
}

describe('Embedding provider', () => {
  it('refreshes paused routing after cooldown without another push', async () => {
    const { rpc, pushed, detect, root } = await setup(hosted);
    jest.useFakeTimers();
    try {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({
          ...hosted,
          hasKey: true,
          reasonCode: 'rate-limited',
          reembed: {
            jobId: 'workspace-3',
            generation: 3,
            sequence: 2,
            stage: 'waiting',
            memory: { done: 1, total: 1 },
            code: { done: 1, total: 1 },
          },
        }),
      );
      pushed.set({ ready: true, downloading: false });
      detect();
      await jest.advanceTimersByTimeAsync(0);
      detect();
      expect(root.textContent).toContain(
        'The provider reached its request limit.',
      );
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({
          ...hosted,
          hasKey: true,
          reasonCode: undefined,
          effectiveProvider: 'voyage',
        }),
      );
      await jest.advanceTimersByTimeAsync(5000);
      detect();
      expect(root.textContent).not.toContain(
        'The provider reached its request limit.',
      );
      const count = rpc.call.mock.calls.length;
      await jest.advanceTimersByTimeAsync(5000);
      expect(rpc.call).toHaveBeenCalledTimes(count);
    } finally {
      jest.useRealTimers();
    }
  });
  it('starts local, previews a loopback URL and saves without hosted permission', async () => {
    const { root, choose, change, button, rpc } = await setup();
    expect(root.textContent).toContain('In use · Built-in local model');
    choose('openai-compat');
    change('Server URL', 'http://localhost:8080/server/v1/');
    change('Model name', 'test-model');
    expect(root.textContent).toContain(
      'http://localhost:8080/server/v1/embeddings',
    );
    expect(root.querySelector('input[type=checkbox]')).toBeNull();
    button('Save provider').click();
    expect(rpc.call).toHaveBeenCalledWith(
      'embedder:configure',
      {
        workspaceRevision: 'binding',
        expectedRevision: 3,
        allowHosted: false,
        config: {
          providerId: 'openai-compat',
          endpoint: 'http://localhost:8080/server/v1/embeddings',
          model: 'test-model',
          dimension: 768,
        },
      },
      { timeout: 15000 },
    );
  });

  it('blocks unsupported dimensions and URLs with credentials', async () => {
    const { choose, change, button, root } = await setup();
    choose('openai-compat');
    change('Model name', 'example');
    change('Dimensions', '4097');
    expect(button('Save provider').disabled).toBe(true);
    expect(root.textContent).toContain('32 to 4096');
    change('Dimensions', '512');
    expect(button('Save provider').disabled).toBe(false);
    change('Server URL', 'https://token@service.example');
    expect(button('Save provider').disabled).toBe(true);
    expect(root.textContent).not.toContain('token');
  });

  it('requires new consent on each change and discards it on cancel', async () => {
    const { root, choose, change, button, rpc, input, detect } = await setup();
    choose('openai-compat');
    change('Server URL', 'https://localhost.example/team');
    change('Model name', 'example');
    expect(root.textContent).toContain(
      'Memory, code, search queries and rerank excerpts leave this machine.',
    );
    const warning = root.querySelector('#embedding-warning')?.textContent;
    expect(warning).toContain(
      'all memory and code already stored for this folder path, including items saved from earlier contents of this folder',
    );
    expect(warning).toContain('/projects/alpha');
    expect(warning).toContain('https://localhost.example/team/v1/embeddings');
    expect(input('Allow sharing').checked).toBe(false);
    expect(button('Save provider').disabled).toBe(true);
    input('Allow sharing').click();
    detect();
    expect(button('Save provider').disabled).toBe(false);
    change('Server URL', 'https://localhost.example/other');
    expect(input('Allow sharing').checked).toBe(false);
    choose('jina');
    for (const [label, value] of [
      ['Model name', 'model'],
      ['Dimensions', '512'],
      ['Rerank model', 'rerank'],
    ]) {
      input('Allow sharing').click();
      detect();
      change(label, value);
      expect(input('Allow sharing').checked).toBe(false);
    }
    button('Cancel').click();
    detect();
    expect(root.querySelector('input[type=checkbox]')).toBeNull();
    expect(
      rpc.call.mock.calls.some(([method]) => method === 'embedder:configure'),
    ).toBe(false);
  });

  it.each([true, false])(
    'renders the key editor when embedder:key is available: %s',
    async (available) => {
      const { root } = await setup(hosted, available);
      expect(!!root.querySelector('ptah-embedding-key')).toBe(available);
      expect(root.textContent).toContain(
        available
          ? 'Add an API key below.'
          : 'This device cannot change the API key.',
      );
    },
  );

  it('avoids directing users to a hidden editor when the host omits the reason', async () => {
    const { root } = await setup({ ...hosted, reasonCode: undefined }, false);
    expect(root.textContent).toContain(
      'This device cannot change the API key.',
    );
    expect(root.textContent).not.toContain('Add an API key below.');
  });

  it('shows missing key, does not reuse saved consent, and revokes to local', async () => {
    const { root, rpc, input, button, change, settle } = await setup(hosted);
    expect(root.textContent).toContain('Add an API key below');
    change('Rerank model', 'rerank-2');
    expect(input('Allow sharing').checked).toBe(false);
    input('Allow sharing').click();
    await settle();
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({
        ...hosted,
        revision: 4,
        config: { ...hosted.config, rerankModel: 'rerank-2' },
      }),
    );
    button('Save provider').click();
    await settle();
    expect(rpc.call).toHaveBeenCalledWith(
      'embedder:configure',
      expect.objectContaining({
        allowHosted: true,
        config: { ...hosted.config, rerankModel: 'rerank-2' },
      }),
      { timeout: 15000 },
    );
    button('revoke access').click();
    expect(rpc.call).toHaveBeenLastCalledWith(
      'embedder:configure',
      {
        workspaceRevision: 'binding',
        expectedRevision: 4,
        allowHosted: false,
        config: local.config,
      },
      { timeout: 15000 },
    );
  });

  it('refreshes offline fallback to ready and ignores old scoped progress', async () => {
    const job = {
      jobId: 'provider',
      generation: 5,
      sequence: 1,
      stage: 'waiting',
      memory: { done: 1, total: 2 },
      code: { done: 2, total: 3 },
    } as const;
    const offline = {
      ...hosted,
      hasKey: true,
      reasonCode: 'offline',
      reembed: job,
    } as const;
    const { rpc, pushed, root, settle } = await setup(offline);
    expect(root.textContent).toContain('The provider is offline.');
    expect(root.textContent).toContain('In use · Built-in local model');
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({
        ...offline,
        effectiveProvider: 'voyage',
        reasonCode: undefined,
        reembed: { ...job, sequence: 2, stage: 'ready' },
      }),
    );
    for (let i = 0; i < 2; i++) {
      pushed.set({ ready: true, downloading: false });
      await settle();
      expect(root.textContent).toContain('In use · Voyage AI');
      expect(root.textContent).toContain('The indexes are ready.');
    }
  });

  it('keeps an edit during progress updates but discards consent on a revision conflict', async () => {
    const { rpc, pushed, choose, input, button, root, settle } = await setup();
    choose('cohere');
    input('Allow sharing').click();
    pushed.set({ ready: true, downloading: false });
    await settle();
    expect(input('Allow sharing').checked).toBe(true);
    const changed = { ...hosted, revision: 4, optedIn: false };
    rpc.call
      .mockResolvedValueOnce(
        rpcSuccess({ ...changed, reasonCode: 'revision-conflict' }),
      )
      .mockResolvedValue(rpcSuccess(changed));
    button('Save provider').click();
    await settle();
    expect(root.textContent).toContain('The settings changed');
    expect(root.textContent).toContain('api.voyageai.com');
    expect(input('Allow sharing').checked).toBe(false);
    expect(button('Save provider').disabled).toBe(true);
  });

  it('coalesces pushes and rejects late responses after a workspace switch', async () => {
    const { rpc, pushed, scope, root, settle, detect } = await setup();
    let resolve!: (value: EmbedderSettingsResult) => void;
    const pending = new Promise<EmbedderSettingsResult>(
      (done) => (resolve = done),
    );
    rpc.call
      .mockClear()
      .mockImplementationOnce(async () => rpcSuccess(await pending));
    for (let i = 0; i < 3; i++) {
      pushed.set({ ready: true, downloading: false });
      detect();
    }
    expect(rpc.call).toHaveBeenCalledTimes(1);
    scope.switchTo('/projects/beta');
    await settle();
    resolve(hosted);
    await pending;
    await settle();
    expect(root.textContent).not.toContain('voyageai.com');
    expect(rpc.call).toHaveBeenCalledTimes(2);
  });
});
