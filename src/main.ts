import { config } from './config.js';
import { build } from './app.js';

const cfg = config();
const { app } = await build(cfg);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    void app.close();
  });
try {
  await app.listen({ host: '0.0.0.0', port: cfg.port });
} catch (err) {
  await app.close();
  throw err;
}
