import { setTimeout as sleep } from 'node:timers/promises';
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
  const controller = new AbortController();
  async function loop() {
    while (!controller.signal.aborted) {
      let wait = 200;
      try {
        if (await dispatchOne(db, radius)) continue;
      } catch (err) {
        log.error({ err }, 'Dispatch transaction rolled back');
        wait = 1000;
      }
      await sleep(wait, undefined, { signal: controller.signal }).catch(() => {});
    }
  }
  const running = Promise.all(Array.from({ length: count }, loop));
  return async () => {
    controller.abort();
    await running;
  };
}
