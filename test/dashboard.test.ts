import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { temporaryDB } from '../scripts/local-db.js';
import { config } from '../src/config.js';
import { build } from '../src/app.js';
import { dispatchOne } from '../src/dispatch.js';
import { migrate } from '../src/db.js';

let server: Awaited<ReturnType<typeof build>>;
let pg: Awaited<ReturnType<typeof temporaryDB>>;
before(async () => {
  pg = await temporaryDB();
  process.env.DATABASE_URL = pg.url;
  // Manually drive one claim at a time to inspect first-pass decisions.
  server = await build({ ...config(), workers: 0, evalMode: true, logging: 'silent' });
  await migrate(server.db);
});
after(async () => {
  await server?.app.close();
  await pg?.stop();
});
async function request(path: string, token?: string, payload?: object, expected = 200, headers = {}) {
  const res = await server.app.inject({
    method: payload ? 'POST' : 'GET',
    url: '/api/' + path,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers },
    payload,
  });
  assert.equal(res.statusCode, expected, res.statusCode === expected ? '' : res.body.slice(0, 160));
  return res.json();
}
test('two isolated workspaces, real mock payment, offer, assignment and route', async () => {
  const a = await request('demo/session', undefined, {});
  const b = await request('demo/session', undefined, {});
  const board = () => request('demo/board', a.customer.token);
  const initial = await board();
  assert.equal(initial.orders.length, 10);
  assert.equal(initial.riders.filter((r: any) => r.load === 2).length, 1);
  const o = await request(
    'orders',
    a.customer.token,
    { restaurant_id: a.restaurants[0].id, total: 4500 },
    201,
    { 'idempotency-key': 'board-1' },
  );
  await request('demo/pay/' + o.id, b.customer.token, {}, 404);
  await request('demo/pay/' + o.id, a.customer.token, {});
  await request('demo/pay/' + o.id, a.customer.token, {}, 409);
  for (const status of ['ACCEPTED', 'READY'])
    await request('orders/' + o.id + '/status', a.restaurants[0].token, { status });
  await request('orders', a.customer.token, { restaurant_id: b.restaurants[0].id, total: 200 }, 404, {
    'idempotency-key': 'cross',
  });
  for (const r of b.riders) await request('riders/' + r.id + '/location', r.token, o.pickup);
  await dispatchOne(server.db, 5000);
  const active = (await board()).orders.find((x: any) => x.id === o.id);
  const rider = a.riders.find((x: any) => x.id === active.offered_to);
  assert.ok(rider);
  const claimed = await request(
    'riders/' + rider.id + '/offers/' + active.offer_id + '/accept',
    rider.token,
    {},
  );
  assert.equal(claimed.rider_id, rider.id);
  assert.equal(
    (await request('demo/board', b.customer.token)).orders.some((x: any) => x.id === o.id),
    false,
  );
  for (const status of ['PICKED_UP', 'DELIVERED'])
    await request('orders/' + o.id + '/status', rider.token, { status });
  const regular = await request('eval/actors', undefined, {
    customers: 1,
    restaurants: 0,
    riders: 0,
    near: o.pickup,
  });
  await request('demo/board', regular.customers[0].token, undefined, 403);
});
test('ten nearby due orders expand the first search from 2 km to 5 km, with capacity enforced', async () => {
  const { db } = server;
  const {
    customers: [c],
    restaurants: [s],
    riders: [r],
  } = await request('eval/actors', undefined, {
    customers: 1,
    restaurants: 1,
    riders: 1,
    rider_capacity: 1,
    near: { lat: 0, lng: 0 },
  });
  await request('riders/' + r.id + '/location', r.token, { lat: 0.032, lng: 0 });
  const add = async (n: number) =>
    db.query(
      `WITH os AS (
  INSERT INTO orders(customer_id,restaurant_id,idem_key,request_hash,total,items,pickup,dropoff,status,paid_at)
  SELECT $1,$2,gen_random_uuid()::text,'surge',100,'[]',point(0,0),point(0,.04),'READY',now()
  FROM generate_series(1,$3::integer) RETURNING id)
  INSERT INTO dispatch_jobs(order_id) SELECT id FROM os`,
      [c.id, s.id, n],
    );
  await add(1);
  await dispatchOne(db, 5000);
  assert.deepEqual((await request('riders/' + r.id + '/offers', r.token)).offers, []);
  await db.query("UPDATE dispatch_jobs SET misses=0,run_at=now()-interval '1 second'");
  await add(9);
  await dispatchOne(db, 5000);
  assert.equal((await request('riders/' + r.id + '/offers', r.token)).offers.length, 1);
  await dispatchOne(db, 5000);
  assert.equal((await request('riders/' + r.id + '/offers', r.token)).offers.length, 1);
});
