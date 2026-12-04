export type CodexLaneCredentialStatus =
  'fresh' | 'stale' | 'missing' | 'unreadable';

export interface CodexLaneCredentialProbe {
  check(home?: string): Promise<CodexLaneCredentialStatus>;
}
