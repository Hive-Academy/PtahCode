/**
 * Electron DI Container Orchestrator
 *
 * Thin orchestrator delegating to phase files.
 *
 * Phase execution order (enforced by this orchestrator):
 *   Phase 0 — Platform abstraction + Logger (phase-0-platform.ts)
 *   Phase 1 — Infrastructure + shims + workspace-aware storage (phase-1-infra.ts)
 *   Phase 2 — Library registrations (phase-2-libraries.ts)
 *   Phase 3 — Storage adapters + platform abstractions + vscode-lm-tools (phase-3-storage.ts)
 *   Phase 4 — RPC handler classes + orchestrator (phase-4-handlers.ts)
 *
 * Public API preserved: setup / getContainer / resolve / isRegistered.
 */

import 'reflect-metadata';
import { container, DependencyContainer } from 'tsyringe';

import type { ElectronPlatformOptions } from '@ptah-extension/platform-electron';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { startAndRegisterLaneOutcomes } from '@ptah-extension/lane-outcomes';
import { RepositoryIdentityBackfillService } from '@ptah-extension/usage-analytics';

import { registerPhase0Platform } from './phase-0-platform';
import { registerPhase1Infra } from './phase-1-infra';
import { registerPhase2Libraries } from './phase-2-libraries';
import { registerCustomAcpBackgroundUse } from './custom-acp-composition';
import { registerPhase3Storage } from './phase-3-storage';
import { registerPhase4Handlers } from './phase-4-handlers';
import { repositoryBackfillAvailable } from './repository-backfill-availability';

export class ElectronDIContainer {
  private static _root: DependencyContainer | undefined;

  private static ensureRoot(): DependencyContainer {
    if (!ElectronDIContainer._root) {
      ElectronDIContainer._root = container.createChildContainer();
    }
    return ElectronDIContainer._root;
  }

  static setup(options: ElectronPlatformOptions): DependencyContainer {
    const root = ElectronDIContainer.ensureRoot();
    root.register(PLATFORM_TOKENS.DI_CONTAINER, { useValue: root });
    const { logger } = registerPhase0Platform(root, options);
    registerPhase1Infra(root, options, logger);
    registerCustomAcpBackgroundUse(root);
    registerPhase2Libraries(root, logger);
    registerPhase3Storage(root, logger);
    registerPhase4Handlers(root, logger);
    // Start after every phase so eager recorder resolution sees the complete graph.
    startAndRegisterLaneOutcomes(root, logger, { observeSubagentEnded: true });
    // TASK_2026_2254_b94b: transcript scans caused a main-process hang, so the
    // reconciliation service is never started here. The import runs in the
    // usage import utility process (`startUsageImportAfterMigrations`, from
    // the heavy boot); only the repository identity backfill runs on main.
    if (repositoryBackfillAvailable(root)) {
      root.resolve(RepositoryIdentityBackfillService).start();
    }
    logger.info('[Electron DI] All services registered successfully');
    return root;
  }

  static getContainer(): DependencyContainer {
    return ElectronDIContainer.ensureRoot();
  }

  /**
   * Stop the hourly repository identity backfill at quit. The usage import
   * itself runs in its worker, which the quit chain disposes; the in-process
   * reconciliation service is never started here, so it is not resolved.
   */
  static stopRepositoryIdentityBackfill(): void {
    const root = ElectronDIContainer._root;
    // Same condition as setup(): the service is only started when it is available.
    if (
      root &&
      repositoryBackfillAvailable(root) &&
      root.isRegistered(RepositoryIdentityBackfillService)
    ) {
      root.resolve(RepositoryIdentityBackfillService).stop();
    }
  }

  static resolve<T>(token: symbol): T {
    return ElectronDIContainer.ensureRoot().resolve<T>(token);
  }

  static isRegistered(token: symbol): boolean {
    return ElectronDIContainer.ensureRoot().isRegistered(token);
  }
}
