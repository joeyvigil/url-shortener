import { type JobsOptions, type Processor, Queue, Worker } from "bullmq";
import { config } from "./config.ts";
import { moduleLogger } from "./logger.ts";

const log = moduleLogger("queue");

// Sensible defaults for every job:
// - removeOnComplete: finished jobs are deleted. Otherwise every click would stay in
//   Valkey forever, and with `noeviction` Valkey would eventually refuse all writes.
// - attempts + backoff: transient failures (e.g. Postgres restarting) are retried
//   after 1s, 2s, 4s, 8s... instead of losing the job.
// - failed jobs are kept (last 1000) so you can inspect what went wrong.
const DEFAULT_JOB_OPTIONS: JobsOptions = {
  removeOnComplete: true,
  removeOnFail: { count: 1000 },
  attempts: 5,
  backoff: { type: "exponential", delay: 1_000 },
};

/**
 * A producer, used on the web role. enableOfflineQueue: false means that if Valkey is
 * unreachable, add() fails immediately instead of buffering in memory and hanging —
 * the caller (a redirect) has to stay fast either way.
 */
export function createQueue<T>(name: string): Queue<T> {
  const queue = new Queue<T>(name, {
    connection: { url: config.VALKEY_URL, enableOfflineQueue: false },
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });
  queue.on("error", (err) => log.warn({ err: err.message, queue: name }, "queue error"));
  return queue;
}

/**
 * A consumer, used on the worker role. Workers use blocking commands and must wait
 * out Valkey outages rather than give up, hence maxRetriesPerRequest: null.
 */
export function createWorker<T>(
  name: string,
  processor: Processor<T>,
  opts: { concurrency: number },
): Worker<T> {
  const worker = new Worker<T>(name, processor, {
    connection: { url: config.VALKEY_URL, maxRetriesPerRequest: null },
    concurrency: opts.concurrency,
  });
  worker.on("error", (err) => log.warn({ err: err.message, queue: name }, "worker error"));
  worker.on("failed", (job, err) =>
    log.warn(
      { err: err.message, queue: name, jobId: job?.id, attempt: job?.attemptsMade },
      "job failed",
    ),
  );
  return worker;
}
