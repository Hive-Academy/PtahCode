export const USAGE_ANALYTICS_TOKENS = {
  USAGE_ANALYTICS_SERVICE: Symbol.for('UsageAnalyticsService'),
  /** Optional `UsageLedgerChangedSink`; a host without it gets no change pushes. */
  LEDGER_CHANGED_SINK: Symbol.for('UsageLedgerChangedSink'),
} as const;
