export interface IntervalJobOptions {
  run: (now: Date) => Promise<void>;
  /** Called when a run throws; the job goes on with the next tick. */
  onError: (err: unknown) => void;
  intervalMs: number;
  now?: () => Date;
}

/**
 * Runs `run` once at start and then every `intervalMs`. A run that is still going when the next
 * tick fires makes that tick a no-op (no pile-up), and a failing run is reported and retried on the
 * next tick instead of stopping the job.
 */
export class IntervalJob {
  private timer: ReturnType<typeof setInterval> | undefined;
  private inFlight: Promise<void> | undefined;
  private readonly now: () => Date;

  constructor(private readonly options: IntervalJobOptions) {
    this.now = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.options.intervalMs);
  }

  /** Stop ticking and wait for a run that is in progress. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  /** Resolves when no run is in progress (handy in tests). */
  async whenIdle(): Promise<void> {
    await this.inFlight;
  }

  /** One run, skipped if the previous one has not finished. Never rejects. */
  tick(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.run().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async run(): Promise<void> {
    try {
      await this.options.run(this.now());
    } catch (err) {
      this.options.onError(err);
    }
  }
}
