import { Client, type Pool } from 'pg';
import { tx } from './db.js';

// One-time copy between two databases under the same operator's control.
// The destination must be empty. Never log either connection string or row data.
const tables = [
  'demos',
  'actors',
  'riders',
  'positions',
  'orders',
  'payments',
  'offers',
  'dispatch_jobs',
] as const;
export async function importOnce(target: Pool, legacyUrl?: string) {
  return tx(target, async (dst) => {
    await dst.query('SELECT pg_advisory_xact_lock(4134763)');
    await dst.query(
      'CREATE TABLE IF NOT EXISTS cutover (id boolean PRIMARY KEY CHECK(id), copied_at timestamptz DEFAULT now(), counts jsonb NOT NULL)',
    );
    if ((await dst.query('SELECT 1 FROM cutover WHERE id')).rowCount) return 'verified';
    if (!legacyUrl) throw Error('First database migration requires an existing source');
    for (const name of tables) {
      if ((await dst.query('SELECT 1 FROM ' + name + ' LIMIT 1')).rowCount)
        throw Error('Import requires empty target tables');
    }
    const src = new Client({
      connectionString: legacyUrl,
      connectionTimeoutMillis: 8000,
      statement_timeout: 30000,
    });
    const counts: Record<string, number> = {};
    try {
      await src.connect();
      await src.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await src.query("SET LOCAL lock_timeout='5s'");
      // The only locks taken on the source prevent writes during the short copy.
      await src.query('LOCK TABLE ' + tables.join(',') + ' IN SHARE MODE');

      for (const name of tables) {
        const pk =
          name === 'positions'
            ? 'rider_id'
            : name === 'payments'
              ? 'event_id'
              : name === 'dispatch_jobs'
                ? 'order_id'
                : 'id';
        // The live insert trigger charges even a restored historical offer.
        // Restore exact rider counts, then reconcile against only active offers.
        if (name === 'offers') await dst.query('ALTER TABLE offers DISABLE TRIGGER reserve_slot');
        await src.query(
          'DECLARE batch NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS data FROM ' +
            name +
            ' t ORDER BY ' +
            pk,
        );
        let count = 0;
        while (true) {
          const { rows } = await src.query('FETCH FORWARD 500 FROM batch');
          if (!rows.length) break;
          const json = '[' + rows.map((r) => r.data).join(',') + ']';
          const result = await dst.query(
            'INSERT INTO ' +
              name +
              ' SELECT * FROM jsonb_populate_recordset(NULL::' +
              name +
              ',$1::jsonb)',
            [json],
          );
          if (result.rowCount !== rows.length) throw Error('Incomplete copy of ' + name);
          count += rows.length;
        }
        await src.query('CLOSE batch');
        if (name === 'offers') await dst.query('ALTER TABLE offers ENABLE TRIGGER reserve_slot');
        const check = await dst.query('SELECT count(*)::int n FROM ' + name);
        if (check.rows[0].n !== count) throw Error('Count mismatch in ' + name);
        counts[name] = count;
      }
      const reservations = 'SELECT id,reserved FROM riders WHERE reserved>0 ORDER BY id';
      const expected = await src.query(reservations);
      const actual = await dst.query(
        "SELECT rider_id AS id,count(*)::int reserved FROM offers WHERE state IN ('OPEN','ASSIGNED') GROUP BY rider_id ORDER BY rider_id",
      );
      if (JSON.stringify(expected.rows) !== JSON.stringify(actual.rows))
        throw Error('Reservation mismatch');
      await dst.query('INSERT INTO cutover (id,counts) VALUES(true,$1)', [counts]);
      await src.query('COMMIT');
      console.log('Verified database migration', counts);
      return 'verified';
    } finally {
      await src.end().catch(() => {});
    }
  });
}
