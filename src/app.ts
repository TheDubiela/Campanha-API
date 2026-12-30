import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { readAccount, type Account } from './auth.js';
import { safeEqual } from './crypto.js';
import { contentRoutes } from './routes/content.js';
import { authRoutes } from './routes/auth.js';
import { commentRoutes } from './routes/comments.js';
import { settingsRoutes } from './routes/settings.js';
import { adminRoutes } from './routes/admin.js';

declare module 'fastify' {
  interface FastifyRequest { account: Account | null }
}

export interface Ctx { db: Db; key: Buffer; jwtSecret: Uint8Array; config: Config }

export async function buildApp(config: Config, db: Db, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const ctx: Ctx = {
    db, config,
    key: Buffer.from(config.DATA_KEY, 'base64'),
    jwtSecret: new TextEncoder().encode(config.JWT_SECRET),
  };
  const app = Fastify({
    logger: opts.logger ? { redact: ['req.headers.authorization', 'req.body.password', 'req.body.token', 'req.body.text', 'req.headers["x-site-proxy"]'] } : false,
    trustProxy: (_addr: string, hop: number) => hop < config.TRUST_PROXY_HOPS,
    bodyLimit: 1024 * 1024,
  });
  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } });
  await app.register(cors, { origin: config.CORS_ORIGIN.split(',').map((s) => s.trim()), credentials: false });
  // Pedidos vindos do site chegam todos do mesmo servidor; o site informa o IP do visitante,
  // e a API só acredita nele quando o pedido traz o segredo combinado.
  const clientKey = (req: FastifyRequest) => {
    const secret = config.SITE_PROXY_SECRET;
    const proof = req.headers['x-site-proxy'];
    const ip = req.headers['x-client-ip'];
    if (secret && typeof proof === 'string' && typeof ip === 'string' && ip.length <= 64 && safeEqual(proof, secret)) return `site:${ip}`;
    return req.ip;
  };
  await app.register(rateLimit, { max: 1200, timeWindow: '1 minute', keyGenerator: clientKey });

  app.decorateRequest('account', null);
  app.addHook('onRequest', async (req) => {
    req.account = req.url.startsWith('/v1/admin/') ? null : await readAccount(db, ctx.jwtSecret, req);
  });
  app.setErrorHandler((err: { statusCode?: number; message?: string }, req, reply) => {
    const code = err.statusCode ?? 500;
    if (code >= 500) req.log.error(err);
    reply.code(code).send({ error: code >= 500 ? 'erro interno' : err.message });
  });

  app.get('/health', async () => ({ ok: true }));
  await app.register(async (s) => contentRoutes(s, ctx));
  await app.register(async (s) => authRoutes(s, ctx));
  await app.register(async (s) => commentRoutes(s, ctx));
  await app.register(async (s) => settingsRoutes(s, ctx));
  await app.register(async (s) => adminRoutes(s, ctx));
  return app;
}
