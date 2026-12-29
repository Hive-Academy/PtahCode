/**
 * CliStateStorage — IStateStorage implementation using JSON file with in-memory cache.
 *
 * Replaces vscode.Memento (globalState / workspaceState).
 * Thread-safe writes via atomic rename pattern (write to .tmp then rename).
 * Serializes concurrent writes via promise chain to prevent corruption.
 *
 * Copied from ElectronStateStorage (identical logic, CLI class prefix).
 */

import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { z } from 'zod';
import type { IStateStorage } from '@ptah-extension/platform-core';

function isEnoentError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

const persistedStateSchema = z.record(z.string(), z.json());

export class CliStateStorage implements IStateStorage {
  private data: Record<string, unknown> = {};
  private persistedData: Record<string, unknown> = {};
  private readonly filePath: string;
  private _loadFailed = false;
  private writePromise: Promise<void> = Promise.resolve();
  private readonly keyGenerations = new Map<string, number>();

  constructor(storageDirPath: string, filename: string) {
    this.filePath = path.join(storageDirPath, filename);
    this.loadSync();
    this.persistedData = structuredClone(this.data);
  }

  get loadFailed(): boolean {
    return this._loadFailed;
  }

  get<T>(key: string, defaultValue?: T): T | undefined {
    const value = this.data[key];
    return value !== undefined ? (value as T) : defaultValue;
  }

  async update(key: string, value: unknown): Promise<void> {
    const generation = (this.keyGenerations.get(key) ?? 0) + 1;
    this.keyGenerations.set(key, generation);
    if (value === undefined) delete this.data[key];
    else this.data[key] = value;
    // degradation-audit: reported — the previous update caller received its rejection.
    const write = this.writePromise
      .catch(() => undefined)
      .then(async () => {
        try {
          await this.persist();
        } catch (error: unknown) {
          // A failed older write must not undo a newer in-memory update.
          if (this.keyGenerations.get(key) === generation) {
            const persisted = this.persistedData[key];
            if (persisted === undefined) delete this.data[key];
            else this.data[key] = structuredClone(persisted);
          }
          throw error;
        }
      });
    // The caller receives persistence errors; subsequent updates may retry.
    this.writePromise = write;
    await write;
  }

  keys(): readonly string[] {
    return Object.keys(this.data);
  }

  private loadSync(): void {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      this.data = JSON.parse(raw);
      this._loadFailed = false;
    } catch (error: unknown) {
      this.data = {};
      this._loadFailed = !isEnoentError(error);
    }
  }

  private async persist(): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fsPromises.mkdir(dir, { recursive: true });
    const tmpPath = this.filePath + '.tmp';
    const snapshot = { ...this.data };
    const serialized = JSON.stringify(snapshot, null, 2);
    await fsPromises.writeFile(tmpPath, serialized, 'utf-8');
    await fsPromises.rename(tmpPath, this.filePath);
    this.persistedData = persistedStateSchema.parse(JSON.parse(serialized));
  }
}
