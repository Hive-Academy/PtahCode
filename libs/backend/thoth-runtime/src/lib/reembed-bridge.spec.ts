import 'reflect-metadata';
import { container } from 'tsyringe';
import { MESSAGE_TYPES, type EmbedderStatusWire } from '@ptah-extension/shared';
import { TOKENS } from '@ptah-extension/vscode-core';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { MEMORY_TOKENS } from '@ptah-extension/memory-curator';
import { bootThothRuntime } from './boot-thoth-runtime';

function host(factory = true) {
  const child = container.createChildContainer();
  const events: string[] = [];
  const listeners = new Set<(snapshot: EmbedderStatusWire) => void>();
  const coordinator = {
    start: jest.fn(() => events.push('started')),
    dispose: jest.fn(),
  };
  const broadcastMessage = jest.fn();
  const sqlite = {
    openAndMigrate: jest.fn(async () => {
      events.push('migrated');
    }),
    vecLoadDiagnostic: { ok: true, errorChain: [] },
  };
  child.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, sqlite);
  if (factory)
    child.registerInstance(MEMORY_TOKENS.EMBEDDER_WORKER_PROCESS_FACTORY, {});
  child.registerInstance(MEMORY_TOKENS.REEMBED_COORDINATOR, coordinator);
  child.registerInstance(TOKENS.WEBVIEW_MANAGER, { broadcastMessage });
  child.registerInstance(MEMORY_TOKENS.EMBEDDER_STATUS, {
    on: (_event: string, listener: (snapshot: EmbedderStatusWire) => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  });
  const boot = (signal?: AbortSignal) =>
    bootThothRuntime(child, { workspaceRoot: '/ws', signal });
  return { boot, events, listeners, broadcastMessage, coordinator, sqlite };
}

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('starts after migration once, projects progress once and keeps the latest shutdown owner', async () => {
  const h = host();
  const old = new AbortController();
  const first = await h.boot(old.signal);
  expect(h.events).toEqual(['migrated', 'started']);
  const active = new AbortController();
  const second = await h.boot(active.signal);
  first.statusBridgeDisposables?.forEach((ref) => ref.dispose());
  old.abort();
  expect(h.coordinator.start).toHaveBeenCalledTimes(1);
  expect(h.coordinator.dispose).not.toHaveBeenCalled();
  const reembed = {
    jobId: 'local',
    generation: 1,
    sequence: 2,
    stage: 'embedding',
    memory: { done: 3, total: 5 },
    code: { done: 4, total: 6 },
  } as const;
  const snapshot = {
    ready: true,
    downloading: true,
    downloadTarget: 'reranker' as const,
    reembed,
  };
  for (const fn of h.listeners)
    fn({ ...snapshot, error: { code: 'private', message: 'sensitive' } });
  expect(h.broadcastMessage).toHaveBeenCalledTimes(1);
  expect(h.broadcastMessage).toHaveBeenCalledWith(
    MESSAGE_TYPES.EMBEDDER_STATUS_CHANGED,
    {
      status: { ...snapshot, error: { message: 'The model could not load.' } },
    },
  );
  active.abort();
  expect(h.coordinator.dispose).toHaveBeenCalledTimes(1);
  second.statusBridgeDisposables?.forEach((ref) => ref.dispose());
  expect(h.listeners.size).toBe(0);
  expect(h.coordinator.dispose).toHaveBeenCalledTimes(1);
});

it('skips unavailable factories and failed migrations', async () => {
  const cli = host(false);
  const refs = await cli.boot();
  expect(cli.coordinator.start).not.toHaveBeenCalled();
  refs.statusBridgeDisposables?.forEach((ref) => ref.dispose());
  const broken = host();
  broken.sqlite.openAndMigrate.mockRejectedValueOnce(
    new Error('migration failed'),
  );
  const failed = await broken.boot();
  expect(broken.coordinator.start).not.toHaveBeenCalled();
  failed.statusBridgeDisposables?.forEach((ref) => ref.dispose());
});
