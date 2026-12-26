import { createHash } from 'node:crypto';
import { Type as T } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Pool } from 'pg';
import { tx } from './db.js';
import {
  ApiError,
  conflict,
  getOrder,
  idParam,
  missing,
  obj,
  orderInput,
  orderSchema,
  requireRole,
  secured,
  status,
  view,
  type Order,
  type OrderInput,
  type Role,
  type State,
} from './contracts.js';

const rules: Partial<Record<State, Partial<Record<State, Role[]>>>> = {
  PLACED: { ACCEPTED: ['restaurant'], CANCELLED: ['customer', 'restaurant'] },
  ACCEPTED: { READY: ['restaurant'], CANCELLED: ['restaurant'] },
  READY: { PICKED_UP: ['rider'], CANCELLED: [] },
  PICKED_UP: { DELIVERED: ['rider'] },
};

function price(input: OrderInput) {
  let sum = 0;
  let priced = 0;
  for (const item of input.items ?? []) {
    if (item.price && item.unit_price && item.price !== item.unit_price)
      throw new ApiError(400, 'INVALID_PRICE', 'Conflicting line prices');
    const price = item.unit_price ?? item.price;
    if (price) {
      priced++;
      sum += item.quantity * price;
    }
  }
  if (priced && (priced !== input.items?.length || (input.total && input.total !== sum)))
    throw new ApiError(400, 'INVALID_TOTAL', 'Provide consistent line prices and total');
  const total = input.total ?? sum;
  if (!total || total > 2000000000)
    throw new ApiError(400, 'INVALID_TOTAL', 'Supply a positive total or priced items');
  return total;
}

export function orders(server: FastifyInstance, db: Pool, wake: () => void) {
  const app = server.withTypeProvider<TypeBoxTypeProvider>();
  app.post(
    '/api/orders',
    {
      schema: {
        ...secured,
        tags: ['Orders'],
        summary: 'Place an unpaid order',
        description:
          'Send total in minor units or priced items. The customer address defaults to its seeded location.',
        headers: T.Object({
          'idempotency-key': T.String({ minLength: 1, maxLength: 128, pattern: '^[!-~]+$' }),
        }),
        body: orderInput,
        response: { 200: orderSchema, 201: orderSchema },
      },
    },
    async (req, reply) => {
      const { sub } = requireRole(req, 'customer');
      const key = req.headers['idempotency-key'];
      const input = req.body;
      const total = price(input);
      if (input.dropoff && input.delivery_location)
        throw new ApiError(400, 'INVALID_LOCATION', 'Specify one dropoff');
      const dest = input.delivery_location ?? input.dropoff;
      const items = (input.items ?? []).map((i) => ({
        name: i.name,
        item_id: i.item_id,
        quantity: i.quantity,
        unit_price: i.unit_price ?? i.price,
      }));
      const hash = createHash('sha256')
        .update(JSON.stringify([input.restaurant_id, total, items, dest?.lat, dest?.lng]))
        .digest('hex');
      const created = await tx(db, async (c) => {
        const {
          rows: [newOrder],
        } = await c.query<Order>(
          `INSERT INTO orders
        (customer_id, restaurant_id, idem_key, request_hash, total, items, pickup, dropoff, demo_id)
        SELECT a.id, r.id, $3, $4, $5, $6, r.home, coalesce(point($7,$8), a.home), a.demo_id
        FROM actors a, actors r WHERE a.id=$1 AND a.role='customer' AND r.id=$2 AND r.role='restaurant'
        AND a.demo_id IS NOT DISTINCT FROM r.demo_id
        ON CONFLICT(customer_id,idem_key) DO NOTHING RETURNING *`,
          [sub, input.restaurant_id, key, hash, total, JSON.stringify(items), dest?.lng, dest?.lat],
        );
        if (newOrder) return { order: newOrder, fresh: true };
        const {
          rows: [old],
        } = await c.query<Order>('SELECT * FROM orders WHERE customer_id=$1 AND idem_key=$2', [
          sub,
          key,
        ]);
        if (!old) missing();
        if (old.request_hash !== hash) conflict('Idempotency key already used with a different payload');
        return { order: old, fresh: false };
      });
      return reply.code(created.fresh ? 201 : 200).send(view(created.order));
    },
  );

  app.get(
    '/api/orders/:id',
    { schema: { ...secured, tags: ['Orders'], params: idParam, response: { 200: orderSchema } } },
    async (req) => view(await getOrder(db, req.params.id, req.user)),
  );

  app.post(
    '/api/orders/:id/status',
    {
      schema: {
        ...secured,
        tags: ['Orders'],
        params: idParam,
        body: obj({ status }),
        response: { 200: orderSchema },
        summary: 'Advance or cancel an order',
      },
    },
    async (req) => {
      const next = req.body.status;
      const result = await tx(db, async (c) => {
        const o = await getOrder(c, req.params.id, req.user, true);
        const allowed = rules[o.status]?.[next];
        if (!allowed) conflict('Illegal transition from ' + o.status + ' to ' + next);
        requireRole(req, ...allowed, 'admin');
        if (next === 'ACCEPTED' && !o.paid_at) conflict('Payment is required');
        if (next === 'PICKED_UP' && !o.rider_id) conflict('A rider must accept the offer first');
        const {
          rows: [updated],
        } = await c.query<Order>(
          'UPDATE orders SET status=$2,status_at=clock_timestamp() WHERE id=$1 RETURNING *',
          [o.id, next],
        );
        if (next === 'READY') await c.query('INSERT INTO dispatch_jobs(order_id) VALUES($1)', [o.id]);
        if (next === 'CANCELLED' || next === 'DELIVERED') {
          await c.query('DELETE FROM dispatch_jobs WHERE order_id=$1', [o.id]);
          await c.query(
            `UPDATE offers SET state='RELEASED' WHERE order_id=$1 AND state IN ('OPEN','ASSIGNED')`,
            [o.id],
          );
        }
        return view(updated);
      });
      if (next === 'READY') wake();
      return result;
    },
  );
}
