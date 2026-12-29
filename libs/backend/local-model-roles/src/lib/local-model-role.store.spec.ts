/**
 * LocalModelRoleStore — unit specs (TASK_2026_2496_6e9f PR 1).
 *
 * Coverage:
 *   load() / list() — reads back a written descriptor
 *   load()          — drops a malformed entry and keeps its valid siblings
 *   load()          — tolerates a non-array value at the key
 *   load()          — drops a duplicate role id, keeping the first
 *   put()            — validates, rejects a bad descriptor, replaces by role id
 *   remove()         — removes and reports; no-op for an unknown role id
 *
 * Source-under-test:
 *   libs/backend/local-model-roles/src/lib/local-model-role.store.ts
 */

import type { IDisposable } from '@ptah-extension/platform-core';
import type { ISettingsStore } from '@ptah-extension/settings-core';
import {
  LOCAL_MODEL_ROLE_DESCRIPTORS_KEY,
  LocalModelRoleStore,
  LocalModelRoleStoreError,
} from './local-model-role.store';
import type { LocalModelRoleDescriptor } from './local-model-role.types';

interface FakeStore extends ISettingsStore {
  readonly values: Map<string, unknown>;
}

function createFakeStore(seed?: unknown): FakeStore {
  const values = new Map<string, unknown>();
  if (seed !== undefined) values.set(LOCAL_MODEL_ROLE_DESCRIPTORS_KEY, seed);

  return {
    values,
    readGlobal<T>(key: string): T | undefined {
      return values.get(key) as T | undefined;
    },
    async writeGlobal<T>(key: string, value: T): Promise<void> {
      values.set(key, JSON.parse(JSON.stringify(value)));
    },
    async readSecret(): Promise<string | undefined> {
      return undefined;
    },
    async writeSecret(): Promise<void> {
      /* unused by this store */
    },
    async deleteSecret(): Promise<void> {
      /* unused by this store */
    },
    watchGlobal(): IDisposable {
      return { dispose: () => undefined };
    },
    watchSecret(): IDisposable {
      return { dispose: () => undefined };
    },
    flushSync(): void {
      /* nothing buffered in the fake */
    },
  };
}

function validDescriptor(overrides: Partial<LocalModelRoleDescriptor> = {}): LocalModelRoleDescriptor {
  return {
    roleId: 'intern',
    providerId: 'unsloth-local',
    model: 'unsloth/Qwen4-35B-A3B-GGUF',
    enabled: false,
    budget: { timeoutMs: 30_000, maxTurns: 8, maxToolEvents: 40 },
    adapter: null,
    device: 'gpu',
    exclusive: true,
    concurrency: 1,
    trainingInterlock: 'block',
    ...overrides,
  };
}

describe('LocalModelRoleStore', () => {
  it('load() / list() read back a descriptor written by put()', async () => {
    const store = new LocalModelRoleStore(createFakeStore());
    const descriptor = validDescriptor();
    await store.put(descriptor);

    expect(store.list()).toEqual([descriptor]);
    expect(store.load().dropped).toEqual([]);
    expect(store.get('intern')).toEqual(descriptor);
  });

  it('drops a malformed entry and keeps its valid siblings', () => {
    const good = validDescriptor();
    const bad = { roleId: 'voice-refiner', providerId: 'BAD ID' };
    const store = new LocalModelRoleStore(createFakeStore([good, bad]));

    const result = store.load();
    expect(result.descriptors).toEqual([good]);
    expect(result.dropped).toHaveLength(1);
    expect(result.dropped[0]?.roleId).toBe('voice-refiner');
  });

  it('tolerates a non-array value at the key', () => {
    const store = new LocalModelRoleStore(createFakeStore({ not: 'an array' }));
    expect(store.list()).toEqual([]);
  });

  it('drops a duplicate role id, keeping the first', () => {
    const first = validDescriptor({ model: 'first' });
    const second = validDescriptor({ model: 'second' });
    const store = new LocalModelRoleStore(createFakeStore([first, second]));

    const result = store.load();
    expect(result.descriptors).toEqual([first]);
    expect(result.dropped).toEqual([{ roleId: 'intern', reason: 'Duplicate role id.' }]);
  });

  it('put() rejects an invalid descriptor without writing it', async () => {
    const store = new LocalModelRoleStore(createFakeStore());
    await expect(store.put(validDescriptor({ concurrency: 0 }))).rejects.toThrow(LocalModelRoleStoreError);
    expect(store.list()).toEqual([]);
  });

  it('put() replaces the existing descriptor for the same role id', async () => {
    const store = new LocalModelRoleStore(createFakeStore());
    await store.put(validDescriptor({ model: 'v1' }));
    await store.put(validDescriptor({ model: 'v2' }));

    expect(store.list()).toEqual([validDescriptor({ model: 'v2' })]);
  });

  it('remove() removes and reports; no-op for an unknown role id', async () => {
    const store = new LocalModelRoleStore(createFakeStore());
    await store.put(validDescriptor());

    expect(await store.remove('voice-refiner')).toBe(false);
    expect(await store.remove('intern')).toBe(true);
    expect(store.list()).toEqual([]);
  });
});
