import { Type as T } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { tx } from './db.js';
import { geo, obj, uuid, type Role } from './contracts.js';

const count = T.Integer({ minimum: 0, maximum: 1000 });
const capacity = T.Integer({ minimum: 1, maximum: 10 });
const actor = { id: uuid, token: T.String() };
export function actors(server: FastifyInstance, db: Pool) {
  const app = server.withTypeProvider<TypeBoxTypeProvider>();
  app.post(
    '/api/eval/actors',
    {
      config: { rateLimit: { max: 15, timeWindow: 60000 } },
      schema: {
        tags: ['Evaluation'],
        summary: 'Provision test identities near one point',
        body: obj({
          riders: count,
          restaurants: count,
          customers: count,
          near: geo,
          rider_capacity: T.Optional(capacity),
        }),
        response: {
          200: obj({
            riders: T.Array(obj({ ...actor, capacity })),
            restaurants: T.Array(obj(actor)),
            customers: T.Array(obj(actor)),
          }),
        },
      },
    },
    async (req) => {
      const { near, rider_capacity = 2 } = req.body;
      return tx(db, async (c) => {
        async function seed(role: Role, n: number) {
          const { rows } = await c.query<{ id: string }>(
            `INSERT INTO actors(role,home)
          SELECT $1,point($2,$3) FROM generate_series(1,$4::int) RETURNING id`,
            [role, near.lng, near.lat, n],
          );
          return rows.map(({ id }) => ({ id, token: app.jwt.sign({ sub: id, role }) }));
        }
        const riders = (await seed('rider', req.body.riders)).map((r) => ({
          ...r,
          capacity: rider_capacity,
        }));
        if (riders.length) {
          await c.query(
            `WITH seeded AS (
          INSERT INTO riders(id,capacity) SELECT unnest($1::uuid[]),$2 RETURNING id)
          INSERT INTO positions(rider_id,pos)
          SELECT id,point(greatest(-180,least(180,$3::float8+(random()-0.5)*0.01)),
            greatest(-90,least(90,$4::float8+(random()-0.5)*0.01))) FROM seeded`,
            [riders.map((r) => r.id), rider_capacity, near.lng, near.lat],
          );
        }
        return {
          riders,
          restaurants: await seed('restaurant', req.body.restaurants),
          customers: await seed('customer', req.body.customers),
        };
      });
    },
  );
}
