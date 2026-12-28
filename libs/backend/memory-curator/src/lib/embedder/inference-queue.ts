export interface InferenceRequest {
  readonly interactive: boolean;
  readonly cancelled: () => boolean;
  readonly expiresAtMs?: number;
}

interface Unit {
  request: InferenceRequest;
  run: () => Promise<void>;
  reject: (error: Error) => void;
}

const MAX_INTERACTIVE_BURST = 4;

/** Why a unit that has not started must not run, if there is a reason. */
function staleReason(request: InferenceRequest): string | undefined {
  if (request.cancelled()) return 'Inference cancelled';
  return request.expiresAtMs !== undefined && Date.now() >= request.expiresAtMs
    ? 'Inference deadline exceeded'
    : undefined;
}

export class InferenceQueue {
  private readonly interactive: Unit[] = [];
  private readonly background: Unit[] = [];
  private burst = 0;
  private active?: Promise<void>;

  enqueue<T>(request: InferenceRequest, call: () => Promise<T>): Promise<T> {
    // An earlier batch can finish after disposal cleared the queue.
    if (request.cancelled()) return Promise.reject(new Error('Inference cancelled'));
    return new Promise<T>((resolve, reject) => {
      const queue = request.interactive ? this.interactive : this.background;
      queue.push({
        request,
        run: async () => resolve(await call()),
        reject,
      });
      this.dispatch();
    });
  }

  cancelPending(): Promise<void> {
    for (const queue of [this.interactive, this.background]) {
      for (const unit of queue.splice(0)) {
        unit.reject(new Error('Inference cancelled'));
      }
    }
    this.burst = 0;
    return this.active ?? Promise.resolve();
  }

  /** Stale units must neither hold their texts nor count as waiting work. */
  private dropStaleBackground(): void {
    for (let i = this.background.length - 1; i >= 0; i--) {
      const stale = staleReason(this.background[i].request);
      if (stale) this.background.splice(i, 1)[0].reject(new Error(stale));
    }
    if (!this.background.length) this.burst = 0;
  }

  private dispatch(): void {
    if (this.active) return;
    this.dropStaleBackground();
    while (this.interactive.length || this.background.length) {
      const preferBackground = this.burst >= MAX_INTERACTIVE_BURST;
      const unit = preferBackground
        ? this.background.shift() ?? this.interactive.shift()
        : this.interactive.shift() ?? this.background.shift();
      if (!unit) return;
      const { request } = unit;
      const stale = staleReason(request);
      if (stale) {
        unit.reject(new Error(stale));
        continue;
      }
      // Only interactive units that overtake waiting background work count.
      const overtakes = request.interactive && this.background.length > 0;
      this.burst = overtakes ? this.burst + 1 : 0;
      this.active = unit
        .run()
        .catch(unit.reject)
        .finally(() => {
          this.active = undefined;
          this.dispatch();
        });
      return;
    }
  }
}
