/**
 * The one collector-id → provider-id table, so status rows and summary rows agree. `usage_import_status.source_id`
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

/**
 * Providers whose roots the host lists and sends to the import, keyed by the name their
 * coverage travels under, with their summary source id. They are not import collectors
 * and have no row above, so their coverage is carried by name and never by collector index.
 */
export const ROOT_LISTED_PROVIDER_SOURCE_IDS = {
  claude: 'claude-ledger',
  codex: 'codex',
} as const;

export type RootListedProvider = keyof typeof ROOT_LISTED_PROVIDER_SOURCE_IDS;
export type RootListedSourceId = (typeof ROOT_LISTED_PROVIDER_SOURCE_IDS)[RootListedProvider];
