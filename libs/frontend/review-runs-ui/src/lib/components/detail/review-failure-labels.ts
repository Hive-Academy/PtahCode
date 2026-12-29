import type { ReviewRun } from '@ptah-extension/review-contracts';

type Failure = NonNullable<ReviewRun['failure']>;
export const FAILURE_CODE_LABELS: Record<Failure['code'], string> = {
  'checkout-missing': 'Checkout missing', 'head-missing': 'Head commit missing', 'git-timeout': 'Git timed out',
  'git-output-limit': 'Git output limit reached',
  'git-failed': 'Git command failed', 'command-scope': 'Command outside allowed scope', 'github-auth': 'GitHub authentication failed',
  'github-rate-limit': 'GitHub rate limit reached', 'github-http': 'GitHub request failed', 'diff-too-large': 'Diff too large',
  'publication-blocked': 'Publication blocked', 'lane-unavailable': 'No lane available', 'lane-timeout': 'Lane timed out',
  'lane-failed': 'Lane failed', 'prompt-too-large': 'Prompt too large', 'schema-invalid': 'Output format invalid',
  persistence: 'Results could not be saved', unknown: 'Unknown failure',
};
export const FAILURE_STAGE_LABELS: Record<Failure['stage'], string> = {
  discovery: 'Discovery', context: 'Context', lanes: 'Lanes', verification: 'Verification', publication: 'Publication', other: 'Review',
};
