import { Client, type Pool } from 'pg';
import type { FastifyInstance } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import {
  authorizeOrder,
  coordinates,
  getOrder,
  idParam,
  requireRole,
  secured,
  view,
  type Actor,
  type Order,
  type Point,
} from './contracts.js';
import { plan } from './route.js';

export type Snapshot = Order & {
  speed_mps: number | null;
  freshness_ms: number | null;
  pos: Point | null;
  seen_at: Date | null;
  online: boolean;
  age: number;
  eta: number | null;
};
type Row = Snapshot & {
  trip_id: string;
  trip_status: Order['status'];
  trip_pickup: Point;
  trip_dropoff: Point;
};

// Read the whole active batch at one Postgres snapshot. No peer order is serialized.
export async function snapshot(db: Pool, id: string, actor: Actor): Promise<Snapshot> {
  const { rows } = await db.query<Row>(
    `SELECT o.*,p.pos,p.seen_at,p.speed_mps,
    greatest(0,ceil(1000*extract(epoch FROM (p.seen_at+interval '60 seconds'-statement_timestamp()))))::integer AS freshness_ms,
    coalesce(p.seen_at>statement_timestamp()-interval '60 seconds',false) AS online,
    floor(extract(epoch from statement_timestamp()-o.status_at))::int age,
    t.id trip_id,t.status trip_status,t.pickup trip_pickup,t.dropoff trip_dropoff
    FROM orders o LEFT JOIN positions p ON p.rider_id=o.rider_id AND o.status IN ('READY','PICKED_UP')
    LEFT JOIN orders t ON t.rider_id=p.rider_id AND t.status IN ('READY','PICKED_UP')
    WHERE o.id=$1 ORDER BY t.assigned_at,t.id`,
    [id],
  );
  authorizeOrder(rows[0], actor);
  const row = rows[0];
  const stops =
    row.pos && row.online
      ? plan(
          row.pos,
          rows.map((r) => ({
            id: r.trip_id,
            status: r.trip_status,
            pickup: r.trip_pickup,
            dropoff: r.trip_dropoff,
          })),
          row.speed_mps,
        )
      : [];
  const eta =
    row.status === 'DELIVERED'
      ? 0
      : (stops.find((s) => s.order_id === id && s.action === 'dropoff')?.eta_seconds ?? null);
  return { ...row, eta };
}

function payload(row: Snapshot) {
  return {
    ...view(row),
    order_id: row.id,
    eta_seconds: row.eta,
    eta_basis: row.eta ? (row.speed_mps === null ? 'typical_speed' : 'recent_pings') : null,
    eta: row.eta === null ? null : new Date(Date.now() + row.eta * 1000).toISOString(),
    location: row.online && row.pos ? { ...coordinates(row.pos), seen_at: row.seen_at } : null,
    rider_online: row.online,
  };
}

export async function tracking(server: FastifyInstance, db: Pool, url: string) {
  const app = server.withTypeProvider<TypeBoxTypeProvider>();
  const events = new EventEmitter().setMaxListeners(0);
  const streams = new Set<ServerResponse>();
  let closing = false;
  let listener: Client;
  let retry: NodeJS.Timeout | undefined;
  async function listen() {
    const client = (listener = new Client({ connectionString: url, connectionTimeoutMillis: 5000 }));
    const reconnect = () => {
      if (closing || retry || listener !== client) return;
      retry = setTimeout(() => {
        retry = undefined;
        void listen();
      }, 1000);
    };
    client.on('error', (err) => {
      app.log.warn({ err }, 'Tracking listener disconnected');
      reconnect();
    });
    client.on('end', reconnect);
    client.on('notification', (n) => {
      if (n.payload) events.emit(n.payload);
    });
    try {
      await client.connect();
      await client.query('LISTEN tracking');
      for (const id of events.eventNames()) events.emit(id);
    } catch (err) {
      app.log.warn({ err }, 'Tracking listener unavailable');
      await client.end().catch(() => {});
      reconnect();
    }
  }
  await listen();
  app.addHook('preClose', async () => {
    closing = true;
    clearTimeout(retry);
    for (const stream of streams) stream.end();
    await listener.end().catch(() => {});
  });

  app.get(
    '/api/orders/:id/track',
    {
      schema: {
        ...secured,
        tags: ['Tracking'],
        params: idParam,
        produces: ['text/event-stream'],
        summary: 'Stream authorized order snapshots over SSE',
        description:
          'Events are named tracking. Each includes status, rider_id, location, eta_seconds, eta_basis (recent_pings or typical_speed) and eta (UTC). Reconnect to get the latest committed state.',
      },
    },
    async (req, reply) => {
      const actor = requireRole(req, 'customer', 'admin');
      const { id } = req.params;
      await getOrder(db, id, actor);
      const out = reply.raw;
      reply.hijack();
      out.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        Connection: 'keep-alive',
      });
      out.write('retry: 1500\n\n');
      streams.add(out);
      let stale: NodeJS.Timeout | undefined;
      let busy = false,
        dirty = false,
        closed = false;
      // Coalesce bursts. Subscribing before the first read closes the snapshot/listen gap.
      async function refresh() {
        if (closed) return;
        if (busy) {
          dirty = true;
          return;
        }
        busy = true;
        try {
          do {
            dirty = false;
            if (out.writableNeedDrain || actor.exp * 1000 <= Date.now()) {
              out.end();
              return;
            }
            const row = await snapshot(db, id, actor);
            if (closed) return;
            // Recheck at the 60-second deadline even when no ping or status
            // notification arrives. Database time is the source of truth.
            clearTimeout(stale);
            if (row.online && row.freshness_ms)
              stale = setTimeout(refresh, Math.max(1, row.freshness_ms));
            out.write('event: tracking\ndata: ' + JSON.stringify(payload(row)) + '\n\n');
            if (['DELIVERED', 'CANCELLED'].includes(row.status)) {
              out.end();
              return;
            }
          } while (dirty);
        } catch (err) {
          app.log.warn({ err }, 'Tracking read failed');
          out.end();
        } finally {
          busy = false;
        }
      }
      const heartbeat = setInterval(refresh, 15000);
      out.once('close', () => {
        closed = true;
        events.off(id, refresh);
        clearInterval(heartbeat);
        clearTimeout(stale);
        streams.delete(out);
      });
      events.on(id, refresh);
      await refresh();
    },
  );
}
