import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import { randomToken, safeEqual, sha256 } from '../crypto.js';
import { readAccount } from '../auth.js';
import { importSnapshot, parseSnapshot } from '../importer.js';
import { snapshotSchema } from '../snapshot.js';

export async function adminRoutes(app: FastifyInstance, { db, key, config, jwtSecret }: Ctx) {
  // O token de administrador abre tudo. A conta de mestre do site gerencia jogadores e convites,
  // mas só o token envia retratos (assim um login roubado não troca o conteúdo da campanha).
  app.addHook('onRequest', async (req, reply) => {
    const h = req.headers.authorization ?? '';
    if (h.startsWith('Bearer ') && safeEqual(h.slice(7), config.ADMIN_TOKEN)) return;
    const acc = req.url.startsWith('/v1/admin/snapshot') ? null : await readAccount(db, jwtSecret, req);
    if (acc?.role !== 'gm') return reply.code(401).send({ error: 'token de administrador inválido' });
  });

  app.addContentTypeParser('application/gzip', { parseAs: 'buffer', bodyLimit: 120 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  app.post('/v1/admin/snapshot', { bodyLimit: 120 * 1024 * 1024 }, async (req, reply) => {
    try {
      const snap = Buffer.isBuffer(req.body) ? parseSnapshot(req.body, true) : snapshotSchema.parse(req.body);
      return { ok: true, stats: await importSnapshot(db, key, snap) };
    } catch (e) {
      req.log.warn({ err: e }, 'retrato recusado');
      const issues = e instanceof z.ZodError ? e.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) : undefined;
      return reply.code(400).send({ error: 'retrato inválido', issues });
    }
  });

  app.get('/v1/admin/players', async () => {
    const rows = await db.query<{ id: string; name: string; is_gm: boolean; account_id: string | null; username: string | null; last_login_at: string | null }>(
      `SELECT f.id, f.name, f.is_gm, a.id AS account_id, a.username, a.last_login_at
       FROM foundry_users f LEFT JOIN accounts a ON a.foundry_user_id = f.id ORDER BY f.is_gm DESC, f.name`,
    );
    const [last] = await db.query('SELECT world_title, exported_at, imported_at, stats FROM snapshots ORDER BY id DESC LIMIT 1');
    return { players: rows, lastSnapshot: last ?? null };
  });

  app.post('/v1/admin/invites', async (req, reply) => {
    const body = z.object({ foundryUserId: z.string().regex(/^[A-Za-z0-9]{16}$/), days: z.number().int().min(1).max(30).default(7) }).safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'dados inválidos' });
    const [fu] = await db.query<{ name: string; is_gm: boolean }>('SELECT name, is_gm FROM foundry_users WHERE id = $1', [body.data.foundryUserId]);
    if (!fu) return reply.code(404).send({ error: 'usuário do Foundry desconhecido: envie um retrato primeiro' });
    // O papel vem do Foundry: só um usuário que é mestre lá vira conta de mestre aqui.
    const role = fu.is_gm ? 'gm' : 'player';
    const token = randomToken();
    const expires = new Date(Date.now() + body.data.days * 864e5);
    await db.query('INSERT INTO invites (token_hash, foundry_user_id, role, expires_at) VALUES ($1,$2,$3,$4)', [sha256(token), body.data.foundryUserId, role, expires.toISOString()]);
    return { player: fu.name, role, url: `${config.SITE_URL}/convite#${token}`, expiresAt: expires.toISOString() };
  });

  app.post<{ Params: { id: string } }>('/v1/admin/accounts/:id/revoke', async (req, reply) => {
    const r = await db.query('UPDATE accounts SET token_version = token_version + 1 WHERE id = $1 RETURNING id', [req.params.id]).catch(() => []);
    return r.length ? { ok: true } : reply.code(404).send({ error: 'conta não encontrada' });
  });

  app.delete<{ Params: { id: string } }>('/v1/admin/accounts/:id', async (req, reply) => {
    const r = await db.query('DELETE FROM accounts WHERE id = $1 RETURNING id', [req.params.id]).catch(() => []);
    return r.length ? { ok: true } : reply.code(404).send({ error: 'conta não encontrada' });
  });
}
