import { ReviewLaneAdmissionService, type IReviewLaneClock } from './review-lane-admission.service';

const clock: IReviewLaneClock = { now: () => 0, setTimeout, clearTimeout };

describe('ReviewLaneAdmissionService', () => {
  it('reserves one operator slot and caps review concurrency at three', () => {
    const admission = new ReviewLaneAdmissionService(clock);
    expect(admission.acquire('a', 100, 1, 6)).toMatchObject({ status: 'partial', reason: 'operator-reserve' });
    const leases = [0, 1, 2].map(() => admission.acquire('a', 100, 10, 6));
    expect(leases.map((lease) => lease.status)).toEqual(['admitted', 'admitted', 'admitted']);
    expect(admission.acquire('b', 100, 10, 6)).toMatchObject({ status: 'partial', reason: 'review-capacity' });
    leases.forEach((lease) => { if (lease.status === 'admitted') lease.release(); });
  });

  it('refunds once without freeing another PR to use an occupied slot', () => {
    const admission = new ReviewLaneAdmissionService(clock);
    const reserve = (key: string) => admission.acquire(key, 100, 2, 1);
    const first = reserve('a');
    if (first.status !== 'admitted') throw new Error('expected admission');
    first.settle(false);
    first.settle(false);
    expect(reserve('b')).toMatchObject({ reason: 'review-capacity' });
    first.release();
    const retry = reserve('a');
    if (retry.status !== 'admitted') throw new Error('expected refunded budget');
    first.release();
    expect(reserve('b')).toMatchObject({ reason: 'review-capacity' });
    retry.settle(true);
    retry.settle(false);
    retry.release();
    expect(reserve('a')).toMatchObject({ reason: 'budget' });
    expect(reserve('b').status).toBe('admitted');
  });

  it('caps each PR at six launches and rejects expired deadlines', () => {
    const admission = new ReviewLaneAdmissionService(clock);
    for (let i = 0; i < 6; i++) {
      const lease = admission.acquire('a', 100, 5, 6);
      expect(lease.status).toBe('admitted');
      if (lease.status === 'admitted') lease.release();
    }
    expect(admission.acquire('a', 100, 5, 6)).toMatchObject({ status: 'partial', reason: 'budget' });
    expect(admission.acquire('b', 0, 5, 6)).toMatchObject({ status: 'partial', reason: 'deadline' });
  });
  it('uses the saved per-PR cap and does not count rejected admission', () => {
    const admission = new ReviewLaneAdmissionService(clock);
    const first = admission.acquire('a', 100, 5, 1);
    expect(first.status).toBe('admitted');
    if (first.status === 'admitted') first.release();
    expect(admission.acquire('a', 100, 5, 1)).toMatchObject({ status: 'partial', reason: 'budget' });
    expect(admission.acquire('b', 0, 5, 1)).toMatchObject({ status: 'partial', reason: 'deadline' });
    expect(admission.acquire('b', 100, 5, 1).status).toBe('admitted');
  });
});
