import { temporaryDB } from './local-db.js';
import { config } from '../src/config.js';
import { build } from '../src/app.js';

const pg = await temporaryDB();
process.env.DATABASE_URL = pg.url;
process.env.ENABLE_EVAL = 'true';
try {
  const cfg = config();
  const { app } = await build(cfg);
  await app.listen({ host: '127.0.0.1', port: cfg.port });
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => void app.close().finally(pg.stop));
} catch (err) {
  await pg.stop();
  throw err;
}
