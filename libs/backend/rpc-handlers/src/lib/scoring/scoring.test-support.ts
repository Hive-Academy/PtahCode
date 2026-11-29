import { appendFileSync } from 'node:fs';

// task-description.md, Scoring (context.md:15-22,41-86 and decisions.md:34-43).
export const SCORING_BASELINES = {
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
  8: {
    metric: 'Routing text added to a reminded turn',
    baseline: 'Cap 600 characters; no lane list or roster',
    target: 'At most 600 characters, complete and untruncated',
  },
  11: {
    metric: 'Full gate trace added to a turn',
    baseline: 'Gate result for 8 phases is about 25,000 tokens',
    target: '0 full traces; reminder only',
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
