import type { Movement } from './traffic.js';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { Type as T } from '@sinclair/typebox';
import { tx } from './db.js';
import {
  ApiError,
  coordinates,
  idParam,
  missing,
  requireRole,
  secured,
  view,
  type Order,
  type Point,
  type Role,
} from './contracts.js';
import { plan } from './route.js';
import { delayReason } from './support.js';

// Synthetic street coordinates fit the fixed Bengaluru demonstration map.
const stores = [
  [175, 380],
  [718, 348],
  [415, 118],
  [335, 428],
  [610, 275],
  [790, 294],
  [280, 195],
];
const riders = [
  [430, 285],
  [712, 397],
  [640, 355],
  [274, 168],
  [145, 235],
  [848, 290],
  [560, 128],
  [380, 460],
];
const homes = [
  [760, 168],
  [230, 182],
  [830, 355],
  [602, 112],
  [292, 240],
  [423, 393],
  [505, 170],
];
const prices = [48900, 32900, 39500, 54900, 28900, 22900, 41900];
const geo = ([x, y]: number[]) => [77.61 + (x - 500) * 0.000074, 12.977 + (315 - y) * 0.000074];
const hidden = { hide: true };
const privateUI = { ...secured, ...hidden };

async function expireDemos(db: Pool) {
  await tx(db, async (c) => {
    const { rows } = await c.query(
      'SELECT id FROM demos WHERE expires_at<=now() LIMIT 100 FOR UPDATE SKIP LOCKED',
    );
    if (!rows.length) return;
    const args = [rows.map((r) => r.id)];
    // Only synthetic, expired workspaces are ever pruned. Lock orders before slot updates.
    await c.query('SELECT id FROM orders WHERE demo_id=ANY($1::uuid[]) FOR UPDATE', args);
    for (const table of ['dispatch_jobs', 'offers', 'payments'])
      await c.query(
        'DELETE FROM ' + table + ' USING orders o WHERE order_id=o.id AND o.demo_id=ANY($1::uuid[])',
        args,
      );
    await c.query(
      'DELETE FROM positions p USING riders r WHERE p.rider_id=r.id AND r.demo_id=ANY($1::uuid[])',
      args,
    );
    for (const table of ['orders', 'riders', 'actors'])
      await c.query('DELETE FROM ' + table + ' WHERE demo_id=ANY($1::uuid[])', args);
    await c.query('DELETE FROM demos WHERE id=ANY($1::uuid[])', args);
  });
}

async function seed(c: PoolClient, app: FastifyInstance) {
  const {
    rows: [session],
  } = await c.query('INSERT INTO demos DEFAULT VALUES RETURNING *');
  const ids = [...riders, ...stores, homes[0]].map(() => randomUUID());
  const roles: Role[] = [
    ...riders.map(() => 'rider' as const),
    ...stores.map(() => 'restaurant' as const),
    'customer',
  ];
  const points = [...riders, ...stores, homes[0]].map(geo);
  await c.query(
    `INSERT INTO actors(id,role,home,demo_id) SELECT i,role,point(x,y),$1
     FROM unnest($2::uuid[],$3::role_name[],$4::float8[],$5::float8[]) a(i,role,x,y)`,
    [session.id, ids, roles, points.map((p) => p[0]), points.map((p) => p[1])],
  );
  await c.query(
    `WITH members AS (INSERT INTO riders(id,capacity,demo_id)
    SELECT id,2,demo_id FROM actors WHERE demo_id=$1 AND role='rider' RETURNING id)
    INSERT INTO positions(rider_id,pos) SELECT m.id,a.home FROM members m JOIN actors a ON m.id=a.id`,
    [session.id],
  );
  const identities = ids.map((id, i) => ({
    id,
    token: app.jwt.sign({ sub: id, role: roles[i] }, { expiresIn: '4h' }),
  }));
  const customer = identities.at(-1)!;
  const restaurants = identities.slice(riders.length, -1);
  const fleet = identities.slice(0, riders.length);
  // A small, consistent history for a new demonstration. Subsequent orders use
  // the ordinary signed webhook, state machine, dispatch worker and rider API.
  const initial = [
    'PICKED_UP',
    'ACCEPTED',
    'READY',
    'PICKED_UP',
    'ACCEPTED',
    'PLACED',
    'PICKED_UP',
    'DELIVERED',
    'DELIVERED',
    'DELIVERED',
  ];
  const assigned = [0, -1, 2, 3, -1, -1, 3, 1, 2, 4];
  const rows = initial.map((state, i) => {
    const store = i % stores.length;
    return {
      id: randomUUID(),
      merchant: restaurants[store].id,
      rider: fleet[assigned[i]]?.id,
      state,
      i,
      amount: prices[store],
      dest: geo(homes[store]),
    };
  });
  await c.query(
    `WITH fixture AS (SELECT * FROM jsonb_to_recordset($1::jsonb)
    f(id uuid,merchant uuid,rider uuid,state order_state,i int,amount int,dest float8[]))
    INSERT INTO orders(id,demo_id,customer_id,restaurant_id,idem_key,request_hash,total,items,pickup,dropoff,
      status,rider_id,paid_at,assigned_at,created_at,status_at)
    SELECT f.id,$2,$3,f.merchant,'fixture-'||f.i,'demo',f.amount,'[]',a.home,point(f.dest[1],f.dest[2]),
      f.state,f.rider,CASE WHEN f.state<>'PLACED' THEN now()-(f.i+3)*interval '1 minute' END,
      CASE WHEN f.rider IS NOT NULL THEN now()-(f.i+2)*interval '1 minute' END,
      now()-(f.i+4)*interval '1 minute',now()-(f.i+1)*interval '1 minute'
    FROM fixture f JOIN actors a ON a.id=f.merchant`,
    [JSON.stringify(rows), session.id, customer.id],
  );
  await c.query(
    `INSERT INTO payments(event_id,order_id,amount)
    SELECT 'demo-'||id,id,total FROM orders WHERE demo_id=$1 AND paid_at IS NOT NULL`,
    [session.id],
  );
  await c.query(
    `INSERT INTO offers(order_id,rider_id,state)
    SELECT id,rider_id,'ASSIGNED' FROM orders WHERE demo_id=$1 AND status IN ('READY','PICKED_UP')`,
    [session.id],
  );
  return { customer, restaurants, riders: fleet, expires: session.expires_at };
}

async function workspace(db: Pool, req: FastifyRequest) {
  const { sub } = requireRole(req, 'customer');
  const {
    rows: [actor],
  } = await db.query(
    `SELECT demo_id FROM actors a JOIN demos d ON a.demo_id=d.id
    WHERE a.id=$1 AND d.expires_at>now()`,
    [sub],
  );
  if (!actor) throw new ApiError(403, 'NOT_DEMO', 'A current demo session is required');
  return actor.demo_id as string;
}

export function dashboard(app: FastifyInstance, db: Pool, secret: string) {
  // Housekeeping runs with real use so an idle database can suspend.
  let cleanupAfter = 0;
  for (const [path, mime] of Object.entries({
    '/': 'text/html; charset=utf-8',
    '/app.js': 'text/javascript',
    '/app.css': 'text/css',
    '/tomato.svg': 'image/svg+xml',
    '/font-license.txt': 'text/plain',
  })) {
    app.get(path, { schema: hidden }, async (_, reply) => {
      const bytes = await readFile('dist/web' + (path === '/' ? '/index.html' : path));
      return reply
        .header(
          'Content-Security-Policy',
          "default-src 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
        )
        .header('Cache-Control', 'no-cache')
        .type(mime)
        .send(bytes);
    });
  }
  app.post(
    '/api/demo/session',
    { schema: hidden, config: { rateLimit: { max: 12, timeWindow: 60000 } } },
    async (_, reply) => {
      if (Date.now() >= cleanupAfter) {
        cleanupAfter = Date.now() + 600000;
        void expireDemos(db).catch((err) => app.log.error({ err }, 'Demo cleanup failed'));
      }
      reply.header('Cache-Control', 'no-store');
      return tx(db, (c) => seed(c, app));
    },
  );
  app.get('/api/demo/board', { schema: privateUI }, async (req, reply) => {
    const id = await workspace(db, req);
    reply.header('Cache-Control', 'no-store');
    const { rows: all } = await db.query<
      Order & {
        offer_id: string | null;
        offered_to: string | null;
        expires_at: Date | null;
        age: number;
      }
    >(
      `
      SELECT o.*,f.id AS offer_id,f.rider_id AS offered_to,f.expires_at,
        floor(extract(epoch from statement_timestamp()-o.status_at))::int AS age
      FROM orders o LEFT JOIN offers f ON f.order_id=o.id AND f.state='OPEN' AND f.expires_at>statement_timestamp()
      WHERE o.demo_id=$1 ORDER BY o.created_at DESC LIMIT 100`,
      [id],
    );
    const { rows: members } = await db.query<{
      id: string;
      pos: Point;
      online: boolean;
      speed_mps: number | null;
      flow: Movement[];
      reserved: number;
      capacity: number;
    }>(
      `
      SELECT r.id,p.pos,p.speed_mps,nearby_flow(r.id,p.pos) flow,p.seen_at>statement_timestamp()-interval '60 seconds' online,r.reserved,r.capacity
      FROM riders r JOIN positions p ON p.rider_id=r.id WHERE r.demo_id=$1`,
      [id],
    );
    const fleet = members.map((r) => ({
      id: r.id,
      capacity: r.capacity,
      load: r.reserved,
      online: r.online,
      location: coordinates(r.pos),
      stops: plan(
        r.pos,
        all
          .filter((o) => o.rider_id === r.id && ['PICKED_UP', 'READY'].includes(o.status))
          .sort((a, b) => a.assigned_at!.getTime() - b.assigned_at!.getTime()),
        r.speed_mps,
        r.flow,
      ),
    }));
    return {
      riders: fleet,
      orders: all.map((o) => {
        const rider = fleet.find((r) => r.id === o.rider_id);
        const drop = rider?.online
          ? rider.stops.find((s) => s.order_id === o.id && s.action === 'dropoff')
          : null;
        return {
          ...view(o),
          delay_reason: delayReason({ ...o, online: rider?.online ?? false }),
          eta_seconds: drop?.eta_seconds ?? null,
          eta_basis: drop?.eta_basis ?? null,
          traffic_adjustment_seconds: drop?.traffic_adjustment_seconds ?? 0,
          offer_id: o.offer_id,
          offered_to: o.offered_to,
          expires_at: o.expires_at,
        };
      }),
    };
  });
  app.post<{ Params: { id: string } }>(
    '/api/demo/pay/:id',
    { schema: { ...privateUI, params: idParam, body: T.Object({}, { additionalProperties: false }) } },
    async (req, reply) => {
      const demo = await workspace(db, req);
      const {
        rows: [o],
      } = await db.query('SELECT id,total FROM orders WHERE id=$1 AND demo_id=$2 AND customer_id=$3', [
        req.params.id,
        demo,
        req.user.sub,
      ]);
      if (!o) missing();
      const raw = JSON.stringify({
        id: 'sandbox-' + o.id,
        type: 'payment.succeeded',
        data: { order_id: o.id, amount: o.total },
      });
      const t = Math.floor(Date.now() / 1000);
      const sig = createHmac('sha256', secret)
        .update(t + '.' + raw)
        .digest('hex');
      const result = await app.inject({
        url: '/api/payments/webhook',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-signature': 't=' + t + ',v1=' + sig },
        payload: raw,
      });
      return reply.code(result.statusCode).send(result.json());
    },
  );
}
