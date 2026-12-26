import { Type as T } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { ApiError, obj, requireRole, secured, status, uuid, type Actor } from './contracts.js';
import { snapshot, type Snapshot } from './tracking.js';
import { createSelector } from './gemini.js';

// Local multinomial naive Bayes intent model. Its only authority is selecting
// read tools. IDs come from validated parameters and the authenticated caller.
const examples = {
  track: [
    'where is my order',
    'where is my rider now',
    'show delivery status',
    'has my food been picked up',
    'track my order',
    'when will it arrive',
    'how far away is my delivery',
    'what is the eta',
    'is my food ready',
  ],
  delay: [
    'why is it late',
    'why is my order delayed',
    'what is taking so long',
    'still waiting for my delivery',
    'why has it not arrived yet',
    'what caused the delay',
    'is the rider stuck',
    'food running late',
    'why so slow',
  ],
};
const words = (s: string) => s.toLowerCase().match(/[a-z]+/g) ?? [];
const vocabulary = new Set(words(Object.values(examples).flat().join(' ')));
const model = Object.values(examples).map((lines) => {
  const tokens = words(lines.join(' '));
  return new Map(
    [...vocabulary].map((word) => [
      word,
      Math.log((1 + tokens.filter((w) => w === word).length) / (tokens.length + vocabulary.size)),
    ]),
  );
});
export function intent(text: string) {
  const features = words(text);
  if (
    !features.some((w) =>
      /^(where|when|eta|arriv\w*|food|order|deliver\w*|status|rider|late|slow|delay\w*|waiting|long|stuck|track\w*)$/.test(
        w,
      ),
    )
  )
    throw new ApiError(400, 'UNSUPPORTED_QUESTION', 'Ask about order tracking or a delivery delay');
  const scores = model.map((m) => features.reduce((sum, w) => sum + (m.get(w) ?? 0), 0));
  return scores[1] > scores[0] ? 'delay' : 'track';
}

type Facts = Pick<Snapshot, 'status' | 'paid_at' | 'online' | 'rider_id' | 'age'>;
export function delayReason(o: Facts) {
  if (o.status === 'DELIVERED' || o.status === 'CANCELLED') return 'CLOSED';
  if (o.status === 'PLACED') return !o.paid_at ? 'PAYMENT_PENDING' : 'AWAITING_RESTAURANT';
  if (o.status === 'ACCEPTED' && o.age > 1200) return 'PREPARATION_OVERRUN';
  if (o.status === 'READY' && !o.rider_id) return 'AWAITING_RIDER';
  if (o.rider_id && !o.online) return 'RIDER_SIGNAL_LOST';
  if (o.status === 'READY' && o.age > 600) return 'PICKUP_WAIT';
  if (o.status === 'PICKED_UP' && o.age > 1800) return 'LONG_TRANSIT';
  return 'NO_CONFIRMED_DELAY';
}
const evidence = {
  CLOSED: 'The order is closed.',
  PAYMENT_PENDING: 'Payment confirmation is pending.',
  AWAITING_RESTAURANT: 'Payment succeeded. The restaurant has not accepted yet.',
  PREPARATION_OVERRUN: 'The restaurant accepted more than 20 minutes ago and has not marked it ready.',
  AWAITING_RIDER: 'The order is ready. No rider has accepted yet.',
  RIDER_SIGNAL_LOST: 'There is no rider location from the last 60 seconds.',
  PICKUP_WAIT: 'The order has been ready for over 10 minutes and pickup is pending.',
  LONG_TRANSIT: 'Pickup was recorded over 30 minutes ago. The cause is unknown.',
  NO_CONFIRMED_DELAY: 'The current records do not confirm a delay.',
};
const stage = {
  PLACED: 'Your order has been placed.',
  ACCEPTED: 'The restaurant has accepted your order.',
  READY: 'Your order is ready for pickup.',
  PICKED_UP: 'Your rider has picked up your order.',
  DELIVERED: 'Your order has been delivered.',
  CANCELLED: 'Your order was cancelled.',
};
async function lookupOrder(db: Pool, actor: Actor, orderId?: string) {
  if (!orderId) {
    if (actor.role !== 'customer') throw new ApiError(400, 'ORDER_REQUIRED', 'Specify an order');
    const { rows } = await db.query(
      'SELECT id FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 2',
      [actor.sub],
    );
    if (!rows.length) throw new ApiError(404, 'NOT_FOUND', 'You have no orders');
    if (rows.length !== 1) throw new ApiError(400, 'ORDER_REQUIRED', 'Specify which order to track');
    orderId = rows[0].id as string;
  }
  return snapshot(db, orderId, actor);
}

// Only these named, read-only tools can run. Keep a trace of actual invocations.
async function answerWithTools(
  db: Pool,
  actor: Actor,
  orderId: string | undefined,
  question: string,
  select: ReturnType<typeof createSelector>,
) {
  const fallback = intent(question);
  const tools: string[] = [];
  const call = <T>(name: string, run: () => T) => {
    tools.push(name);
    return run();
  };
  const authorized = await call('lookupOrder', () => lookupOrder(db, actor, orderId));
  const { name, provider } = await select(question, fallback);
  const kind = name === 'explainDelay' ? 'delay' : 'track';
  // The tool gets a server-authorized ID. Re-read after inference so a concurrent
  // delivery cannot expose a stale rider position or a superseded status.
  const o = await call(name, () => snapshot(db, authorized.id, actor));
  const reason = call('delayReason', () => delayReason(o));
  const explanation =
    reason !== 'CLOSED' && (kind === 'delay' || reason !== 'NO_CONFIRMED_DELAY')
      ? ' ' + evidence[reason]
      : '';
  const location =
    kind === 'track'
      ? call('riderPosition', () =>
          o.online && o.pos ? ` Rider location is ${o.pos.y.toFixed(5)}, ${o.pos.x.toFixed(5)}.` : '',
        )
      : '';
  const eta = o.eta ? ` Estimated arrival in ${Math.ceil(o.eta / 60)} min.` : '';
  const progress = o.status === 'READY' && o.rider_id ? ' A rider has accepted the pickup.' : '';
  return {
    order_id: o.id,
    status: o.status,
    answer:
      stage[o.status] +
      progress +
      explanation +
      location +
      eta +
      (o.eta_basis === 'local_traffic'
        ? ' The estimate includes recent speeds of nearby riders going the same way.'
        : ''),
    eta_basis: o.eta_basis,
    traffic_adjustment_seconds: o.traffic_adjustment_seconds,
    intent: kind,
    provider,
    tools,
    eta_seconds: o.eta,
    delay_reason: reason,
  };
}

export function support(server: FastifyInstance, db: Pool) {
  const select = createSelector(
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite',
    server.log,
  );
  const app = server.withTypeProvider<TypeBoxTypeProvider>();
  const question = T.String({ minLength: 1, maxLength: 500 });
  app.post(
    '/api/support/ask',
    {
      schema: {
        ...secured,
        tags: ['Support'],
        summary: 'Ask about status, ETA or delay',
        body: obj({
          order_id: T.Optional(uuid),
          question: T.Optional(question),
          message: T.Optional(question),
        }),
        response: {
          200: obj({
            order_id: uuid,
            status,
            answer: T.String(),
            eta_seconds: T.Union([T.Integer(), T.Null()]),
            eta_basis: T.Union([T.String(), T.Null()]),
            traffic_adjustment_seconds: T.Integer(),
            delay_reason: T.String(),
            intent: T.String(),
            provider: T.Union([T.Literal('gemini'), T.Literal('local')]),
            tools: T.Array(T.String()),
          }),
        },
      },
    },
    async (req) => {
      const actor = requireRole(req, 'customer', 'admin');
      return answerWithTools(
        db,
        actor,
        req.body.order_id,
        req.body.question ?? req.body.message ?? '',
        select,
      );
    },
  );
  app.get(
    '/api/admin/delays',
    {
      schema: {
        ...secured,
        tags: ['Support'],
        summary: 'Classify the 100 oldest active orders',
        response: {
          200: obj({
            orders: T.Array(
              obj({ order_id: uuid, status, seconds_in_state: T.Integer(), delay_reason: T.String() }),
              { maxItems: 100 },
            ),
          }),
        },
      },
    },
    async (req) => {
      requireRole(req, 'admin');
      const { rows } = await db.query<Facts & { id: string }>(`SELECT o.id,o.status,o.rider_id,o.paid_at,
      coalesce(p.seen_at>statement_timestamp()-interval '60 seconds',false) online,
      floor(extract(epoch from statement_timestamp()-o.status_at))::int age
      FROM orders o LEFT JOIN positions p ON p.rider_id=o.rider_id
      WHERE o.demo_id IS NULL AND o.status NOT IN ('DELIVERED','CANCELLED') ORDER BY o.status_at LIMIT 100`);
      return {
        orders: rows.map((o) => ({
          order_id: o.id,
          status: o.status,
          seconds_in_state: o.age,
          delay_reason: delayReason(o),
        })),
      };
    },
  );
}
