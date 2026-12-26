export type Geo = { lat: number; lng: number };
export type Actor = { id: string; token: string };
export type Session = { customer: Actor; restaurants: Actor[]; riders: Actor[]; expires: string };
export type Order = {
  id: string;
  status: string;
  restaurant_id: string;
  rider_id: string | null;
  eta_seconds: number | null;
  eta_basis?: string | null;
  traffic_adjustment_seconds?: number;
  delay_reason: string;
  pickup: Geo;
  dropoff: Geo;
  offer_id: string | null;
  offered_to: string | null;
  expires_at: string | null;
  total: number;
  paid: boolean;
  created_at: string;
  status_at: string;
};
export type Rider = {
  id: string;
  location: Geo;
  online: boolean;
  capacity: number;
  load: number;
  stops: { order_id: string; location: Geo; action: string; eta_seconds: number }[];
};
export type Board = { riders: Rider[]; orders: Order[] };
export type XY = [number, number];
export const names = [
  'Arjun Rao',
  'Kavya Shah',
  'Rohan Das',
  'Neha Joshi',
  'Aditya Roy',
  'Diya Jain',
  'Kabir Ali',
  'Maya Sen',
];
export const merchants = [
  'The Pizza Bakery',
  'Burger Foundry',
  'Noodle Bar',
  'Biryani House',
  'Green Bowl',
  'Dosa Corner',
  'Burrito Club',
];
export const areas = [
  'Indiranagar',
  'Vasanth Nagar',
  'Domlur',
  'Halasuru',
  'Shivaji Nagar',
  'Richmond Town',
  'Ulsoor',
];
export const dishes = [
  'Margherita pizza',
  'Classic cheeseburger',
  'Chilli garlic noodles',
  'Chicken biryani',
  'Avocado salad',
  'Masala dosa',
  'Paneer wrap',
];
export const prices = [489, 329, 395, 549, 289, 229, 419];
export const targets: XY[] = [
  [760, 168],
  [230, 182],
  [830, 355],
  [602, 112],
  [292, 240],
  [423, 393],
  [505, 170],
];
export const xy = (p: Geo): XY => [
  Math.round(500 + (p.lng - 77.61) / 0.000074),
  Math.round(315 - (p.lat - 12.977) / 0.000074),
];
export const coords = ([x, y]: XY): Geo => ({
  lat: 12.977 + (315 - y) * 0.000074,
  lng: 77.61 + (x - 500) * 0.000074,
});
export const area = (o: Order) =>
  areas[targets.findIndex(([x, y]) => Math.hypot(x - xy(o.dropoff)[0], y - xy(o.dropoff)[1]) < 2)] ??
  'Bengaluru';
export const statusNames: Record<string, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Preparing',
  READY: 'Ready',
  PICKED_UP: 'On the way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};
export const terminal = (o: Order) => o.status === 'DELIVERED' || o.status === 'CANCELLED';
export const code = (o: Order) => '#' + o.id.slice(0, 6).toUpperCase();
export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
  });
export const eta = (secs: number | null) =>
  secs == null ? '—' : Math.max(1, Math.ceil(secs / 60)) + ' min';
export const rupees = (o: Order) => '₹' + (o.total / 100).toLocaleString('en-IN');
export function streetPath(origin: XY, destination: XY): XY[] {
  // The schematic's demonstration corridor follows Brigade Road, then turns northeast.
  const [x, y] = origin;
  if (destination[0] === 760 && destination[1] === 168 && x >= 175 && x <= 760 && y >= 168 && y <= 380) {
    const line: XY[] = [
      [175, 380],
      [240, 380],
      [240, 330],
      [365, 330],
      [410, 285],
      [530, 285],
      [530, 230],
      [657, 230],
      [719, 168],
      [760, 168],
    ];
    const i = line.findIndex(([a, b], j) => j > 0 && x <= a && y >= b && (x !== a || y !== b));
    if (i >= 0) return [origin, ...line.slice(i)];
  }
  const [a, b] = destination;
  const turns: XY[] = [origin, [x, b], destination];
  return turns.filter(([a, b], i, ar) => !i || a !== ar[i - 1][0] || b !== ar[i - 1][1]);
}
export function nextPoint(from: Geo, to: Geo, step: number): Geo {
  const points = streetPath(xy(from), xy(to));
  const [x, y] = points[0];
  if (!points[1]) return to;
  let [a, b] = points[1];
  // Hold a single turn until reaching the destination's street.
  if (xy(to)[0] !== 760) {
    a = x;
    b = xy(to)[1];
    if (y === b) a = xy(to)[0];
  }
  const d = Math.hypot(a - x, b - y);
  if (!d || d <= step) return coords([a, b]);
  return coords([x + ((a - x) * step) / d, y + ((b - y) * step) / d]);
}
export async function api<T>(path: string, actor?: Actor, body?: unknown, key?: string): Promise<T> {
  const res = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    signal: AbortSignal.timeout(18000),
    headers: {
      ...(actor ? { authorization: 'Bearer ' + actor.token } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message ?? 'Request failed. Please retry.');
  return json;
}
export async function watchOrder(
  order: Order,
  session: Session,
  signal: AbortSignal,
  onData: (o: Order & { location: Geo | null }) => void,
  onState: (online: boolean) => void,
) {
  while (!signal.aborted) {
    try {
      const res = await fetch('/api/orders/' + order.id + '/track', {
        headers: { authorization: 'Bearer ' + session.customer.token, accept: 'text/event-stream' },
        signal,
      });
      if (!res.ok || !res.body) throw Error('No stream');
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const frames = buffer.split('\n\n');
        buffer = frames.pop()!;
        for (const frame of frames) {
          const data = frame.split('\n').find((l) => l.startsWith('data: '));
          if (!data || signal.aborted) continue;
          const snapshot = JSON.parse(data.slice(6));
          onData(snapshot);
          onState(true);
          if (terminal(snapshot)) return;
        }
      }
    } catch {
      if (signal.aborted) return;
    }
    if (signal.aborted) return;
    onState(false);
    await new Promise((resolve) => setTimeout(resolve, 1800));
  }
}
