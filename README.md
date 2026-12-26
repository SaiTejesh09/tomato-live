# Tomato Live

[Live dashboard](https://tomato-live-xjp1.onrender.com/) · [API docs](https://tomato-live-xjp1.onrender.com/docs) · [Health](https://tomato-live-xjp1.onrender.com/health?db=1)

A food delivery backend built with TypeScript, Fastify and PostgreSQL 17. The React dashboard runs a private demo fleet. Choose **New order** to try checkout, dispatch and tracking.

## Run locally

Use Node.js 22.14+ and run these commands as a regular user.

```sh
npm ci
npm run demo
```

Open [localhost:3000](http://localhost:3000). The demo uses a temporary PostgreSQL database. For persistent local data, use `docker compose up --build --wait` instead.

## Test an order

1. Create test users through `POST /api/eval/actors`. Use their bearer tokens in [Swagger](https://tomato-live-xjp1.onrender.com/docs).
2. As the customer, send `POST /api/orders` with an `Idempotency-Key`, a `restaurant_id` and a `total` in minor units.
3. Send a signed `payment.succeeded` event to `/api/payments/webhook`. [The simulator](scripts/simulate.ts) shows how to sign the raw body.
4. The restaurant marks the order ACCEPTED, then READY. A worker offers it to the nearest eligible rider. Accept within 30 seconds, then mark it PICKED_UP and DELIVERED.

## Dispatch and tracking

READY queues a durable job. Workers lock orders and riders with `SKIP LOCKED`. A unique index prevents competing offers. Each offer reserves a slot until expiry, cancellation or delivery. High demand expands the initial search from 2 to 5 km.

Riders ping every five seconds. Customers receive SSE updates at `GET /api/orders/:id/track`. ETA uses the rider’s pace and recent speeds from at least three nearby riders heading the same way. After 60 seconds of silence, location and ETA disappear.

Gemini selects a read-only support tool. The API answers from order records and falls back to local intent detection when Gemini is unavailable.

## Tests and deployment

```sh
npm test
npm run build
npm run simulate -- --local
```

The simulator runs 200 orders with 100 riders. Set `ORDERS=300` for the larger test.

See [.env.example](.env.example) for settings. Use a direct PostgreSQL connection for LISTEN. Keep secrets in the service environment. The public demo uses test payments and synthetic users only. Free hosting can cold-start.
