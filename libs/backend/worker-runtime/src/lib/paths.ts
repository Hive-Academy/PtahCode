import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';

export interface WorkerPaths {
  directory: string;
  workspaces: string;
  tokens: string;
  adminKey: string;
  endpoint: string;
  events: string;
  journal?: string;
  capacity?: string;
}

export interface ResolvedWorkerPaths extends WorkerPaths {
  journal: string;
  capacity: string;
}

export function workerPaths(home: string = homedir()): ResolvedWorkerPaths {
  const directory = join(home, '.ptah', 'worker');
  return {
    directory,
    workspaces: join(directory, 'workspaces.json'),
    tokens: join(directory, 'tokens.json'),
    adminKey: join(directory, 'admin.key'),
    endpoint: join(directory, 'endpoint.json'),
    events: join(directory, 'events'),
    journal: join(directory, 'work-journal.jsonl'),
    capacity: join(directory, 'capacity.json'),
  };
}

export function workJournalPath(paths: WorkerPaths): string {
  return paths.journal ?? join(paths.directory, 'work-journal.jsonl');
}

export function turnCapacityPath(paths: WorkerPaths): string {
  return paths.capacity ?? join(paths.directory, 'capacity.json');
}

export function workerDirectoryLockPath(paths: WorkerPaths): string {
  return join(paths.directory, 'worker.lock');
}

export async function ensureWorkerDirectory(paths: WorkerPaths): Promise<void> {
  await mkdir(paths.directory, { recursive: true, mode: 0o700 });
}
