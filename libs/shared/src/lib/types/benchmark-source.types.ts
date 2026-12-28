import type { OutcomeTaskKind } from './lane-outcome.types';

// Mirrors MODEL_EFFORTS in lane-routing without a backend dependency.
export const BENCHMARK_EFFORTS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;
export type Effort = (typeof BENCHMARK_EFFORTS)[number];
export const STRENGTH_TAGS = [
  'frontend',
  'backend',
  'reasoning',
  'review',
  'testing',
  'research',
  'writing',
  'speed',
  'cost',
] as const;
export type StrengthTag = (typeof STRENGTH_TAGS)[number];

export interface Observation {
  readonly board: string;
  readonly revision: string;
  readonly reference: string;
  readonly row: string;
  readonly licenseId: string;
  readonly asOf: string;
  readonly fetchedAt: string;
  readonly modelId: string;
  readonly effort: Effort | 'unspecified';
  readonly taskKind: OutcomeTaskKind;
  /** Performance rank, best first, with mean occupied rank for ties. */
  readonly rank: number;
  readonly population: number;
  readonly tags: readonly StrengthTag[];
}

export interface SourceDocument {
  readonly schemaVersion: 1;
  readonly name: string;
  readonly rows: readonly Observation[];
}

export type SourceEntry = {
  readonly enabled: boolean;
  readonly weight: number;
} & (
  | { readonly id: 'ptah'; readonly kind: 'packaged' }
  | {
      readonly id: string;
      readonly kind: 'local';
      readonly document: SourceDocument;
    }
);

export interface SourceRegistry {
  readonly version: 1;
  readonly sources: readonly SourceEntry[];
}

export interface RoutingSettings {
  'agentOrchestration.benchmarkSources': SourceRegistry;
  'agentOrchestration.spawnRoutingPolicy': 'off' | 'advise' | 'enforce';
}

export const DEFAULT_BENCHMARK_SOURCES: SourceRegistry = {
  version: 1,
  sources: [{ id: 'ptah', kind: 'packaged', enabled: true, weight: 1 }],
};
