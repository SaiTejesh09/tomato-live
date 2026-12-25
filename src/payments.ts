import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { Type as T } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { ApiError, conflict, missing, money, obj, uuid } from './contracts.js';
import { tx } from './db.js';

function verify(signature: unknown, bytes: Buffer, secret: string) {
  const parts =
    typeof signature === 'string' && /^t=(\d{1,12}),\s*v1=([a-fA-F0-9]{64})$/.exec(signature);
  const error = new ApiError(401, 'BAD_SIGNATURE', 'Invalid or stale payment signature');
  if (!parts || Math.abs(Date.now() / 1000 - Number(parts[1])) > 300) throw error;
  const expected = createHmac('sha256', secret)
    .update(parts[1] + '.')
    .update(bytes)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(parts[2], 'hex'))) throw error;
}

export function payments(server: FastifyInstance, db: Pool, secret: string) {
  server.register(async (scope) => {
    const app = scope.withTypeProvider<TypeBoxTypeProvider>();
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, bytes, done) => {
      try {
        verify(req.headers['x-signature'], Buffer.from(bytes), secret);
        done(null, JSON.parse(bytes.toString('utf8')));
      } catch (e) {
        done(e instanceof ApiError ? e : new ApiError(400, 'INVALID_JSON', 'Invalid JSON'));
      }
    });
    app.post(
      '/api/payments/webhook',
      {
        schema: {
          tags: ['Payments'],
          summary: 'Record a signed payment without advancing restaurant status',
          headers: T.Object({
            'x-signature': T.String({
              description: 't=<unix>,v1=<hex HMAC-SHA256 of timestamp dot raw body>',
            }),
          }),
          body: obj({
            id: T.String({ minLength: 1, maxLength: 128 }),
            type: T.Literal('payment.succeeded'),
            data: obj({ order_id: uuid, amount: money }),
          }),
          response: { 200: obj({ received: T.Boolean() }) },
        },
      },
      async (req) => {
        const {
          id,
          data: { order_id, amount },
        } = req.body;
        return tx(db, async (c) => {
          const {
            rows: [o],
          } = await c.query('SELECT status,total,paid_at FROM orders WHERE id=$1 FOR UPDATE', [
            order_id,
          ]);
          if (!o) missing();
          if (o.paid_at || o.status !== 'PLACED') conflict('Order is already paid or closed');
          if (o.total !== amount)
            throw new ApiError(400, 'INVALID_AMOUNT', 'Payment does not match order total');
          const result = await c.query(
            'INSERT INTO payments(event_id,order_id,amount) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
            [id, order_id, amount],
          );
          if (!result.rowCount) conflict('Duplicate payment event');
          await c.query('UPDATE orders SET paid_at=clock_timestamp() WHERE id=$1', [order_id]);
          return { received: true };
        });
      },
    );
  });
}
