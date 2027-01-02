import {
  SPACE_BRIDGE_FLOOD_LIMIT,
  SPACE_BRIDGE_RATE,
  SPACE_OPEN_LINK_RATE,
  SPACE_PROMPT_RATE,
  SpaceFloodMeter,
  SpaceTokenBucket,
} from './space-rate-limit';

describe('SpaceTokenBucket', () => {
  it('allows the burst, then refuses until tokens refill', () => {
    let now = 0;
    const bucket = new SpaceTokenBucket({
      ...SPACE_BRIDGE_RATE,
      now: () => now,
    });
    for (let i = 0; i < SPACE_BRIDGE_RATE.burst; i++) {
      expect(bucket.tryTake()).toBe(true);
    }
    expect(bucket.tryTake()).toBe(false);

    now += 20; // 50 a second -> one token each 20 ms
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(false);
  });

  it('never holds more than the burst', () => {
    let now = 0;
    const bucket = new SpaceTokenBucket({
      ...SPACE_OPEN_LINK_RATE,
      now: () => now,
    });
    now += 60_000;
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(false);
  });

  it('does not refill when the clock goes back', () => {
    let now = 1_000;
    const bucket = new SpaceTokenBucket({
      ratePerSecond: 1,
      burst: 1,
      now: () => now,
    });
    expect(bucket.tryTake()).toBe(true);
    now = 0;
    expect(bucket.tryTake()).toBe(false);
  });

  it('refills from the new time after the clock goes back', () => {
    let now = 3_600_000;
    const bucket = new SpaceTokenBucket({
      ratePerSecond: 1,
      burst: 1,
      now: () => now,
    });
    expect(bucket.tryTake()).toBe(true);
    now = 0;
    expect(bucket.tryTake()).toBe(false);
    now = 1_000;
    expect(bucket.tryTake()).toBe(true);
  });

  it('defines SPACE_PROMPT_RATE as 1 a second, burst 3', () => {
    expect(SPACE_PROMPT_RATE).toEqual({ ratePerSecond: 1, burst: 3 });
    let now = 0;
    const bucket = new SpaceTokenBucket({
      ...SPACE_PROMPT_RATE,
      now: () => now,
    });
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(false);
    now += 1_000;
    expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(false);
  });

  it.each([
    { ratePerSecond: 0, burst: 1 },
    { ratePerSecond: 1, burst: 0 },
    { ratePerSecond: Number.NaN, burst: 1 },
    { ratePerSecond: 1, burst: Number.POSITIVE_INFINITY },
  ])('refuses invalid options %p', (options) => {
    expect(() => new SpaceTokenBucket(options)).toThrow();
  });
});

describe('SpaceFloodMeter', () => {
  it('trips only after more than the limit of drops in the window', () => {
    const now = 0;
    const meter = new SpaceFloodMeter({
      ...SPACE_BRIDGE_FLOOD_LIMIT,
      now: () => now,
    });
    for (let i = 0; i < SPACE_BRIDGE_FLOOD_LIMIT.maxDrops; i++) {
      expect(meter.recordDrop()).toBe(false);
    }
    expect(meter.recordDrop()).toBe(true);
  });

  it('forgets drops older than the window', () => {
    let now = 0;
    const meter = new SpaceFloodMeter({
      maxDrops: 2,
      windowMs: 1_000,
      now: () => now,
    });
    meter.recordDrop();
    meter.recordDrop();
    now = 1_001;
    expect(meter.recordDrop()).toBe(false);
  });

  it('expires drops after the clock goes back', () => {
    let now = 1_000;
    const meter = new SpaceFloodMeter({
      maxDrops: 2,
      windowMs: 1_000,
      now: () => now,
    });
    meter.recordDrop();
    now = 0;
    meter.recordDrop();
    now = 1_500;
    expect(meter.recordDrop()).toBe(false);
  });
});
