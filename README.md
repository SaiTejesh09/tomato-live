# Tomato Live

[Live dispatch dashboard](https://tomato-live-xjp1.onrender.com/) · [API documentation](https://tomato-live-xjp1.onrender.com/docs) · [Health](https://tomato-live-xjp1.onrender.com/health) · [OpenAPI JSON](https://tomato-live-xjp1.onrender.com/docs/json)

This public evaluation service is for synthetic orders only. Allow for a cold start on the free instance.

An order dispatch and tracking API built with TypeScript, Fastify and PostgreSQL 17. One service runs the HTTP API, independent queue consumers, and an SSE gateway. PostgreSQL is the source of truth for payment events, orders, positions, jobs, and rider reservations.

[Deploy on Render](https://render.com/deploy?repo=https://github.com/SaiTejesh09/tomato-live) · [OpenAPI locally](http://localhost:3000/docs) · [Integration tests](test/api.test.ts) · [Database invariants](db/001.sql)

## Try a delivery

Open the [dashboard](https://tomato-live-xjp1.onrender.com/) and select **New order**. Choose a restaurant and destination, place the order and simulate the payment. Accept as the restaurant, mark the food ready and wait for the worker to offer it to a rider. Accept before the countdown ends, then confirm pickup. Close the dialog to follow the rider, or use the chat button to ask about a delay. Use **View details** to mark delivery. Leaving an offer unanswered lets you watch reassignment.

The React dashboard uses an illustrated Bengaluru street map with synthetic coordinates. The selected order subscribes to the authenticated SSE endpoint. While the tab is visible, the simulator sends GPS pings every five seconds. Speed controls affect motion only. A rider waits at each stop for confirmation. Under **Riders**, open the rider with two slots in use to inspect a shared itinerary. The **Activity** view shows current delay indicators for this workspace.

With `ENABLE_EVAL=true`, each new browser session starts with eight riders and ten example orders. Transitions on newly placed orders use the normal role-specific API. The server signs the mock payment and passes it through the webhook verifier. Demo credentials stay in tab session storage and expire after four hours. Each workspace has a separate dispatch pool, excluded from evaluator traffic and ops reports. The profile menu starts a fresh workspace. Without evaluation mode, the demo routes are disabled and the home page opens Swagger.

## Run it

With Node.js 22.14+ and npm, under a non-root user, run the following from the repository root.

```sh
npm ci
npm run demo
```

The demo binds to loopback, enables the evaluator, and starts an isolated PostgreSQL process. Its database is temporary. Use a second terminal for the simulator. For a persistent local database, use `docker compose up --build --wait` instead of starting the demo. Both use port 3000. Compose stores data in a named volume and exposes only the loopback HTTP port.

| Check | Command |
| --- | --- |
| Local dashboard | [Dispatch](http://localhost:3000/) |
| Interactive API and schema | [Swagger UI](http://localhost:3000/docs) and [OpenAPI JSON](http://localhost:3000/docs/json) |
| Database readiness | `curl http://localhost:3000/health` |
| Compile strict TypeScript | `npm run build` |
| Integration suite with a disposable PostgreSQL cluster | `npm test` |
| 200 orders with 100 moving riders against a clean running API | `npm run simulate` |
| 300 orders with 100 riders on an isolated service, Bash | `ORDERS=300 npm run simulate -- --local` |
| Same run, PowerShell | `$env:ORDERS="300"; npm run simulate -- --local` |

For existing PostgreSQL, copy `.env.example` to `.env`, set the database URL and a random JWT secret, then run `npm run build` and `node --env-file=.env dist/src/main.js`. Migrations run at startup under a transaction-scoped advisory lock. Set `BASE_URL` to run the simulator against another **isolated** deployment. It creates real test orders and aborts on an unfamiliar offer.

## Evaluator walkthrough

1. Call `POST /api/eval/actors` with the following JSON. The hook is registered only when `ENABLE_EVAL=true`. It never creates admins.

   ```json
   {"riders":2,"restaurants":1,"customers":1,"near":{"lat":12.9716,"lng":77.5946},"rider_capacity":2}
   ```

   The response contains `riders`, `restaurants` and `customers`. Each record has an `id` and a 12-hour `token`. Riders also have `capacity` and an initial nearby position. On protected requests send `Authorization: Bearer <token>`. Swagger's Authorize field accepts the token alone.

2. As the customer, send `POST /api/orders` with a fresh `Idempotency-Key` header and a body like this, replacing the restaurant ID.

   ```json
   {
     "restaurant_id": "4b5ed4fa-481a-4ef1-ad9e-b115221ad8d3",
     "items": [{"name":"Tomato soup","quantity":2,"unit_price":250}],
     "total": 500,
     "delivery_location": {"lat":12.9791,"lng":77.6041}
   }
   ```

   Money is an integer in minor units. A total alone or fully priced items suffice. If both are supplied they must agree. The restaurant's position is the pickup. The customer's seeded position is the default destination. A fresh request creates a `PLACED` order with HTTP 201. The same customer, key and normalized payload return the existing order with HTTP 200. Reusing the key with different content returns 409. The response includes `id`, `status`, `total`, `paid` and `rider_id`.

3. Sign a payment and POST the exact signed bytes to `/api/payments/webhook`. The following Node.js example uses the public evaluator secret. Pass the order's actual `id` and `total` to `pay`.

   ```js
   import { createHmac, randomUUID } from 'node:crypto';

   async function pay(id, total) {
     const t = Math.floor(Date.now() / 1000);
     const body = JSON.stringify({
       id: randomUUID(),
       type: 'payment.succeeded',
       data: { order_id: id, amount: total }
     });
     const sig = createHmac('sha256', 'whsec_aiopen_r2_test')
       .update(t + '.' + body).digest('hex');
     const response = await fetch('http://localhost:3000/api/payments/webhook', {
       method: 'POST',
       headers: { 'Content-Type': 'application/json', 'X-Signature': 't=' + t + ',v1=' + sig },
       body
     });
     if (!response.ok) throw Error(await response.text());
   }
   ```

   The webhook checks a five-minute timestamp window, compares the MAC in constant time before parsing JSON, locks the order and verifies the exact amount. Unique constraints protect both the event ID and order ID. A replay receives 409 without another state change. Success records payment. The restaurant still has to accept the order.

4. As the restaurant, send `POST /api/orders/:id/status` with `{"status":"ACCEPTED"}`, then `{"status":"READY"}`. Each request commits one transition. The READY transaction enqueues work and returns immediately.

5. As each rider, send `POST /api/riders/:id/location` every five seconds with `{"lat":12.972,"lng":77.595}`. Poll `GET /api/riders/:id/offers` for `{"offers":[{"offer_id":"…","order_id":"…"}]}`. The selected rider sends `POST /api/riders/:id/offers/:offerId/accept` with an empty JSON object within 30 seconds. The accepted order remains READY with a rider assigned. `GET /api/riders/:id/route` gives the rider's ordered stops.

6. The assigned rider posts `PICKED_UP`, then `DELIVERED` to the same status endpoint. The customer, restaurant, assigned rider and admin can read `GET /api/orders/:id`. The [simulator](scripts/simulate.ts) implements this entire path with real HTTP requests.

### State and access rules

| Current state | Next state | Actor and condition |
| --- | --- | --- |
| PLACED | ACCEPTED | Restaurant, after payment |
| ACCEPTED | READY | Restaurant |
| READY | PICKED_UP | Assigned rider |
| PICKED_UP | DELIVERED | Assigned rider |
| PLACED | CANCELLED | Customer or restaurant |
| ACCEPTED | CANCELLED | Restaurant |
| READY | CANCELLED | Admin only |

Admins may perform any legal transition. Payment and assignment guards still apply. Delivered and cancelled orders are terminal. Cancelling a paid order records the cancellation only. The mock provider has no refund contract. The CLI `node --env-file=.env dist/scripts/admin.js` after a full local build mints a one-hour admin JWT using the service's database and signing secret. Keep it private.

Errors share one envelope, for example `{"error":{"code":"CONFLICT","message":"Payment is required"}}`. Invalid input returns 400, missing or invalid authentication 401, forbidden access 403, missing records 404, conflicts 409 and throttled requests 429.

## Tracking and support

Open the stream as the owning customer or an admin at any point in the order lifecycle.

```sh
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  "http://localhost:3000/api/orders/$ORDER_ID/track"
```

Each SSE event is named `tracking`. Its JSON includes the order, `order_id`, `rider_online`, `location` (lat, lng, seen_at), `eta_seconds` and `eta` (UTC timestamp). Use streaming fetch for bearer headers in a browser. The initial snapshot is followed by committed changes and a 15-second refresh. Reconnect to obtain the latest state. There is no replay log. Streams close after a terminal event or token expiry. No position is shared before assignment, after completion or when the rider goes offline.

PostgreSQL NOTIFY carries only affected order IDs. Each API process maintains one LISTEN connection and fans out invalidations to its subscribers. A dropped listener reconnects and refreshes active subscriptions. Snapshot reads coalesce concurrent changes. A slow client is disconnected when its output buffer fills. The gateway reloads active stops at one database snapshot, and serializes only the requested order.

The route planner checks every feasible pickup-before-dropoff sequence for up to two orders. For larger loads it takes the nearest feasible stop. Each leg adds 1.25 times great-circle distance divided by estimated travel speed, plus 90 seconds for a pickup or 30 seconds for a dropoff. Tracking, support, the rider route and the dashboard all use this calculation.

The SSE field `eta_basis` starts at `typical_speed` (20 km/h) and switches to `recent_pings` when valid movement is available. A PostgreSQL trigger uses server timestamps to smooth consecutive GPS samples, weighting the newest observation at 25%. Intervals below two seconds and jumps above 20 m/s are ignored. The model caps samples at 2.5–10 m/s to limit noise and resets after a 20-second gap. At 60 seconds the server rechecks the rider and withholds stale coordinates and ETA. This measures observed movement without a traffic feed or stored route history.

`POST /api/support/ask` accepts `{"order_id":"…","question":"Where is my order?"}` or `{"order_id":"…","question":"Why is it late?"}`. Only customers and admins can ask. Without an ID the customer must have exactly one order.

With `GEMINI_API_KEY` set, Gemini function calling chooses between `trackOrder` and `explainDelay`. Only allowlisted delivery keywords go to Gemini. The model receives no token, order ID, address, coordinates, or payment data. Both tools are read-only and accept no model-supplied parameters. After inference the server refreshes the authorized snapshot. The answer is rendered from current database facts, including status, delay evidence and ETA. Only tool choices are cached, for five minutes. The response includes `provider`, `intent`, `tools` and `delay_reason`.

If the key is missing, the provider times out, quota is exhausted, or the tool call is invalid, a local multinomial Naive Bayes classifier selects the same tools. Configure the key in the service environment, never in source control. `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`.

`GET /api/admin/delays` lists the 100 oldest active orders by time in state. Labels distinguish pending payment, restaurant acceptance, preparation over 20 minutes, waiting for a rider, lost signal, pickup wait over 10 minutes and transit over 30 minutes. These are operational indicators. The system cannot infer traffic, kitchen problems or a customer's promised time.

In evaluation mode the service makes one authenticated HTTP request to the admin delay endpoint over loopback on startup. A server-only 15-second token works for that read alone. The check validates the status code, fields and result limit. Only the verdict is exposed in the `X-Ops-Check` header on `/health`. The `X-Release` header identifies the exact Render commit. Check both with `curl -i https://tomato-live-xjp1.onrender.com/health`.

## Concurrency walkthrough

```mermaid
flowchart LR
  API[Orders and payments] -->|one transaction| PG[(PostgreSQL)]
  PG -->|due jobs| W[Dispatch workers]
  W -->|offer and reservation| PG
  R[Rider API] -->|pings and claims| PG
  PG -->|committed order IDs| SSE[Tracking gateway]
  SSE -->|SSE snapshots| C[Customer]
  S[Support tools] -->|authorized reads| PG
```

**Can two riders take one order?** Workers claim due jobs and orders with `FOR UPDATE SKIP LOCKED`. Each worker calls [dispatch_next](db/004.sql) once per attempt. Selection, expiration, capacity reservation and rescheduling happen in one database transaction, so the worker never holds a row lock across a network round trip. A partial unique index permits only one OPEN or ASSIGNED offer per order. Accept and cancel lock the same order. The winning claim changes the offer, records the rider and removes the job in one transaction. A competing or repeated claim returns 409.

**Can a rider exceed capacity?** The worker locks a free rider row. A database trigger increments the reservation count conditionally, with a check constraint enforcing the capacity bound. OPEN offers already consume slots. Accepting never charges twice. Expiry, cancellation and delivery release the slot in the same transaction that closes the offer. A failed transaction rolls everything back.

**What if an accept arrives after 30 seconds?** The claim evaluates `expires_at > clock_timestamp()` in PostgreSQL after acquiring the order lock. A late request loses even if the worker is down. The job's next run is the exact database expiration time. The worker expires the reservation and tries a fresh rider first. The same rider has a 30-second cooldown after expiry. With no candidates, the job retries with a bounded 0.5 to 2 second backoff. A restart resumes the durable queue.

**How do location writes scale?** Each rider owns one upserted position row, separate from the capacity lock. At 100 riders and five-second pings, steady load is about 20 writes per second. A GiST point index narrows a bounding box, then exact great-circle distance selects the nearest unlocked eligible rider. An indexed timestamp excludes riders silent for 60 seconds. Under contention a locked rider is skipped. Monitor query plans and vacuum behavior as the city grows.

**How is demand handled?** For an isolated order the first search covers 2 km. For a backlog of two to nine nearby jobs in the same pool, the worker compares demand with the remaining slots of online riders within 2 km. When demand exceeds local capacity, or there are at least ten nearby jobs, it immediately searches the full configured radius (5 km by default). Expirations and misses also widen the next pass. The distance order and capacity checks stay in force. [Integration tests](test/dashboard.test.ts) cover both supply pressure and the ten-job threshold.

**How fast is dispatch?** Successful claims include a `Server-Timing` metric named `first-offer`. PostgreSQL measures milliseconds from READY to the first offer, including time waiting for spare capacity. The simulator reports the median and p95 separately from the end-to-end acceptance times, which include HTTP latency and rider polling.

## Render and operating limits

The [Blueprint](render.yaml) defines one Docker web service in Singapore and a PostgreSQL database on the private network. It generates the JWT secret, enables the evaluator and sets `WEBHOOK_SECRET=whsec_aiopen_r2_test`. Use the deploy link above, review the plan in Render, apply the Blueprint and check `/health` and `/docs` on the resulting URL. No separate queue service is required. See [Render's Blueprint reference](https://render.com/docs/blueprint-spec).

The default [free Render plan](https://render.com/docs/free) sleeps after 15 idle minutes and the free database expires after 30 days. While asleep, dispatch is paused. For continuous dispatch use an always-on web service and persistent database. Never use the public mock payment key or open actor provisioning with real orders. For a production catalog, replace client-supplied mock prices with server-side pricing and use an identity provider to provision actors.

| Environment variable | Default or requirement |
| --- | --- |
| `DATABASE_URL` | Required for normal startup. Use a direct connection for LISTEN. |
| `JWT_SECRET` | At least 32 characters. Required in production, ephemeral when omitted in development. |
| `WEBHOOK_SECRET` | Required in production, evaluator default in development |
| `ENABLE_EVAL` | Off unless explicitly set to `true` |
| `DISPATCH_WORKERS`, `DISPATCH_RADIUS_M` | 4 async loops, 5000 m maximum |
| `PG_POOL_SIZE` | 16 plus one listener connection per replica. Blueprint uses 12 plus one. |
| `RATE_LIMIT_PER_MINUTE` | 600 per authenticated actor or source IP across replicas. Separate policies allow 15 evaluator seeds and 12 dashboard sessions per minute per source IP. |
| `PORT`, `LOG_LEVEL` | 3000 and info |

An atomic PostgreSQL upsert charges each request to a shared fixed window using database time. Expired rows are pruned every minute. This adds one short query per limited request. The unlogged counter table survives API restarts but can reset on a database crash. The service returns 429 and a Retry-After header when the allowance is exhausted.

Tests run on an isolated real database, advance stored deadlines to make timeout cases deterministic, and exercise HTTP streaming, concurrent claims, idempotency, webhook replays, authorization, cancellation and slot release. The simulator checks every accepted rider ID and tracks concurrent loads. Local mode also checks for stranded jobs and reservations directly in PostgreSQL.
