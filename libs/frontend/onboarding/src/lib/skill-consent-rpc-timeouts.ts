/**
 * Mirrors the backend per-skill CLI budget (`SKILLS_INSTALL_TIMEOUT_MS` in
 * `libs/backend/rpc-handlers/src/lib/utils/skills-sh-cli.ts`) and the preview
 * worker count (`SKILL_PREVIEW_CONCURRENCY` in
 * `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts`). Keep
 * these in sync if either backend constant changes.
 */
const PER_SKILL_CLI_BUDGET_MS = 120_000;
const PREVIEW_WORKER_CONCURRENCY = 4;
/**
 * Non-CLI work per skill: listing staged files and hashing content for
 * preview; staging, verifying content and propagating for install. Generous
 * relative to measured per-skill overhead so the deadline does not race the
 * backend's own worst case.
 */
const PER_SKILL_OVERHEAD_MS = 15_000;
/** One-time overhead: saving the selection and the final harness propagation. */
const FIXED_OVERHEAD_MS = 30_000;

/**
 * Preview stages one skill alone to warm the CLI cache, then the rest at
 * `PREVIEW_WORKER_CONCURRENCY` at a time, so the worst case is one wave plus
 * the remaining skills split across the worker pool.
 */
export function skillPreviewRpcTimeoutMs(skillCount: number): number {
  const count = Math.max(0, skillCount);
  const waves =
    count === 0
      ? 1
      : 1 + Math.ceil((count - 1) / PREVIEW_WORKER_CONCURRENCY);
  return (
    waves * (PER_SKILL_CLI_BUDGET_MS + PER_SKILL_OVERHEAD_MS) +
    FIXED_OVERHEAD_MS
  );
}

/** Install stages skills sequentially, so the worst case is linear in count. */
export function skillInstallRpcTimeoutMs(skillCount: number): number {
  const count = Math.max(1, skillCount);
  return (
    count * (PER_SKILL_CLI_BUDGET_MS + PER_SKILL_OVERHEAD_MS) +
    FIXED_OVERHEAD_MS
  );
}
