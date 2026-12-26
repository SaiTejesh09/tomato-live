import Fastify, { LogController } from 'fastify';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { sharedLimits } from './limits.js';
import swagger from '@fastify/swagger';
import swaggerUI from '@fastify/swagger-ui';
import { actors } from './actors.js';
import { dashboard } from './dashboard.js';
import { orders } from './orders.js';
import { riders } from './riders.js';
import { support } from './support.js';
import { payments } from './payments.js';
import { tracking } from './tracking.js';
import { database, migrate } from './db.js';
import { startWorkers } from './dispatch.js';
import { checkOps } from './ops-check.js';
import { importOnce } from './import.js';
import { ApiError, errorSchema } from './contracts.js';
import type { Config } from './config.js';

export async function build(cfg: Config) {
  const app = Fastify({
    logger:
      cfg.logging === 'silent'
        ? false
        : { level: cfg.logging, redact: ['req.headers.authorization', 'req.headers.x-signature'] },
    bodyLimit: 65536,
    // Keep errors and worker diagnostics without two log lines per GPS ping.
    logController: new LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
    requestTimeout: 15000,
  });
  const db = database(cfg);
  app.addHook('onClose', async () => db.end());
  app.setErrorHandler((error, req, reply) => {
    const err = error as Error & { statusCode?: number; validation?: unknown };
    const code = err.statusCode && err.statusCode >= 400 && err.statusCode <= 599 ? err.statusCode : 500;
    if (code >= 500) req.log.error({ err }, 'Request failed');
    const message = code >= 500 ? 'Internal server error' : err.message;
    const name =
      err instanceof ApiError
        ? err.code
        : code === 429
          ? 'RATE_LIMITED'
          : code >= 500
            ? 'INTERNAL'
            : 'INVALID_REQUEST';
    reply.code(code).send({ error: { code: name, message } });
  });
  app.setNotFoundHandler((_, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Unknown route' } }),
  );
  try {
    await migrate(db);
    const cutover = cfg.cutover ? await importOnce(db, process.env.DATABASE_URL) : undefined;
    await app.register(jwt, {
      secret: cfg.jwt,
      sign: { expiresIn: '12h', iss: 'tomato-live', algorithm: 'HS256' },
      verify: { allowedIss: 'tomato-live', algorithms: ['HS256'] },
    });
    await app.register(swagger, {
      openapi: {
        openapi: '3.0.3',
        info: {
          title: 'Tomato Live',
          version: '1.0.0',
          description:
            'Dispatch, delivery tracking and payment events. Use a seeded actor token in Authorize.',
        },
        components: {
          securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
        },
      },
    });
    await app.register(swaggerUI, {
      routePrefix: '/docs',
      staticCSP: true,
      uiConfig: { docExpansion: 'list', deepLinking: true },
    });
    if (!cfg.evalMode)
      app.get('/', { schema: { hide: true } }, async (_, reply) => reply.redirect('/docs'));
    let opsCheck = 'pending';
    if (cfg.evalMode)
      app.addHook('onListen', async () => {
        try {
          await checkOps(app);
          opsCheck = 'passed';
        } catch {
          opsCheck = 'failed';
          app.log.error('Authenticated loopback delay report check failed');
        }
      });
    app.get(
      '/health',
      { schema: { tags: ['Service'], summary: 'Process health. Add ?db=1 to query PostgreSQL.' } },
      async (req, reply) => {
        if ((req.query as { db?: string }).db === '1') await db.query('SELECT 1');
        reply.header('cache-control', 'no-store');
        if (cfg.evalMode) reply.header('X-Ops-Check', opsCheck);
        if (cutover) reply.header('X-Database-Migration', cutover);
        const sha = process.env.RENDER_GIT_COMMIT;
        if (sha && /^[a-f0-9]{40}$/i.test(sha)) reply.header('X-Release', sha);
        return { ok: true };
      },
    );
    app.addHook('onRequest', async (req, reply) => {
      if (req.routeOptions.schema?.security) {
        try {
          await req.jwtVerify();
        } catch {
          throw new ApiError(401, 'UNAUTHORIZED', 'Valid bearer token required');
        }
        if (
          req.user.scope === 'check:delays' &&
          (req.method !== 'GET' || req.routeOptions.url !== '/api/admin/delays')
        )
          throw new ApiError(403, 'FORBIDDEN', 'Read-only check token');
        reply.header('Cache-Control', 'private, no-store');
      }
    });
    await app.register(rateLimit, {
      store: sharedLimits(app, db),
      max: cfg.rateLimit,
      timeWindow: 60000,
      hook: 'onRequest',
      keyGenerator: (req) => {
        const policy = req.routeOptions.config.rateLimit ? req.routeOptions.url : 'general';
        return policy + ':' + (req.user?.sub ? 'actor:' + req.user.sub : 'ip:' + req.ip);
      },
      errorResponseBuilder: () => new ApiError(429, 'RATE_LIMITED', 'Too many requests'),
    });
    app.addHook('onRoute', (opts) => {
      if (opts.schema && opts.url.startsWith('/api/'))
        opts.schema.response = {
          ...(opts.schema.response as object),
          '4xx': errorSchema,
          '5xx': errorSchema,
        };
    });
    if (cfg.evalMode) actors(app, db);
    if (cfg.evalMode) dashboard(app, db, cfg.secret);
    let workers: ReturnType<typeof startWorkers> | undefined;
    orders(app, db, () => workers?.wake());
    riders(app, db);
    payments(app, db, cfg.secret);
    support(app, db);
    await tracking(app, db, cfg.database);
    app.addHook('onReady', async () => {
      workers = startWorkers(db, cfg.radius, cfg.workers, app.log);
    });
    app.addHook('preClose', async () => {
      await workers?.stop();
    });
    await app.ready();
    return { app, db };
  } catch (err) {
    await app.close().catch(() => {});
    throw err;
  }
}
