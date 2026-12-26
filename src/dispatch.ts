import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'pg';

// One autocommitted statement per attempt, even on an empty queue.
// The current atomic claim and reservation logic is defined in db/004.sql.
export async function dispatchOne(db: Pool, maxRadius: number): Promise<boolean> {
  const { rows } = await db.query<{ worked: boolean }>('SELECT dispatch_next($1) AS worked', [
    maxRadius,
  ]);
  return rows[0].worked;
}

export function startWorkers(db: Pool, radius: number, count: number, log: FastifyBaseLogger) {
  // A READY commit wakes the local workers immediately. Keep polling while
  // there are pending retries, then park the queue until the next commit.
  let stopped = false;
  let signal = 0;
  const waiters = new Set<() => void>();
  function wake() {
    signal++;
    for (const release of waiters) release();
  }
  function park(ms: number) {
    return new Promise<void>((resolve) => {
      const release = () => {
        clearTimeout(timer);
        waiters.delete(release);
        resolve();
      };
      const timer = setTimeout(release, ms);
      timer.unref();
      waiters.add(release);
    });
  }
  async function loop() {
    while (!stopped) {
      const seq = signal;
      try {
        if (await dispatchOne(db, radius)) continue;
        const { rows } = await db.query('SELECT 1 FROM dispatch_jobs LIMIT 1');
        if (!stopped && seq === signal) await park(rows.length ? 200 : 3600000);
      } catch (err) {
        log.error({ err }, 'Dispatch transaction rolled back');
        if (!stopped) await park(1000);
      }
    }
  }
  const running = Promise.all(Array.from({ length: count }, loop));
  return {
    wake,
    stop: async () => {
      stopped = true;
      wake();
      await running;
    },
  };
}
