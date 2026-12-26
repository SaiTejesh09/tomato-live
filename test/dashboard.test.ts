import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { temporaryDB } from '../scripts/local-db.js';
import { config } from '../src/config.js';
import { build } from '../src/app.js';
import { dispatchOne } from '../src/dispatch.js';
import { migrate } from '../src/db.js';
import { Pool } from 'pg';
import { importOnce } from '../src/import.js';
import { travelTime, type Movement } from '../src/traffic.js';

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
test('parallel requests to two replicas share exactly one window, then recover', async () => {
  const opts = {
    ...config(),
    jwt: 'replica-test-key-for-disposable-db-only',
    evalMode: false,
    workers: 0,
    logging: 'silent',
    rateLimit: 10,
  };
  const a = await build(opts),
    b = await build(opts);
  try {
    const demo = await request('demo/session', undefined, {});
    const board = await request('demo/board', demo.customer.token);
    const sub = demo.customer.id;
    const authorization = 'Bearer ' + a.app.jwt.sign({ sub, role: 'customer' });
    const get = (instance: typeof a) =>
      instance.app.inject({ url: '/api/orders/' + board.orders[0].id, headers: { authorization } });
    const batch = await Promise.all(Array.from({ length: 18 }, (_, i) => get(i % 2 ? a : b)));
    assert.equal(batch.filter((r) => r.statusCode === 200).length, 10);
    const blocked = batch.filter((r) => r.statusCode === 429);
    assert.equal(blocked.length, 8);
    assert.ok(blocked.every((r) => Number(r.headers['retry-after']) > 0));
    await server.db.query(
      "UPDATE request_windows SET reset_at=now()-interval '1 second' WHERE bucket LIKE $1",
      ['%:' + sub],
    );
    assert.equal((await get(b)).statusCode, 200);
  } finally {
    await Promise.all([a.app.close(), b.app.close()]);
  }
});

test('rolling GPS speed affects all route views, ignores jumps and resets after a gap', async () => {
  const d = await request('demo/session', undefined, {});
  const rider = d.riders[0],
    base = 'riders/' + rider.id;
  const board = () => request('demo/board', d.customer.token);
  const first = await board();
  const old = first.orders.find((o: any) => o.rider_id === rider.id);
  const pos = first.riders.find((r: any) => r.id === rider.id).location;
  const rewind = (seconds: number) =>
    server.db.query(
      "UPDATE positions SET seen_at=clock_timestamp()-$2*interval '1 second' WHERE rider_id=$1",
      [rider.id, seconds],
    );
  const speed = async () =>
    (await server.db.query('SELECT speed_mps FROM positions WHERE rider_id=$1', [rider.id])).rows[0]
      .speed_mps;
  await rewind(5);
  await request(base + '/location', rider.token, pos);
  const slow = await speed();
  assert.ok(slow > 2.5 && slow < 5.56);
  const o = (await board()).orders.find((x: any) => x.id === old.id);
  assert.ok(o.eta_seconds > old.eta_seconds);
  assert.equal((await request(base + '/route', rider.token)).stops[0].eta_seconds, o.eta_seconds);
  const reply = await request('support/ask', d.customer.token, {
    order_id: o.id,
    question: 'Where is my order?',
  });
  assert.equal(reply.eta_seconds, o.eta_seconds);
  await rewind(5);
  await request(base + '/location', rider.token, { ...pos, lat: pos.lat + 0.2 });
  assert.equal(await speed(), slow);
  await rewind(61);
  await request(base + '/location', rider.token, pos);
  assert.equal(await speed(), null);
});

test('two due jobs expand the search when no local rider slots are available', async () => {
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
    near: { lat: 18, lng: 73 },
  });
  await request('riders/' + r.id + '/location', r.token, { lat: 18.032, lng: 73 });
  await db.query(
    `WITH queued AS (
    INSERT INTO orders(customer_id,restaurant_id,idem_key,request_hash,total,items,pickup,dropoff,status,paid_at)
    SELECT $1,$2,gen_random_uuid()::text,'demand',100,'[]',point(73,18),point(73,18.01),'READY',now()
    FROM generate_series(1,2) RETURNING id)
    INSERT INTO dispatch_jobs(order_id) SELECT id FROM queued`,
    [c.id, s.id],
  );
  await dispatchOne(db, 5000);
  assert.equal((await request('riders/' + r.id + '/offers', r.token)).offers.length, 1);
  await db.query(
    "UPDATE dispatch_jobs SET run_at=now()+interval '1 day' WHERE order_id IN (SELECT id FROM orders WHERE customer_id=$1)",
    [c.id],
  );
});

test('the geographic search crosses the date line and rejects points outside the radius', async () => {
  const { db } = server;
  const {
    customers: [c],
    restaurants: [s],
    riders: [east, west],
  } = await request('eval/actors', undefined, {
    customers: 1,
    restaurants: 1,
    riders: 2,
    rider_capacity: 1,
    near: { lat: 20, lng: 179.999 },
  });
  // The first point is inside the square bounding box but outside the 2 km circle.
  await request('riders/' + east.id + '/location', east.token, { lat: 20.017, lng: 179.982 });
  await request('riders/' + west.id + '/location', west.token, { lat: 20, lng: -179.996 });
  await db.query(
    `WITH queued AS (
    INSERT INTO orders(customer_id,restaurant_id,idem_key,request_hash,total,items,pickup,dropoff,status,paid_at)
    SELECT $1,$2,gen_random_uuid()::text,'date-line',100,'[]',point(179.999,20),point(179.99,20),'READY',now()
    FROM generate_series(1,2) RETURNING id)
    INSERT INTO dispatch_jobs(order_id) SELECT id FROM queued`,
    [c.id, s.id],
  );
  await dispatchOne(db, 2000);
  await dispatchOne(db, 2000);
  assert.equal((await request('riders/' + west.id + '/offers', west.token)).offers.length, 1);
  assert.equal((await request('riders/' + east.id + '/offers', east.token)).offers.length, 0);
  await db.query(
    "UPDATE dispatch_jobs SET run_at=now()+interval '1 day' WHERE order_id IN (SELECT id FROM orders WHERE customer_id=$1)",
    [c.id],
  );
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
  await db.query(
    "UPDATE dispatch_jobs SET misses=0,run_at=now()-interval '1 second' WHERE order_id IN (SELECT id FROM orders WHERE customer_id=$1)",
    [c.id],
  );
  await add(9);
  await dispatchOne(db, 5000);
  assert.equal((await request('riders/' + r.id + '/offers', r.token)).offers.length, 1);
  await dispatchOne(db, 5000);
  assert.equal((await request('riders/' + r.id + '/offers', r.token)).offers.length, 1);
});

test('traffic ignores wrong direction and off-route movement, uses a median and can speed up or slow down', () => {
  const slow: Movement = [0, 0.002, 0, 2],
    fast: Movement = [0, 0.003, 0, 9];
  const journey = (...flow: Movement[]) =>
    travelTime({ x: 0, y: 0 }, { x: 0, y: 0.01 }, 1112, 5.56, flow);
  assert.equal(
    journey(slow, slow, [0, 0.003, 0, -2], [0.01, 0.003, 0, 2], [0, 0.014, 0, 2]).observed,
    false,
  );
  assert.ok(journey(slow, fast, slow).adjustment > 0);
  assert.ok(journey(fast, slow, fast).adjustment < 0);
});

test('three fresh peers influence only their own workspace and expire in 30 seconds', async () => {
  const d = await request('demo/session', undefined, {}),
    other = await request('demo/session', undefined, {});
  const [r, a, b, c] = d.riders;
  const board = async () =>
    (await request('demo/board', d.customer.token)).orders.find((o: any) => o.rider_id === r.id);
  const o = await board();
  const ride = (rider: any, offset: number) =>
    request('riders/' + rider.id + '/location', rider.token, {
      lat: o.dropoff.lat - offset,
      lng: o.dropoff.lng,
    });
  await ride(r, 0.01);
  const baseline = await board();
  const move = async (rider: any) => {
    await ride(rider, 0.008);
    await server.db.query(
      "UPDATE positions SET seen_at=clock_timestamp()-interval '5 seconds' WHERE rider_id=$1",
      [rider.id],
    );
    await ride(rider, 0.0079);
  };
  await Promise.all([a, b, other.riders[1]].map(move));
  assert.equal((await board()).eta_seconds, baseline.eta_seconds);
  await move(c);
  const updated = await board();
  assert.equal(updated.eta_basis, 'local_traffic');
  assert.ok(updated.traffic_adjustment_seconds > 0);
  assert.equal(updated.eta_seconds, baseline.eta_seconds + updated.traffic_adjustment_seconds);
  const route = await request('riders/' + r.id + '/route', r.token);
  assert.equal(route.stops[0].eta_seconds, updated.eta_seconds);
  const reply = await request('support/ask', d.customer.token, {
    order_id: o.id,
    question: 'Where is my order?',
  });
  assert.equal(reply.eta_basis, 'local_traffic');
  assert.equal(reply.eta_seconds, updated.eta_seconds);
  await server.db.query(
    "UPDATE positions SET seen_at=clock_timestamp()-interval '31 seconds' WHERE rider_id=$1",
    [a.id],
  );
  assert.equal((await board()).eta_seconds, baseline.eta_seconds);
});

test('migration copies real records once, preserves reservations and refuses an occupied target', async () => {
  const url = new URL(pg.url);
  await server.db.query('CREATE DATABASE cutover_test');
  url.pathname = '/cutover_test';
  const dst = new Pool({ connectionString: url.href });
  try {
    await migrate(dst);
    await dst.query('INSERT INTO demos DEFAULT VALUES');
    await assert.rejects(importOnce(dst, pg.url), /empty target/);
    await dst.query('DELETE FROM demos');
    assert.equal(await importOnce(dst, pg.url), 'verified');
    assert.equal(await importOnce(dst, undefined), 'verified');
    const triggers = await dst.query("SELECT tgenabled FROM pg_trigger WHERE tgname='reserve_slot'");
    assert.equal(triggers.rows[0].tgenabled, 'O');
    for (const name of [
      'actors',
      'demos',
      'riders',
      'orders',
      'payments',
      'dispatch_jobs',
      'offers',
      'positions',
    ]) {
      const sql = 'SELECT to_jsonb(t) row FROM ' + name + ' t ORDER BY 1';
      assert.deepEqual((await dst.query(sql)).rows, (await server.db.query(sql)).rows);
    }
  } finally {
    await dst.end();
  }
});
