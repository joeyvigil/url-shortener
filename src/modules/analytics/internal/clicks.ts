// The click pipeline:
//   web:       link.clicked event ──► BullMQ "clicks" queue (in Valkey)
//   worker:    queue ──► Batcher ──► one INSERT per ≤500 clicks
//   scheduler: every minute, clicks ──► daily_stats / daily_referrers
import { Batcher } from "../../../platform/batcher.ts";
import { subscribe } from "../../../platform/events.ts";
import { moduleLogger } from "../../../platform/logger.ts";
import { createQueue, createWorker } from "../../../platform/queue.ts";
import type { LinkClicked } from "../../links/events.ts";
import { referrerHost } from "./referrer.ts";
import { type ClickRow, insertClicks, rollupClicks } from "./repo.ts";

const log = moduleLogger("analytics");

export const CLICKS_QUEUE = "clicks";
const BATCH_MAX_SIZE = 500;
const BATCH_MAX_WAIT_MS = 1_000;

export type Stoppable = { close: () => Promise<void> };

/**
 * Web role: forward every click event into the durable queue.
 *
 * Why not insert into Postgres right here? The queue (a Valkey write, well under a
 * millisecond) absorbs traffic spikes, survives this replica dying, and lets the
 * worker write in efficient batches. If Valkey is down, add() fails fast and that
 * click is lost (logged) — the redirect itself still works.
 */
export function startClickProducer(): Stoppable {
  const queue = createQueue<LinkClicked>(CLICKS_QUEUE);
  subscribe("link.clicked", (event) => queue.add("click", event));
  return { close: () => queue.close() };
}

export function toClickRow(e: LinkClicked): ClickRow {
  return {
    eventId: e.eventId,
    code: e.code,
    at: e.at,
    referrer: referrerHost(e.referrer),
    ua: e.userAgent,
    ipHash: e.ipHash,
  };
}

/**
 * Worker role. BullMQ hands us one job at a time; concurrency lets up to
 * BATCH_MAX_SIZE jobs be "in progress" at once, each waiting in the Batcher. The job
 * only completes after its batch is committed, so nothing is lost on failure.
 */
export function startClickWorker(): Stoppable {
  const batcher = new Batcher<ClickRow>(
    async (rows) => {
      const inserted = await insertClicks(rows);
      log.debug({ batch: rows.length, inserted }, "inserted clicks");
    },
    { maxSize: BATCH_MAX_SIZE, maxWaitMs: BATCH_MAX_WAIT_MS },
  );
  const worker = createWorker<LinkClicked>(
    CLICKS_QUEUE,
    (job) => batcher.add(toClickRow(job.data)),
    { concurrency: BATCH_MAX_SIZE },
  );
  return {
    // Stop taking new jobs, wait for active ones (whose batch flushes within 1s).
    close: async () => {
      await worker.close();
      await batcher.flush();
    },
  };
}

/**
 * Scheduler role. Runs the rollup now and then every intervalMs. Uses setTimeout
 * after each run (not setInterval) so a slow run can never overlap the next one.
 */
export function startRollupScheduler(intervalMs: number): Stoppable {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();

  const tick = async () => {
    try {
      const n = await rollupClicks();
      if (n > 0) log.info({ clicks: n }, "rolled up clicks");
    } catch (err) {
      log.error({ err }, "rollup failed");
    }
    if (!stopped) timer = setTimeout(run, intervalMs);
  };
  const run = () => {
    running = tick();
  };

  run();
  return {
    close: async () => {
      stopped = true;
      clearTimeout(timer);
      await running; // let an in-progress rollup finish its transaction
    },
  };
}
