import type {
  BackgroundHostFacts,
  NormalizedProviderFacts,
} from '../../providers/background-admission';
import type {
  BackgroundRole,
  BackgroundRoleCell,
  MatrixCell,
} from '../../providers/background-role-matrix';

export interface BackgroundEligibilityCell {
  readonly cell: MatrixCell;
  readonly host: BackgroundHostFacts;
}

export interface InheritedBackgroundTarget {
  readonly providerId: string;
  readonly model: string | null;
  readonly rejectedModel?: string;
  readonly modelSource: 'pin' | 'tier' | 'workspace' | 'runtime-default';
}

/**
 * Facts and each role's cells are keyed by connection id. The anthropic and
 * claude-cli entries share a matrix definition but have independent evidence.
 */
export interface BackgroundEligibilityResult {
  readonly cells: Readonly<
    Record<BackgroundRoleCell, Readonly<Partial<Record<string, BackgroundEligibilityCell>>>>
  >;
  readonly facts: Readonly<Partial<Record<string, NormalizedProviderFacts>>>;
  readonly roleCells: Readonly<Record<BackgroundRole, readonly BackgroundRoleCell[]>>;
  readonly inherited: Readonly<Record<BackgroundRole, InheritedBackgroundTarget | null>>;
}
