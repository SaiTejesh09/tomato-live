import { randomBytes } from 'node:crypto';

function integer(key: string, fallback: number, min: number, max: number) {
  const n = Number(process.env[key] ?? fallback);
  if (!Number.isInteger(n) || n < min || n > max) throw Error('Invalid ' + key);
  return n;
}

export function config() {
  const prod = process.env.NODE_ENV === 'production';
  const jwt = process.env.JWT_SECRET ?? (prod ? '' : randomBytes(32).toString('hex'));
  if (jwt.length < 32) throw Error('JWT_SECRET needs at least 32 characters');
  const secret = process.env.WEBHOOK_SECRET ?? (prod ? '' : 'whsec_aiopen_r2_test');
  if (!secret) throw Error('Missing WEBHOOK_SECRET');
  let database = process.env.DATABASE_URL;
  if (process.env.NEON_DATABASE_URL) {
    if (!URL.canParse(process.env.NEON_DATABASE_URL)) throw Error('Invalid destination URL');
    const dest = new URL(process.env.NEON_DATABASE_URL);
    if (
      !['postgres:', 'postgresql:'].includes(dest.protocol) ||
      !dest.hostname.endsWith('.neon.tech') ||
      dest.hostname.includes('-pooler.') ||
      !['require', 'verify-full'].includes(dest.searchParams.get('sslmode') ?? '')
    )
      throw Error('Use a direct Neon TLS connection');
    dest.searchParams.set('sslmode', 'verify-full');
    database = dest.href;
  }
  if (!database) throw Error('Missing DATABASE_URL');
  return {
    jwt,
    secret,
    database,
    cutover: !!process.env.NEON_DATABASE_URL,
    evalMode: process.env.ENABLE_EVAL === 'true',
    port: integer('PORT', 3000, 1, 65535),
    radius: integer('DISPATCH_RADIUS_M', 5000, 100, 50000),
    workers: integer('DISPATCH_WORKERS', 4, 1, 16),
    poolSize: integer('PG_POOL_SIZE', 16, 3, 60),
    logging: process.env.LOG_LEVEL ?? 'info',
    rateLimit: integer('RATE_LIMIT_PER_MINUTE', 600, 10, 100000),
  };
}
export type Config = ReturnType<typeof config>;
