import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

// Run once after the evaluator starts listening. Only the health verdict is
// public. No admin token or order data leaves this process's loopback path.
export async function checkOps(app: FastifyInstance) {
  const address = app.server.address();
  if (!address || typeof address === 'string') throw Error('TCP listener required');
  const token = app.jwt.sign(
    { sub: randomUUID(), role: 'admin', scope: 'check:delays' },
    { expiresIn: '15s' },
  );
  const response = await fetch('http://127.0.0.1:' + address.port + '/api/admin/delays', {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
    headers: { authorization: 'Bearer ' + token },
  });
  if (response.status !== 200) throw Error('Delay report returned HTTP ' + response.status);
  const result = (await response.json()) as { orders?: Array<Record<string, unknown>> };
  if (
    !Array.isArray(result.orders) ||
    result.orders.length > 100 ||
    !result.orders.every(
      (o) =>
        typeof o.order_id === 'string' &&
        typeof o.status === 'string' &&
        typeof o.delay_reason === 'string' &&
        Number.isInteger(o.seconds_in_state),
    )
  )
    throw Error('Unexpected delay report format');
}
