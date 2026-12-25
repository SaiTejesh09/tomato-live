import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import { config } from '../src/config.js';
import { database, migrate } from '../src/db.js';

if (!process.env.JWT_SECRET) throw Error('Set the same JWT_SECRET as the running API');
const cfg = config();
const app = Fastify();
await app.register(jwt, {
  secret: cfg.jwt,
  sign: { expiresIn: '1h', iss: 'tomato-live', algorithm: 'HS256' },
});
const db = database(cfg);
try {
  await migrate(db);
  const {
    rows: [admin],
  } = await db.query(`INSERT INTO actors(role,home) VALUES('admin',point(0,0)) RETURNING id`);
  console.log(app.jwt.sign({ sub: admin.id, role: 'admin' }));
} finally {
  await db.end();
  await app.close();
}
