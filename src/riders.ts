import type { FastifyInstance } from 'fastify';
import { Type as T } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Pool } from 'pg';
import { tx } from './db.js';
import {
  conflict,
  geo,
  idParam,
  missing,
  obj,
  orderSchema,
  ownRider,
  secured,
  uuid,
  view,
  type Order,
} from './contracts.js';
import { routeFor } from './route.js';

export function riders(server: FastifyInstance, db: Pool) {
  const app = server.withTypeProvider<TypeBoxTypeProvider>();
  app.post(
    '/api/riders/:id/location',
    {
      schema: {
        ...secured,
        tags: ['Riders'],
        params: idParam,
        body: geo,
        summary: 'Refresh GPS position and 60 second availability',
        response: { 200: obj({ ok: T.Boolean() }) },
      },
    },
    async (req) => {
      const { id } = req.params;
      ownRider(req, id);
      // Commit the latest position and invalidate only this rider's active streams.
      await db.query(
        `WITH ping AS (
      INSERT INTO positions(rider_id,pos) VALUES($1,point($2,$3))
      ON CONFLICT(rider_id) DO UPDATE SET pos=excluded.pos
      RETURNING rider_id)
      SELECT pg_notify('tracking',o.id::text) FROM orders o JOIN ping ON ping.rider_id=o.rider_id
      WHERE status IN ('READY','PICKED_UP')`,
        [id, req.body.lng, req.body.lat],
      );
      return { ok: true };
    },
  );
  app.get(
    '/api/riders/:id/offers',
    {
      schema: {
        ...secured,
        tags: ['Riders'],
        params: idParam,
        response: { 200: obj({ offers: T.Array(obj({ offer_id: uuid, order_id: uuid })) }) },
      },
    },
    async (req) => {
      ownRider(req, req.params.id);
      const { rows } = await db.query<{ offer_id: string; order_id: string }>(
        `SELECT id AS offer_id,order_id FROM offers
      WHERE rider_id=$1 AND state='OPEN' AND expires_at>clock_timestamp() ORDER BY expires_at`,
        [req.params.id],
      );
      return { offers: rows };
    },
  );
  app.post(
    '/api/riders/:id/offers/:offerId/accept',
    {
      schema: {
        ...secured,
        tags: ['Riders'],
        params: obj({ id: uuid, offerId: uuid }),
        response: { 200: orderSchema },
        summary: 'Claim a live reservation',
      },
    },
    async (req, reply) => {
      const { id, offerId } = req.params;
      ownRider(req, id);
      const result = await tx(db, async (c) => {
        const {
          rows: [o],
        } = await c.query<Order & { first_ms: number }>(
          `SELECT o.*, (SELECT round(1000*extract(epoch FROM min(prev.created_at)-o.status_at))::float8
            FROM offers prev WHERE prev.order_id=o.id) AS first_ms
          FROM orders o JOIN offers f ON o.id=f.order_id
        WHERE f.id=$1 AND f.rider_id=$2 FOR UPDATE OF o`,
          [offerId, id],
        );
        if (!o) missing();
        if (o.status !== 'READY' || o.rider_id) conflict('Order is no longer available');
        const claimed = await c.query(
          `UPDATE offers SET state='ASSIGNED' WHERE id=$1
        AND state='OPEN' AND expires_at>clock_timestamp()
        AND EXISTS(SELECT 1 FROM positions WHERE rider_id=$2 AND seen_at>clock_timestamp()-interval '60 seconds')`,
          [offerId, id],
        );
        if (!claimed.rowCount) conflict('Offer closed, expired or rider offline');
        const {
          rows: [assigned],
        } = await c.query<Order>(
          'UPDATE orders SET rider_id=$2,assigned_at=clock_timestamp() WHERE id=$1 RETURNING *',
          [o.id, id],
        );
        await c.query('DELETE FROM dispatch_jobs WHERE order_id=$1', [o.id]);
        return { order: view(assigned), firstMs: o.first_ms };
      });
      // Both timestamps come from PostgreSQL, independent of client clock skew.
      reply.header('Server-Timing', 'first-offer;dur=' + result.firstMs);
      return result.order;
    },
  );
  app.get(
    '/api/riders/:id/route',
    {
      schema: {
        ...secured,
        tags: ['Riders'],
        params: idParam,
        summary: 'Get ordered stops for assigned deliveries',
        response: {
          200: obj({
            stops: T.Array(
              obj({
                order_id: uuid,
                action: T.Union([T.Literal('pickup'), T.Literal('dropoff')]),
                location: geo,
                eta_seconds: T.Integer(),
                eta_basis: T.String(),
                traffic_adjustment_seconds: T.Integer(),
              }),
            ),
          }),
        },
      },
    },
    async (req) => {
      ownRider(req, req.params.id);
      return { stops: await routeFor(db, req.params.id) };
    },
  );
}
