# Tomato Live

**Live demo** · [https://tomato-live-xjp1.onrender.com/](https://tomato-live-xjp1.onrender.com/)

[API docs](https://tomato-live-xjp1.onrender.com/docs) · [OpenAPI JSON](https://tomato-live-xjp1.onrender.com/docs/json) · [Database health](https://tomato-live-xjp1.onrender.com/health?db=1)

Tomato Live matches ready orders with nearby riders. Customers can follow their food on a map, see the ETA change and ask about delays.

![Demo delivery from The Pizza Bakery to Indiranagar, with Arjun Rao 12 minutes away](docs/delivery.png)

## Try a delivery

Choose **New order**, pick a restaurant and destination, then place the order. Select **Simulate payment**, **Accept as restaurant** and **Mark food ready**.

Let the 30-second countdown expire to watch the offer move to another rider. Accept the next offer and confirm pickup to follow the rider across Bengaluru. To see two deliveries on one route, open **Riders** and pick a rider using both slots.

The demo uses simulated riders and payments. Render Free may take a minute to wake up.

## How it works

The React dashboard talks to a TypeScript backend running on Render. Fastify serves the API, and PostgreSQL 17 on Neon stores orders, rider positions and the dispatch queue.

![Architecture showing how Fastify queues orders, workers reserve riders and the SSE gateway streams updates to customers](docs/architecture.png)

- Retry checkout with the same `Idempotency-Key` to get the original order. The restaurant can accept it once the [webhook](src/payments.ts) verifies payment.
- Marking an order `READY` queues a [dispatch job](db/004.sql). The worker offers it to the nearest available rider, widening the search from 2 km to 5 km under load. Each offer reserves a slot. [Database constraints](db/001.sql) prevent double assignment and overbooking.
- Riders ping every five seconds. [Server-sent events](src/tracking.ts) deliver status, location and ETA. [Traffic estimates](src/traffic.ts) use speeds from at least three nearby riders heading the same way. After 60 seconds of silence, tracking hides the location and ETA.
- Gemini selects a [read-only tool](src/support.ts). The server answers from the order record. A local classifier takes over if Gemini is unavailable.

## Run locally

Use Node.js 22.14+ as a regular user.

```sh
npm ci
npm run demo
```

Open [localhost:3000](http://localhost:3000). The demo database is temporary. Use `docker compose up --build --wait` for persistent data. See [.env.example](.env.example) for settings.

## Test the backend

In [Swagger](https://tomato-live-xjp1.onrender.com/docs), call `POST /api/eval/actors` and paste an actor’s JWT into **Authorize**. See the [simulator](scripts/simulate.ts) for a signed payment example.

```sh
npm test
npm run build
npm run simulate -- --local
```

The simulator runs 200 orders with 100 moving riders and accelerates delivery. Set `ORDERS=300` for the larger run.

On Render, [commit 40f881e](https://github.com/SaiTejesh09/tomato-live/commit/40f881e63ebb5e34cb77a5c7a5a7159e8110e8fd) handled **300 simulated orders in 48.9 seconds** with 100 riders, zero duplicate assignments and zero capacity violations. The median wait from `READY` to the first offer was **135 ms**.
