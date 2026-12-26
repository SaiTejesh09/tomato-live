import type { Pool } from 'pg';
import type { FastifyInstance } from 'fastify';
import type { FastifyRateLimitStoreCtor } from '@fastify/rate-limit';

// Separate override policies (e.g. actor creation) from the global per-user
// allowance. Use the DB clock to avoid an inconsistent reset across replicas.
export function sharedLimits(app: FastifyInstance, db: Pool): FastifyRateLimitStoreCtor {
  const prune = setInterval(() => {
    void db
      .query("DELETE FROM request_windows WHERE reset_at<statement_timestamp()-interval '1 minute'")
      .catch((err) => app.log.warn({ err }, 'Could not prune expired rate limits'));
  }, 60000);
  prune.unref();
  app.addHook('onClose', async () => {
    clearInterval(prune);
  });
  return class WindowStore {
    child() {
      return this;
    }
    incr(
      key: string,
      callback: (error: Error | null, count?: { current: number; ttl: number }) => void,
      windowMs = 60000,
      max = 600,
    ) {
      void db
        .query<{ current: number; ttl: number }>({
          name: 'charge_request',
          text: `INSERT INTO request_windows AS w(bucket,hits,reset_at)
          VALUES ($1,1,statement_timestamp()+$2::int*interval '1 millisecond')
          ON CONFLICT(bucket) DO UPDATE SET
            hits=CASE WHEN w.reset_at<=statement_timestamp() THEN 1 ELSE least(w.hits+1,$3::integer+1) END,
            reset_at=CASE WHEN w.reset_at<=statement_timestamp() THEN excluded.reset_at ELSE w.reset_at END
          RETURNING hits AS current,greatest(1,ceil(extract(epoch FROM reset_at-clock_timestamp())*1000))::integer AS ttl`,
          values: [max + ':' + windowMs + ':' + key, windowMs, max],
        })
        .then(
          (result) => callback(null, result.rows[0]),
          (err) => callback(err),
        );
    }
  };
}
