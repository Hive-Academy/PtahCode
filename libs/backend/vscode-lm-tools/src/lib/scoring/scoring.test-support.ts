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
  5: {
    metric: 'At-limit lane chosen or shown as runner-up',
    baseline: 'grok ranked second, total 71',
    target: '0',
  },
  9: {
    metric: 'Decision-model requests for automatic spawn routing',
    baseline: 'Path absent',
    target: '0',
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
