/**
 * Marker bound when knowledge composition throws before it finishes.
 *
 * `KnowledgeRpcHandlers` needs the services that composition binds. Without
 * them the handler cannot resolve and boot would abort, so the RPC host profile
 * reads this marker and leaves the `knowledge` capability off for that run.
 */
export const KNOWLEDGE_COMPOSITION_FAILED = Symbol.for(
  'ptah.electron.knowledgeCompositionFailed',
);
