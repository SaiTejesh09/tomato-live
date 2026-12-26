import { travelTime, type Movement } from './traffic.js';
import type { Pool } from 'pg';
import { coordinates, type Point, type Order } from './contracts.js';

type Stop = {
  order_id: string;
  action: 'pickup' | 'dropoff';
  location: ReturnType<typeof coordinates>;
  eta_seconds: number;
  traffic_adjustment_seconds: number;
  eta_basis: 'local_traffic' | 'recent_pings' | 'typical_speed';
};
type Trip = Pick<Order, 'id' | 'pickup' | 'dropoff' | 'status'>;
const rad = Math.PI / 180;
function distance(a: Point, b: Point) {
  const h =
    Math.sin(((a.y - b.y) * rad) / 2) ** 2 +
    Math.cos(a.y * rad) * Math.cos(b.y * rad) * Math.sin(((a.x - b.x) * rad) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

// Search all precedence-respecting routes for two deliveries (at most six).
// For larger loads keep planning bounded by taking the nearest feasible stop.
export function plan(origin: Point, trips: Trip[], speedMps?: number | null, flow: Movement[] = []) {
  const speed = speedMps ?? 5.56;
  let best: Stop[] = [];
  let minimum = Infinity;
  const exact = trips.length <= 2;
  function visit(from: Point, pending: Trip[], elapsed: number, path: Stop[]) {
    if (elapsed >= minimum) return;
    if (!pending.length) {
      best = path;
      minimum = elapsed;
      return;
    }
    const options = pending
      .map((t) => {
        const pickup = t.status === 'READY';
        const to = pickup ? t.pickup : t.dropoff;
        const travel = travelTime(from, to, distance(from, to), speed, flow);
        const seconds = travel.seconds + (pickup ? 90 : 30);
        return { t, to, pickup, seconds, travel };
      })
      .sort((a, b) => a.seconds - b.seconds);
    for (const { t, to, pickup, seconds, travel } of options) {
      const rest = pending.filter((o) => o !== t);
      if (pickup) rest.push({ ...t, status: 'PICKED_UP' });
      visit(to, rest, elapsed + seconds, [
        ...path,
        {
          order_id: t.id,
          action: pickup ? 'pickup' : 'dropoff',
          location: coordinates(to),
          eta_seconds: elapsed + seconds,
          traffic_adjustment_seconds: (path.at(-1)?.traffic_adjustment_seconds ?? 0) + travel.adjustment,
          eta_basis:
            travel.observed || path.at(-1)?.eta_basis === 'local_traffic'
              ? 'local_traffic'
              : speedMps
                ? 'recent_pings'
                : 'typical_speed',
        },
      ]);
      if (!exact) break;
    }
  }
  visit(origin, trips, 0, []);
  return best;
}
export async function routeFor(db: Pool, id: string) {
  const { rows } = await db.query<Trip & { pos: Point; speed_mps: number | null; flow: Movement[] }>(
    `SELECT o.id,o.pickup,o.dropoff,o.status,p.pos,p.speed_mps,nearby_flow(p.rider_id,p.pos) flow
    FROM orders o JOIN positions p ON p.rider_id=o.rider_id
    WHERE o.rider_id=$1 AND o.status IN ('READY','PICKED_UP') ORDER BY o.assigned_at,o.id`,
    [id],
  );
  return rows.length ? plan(rows[0].pos, rows, rows[0].speed_mps, rows[0].flow) : [];
}
