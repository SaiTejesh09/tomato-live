import { Pool, type PoolClient } from 'pg';
import { readFile } from 'node:fs/promises';
import type { Config } from './config.js';

export function database(cfg: Config) {
  const db = new Pool({
    connectionString: cfg.database,
    max: cfg.poolSize,
    connectionTimeoutMillis: 10000,
    enableChannelBinding: true,
    statement_timeout: 10000,
    idle_in_transaction_session_timeout: 15000,
  });
  db.on('error', (err) => console.error('Postgres client error', err.message));
  return db;
}

export async function tx<T>(pool: Pool, work: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const result = await work(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    c.release();
  }
}

export async function migrate(db: Pool) {
  const scripts = await Promise.all(
    ['001', '002', '003', '004', '005'].map((n) => readFile('db/' + n + '.sql', 'utf8')),
  );
  await tx(db, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(4134762)');
    await c.query('CREATE TABLE IF NOT EXISTS migrations(version int PRIMARY KEY)');
    for (const [i, sql] of scripts.entries()) {
      if ((await c.query('INSERT INTO migrations VALUES($1) ON CONFLICT DO NOTHING', [i + 1])).rowCount)
        await c.query(sql);
    }
  });
}
