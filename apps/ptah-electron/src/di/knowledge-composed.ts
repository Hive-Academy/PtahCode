/**
 * Marker bound when knowledge composition finishes with the real services.
 *
 * `KnowledgeRpcHandlers` needs the services that composition binds, among them
 * the SQLite connection. When SQLite is absent, or composition throws, the
 * handler cannot resolve and boot would abort. The RPC host profile reads this
 * marker and turns the `knowledge` capability on only when it is bound, so
 * every other path leaves knowledge off and the app starts.
 */
export const KNOWLEDGE_COMPOSED = Symbol.for('ptah.electron.knowledgeComposed');
