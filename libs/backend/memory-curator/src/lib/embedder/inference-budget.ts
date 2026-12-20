/** Highest thread count one inference session gets; the worker enforces it too. */
export const MAX_EMBEDDER_THREADS = 4;

export function embedderThreadBudget(logicalCpus: number): number {
  if (!Number.isFinite(logicalCpus)) return 1;
  return Math.max(1, Math.min(MAX_EMBEDDER_THREADS, Math.floor(logicalCpus / 4)));
}
