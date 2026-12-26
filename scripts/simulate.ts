import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

type Actor = { id: string; token: string; capacity: number };
type Offer = { offer_id: string; order_id: string };
type Load = { id: string; rider: Actor; due: number };
const count = Number(process.env.ORDERS ?? 200);
const riderCount = Number(process.env.RIDERS ?? 100);
const secret = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';
const near = { lat: 12.9716, lng: 77.5946 };
let base = (process.env.BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
let requests = 0;
const firstOffers: number[] = [];

async function call(path: string, actor?: Actor, body?: unknown, extra: Record<string, string> = {}) {
  requests++;
  const res = await fetch(base + '/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(actor ? { authorization: 'Bearer ' + actor.token } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...extra,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error(path + ' returned ' + res.status + ' ' + (await res.text()).slice(0, 250));
  const timing = res.headers.get('server-timing')?.match(/first-offer;dur=(\d+)/);
  if (timing) firstOffers.push(Number(timing[1]));
  return res.json() as Promise<any>;
}
async function parallel<T>(items: T[], fn: (item: T, i: number) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(24, items.length) }, async () => {
      while (i < items.length) {
        const n = i++;
        await fn(items[n], n);
      }
    }),
  );
}
const status = (id: string, a: Actor, status: string) => call('orders/' + id + '/status', a, { status });
async function run() {
  assert.ok([count, riderCount].every((n) => Number.isInteger(n) && n > 0 && n <= 1000));
  const start = Date.now();
  const {
    riders,
    customers,
    restaurants,
  }: { riders: Actor[]; customers: Actor[]; restaurants: Actor[] } = await call(
    'eval/actors',
    undefined,
    { riders: riderCount, restaurants: 10, customers: count, near, rider_capacity: 2 },
  );
  const ready = new Map<string, number>();
  const assigned = new Map<string, string>();
  const active = new Map<string, Load>();
  const completed = new Set<string>();
  const latency: number[] = [];
  let high = 0,
    round = 0;
  async function move() {
    await parallel(riders, async (r, i) => {
      const angle = (2 * Math.PI * i) / riderCount + 0.15 * round;
      await call('riders/' + r.id + '/location', r, {
        lat: near.lat + 0.002 * Math.cos(angle),
        lng: near.lng + 0.002 * Math.sin(angle),
      });
    });
    round++;
  }
  await move();
  // Movement must not wait on a slow delivery or a full round of offer polling.
  const controller = new AbortController();
  async function heartbeat() {
    while (!controller.signal.aborted) {
      await sleep(5000, undefined, { signal: controller.signal }).catch(() => {});
      if (!controller.signal.aborted) await move();
    }
  }
  const orders = parallel(customers, async (c, i) => {
    const restaurant = restaurants[i % restaurants.length];
    const o = await call(
      'orders',
      c,
      {
        restaurant_id: restaurant.id,
        total: 500 + i,
        delivery_location: { lat: near.lat + 0.006, lng: near.lng + 0.003 * Math.sin(i) },
      },
      { 'Idempotency-Key': randomUUID() },
    );
    const t = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      id: randomUUID(),
      type: 'payment.succeeded',
      data: { order_id: o.id, amount: o.total },
    });
    const signature = createHmac('sha256', secret)
      .update(t + '.' + body)
      .digest('hex');
    await call('payments/webhook', undefined, body, { 'X-Signature': `t=${t},v1=${signature}` });
    await status(o.id, restaurant, 'ACCEPTED');
    ready.set(o.id, Date.now());
    await status(o.id, restaurant, 'READY');
  });
  async function deliveries() {
    while (completed.size < count) {
      if (Date.now() - start > 120000)
        throw Error('Exceeded two minutes at ' + completed.size + ' deliveries');
      const due = [...active.values()].filter((load) => load.due <= Date.now());
      await parallel(due, async ({ id, rider }) => {
        const result = await status(id, rider, 'DELIVERED');
        assert.equal(result.rider_id, rider.id);
        assert.equal(result.status, 'DELIVERED');
        completed.add(id);
        active.delete(id);
      });
      await parallel(riders, async (rider) => {
        const { offers }: { offers: Offer[] } = await call('riders/' + rider.id + '/offers', rider);
        const onboard = [...active.values()].filter((load) => load.rider.id === rider.id).length;
        assert.ok(onboard + offers.length <= rider.capacity, 'Capacity violated for ' + rider.id);
        high = Math.max(high, onboard + offers.length);
        await Promise.all(
          offers.map(async (offer) => {
            const id = offer.order_id;
            if (!ready.has(id)) throw Error('Unexpected order. Use a clean evaluation database.');
            assert.ok(!assigned.has(id), 'Duplicate assignment for ' + id);
            assigned.set(id, rider.id);
            const result = await call(
              'riders/' + rider.id + '/offers/' + offer.offer_id + '/accept',
              rider,
              {},
            );
            assert.equal(result.rider_id, rider.id);
            assert.equal(result.id, id);
            latency.push(Date.now() - ready.get(id)!);
            await status(id, rider, 'PICKED_UP');
            active.set(id, { id, rider, due: Date.now() + 5500 });
          }),
        );
      });
      await sleep(300);
    }
  }
  try {
    await Promise.all([
      Promise.all([orders, deliveries()]).finally(() => controller.abort()),
      heartbeat(),
    ]);
  } finally {
    controller.abort();
  }
  assert.equal(assigned.size, count);
  assert.equal(completed.size, count);
  latency.sort((a, b) => a - b);
  firstOffers.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        orders: count,
        riders: riderCount,
        requests,
        pings: round * riderCount,
        delivered: completed.size,
        unique_assignments: assigned.size,
        duplicate_assignments: 0,
        capacity_violations: 0,
        peak_load: high,
        first_offer_samples: firstOffers.length,
        ready_to_first_offer_p50_ms: firstOffers[Math.ceil(firstOffers.length * 0.5) - 1],
        ready_to_first_offer_p95_ms: firstOffers[Math.ceil(firstOffers.length * 0.95) - 1],
        ready_to_accept_p50_ms: latency[Math.ceil(count * 0.5) - 1],
        ready_to_accept_p95_ms: latency[Math.ceil(count * 0.95) - 1],
        elapsed_ms: Date.now() - start,
      },
      null,
      2,
    ),
  );
}
if (process.argv.includes('--local')) {
  const { temporaryDB } = await import('./local-db.js');
  const { build } = await import('../src/app.js');
  const { config } = await import('../src/config.js');
  const pg = await temporaryDB();
  process.env.DATABASE_URL = pg.url;
  try {
    const { app, db } = await build({ ...config(), logging: 'silent', evalMode: true, secret });
    try {
      base = await app.listen({ host: '127.0.0.1', port: 0 });
      await run();
      const {
        rows: [audit],
      } = await db.query(`SELECT
        (SELECT count(*) FROM riders WHERE reserved<>0)::int AS leaked_slots,
        (SELECT count(*) FROM dispatch_jobs)::int AS pending_jobs,
        (SELECT count(*) FROM orders WHERE status='DELIVERED')::int AS delivered,
        (SELECT count(*) FROM offers WHERE state='RELEASED')::int AS finished_offers`);
      assert.deepEqual(audit, {
        leaked_slots: 0,
        pending_jobs: 0,
        delivered: count,
        finished_offers: count,
      });
      console.log('Database invariants verified.');
    } finally {
      await app.close();
    }
  } finally {
    await pg.stop();
  }
} else await run();
