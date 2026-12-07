/**
 * The one collector-id → provider-id table (plan D-7). `usage_import_status.source_id`
 * stores the collector id; every emitted `UsageSourceStatus.sourceId` is the provider id.
 * Each import collector types its `sourceId` as an `ImportCollectorId`, so a collector
 * without a row here fails typecheck.
 */
export const IMPORT_STATUS_PROVIDER_IDS = {
  'grok-updates': 'grok',
  'kimi-wire': 'kimi-cli',
  'opencode-db': 'opencode',
  'antigravity-transcript': 'antigravity',
} as const;

export type ImportCollectorId = keyof typeof IMPORT_STATUS_PROVIDER_IDS;
export type ImportProviderId = (typeof IMPORT_STATUS_PROVIDER_IDS)[ImportCollectorId];

export { GrokUpdatesCollector } from './grok-updates.collector';
export { KimiWireCollector } from './kimi-wire.collector';
export { OpenCodeDbCollector, SourceUnreadableError } from './opencode-db.collector';
export { AntigravityTranscriptCollector } from './antigravity-transcript.collector';
export { readJsonlChunk, MAX_JSONL_LINE_BYTES } from './jsonl-chunk-reader';
export type { JsonlChunk, JsonlCursorPosition, JsonlLine } from './jsonl-chunk-reader';
