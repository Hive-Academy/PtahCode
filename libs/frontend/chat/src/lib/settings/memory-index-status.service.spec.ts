import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import { createMockRpcService, rpcSuccess } from '@ptah-extension/core/testing';
import { VecEmbedderRecoveryService } from '@ptah-extension/memory-curator-ui/services';
import type { EmbedderStatusWire } from '@ptah-extension/shared';
import { EmbeddingSettingsService } from './embedding-settings.service';
import { MemoryIndexStatusService } from './memory-index-status.service';

function snapshot(sequence: number, generation = 1) {
  return {
    ready: true,
    downloading: false,
    reembed: {
      jobId: 'local',
      generation,
      sequence,
      stage: 'embedding',
      memory: { done: 1, total: 10 },
      code: { done: 2, total: 20 },
    },
  } satisfies EmbedderStatusWire;
}

function setup(
  initial: EmbedderStatusWire | null = null,
  scoped = signal<EmbedderStatusWire['reembed']>(undefined),
) {
  const pushed = signal(initial);
  const rpc = createMockRpcService();
  let resolve!: (value: EmbedderStatusWire) => void;
  const response = new Promise<EmbedderStatusWire>((done) => (resolve = done));
  rpc.call.mockImplementationOnce(async () =>
    rpcSuccess({ status: await response }),
  );
  TestBed.configureTestingModule({
    providers: [
      MemoryIndexStatusService,
      {
        provide: EmbeddingSettingsService,
        useValue: {
          settings: () => ({
            workspaceRevision: 'token',
            config: { providerId: 'voyage' },
            reembed: scoped(),
          }),
          refresh: jest.fn(),
        },
      },
      { provide: ClaudeRpcService, useValue: rpc },
      {
        provide: VecEmbedderRecoveryService,
        useValue: { embedderStatus: pushed },
      },
    ],
  });
  const state = TestBed.inject(MemoryIndexStatusService);
  TestBed.tick();
  async function hydrate(status: EmbedderStatusWire) {
    resolve(status);
    await response;
    await Promise.resolve();
    TestBed.tick();
  }
  return { state, pushed, rpc, hydrate };
}

describe('MemoryIndexStatusService', () => {
  it('keeps scoped progress separate from local generations and restores local progress on revoke', () => {
    const scoped = signal<EmbedderStatusWire['reembed']>(snapshot(1).reembed);
    const { state, pushed } = setup(snapshot(4, 10), scoped);
    pushed.set({ ...snapshot(5, 10), downloading: true });
    TestBed.tick();
    expect(state.status()?.downloading).toBe(true);
    expect(state.status()?.reembed).toEqual(snapshot(1).reembed);
    scoped.set(undefined);
    expect(state.status()?.reembed).toEqual(snapshot(5, 10).reembed);
  });

  it('uses pre-mount pushes and ignores a stale hydration and an older generation', async () => {
    const { state, pushed, rpc, hydrate } = setup(snapshot(4));
    expect(state.status()).toEqual(snapshot(4));
    expect(rpc.call).toHaveBeenCalledWith(
      'embedder:status',
      {},
      { timeout: 15000 },
    );
    pushed.set(snapshot(7));
    await hydrate(snapshot(5));
    expect(state.status()).toEqual(snapshot(7));
    pushed.set(snapshot(30, 0));
    TestBed.tick();
    expect(state.status()).toEqual(snapshot(7));
    pushed.set(snapshot(1, 2));
    TestBed.tick();
    expect(state.status()).toEqual(snapshot(1, 2));
  });

  it('accepts a newer pull and keeps newer download pushes at the same job sequence', async () => {
    const { state, pushed, hydrate } = setup(snapshot(1));
    await hydrate(snapshot(2));
    expect(state.status()).toEqual(snapshot(2));
    pushed.set({ ...snapshot(2), downloading: true, progress: 0.5 });
    TestBed.tick();
    expect(state.status()?.progress).toBe(0.5);
  });

  it('does not replace an intervening ready push with an unversioned download', async () => {
    const { state, pushed, hydrate } = setup();
    pushed.set({ ready: true, downloading: false });
    await hydrate({ ready: false, downloading: true });
    expect(state.status()?.ready).toBe(true);
  });

  it('requires the displayed workspace job acknowledgement instead of global success', async () => {
    const scoped = signal<EmbedderStatusWire['reembed']>({
      ...snapshot(1).reembed,
      stage: 'failed',
      jobId: 'workspace-7',
    });
    const { state, rpc, hydrate } = setup(null, scoped);
    await hydrate(snapshot(1));
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({ ok: true, status: snapshot(2) }),
    );
    await state.retry();
    expect(rpc.call).toHaveBeenLastCalledWith(
      'embedder:retry',
      { workspaceRevision: 'token', jobId: 'workspace-7' },
      { timeout: 60000 },
    );
    expect(state.retryFailed()).toBe(true);
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({
        ok: false,
        queuedJobId: 'workspace-7',
        status: snapshot(2),
      }),
    );
    await state.retry();
    expect(state.retryFailed()).toBe(false);
  });
  it('retries the local model first while its load error is displayed', async () => {
    const scoped = signal<EmbedderStatusWire['reembed']>({
      ...snapshot(1).reembed,
      stage: 'failed',
      jobId: 'workspace-7',
    });
    const { state, rpc, hydrate } = setup(null, scoped);
    await hydrate({ ...snapshot(1), error: { message: 'load failed' } });
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({ ok: true, status: snapshot(2) }),
    );
    await state.retry();
    expect(rpc.call).toHaveBeenLastCalledWith(
      'embedder:retry',
      {},
      { timeout: 60000 },
    );
  });

  it('keeps a successful model retry when the initial pull finishes last', async () => {
    const failed = {
      ready: false,
      downloading: false,
      error: { message: 'private' },
    };
    const { state, rpc, hydrate } = setup(failed);
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({ ok: true, status: { ready: true, downloading: false } }),
    );
    await state.retry();
    await hydrate(failed);
    expect(state.status()?.ready).toBe(true);
  });

  it('coalesces retry and shows a fixed failure on transport errors', async () => {
    const { state, rpc, hydrate } = setup();
    await hydrate(snapshot(1));
    rpc.call.mockRejectedValueOnce(new Error('private'));
    await Promise.all([state.retry(), state.retry()]);
    expect(rpc.call).toHaveBeenCalledTimes(2);
    expect(state.retrying()).toBe(false);
    expect(state.retryFailed()).toBe(true);
  });

  it('releases the effect and ignores pending responses on destroy', async () => {
    const { state, pushed, hydrate } = setup(snapshot(2));
    TestBed.resetTestingModule();
    pushed.set(snapshot(3));
    await hydrate(snapshot(4));
    expect(state.status()).toEqual(snapshot(2));
  });
});
