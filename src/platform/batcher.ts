/**
 * Collects items and hands them to `flush` in groups: when `maxSize` items have
 * arrived, or `maxWaitMs` after the first item of a batch — whichever comes first.
 *
 * Why batch? Each INSERT has a fixed cost: a network round trip, parsing, planning,
 * and a commit that waits for the write-ahead log to hit disk (fsync). Inserting
 * 500 rows in one statement pays that cost once instead of 500 times, so throughput
 * goes up by orders of magnitude. The price is up to `maxWaitMs` of extra latency,
 * which nobody notices for click analytics.
 *
 * `add()` returns a promise that settles when the item's batch has been flushed
 * (or failed). The worker awaits it, so a queue job is only marked done once its
 * row is really in Postgres — if the insert fails, the jobs are retried.
 */
export class Batcher<T> {
  private items: { item: T; resolve: () => void; reject: (err: unknown) => void }[] = [];
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly flushFn: (items: T[]) => Promise<void>,
    private readonly opts: { maxSize: number; maxWaitMs: number },
  ) {}

  add(item: T): Promise<void> {
    return new Promise((resolve, reject) => {
      this.items.push({ item, resolve, reject });
      if (this.items.length >= this.opts.maxSize) {
        void this.flush();
      } else if (!this.timer) {
        this.timer = setTimeout(() => void this.flush(), this.opts.maxWaitMs);
      }
    });
  }

  /** Flush whatever is buffered now. Also used on shutdown. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.items.splice(0, this.items.length);
    if (batch.length === 0) return;
    try {
      await this.flushFn(batch.map((b) => b.item));
      for (const b of batch) b.resolve();
    } catch (err) {
      for (const b of batch) b.reject(err);
    }
  }

  get size(): number {
    return this.items.length;
  }
}
