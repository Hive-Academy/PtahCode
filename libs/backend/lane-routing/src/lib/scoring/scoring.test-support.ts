import { appendFileSync } from 'node:fs';

// task-description.md, Scoring (context.md:15-22,41-86 and decisions.md:34-43).
export const SCORING_BASELINES = {
  1: {
    metric: 'Successful spawns with complete routed facts',
    baseline: '0 of 105',
    target: '100%',
  },
  2: {
    metric: 'Admitting-turn spawns with complete facts through R1 or R2',
    baseline: '0 of 105',
    target: '100%',
  },
  3: {
    metric: 'Eligible cold or unknown results that queue a reminder',
    baseline: '0',
    target: '100%',
  },
  4: {
    metric: 'Reminders with lane list and executor roster',
    baseline: '0 of 2 recent reminders',
    target: '100%',
  },
  5: {
    metric: 'At-limit lane chosen or shown as runner-up',
    baseline: 'grok ranked second, total 71',
    target: '0',
  },
  6: {
    metric: 'Fresh seed rows matching an installed lane',
    baseline: '0',
    target: 'At least 2 families when evidence supports 2; otherwise all evidenced families plus a reported gap',
  },
  7: {
    metric: 'Seed values with complete cited provenance',
    baseline: 'Existing row is stale and unmatched',
    target: '100%, with 0 inferred values',
  },
  8: {
    metric: 'Routing text added to a reminded turn',
    baseline: 'Cap 600 characters; no lane list or roster',
    target: 'At most 600 characters, complete and untruncated',
  },
  9: {
    metric: 'Decision-model requests for automatic spawn routing',
    baseline: 'Path absent',
    target: '0',
  },
  10: {
    metric: 'POST requests while an Ollama model is not resident',
    baseline: '17 local requests in one day',
    target: '0 when request budget is shorter than 60,000 ms, local or remote',
  },
  11: {
    metric: 'Full gate trace added to a turn',
    baseline: 'Gate result for 8 phases is about 25,000 tokens',
    target: '0 full traces; reminder only',
  },
  12: {
    metric: 'Route spawns with session classification and proposal record',
    baseline: 'No record exists',
    target: '100%, including explicit null proposal fields',
  },
} as const;

interface Metric {
  id: keyof typeof SCORING_BASELINES;
  metric: string;
  baseline: string;
  target: string;
  value: number | string;
  pass: boolean;
}

export function recordMetric(row: Metric): void {
  const file = process.env['PTAH_SCORING_OUT'];
  if (file) appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
}
