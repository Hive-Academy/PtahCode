export interface Gate01Candidate<Job> {
  readonly hash: string;
  readonly job: Job;
}

type GateBudget = 0 | 1;
type Revision<Job> = Gate01Candidate<Job> & { readonly budget: GateBudget };
type Invocation<Job, Result> = {
  readonly revision: Revision<Job>;
  readonly generation: number;
  outcome?: { result: Result } | { error: unknown };
};

interface Gate01Ports<Job, Result> {
  enabled(): boolean;
  invoke(job: Job, budget: GateBudget): Promise<Result>;
  publish(result: Result, job: Job): void;
  report(reason: 'duplicate' | 'superseded' | 'failed', error?: unknown): void;
}

/** Per-tab admission and invocation scheduling. Reminder lifetime belongs to the consumer. */
export class Gate01Runner<Job, Result> {
  private readonly reserved = new Set<string>();
  private readonly holds = new Set<number>();
  private chain = Promise.resolve();
  private nextAdmission = 0;
  private generation = 0;
  private ended = false;
  private pending: Revision<Job> | undefined;
  private invocation: Invocation<Job, Result> | undefined;

  constructor(private readonly ports: Gate01Ports<Job, Result>) {}

  get blocksPreflight(): boolean {
    return this.holds.size !== 0 || this.pending !== undefined ||
      this.invocation?.generation === this.generation;
  }

  admit(
    resolve: () => Promise<Gate01Candidate<Job> | null>,
    preflightInFlight: boolean,
  ): void {
    if (!this.isCurrent(this.generation)) return;
    const id = ++this.nextAdmission;
    const generation = this.generation;
    const budget = preflightInFlight ? 0 : 1;
    this.holds.add(id);
    this.chain = this.chain.then(async () => {
      try {
        if (!this.isCurrent(generation)) return;
        const candidate = await resolve();
        if (!candidate || !this.isCurrent(generation)) return;
        if (this.reserved.has(candidate.hash)) {
          this.ports.report('duplicate');
          return;
        }
        this.reserved.add(candidate.hash);
        const revision: Revision<Job> = { ...candidate, budget };
        if (!this.invocation && !this.pending) {
          this.start(revision);
          return;
        }
        if (this.pending) this.ports.report('superseded');
        this.pending = revision;
      } catch (error) {
        if (this.isCurrent(generation)) this.ports.report('failed', error);
      } finally {
        this.holds.delete(id);
        this.advance();
      }
    });
  }

  reset(): void {
    this.generation++;
    this.pending = undefined;
    this.holds.clear();
    this.chain = Promise.resolve();
    // A completed result can be discarded immediately. An outstanding call
    // still owns the physical invocation slot until its promise settles.
    if (this.invocation?.outcome) this.invocation = undefined;
  }

  endSession(): void {
    this.ended = true;
    this.reset();
    this.reserved.clear();
  }

  private isCurrent(generation: number): boolean {
    return !this.ended && this.generation === generation && this.ports.enabled();
  }

  private advance(): void {
    if (this.holds.size) return;
    const active = this.invocation;
    if (active) {
      if (!active.outcome) return;
      this.invocation = undefined;
      if (this.isCurrent(active.generation)) this.complete(active, active.outcome);
    }
    if (!this.pending || !this.isCurrent(this.generation)) return;
    const revision = this.pending;
    this.pending = undefined;
    this.start(revision);
  }

  private start(revision: Revision<Job>): void {
    const invocation = { revision, generation: this.generation };
    this.invocation = invocation;
    void this.run(invocation);
  }

  private complete(
    active: Invocation<Job, Result>,
    outcome: NonNullable<Invocation<Job, Result>['outcome']>,
  ): void {
    if (this.pending) {
      this.ports.report('superseded');
      return;
    }
    if ('error' in outcome) {
      this.ports.report('failed', outcome.error);
      return;
    }
    try {
      this.ports.publish(outcome.result, active.revision.job);
    } catch (error) {
      this.ports.report('failed', error);
    }
  }

  private async run(invocation: Invocation<Job, Result>): Promise<void> {
    try {
      const { job, budget } = invocation.revision;
      invocation.outcome = { result: await this.ports.invoke(job, budget) };
    } catch (error) {
      invocation.outcome = { error };
    }
    this.advance();
  }
}
