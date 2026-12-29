import type { DependencyContainer } from 'tsyringe';

import { type Logger } from '@ptah-extension/vscode-core';
import { MESSAGE_TYPES, projectEmbedderStatus } from '@ptah-extension/shared';
import {
  PERSISTENCE_TOKENS,
  VecStatusService,
  type VecLoadDiagnostic,
} from '@ptah-extension/persistence-sqlite';
import {
  MEMORY_TOKENS,
  type MemoryCuratorService,
  type EmbedderStatusService,
  type CorpusStore,
} from '@ptah-extension/memory-curator';

import type { CliWebviewManagerAdapter } from '../transport/cli-webview-manager-adapter.js';

interface PushDisposable {
  dispose: () => void;
}

const embedderBridges = new WeakMap<CliWebviewManagerAdapter, PushDisposable>();

export function wireThothPushBridges(
  container: DependencyContainer,
  pushAdapter: CliWebviewManagerAdapter,
  logger: Logger,
): PushDisposable[] {
  const disposables: PushDisposable[] = [];

  try {
    if (container.isRegistered(MEMORY_TOKENS.MEMORY_CURATOR)) {
      const memoryCurator = container.resolve<MemoryCuratorService>(
        MEMORY_TOKENS.MEMORY_CURATOR,
      );
      disposables.push(
        memoryCurator.onEvent((ev) => {
          const created = Number(ev.stats?.['created'] ?? 0);
          const merged = Number(ev.stats?.['merged'] ?? 0);
          if (
            ev.kind === 'curator-run' &&
            ev.stats &&
            (created > 0 || merged > 0)
          ) {
            void pushAdapter.broadcastMessage(MESSAGE_TYPES.MEMORY_EXTRACTED, {
              sessionId: ev.sessionId,
              workspaceRoot: ev.workspaceRoot ?? null,
              extracted: Number(ev.stats['extracted'] ?? 0),
              created,
              merged,
              timestamp: ev.timestamp,
            });
          }
        }),
      );
    }
  } catch (error: unknown) {
    logger.warn('[CLI Thoth] Memory curator push bridge skipped (non-fatal)', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    if (container.isRegistered(MEMORY_TOKENS.CORPUS_STORE)) {
      const corpusStore = container.resolve<CorpusStore>(
        MEMORY_TOKENS.CORPUS_STORE,
      );
      disposables.push(
        corpusStore.onChange((evt) => {
          void pushAdapter.broadcastMessage(
            MESSAGE_TYPES.MEMORY_CORPUS_CHANGED,
            evt,
          );
        }),
      );
    }
  } catch (error: unknown) {
    logger.warn('[CLI Thoth] Corpus push bridge skipped (non-fatal)', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    if (container.isRegistered(PERSISTENCE_TOKENS.VEC_STATUS)) {
      const vecStatus = container.resolve<VecStatusService>(
        PERSISTENCE_TOKENS.VEC_STATUS,
      );
      disposables.push(
        vecStatus.on('change', (snapshot) => {
          void pushAdapter.broadcastMessage(MESSAGE_TYPES.VEC_STATUS_CHANGED, {
            ok: snapshot.available,
            diagnostic: serializeVecDiagnostic(snapshot.diagnostic),
          });
        }),
      );
    }
  } catch (error: unknown) {
    logger.warn('[CLI Thoth] Vec status push bridge skipped (non-fatal)', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    if (container.isRegistered(MEMORY_TOKENS.EMBEDDER_STATUS)) {
      const embedderStatus = container.resolve<EmbedderStatusService>(
        MEMORY_TOKENS.EMBEDDER_STATUS,
      );
      const subscription = embedderStatus.on('change', (snapshot) => {
        void pushAdapter.broadcastMessage(
          MESSAGE_TYPES.EMBEDDER_STATUS_CHANGED,
          { status: projectEmbedderStatus(snapshot) },
        );
      });
      embedderBridges.get(pushAdapter)?.dispose();
      const bridge = {
        dispose: () => {
          if (embedderBridges.get(pushAdapter) !== bridge) return;
          embedderBridges.delete(pushAdapter);
          subscription.dispose();
        },
      };
      embedderBridges.set(pushAdapter, bridge);
      disposables.push(bridge);
    }
  } catch (error: unknown) {
    logger.warn('[CLI Thoth] Embedder status push bridge skipped (non-fatal)', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return disposables;
}

function serializeVecDiagnostic(diagnostic: VecLoadDiagnostic): {
  ok: boolean;
  reason: VecLoadDiagnostic['reason'];
  electronVersion: string;
  processArch: string;
  processPlatform: string;
  attemptedPath?: string;
  packageName?: string;
  fsExists?: boolean;
  error?: { code?: string; message: string };
  errorChain?: ReadonlyArray<{
    strategy: string;
    code?: string;
    message: string;
  }>;
} {
  return {
    ok: diagnostic.ok,
    reason: diagnostic.reason,
    electronVersion: diagnostic.electronVersion,
    processArch: diagnostic.processArch,
    processPlatform: diagnostic.processPlatform,
    attemptedPath: diagnostic.attemptedPath,
    packageName: diagnostic.packageName,
    fsExists: diagnostic.fsExists,
    error: diagnostic.error
      ? { code: diagnostic.error.code, message: diagnostic.error.message }
      : undefined,
    errorChain: diagnostic.errorChain?.map((e) => ({
      strategy: e.strategy,
      code: e.code,
      message: e.message,
    })),
  };
}
