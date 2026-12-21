/**
 * Electron RPC host profile — the only RPC artifact in this app.
 *
 * Electron is the reference host: it serves the entire RPC registry, so every
 * capability is on and `deriveRpcSurface()` yields an empty exclusion set.
 * Adding a subsystem here means flipping one flag; the other hosts need no
 * edit because omitted capabilities default to `false`.
 */

import type { DependencyContainer } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import type { GitInfoService, Logger } from '@ptah-extension/vscode-core';
import {
  capabilities,
  ElectronFileOpenRpcHandlers,
  type HostProfile,
} from '@ptah-extension/rpc-handlers';
import { MachinesRpcHandlers } from '@ptah-extension/remote-machines';
import { RemoteAccessRpcHandlers } from '@ptah-extension/remote-access';

export function createElectronRpcHostProfile(
  container: DependencyContainer,
  logger: Logger,
): HostProfile {
  return {
    platform: 'electron',
    host: 'electron',
    capabilities: capabilities({
      memory: true,
      /**
       * Prepared knowledge bases (TASK_2026_2577_b7a3). Electron is the
       * priority host and will be the first to turn this on.
       *
       * **Still `false`, deliberately.** The `knowledge` manifest entry and
       * `KnowledgeRpcHandlers` are both in place, but the handler needs
       * `KnowledgeStore`, `KnowledgePipeline` and the search service bound in
       * the DI phases first, and the pipeline needs a LOCAL embedder
       * specifically: U8 forbids source text reaching a hosted provider, and
       * `PERSISTENCE_TOKENS.EMBEDDER` resolves the provider router, which can
       * be hosted. Binding that router here would violate U8 silently, so the
       * flag waits for the local-embedder binding rather than being switched on
       * with a guess. `resolveRpcHandlerPlan` skips a disabled entry, so this
       * keeps boot green until then.
       */
      knowledge: false,
      skillSynthesis: true,
      cron: true,
      review: true,
      gateway: true,
      voice: true,
      persistence: true,
      workspaceLifecycle: true,
      editorLauncher: true,
      fileOpen: true,
      filePicker: true,
      filePickerImages: true,
      fileSystemAccess: true,
      fileViewer: true,
      fileEditor: true,
      commandExecution: true,
      appUpdater: true,
      // Serves the `go vet` consent RPC; `phase-2-libraries.ts` attaches the
      // checker it governs. Consent itself is off until the user grants it.
      goVetDiagnostics: true,
      // Serves `agent:getLanePlanLimits` (the `$limits` host source); its
      // lookup is the `PtahAPIBuilder` bound in `phase-3-storage.ts`.
      lanePlanLimits: true,
      // Serves the `provider:*Account*` methods (Claude account management);
      // `ProviderAccountService` is bound by the shared auth registration.
      providerAccounts: true,
      // Serves `git:watchRoots`; the `GitRootWatcherPool` behind it is bound
      // in `phase-4-handlers.ts` and attached by the heavy boot.
      gitRootWatch: true,
      remoteMachines: true,
      remoteAccess: true,
      // Serves `agent:installCli` / `agent:openCliSignIn` (TASK_2026_2421);
      // the runner and launcher are bound in `cli-setup-composition.ts`.
      cliSetup: true,
      // Serves `browserProfile:*`; its admin is bound in
      // `di/browser-profile-composition.ts`.
      browserProfiles: true,
    }),
    hostHandlers: {
      'host.fileOpen': ElectronFileOpenRpcHandlers,
      'host.remoteMachines': MachinesRpcHandlers,
      'host.remoteAccess': RemoteAccessRpcHandlers,
    },
    wiring: {
      worktree: true,
      resolveWorktreePath: async (data) => {
        try {
          if (!container.isRegistered(TOKENS.GIT_INFO_SERVICE)) {
            return undefined;
          }
          const gitInfo = container.resolve<GitInfoService>(
            TOKENS.GIT_INFO_SERVICE,
          );
          const worktrees = await gitInfo.getWorktrees(data.cwd);
          return worktrees.find((w) => w.branch === data.name)?.path;
        } catch (error: unknown) {
          // degradation-audit: optional-capability - worktree resolution is an
          // enrichment over git metadata; undefined is the same answer as "no
          // worktree matches that branch" and leaves the caller's own path.
          logger.warn(
            '[electron RPC] Failed to resolve worktree path',
            error instanceof Error ? error : new Error(String(error)),
          );
          return undefined;
        }
      },
      persistCliSession: true,
      sdkSessionIdLookup: true,
      sessionMetadataEvents: false,
    },
    assertOnDrift: true,
  };
}
