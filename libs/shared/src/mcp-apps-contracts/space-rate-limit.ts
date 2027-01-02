/**
 * Spaces (issue 2016): rate limits for the frame bridge and `ui/open-link`
 * (`implementation-plan.md` 3.4, rules 4 and the `ui/open-link` row).
 * Plain classes with an injectable clock, so the renderer and main can share
 * them and tests need no fake timers.
 */

export interface SpaceTokenBucketOptions {
  readonly ratePerSecond: number;
  readonly burst: number;
  readonly now?: () => number;
}

/** Bridge: 50 messages a second, burst 100. */
export const SPACE_BRIDGE_RATE = { ratePerSecond: 50, burst: 100 } as const;
/** `ui/open-link`: 1 a second, burst 2. */
export const SPACE_OPEN_LINK_RATE = { ratePerSecond: 1, burst: 2 } as const;
/** `ui/message` and `ptah/space/submit-prompt` share it: 1 a second, burst 3. */
export const SPACE_PROMPT_RATE = { ratePerSecond: 1, burst: 3 } as const;
/** More than 1000 dropped messages in 10 seconds tears the frame down. */
export const SPACE_BRIDGE_FLOOD_LIMIT = {
  maxDrops: 1000,
  windowMs: 10_000,
} as const;

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
}

export class SpaceTokenBucket {
  private readonly ratePerMs: number;
  private readonly burst: number;
  private readonly now: () => number;
  private tokens: number;
  private last: number;

  constructor(options: SpaceTokenBucketOptions) {
    assertPositiveFinite(options.ratePerSecond, 'ratePerSecond');
    assertPositiveFinite(options.burst, 'burst');
    this.ratePerMs = options.ratePerSecond / 1000;
    this.burst = options.burst;
    this.now = options.now ?? (() => performance.now());
    this.tokens = options.burst;
    this.last = this.now();
  }

  /** Takes one token. Returns false when the bucket is empty. */
  tryTake(): boolean {
    const now = this.now();
    if (now > this.last) {
      this.tokens = Math.min(
        this.burst,
        this.tokens + (now - this.last) * this.ratePerMs,
      );
    }
    // Also after a step back, so that the refill continues from the new time.
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export interface SpaceFloodMeterOptions {
  readonly maxDrops: number;
  readonly windowMs: number;
  readonly now?: () => number;
}

/** Counts dropped messages in a sliding window. Memory is bounded by `maxDrops + 1`. */
export class SpaceFloodMeter {
  private readonly maxDrops: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly drops: number[] = [];

  constructor(options: SpaceFloodMeterOptions) {
    assertPositiveFinite(options.maxDrops, 'maxDrops');
    assertPositiveFinite(options.windowMs, 'windowMs');
    this.maxDrops = options.maxDrops;
    this.windowMs = options.windowMs;
    this.now = options.now ?? (() => performance.now());
  }

  /** Records one drop. Returns true when the drops in the window exceed the limit. */
  recordDrop(): boolean {
    const now = this.now();
    // A step back must not leave newer times in front of older ones.
    for (let i = this.drops.length - 1; i >= 0 && this.drops[i] > now; i--) {
      this.drops[i] = now;
    }
    while (this.drops.length > 0 && now - this.drops[0] > this.windowMs) {
      this.drops.shift();
    }
    this.drops.push(now);
    if (this.drops.length > this.maxDrops + 1) this.drops.shift();
    return this.drops.length > this.maxDrops;
  }
}
