import type { PiModelBinding } from '@ptah-extension/auth-providers';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { PiChatRuntimePort } from '@ptah-extension/provider-session-contracts';
import { PiHistory, PiHistoryError, type PiHistoryBinding } from './pi-history';

type Branches = NonNullable<PiChatRuntimePort['branches']>;
type Source = Parameters<Branches['fork']>[0];
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');

type ModelDescriptor = Pick<
  PiModelBinding,
  | 'sourceId'
  | 'connectionId'
  | 'model'
  | 'protocol'
  | 'contextWindow'
  | 'maxOutput'
  | 'endpointRevision'
>;

// Reuse the connection's private-file store, owner check and strict choice parser.
// Only the selection crosses to the new owner. Attach obtains its own grant.
export function createPiChoiceCopier<Choice>(ports: {
  disk: {
    read(name: string): unknown;
    write(name: string, value: unknown): void;
  };
  filename(native: string): string;
  ownerId(input: { runId: string; workspacePath: string }): string;
  savedChat: { parse(value: unknown): { owner: string; choice: Choice } };
  resolve(choice: Choice): { binding: ModelDescriptor } | undefined;
}): BranchHost['copyChoice'] {
  return (source, target) => {
    const { disk, filename, ownerId, savedChat, resolve } = ports;
    const saved = savedChat.parse(disk.read(filename(source.nativeId)));
    const { workspacePath } = source;
    if (saved.owner !== ownerId({ runId: source.session, workspacePath }))
      throw new PiHistoryError('foreign');
    const binding = resolve(saved.choice)?.binding;
    if (
      !binding ||
      binding.sourceId !== target.source ||
      binding.connectionId !== target.connection ||
      binding.model !== target.model ||
      hash(
        JSON.stringify([
          binding.protocol,
          binding.contextWindow,
          binding.maxOutput,
          binding.endpointRevision,
        ]),
      ) !== target.modelRevision
    )
      throw new PiHistoryError('mismatch');
    const path = filename(target.nativeId);
    if (disk.read(path) !== undefined) throw new PiHistoryError('foreign');
    disk.write(path, {
      version: 1,
      owner: ownerId({ runId: target.session, workspacePath }),
      choice: saved.choice,
    });
  };
}

interface BranchHost {
  history?: PiHistory;
  historyDirectory: string;
  roots: string[];
  busy: boolean;
  redactText(value: string): string;
  copyChoice(source: Source, target: PiHistoryBinding): void;
  forget(native: string): void;
}

export function createPiBranches(
  host: (session: string) => BranchHost,
): Branches {
  function authorizedRoot(source: Source, ports: BranchHost) {
    const root = realpathSync(source.workspacePath);
    const roots = ports.roots.flatMap((path) => {
      try {
        return [realpathSync(path)];
      } catch {
        // degradation-audit: reported — reject a missing session root below, skip unrelated offline folders.
        return [];
      }
    });
    if (!roots.includes(root)) throw new PiHistoryError('closed-root');
    for (const folder of roots) {
      const path = relative(folder, ports.historyDirectory);
      if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep))
        throw new PiHistoryError('unsafe');
    }
    return root;
  }
  function access(source: Source, operation: 'branch' | 'remove') {
    const ports = host(source.session);
    if (ports.busy) throw new PiHistoryError('busy');
    // Deletion opens no workspace files, and the folder can be gone.
    const root =
      operation === 'remove'
        ? source.workspacePath
        : authorizedRoot(source, ports);
    const owner = {
      session: source.session,
      nativeId: source.nativeId,
      root,
      workspace: hash(root),
    };
    const journal =
      ports.history ??
      new PiHistory(ports.historyDirectory, { redactText: ports.redactText });
    return { ports, journal, owner };
  }
  return {
    fork(source, session, anchor) {
      const { ports, journal, owner } = access(source, 'branch');
      const target = journal.fork(owner, session, anchor);
      try {
        ports.copyChoice(source, target);
      } catch {
        journal.delete(target);
        throw new PiHistoryError('mismatch');
      }
      return {
        nativeId: target.nativeId,
        discard() {
          journal.delete(target);
          ports.forget(target.nativeId);
        },
      };
    },
    rewind(source, anchor, dryRun, approvedTargets) {
      const { journal, owner } = access(source, 'branch');
      return journal.rewind(owner, anchor, dryRun, approvedTargets);
    },
    remove(source, checkOnly) {
      const { ports, journal, owner } = access(source, 'remove');
      try {
        journal.delete(owner, checkOnly);
      } catch (error) {
        if (!(error instanceof PiHistoryError && error.reason === 'missing'))
          throw error;
        // An active session may already have deleted its journal.
      }
      if (!checkOnly) ports.forget(owner.nativeId);
    },
  };
}
