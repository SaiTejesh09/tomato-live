import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'pg';
import { tx } from './db.js';

// A latitude-dependent bounding box avoids sorting every rider in the city.
// At the date line or either pole use all longitudes and retain the exact check.
function bounds(x: number, y: number, meters: number) {
  const dy = meters / 111190;
  const edge = Math.min(90, Math.abs(y) + dy);
  const dx = dy / Math.cos((edge * Math.PI) / 180);
  const wrap = Math.abs(x) + dx >= 180;
  return [wrap ? -180 : x - dx, y - dy, wrap ? 180 : x + dx, y + dy];
}

export async function dispatchOne(db: Pool, maxRadius: number) {
  return tx(db, async (c) => {
    // The order is the first lock on every write path including accept and cancel.
    const {
      rows: [job],
    } = await c.query(`
      SELECT o.id, o.status, o.rider_id, o.pickup, o.demo_id, j.misses
      FROM dispatch_jobs j
      JOIN orders o ON j.order_id=o.id
      WHERE j.run_at <= statement_timestamp()
      ORDER BY j.run_at, j.order_id LIMIT 1 FOR UPDATE OF o,j SKIP LOCKED`);
    if (!job) return false;
    if (job.status !== 'READY' || job.rider_id) {
      await c.query('DELETE FROM dispatch_jobs WHERE order_id=$1', [job.id]);
      return true;
    }
    const { x, y } = job.pickup;
    // Release any expired slot and decide how far to search in one round trip.
    // Stop counting at ten due jobs in this neighborhood and dispatch pool.
    const {
      rows: [{ wide }],
    } = await c.query(
      `WITH expired AS (
      UPDATE offers SET state='EXPIRED' WHERE order_id=$1 AND state='OPEN'
        AND expires_at<=clock_timestamp() RETURNING id)
      SELECT $2::boolean OR EXISTS(SELECT FROM expired) OR EXISTS(
        SELECT FROM dispatch_jobs j JOIN orders o ON j.order_id=o.id
        WHERE j.run_at<=statement_timestamp() AND o.demo_id IS NOT DISTINCT FROM $3::uuid
          AND meters(o.pickup,point($4,$5))<=$6 LIMIT 1 OFFSET 9) AS wide`,
      [job.id, Boolean(job.misses || maxRadius <= 2000), job.demo_id, x, y, maxRadius],
    );
    const radius = wide ? maxRadius : Math.min(2000, maxRadius);
    const {
      rows: [rider],
    } = await c.query(
      `
      WITH history AS (
        SELECT rider_id, max(expires_at) AS last_offer FROM offers WHERE order_id=$8 GROUP BY rider_id)
      SELECT r.id FROM positions p JOIN riders r ON p.rider_id=r.id
      LEFT JOIN history h ON h.rider_id=r.id
      WHERE p.pos <@ box(point($1,$2),point($3,$4))
        AND r.demo_id IS NOT DISTINCT FROM $9::uuid
        AND p.seen_at > statement_timestamp() - interval '60 seconds'
        AND r.reserved < r.capacity AND meters(point($5,$6),p.pos) <= $7
        AND (h.last_offer IS NULL OR h.last_offer<=statement_timestamp()-interval '30 seconds')
      ORDER BY h.last_offer ASC NULLS FIRST, meters(point($5,$6),p.pos), r.id
      LIMIT 1 FOR UPDATE OF r SKIP LOCKED`,
      [...bounds(x, y, radius), x, y, radius, job.id, job.demo_id],
    );
    if (rider) {
      // Never round-trip the deadline through JS (Postgres keeps microseconds).
      await c.query(
        `WITH offer AS (
        INSERT INTO offers(order_id,rider_id) VALUES($1,$2) RETURNING expires_at)
        UPDATE dispatch_jobs SET run_at=offer.expires_at, misses=0 FROM offer WHERE order_id=$1`,
        [job.id, rider.id],
      );
    } else {
      await c.query(
        `UPDATE dispatch_jobs SET misses=misses+1,
        run_at=clock_timestamp() + least(misses+1,4) * interval '500 milliseconds'
        WHERE order_id=$1`,
        [job.id],
      );
    }
    return true;
  });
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
