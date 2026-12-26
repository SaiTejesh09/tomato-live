import { Type as T, type Static, type TProperties } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import '@fastify/jwt';
import type { Pool, PoolClient } from 'pg';

export const obj = <P extends TProperties>(properties: P) =>
  T.Object(properties, { additionalProperties: false });
export const uuid = T.String({ format: 'uuid' });
export const idParam = obj({ id: uuid });
export const geo = obj({
  lat: T.Number({ minimum: -90, maximum: 90 }),
  lng: T.Number({ minimum: -180, maximum: 180 }),
});
export const money = T.Integer({
  minimum: 1,
  maximum: 2000000000,
  description: 'Integer minor currency units',
});
export const states = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] as const;
export const status = T.Union(states.map((s) => T.Literal(s)));
export type State = (typeof states)[number];
export type Role = 'rider' | 'customer' | 'restaurant' | 'admin';
export type Actor = { sub: string; role: Role; exp: number; scope?: 'check:delays' };
declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: Omit<Actor, 'exp'>;
    user: Actor;
  }
}
export const orderInput = obj({
  restaurant_id: uuid,
  total: T.Optional(money),
  items: T.Optional(
    T.Array(
      obj({
        name: T.Optional(T.String({ minLength: 1, maxLength: 120 })),
        item_id: T.Optional(T.String({ minLength: 1, maxLength: 100 })),
        quantity: T.Integer({ minimum: 1, maximum: 1000 }),
        price: T.Optional(money),
        unit_price: T.Optional(money),
      }),
      { minItems: 1, maxItems: 100 },
    ),
  ),
  delivery_location: T.Optional(geo),
  dropoff: T.Optional(geo),
});
export type OrderInput = Static<typeof orderInput>;
export const orderSchema = obj({
  id: uuid,
  status,
  total: money,
  restaurant_id: uuid,
  customer_id: uuid,
  rider_id: T.Union([uuid, T.Null()]),
  paid: T.Boolean(),
  created_at: T.String(),
  status_at: T.String(),
  pickup: geo,
  dropoff: geo,
});
export const errorSchema = obj({ error: obj({ code: T.String(), message: T.String() }) });
export const secured = { security: [{ bearerAuth: [] }] };
export class ApiError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export function requireRole(req: FastifyRequest, ...allowed: Role[]) {
  if (!allowed.includes(req.user.role)) throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
  return req.user;
}
export function ownRider(req: FastifyRequest, id: string) {
  if (requireRole(req, 'rider').sub !== id) throw new ApiError(403, 'FORBIDDEN', 'Wrong rider');
}
export function missing(): never {
  throw new ApiError(404, 'NOT_FOUND', 'Resource not found');
}
export function conflict(message: string): never {
  throw new ApiError(409, 'CONFLICT', message);
}

export type Point = { x: number; y: number };
export type Order = {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: State;
  total: number;
  paid_at: Date | null;
  assigned_at: Date | null;
  created_at: Date;
  status_at: Date;
  pickup: Point;
  dropoff: Point;
  request_hash: string;
};
export const coordinates = (p: Point) => ({ lat: p.y, lng: p.x });
export function view(o: Order) {
  return {
    id: o.id,
    status: o.status,
    total: o.total,
    customer_id: o.customer_id,
    restaurant_id: o.restaurant_id,
    rider_id: o.rider_id,
    paid: !!o.paid_at,
    created_at: o.created_at.toISOString(),
    status_at: o.status_at.toISOString(),
    pickup: coordinates(o.pickup),
    dropoff: coordinates(o.dropoff),
  };
}
export function authorizeOrder(o: Order | undefined, actor: Actor) {
  if (!o) missing();
  if (actor.role !== 'admin' && o[`${actor.role}_id`] !== actor.sub)
    throw new ApiError(403, 'FORBIDDEN', 'This order belongs to another actor');
  return o;
}
export async function getOrder(db: Pool | PoolClient, id: string, actor: Actor, lock = false) {
  const result = await db.query<Order>(
    'SELECT * FROM orders WHERE id=$1' + (lock ? ' FOR UPDATE' : ''),
    [id],
  );
  return authorizeOrder(result.rows[0], actor);
}
