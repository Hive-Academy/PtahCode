import 'reflect-metadata';
import { PrReconcileScanStatusHolder } from './pr-reconcile-scan-status';

describe('PrReconcileScanStatusHolder', () => {
  it('returns null for a root that has not been scanned', () => {
    expect(new PrReconcileScanStatusHolder().get('/repo')).toBeNull();
  });

  it('keeps the latest scan per normalized root', () => {
    const holder = new PrReconcileScanStatusHolder();
    holder.record('/repo', { 'no-branch': 2 }, 100);
    holder.record('/repo/', { 'no-session-link': 1 }, 200);
    holder.record('/other', { 'invalid-frontmatter': 3 }, 300);

    expect(holder.get('/repo')).toEqual({ at: 200, skipped: { 'no-session-link': 1 } });
    expect(holder.get('/other')).toEqual({ at: 300, skipped: { 'invalid-frontmatter': 3 } });
  });

  it('copies counts in and out so callers cannot change stored state', () => {
    const holder = new PrReconcileScanStatusHolder();
    const skipped: Record<string, number> = { 'no-branch': 1 };
    holder.record('/repo', skipped, 1);
    skipped['no-branch'] = 9;
    const read = holder.get('/repo');
    (read?.skipped as Record<string, number>)['no-branch'] = 7;
    expect(holder.get('/repo')?.skipped).toEqual({ 'no-branch': 1 });
  });
});
