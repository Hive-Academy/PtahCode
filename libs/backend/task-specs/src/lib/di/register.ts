/**
 * task-specs DI registration helper.
 *
 * Mirrors `registerSkillSynthesisServices`. Pre-conditions:
 *  - `TOKENS.LOGGER` is registered (vscode-core).
 *  - `PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER` is registered.
 *
 * Post-conditions: scanner / writer / registry-generator resolve as singletons.
 *
 * SEAM (Batch A → B): the write-order notifier defaults to a NoOp unless a real
 * `ITaskIndexNotifier` (the Batch-B `TaskIndexService`) is already registered
 * under `TASK_INDEX_NOTIFIER_TOKEN`. The SQLite index store/service tokens are
 * intentionally NOT registered here yet — Batch B wires them.
 */
import { instanceCachingFactory } from 'tsyringe';
import type { DependencyContainer } from 'tsyringe';
import { execGit } from '@ptah-extension/vscode-core';
import type { Logger } from '@ptah-extension/vscode-core';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { TaskScannerService } from '../task-scanner.service';
import { TaskWriterService } from '../task-writer.service';
import { TaskStatusTransitionRegistry } from '../task-status-transition.registry';
import { TaskDoctorService } from '../task-doctor.service';
import { TaskSweepService } from '../task-sweep.service';
import { RegistryGeneratorService } from '../registry-generator.service';
import {
  SqliteTaskIndexStore,
  InMemoryTaskIndexStore,
} from '../task-index.store';
import { TASK_INDEX_CLOCK, TaskIndexService } from '../task-index.service';
import { TaskDigestService } from '../task-digest/task-digest.service';
import { TASK_INDEX_NOTIFIER_TOKEN } from '../task-index.port';
import { TASK_FOLDER_VISIBILITY_TOKEN } from '../task-folder-visibility.port';
import {
  GitTaskFolderVisibility,
  VISIBILITY_EXEC_GIT_TOKEN,
  type ExecGitFn,
} from '../git-task-folder-visibility.service';
import { TaskLinkResolver } from '../task-link-resolver';
import { SiblingTaskReader } from '../sibling-task-reader';
import { GitMergedEvidenceService } from '../git-evidence/git-merged-evidence.service';
import { TASK_SPECS_TOKENS } from './tokens';
import {
  TASK_HYGIENE_GIT_PORT,
  UnavailableTaskHygieneGitPort,
} from '../hygiene/task-hygiene-git.port';
import { TaskHygieneBatchService } from '../hygiene/task-hygiene-batch.service';

export function registerTaskSpecsServices(
  container: DependencyContainer,
  logger: Logger,
): void {
  logger.info('[task-specs] registering services');

  container.registerSingleton(TaskScannerService);
  container.registerSingleton(RegistryGeneratorService);
  container.registerSingleton(TaskWriterService);
  container.registerInstance(
    TASK_SPECS_TOKENS.TASK_STATUS_TRANSITION_REGISTRY,
    new TaskStatusTransitionRegistry(),
  );
  // Registered so a surface can resolve it — never invoked from here. The
  // doctor mutates only when something calls `apply()` explicitly; nothing in
  // startup, and nothing in `ensureStarted`, may call it.
  container.registerSingleton(TaskDoctorService);
  // Same rule as the doctor: registered so a surface can resolve it, NEVER
  // invoked from startup or from `ensureStarted`. It deletes folders, and the
  // only thing allowed to trigger it is a user pressing the button.
  container.registerSingleton(TaskSweepService);

  container.register(TASK_SPECS_TOKENS.TASK_SCANNER, {
    useToken: TaskScannerService,
  });
  container.register(TASK_SPECS_TOKENS.REGISTRY_GENERATOR, {
    useToken: RegistryGeneratorService,
  });
  container.register(TASK_SPECS_TOKENS.TASK_WRITER, {
    useToken: TaskWriterService,
  });
  container.register(TASK_SPECS_TOKENS.TASK_DOCTOR, {
    useToken: TaskDoctorService,
  });
  container.register(TASK_SPECS_TOKENS.TASK_SWEEP, {
    useToken: TaskSweepService,
  });

  // Derived index store — pick SQLite when the shared connection is present,
  // else the in-memory parity impl (VS Code native-module failure case,
  // NFR-5/NFR-6). The choice is LAZY (instanceCachingFactory) because the
  // SQLite connection is registered in a later host phase than this call
  // (VS Code registers it in wire-runtime, after phase-2 libraries).
  container.registerSingleton(SqliteTaskIndexStore);
  container.registerSingleton(InMemoryTaskIndexStore);
  container.register(TASK_SPECS_TOKENS.TASK_INDEX_STORE, {
    useFactory: instanceCachingFactory((c) =>
      c.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
        ? c.resolve(SqliteTaskIndexStore)
        : c.resolve(InMemoryTaskIndexStore),
    ),
  });

  // Monotonic clock for the rebuild phase timings. Registered explicitly so
  // every constructor token has one composition-root binding; tests may
  // replace it with a fake clock.
  container.register<() => number>(TASK_INDEX_CLOCK, {
    useValue: () => performance.now(),
  });

  // Index service — lazy start + watcher + debounce + onDidChangeIndex.
  container.registerSingleton(TaskIndexService);
  container.registerSingleton(TASK_SPECS_TOKENS.TASK_DIGEST, TaskDigestService);
  container.register(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE, {
    useToken: TaskIndexService,
  });

  // Write-order seam (R3.5): re-point the notifier at the real index service
  // (replaces Batch A's NoOp default). `TaskWriterService` calls this after
  // mutating `task.md` so the derived index reparses the changed folder.
  container.register(TASK_INDEX_NOTIFIER_TOKEN, {
    useToken: TaskIndexService,
  });

  // `execGit` is the production default for the injectable test seam. Register
  // it explicitly so every constructor token has one composition-root binding;
  // tests may still replace this child-container registration with a fake.
  container.register<ExecGitFn>(VISIBILITY_EXEC_GIT_TOKEN, {
    useValue: execGit,
  });

  // Cross-checkout visibility seam (TASK_2026_403): `TaskWriterService.create`
  // allocates against sibling worktrees and `origin/main` as well as its own
  // `.ptah/specs`. Registered here and nowhere else — the git-backed reader is
  // host-agnostic, so no `apps/**` file binds anything. Electron's off-thread
  // spawner reaches it through the optional mirrored `SdkProcessSpawner` token
  // that host already binds; VS Code and the CLI bind none and take `execGit`'s
  // inline path, which is what they did before this seam existed.
  container.registerSingleton(GitTaskFolderVisibility);
  container.register(TASK_FOLDER_VISIBILITY_TOKEN, {
    useToken: GitTaskFolderVisibility,
  });

  // Session task links (TASK_2026_2412 S1): one resolver for `session:list` and
  // `session:getOrganization`, so the sidebar and the inspector agree.
  container.registerSingleton(TASK_SPECS_TOKENS.TASK_LINK_RESOLVER, TaskLinkResolver);

  // Sibling-worktree board rows (TASK_2026_2412 0f): reads other worktrees'
  // carriers through the visibility seam above; never touches the index.
  container.registerSingleton(TASK_SPECS_TOKENS.SIBLING_TASK_READER, SiblingTaskReader);

  // Doctor batch (TASK_2026_2412 0c). The git port defaults to the null object
  // that refuses every step; the Electron composition root rebinds it. Like the
  // doctor, the batch service only runs when a user applies a previewed batch.
  if (!container.isRegistered(TASK_HYGIENE_GIT_PORT)) {
    container.registerSingleton(TASK_HYGIENE_GIT_PORT, UnavailableTaskHygieneGitPort);
  }
  container.registerSingleton(TASK_SPECS_TOKENS.TASK_HYGIENE_BATCH, TaskHygieneBatchService);
  // Read-only git merged evidence (TASK_2026_2412 0b/0d). Host-agnostic like
  // the visibility reader above; feeds the overlay and the reconcile report.
  container.registerSingleton(TASK_SPECS_TOKENS.GIT_MERGED_EVIDENCE, GitMergedEvidenceService);

  logger.info('[task-specs] services registered', {
    tokens: Object.keys(TASK_SPECS_TOKENS),
  });
}
