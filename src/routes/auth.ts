import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import { checkPassword, hashPassword, issueToken, unauthorized } from '../auth.js';
import { sha256 } from '../crypto.js';

const username = z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{3,32}$/, 'use de 3 a 32 letras minúsculas, números, ponto, hífen ou _');
const password = z.string().min(10, 'a senha precisa de pelo menos 10 caracteres').max(200);
const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

export async function authRoutes(app: FastifyInstance, { db, jwtSecret }: Ctx) {
  app.post('/v1/auth/login', strict, async (req, reply) => {
    const body = z.object({ username: z.string().max(64), password: z.string().max(200) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'dados inválidos' });
    const [row] = await db.query<{ id: string; username: string; password_hash: string; foundry_user_id: string; role: 'player' | 'gm'; token_version: number }>(
      'SELECT id, username, password_hash, foundry_user_id, role, token_version FROM accounts WHERE username = $1',
      [body.data.username.trim().toLowerCase()],
    );
    if (!(await checkPassword(row?.password_hash, body.data.password)) || !row) {
      return reply.code(401).send({ error: 'usuário ou senha incorretos' });
    }
    await db.query('UPDATE accounts SET last_login_at = now() WHERE id = $1', [row.id]);
    const acc = { id: row.id, username: row.username, foundryUserId: row.foundry_user_id, role: row.role };
    return { ...(await issueToken(jwtSecret, acc, row.token_version)), account: acc };
  });

  app.post('/v1/auth/invite/inspect', strict, async (req, reply) => {
    const token = z.string().min(20).max(100).safeParse((req.body as { token?: unknown })?.token);
    if (!token.success) return reply.code(400).send({ error: 'convite inválido' });
    const [inv] = await db.query<{ name: string }>(
      `SELECT f.name FROM invites i JOIN foundry_users f ON f.id = i.foundry_user_id
       WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.expires_at > now()`,
      [sha256(token.data)],
    );
    return inv ? { valid: true, foundryUser: inv.name } : reply.code(404).send({ valid: false, error: 'convite inválido ou expirado' });
  });

  app.post('/v1/auth/invite/accept', strict, async (req, reply) => {
    const body = z.object({ token: z.string().min(20).max(100), username, password }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'dados inválidos' });
    const hashed = await hashPassword(body.data.password);
    const result = await db.tx(async (t) => {
      const [inv] = await t.query<{ foundry_user_id: string; role: 'player' | 'gm' }>(
        `UPDATE invites SET used_at = now()
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
         RETURNING foundry_user_id, role`,
        [sha256(body.data.token)],
      );
      if (!inv) return { error: 'convite inválido ou expirado', code: 404 as const };
      const taken = await t.query('SELECT 1 FROM accounts WHERE username = $1 OR foundry_user_id = $2', [body.data.username, inv.foundry_user_id]);
      if (taken.length) return { error: 'esse nome de usuário já existe, ou esse jogador já tem conta', code: 409 as const };
      const [acc] = await t.query<{ id: string }>(
        'INSERT INTO accounts (username, password_hash, foundry_user_id, role) VALUES ($1,$2,$3,$4) RETURNING id',
        [body.data.username, hashed, inv.foundry_user_id, inv.role],
      );
      return { acc: { id: acc!.id, username: body.data.username, foundryUserId: inv.foundry_user_id, role: inv.role } } as const;
    });
    if ('error' in result) return reply.code(result.code!).send({ error: result.error });
    return { ...(await issueToken(jwtSecret, result.acc, 0)), account: result.acc };
  });

  app.get('/v1/me', async (req, reply) => {
    if (!req.account) return unauthorized(reply);
    const [f] = await db.query<{ name: string }>('SELECT name FROM foundry_users WHERE id = $1', [req.account.foundryUserId]);
    return { ...req.account, foundryUserName: f?.name ?? null };
  });

  /** Troca a senha e derruba os outros logins (incrementa token_version). */
  app.post('/v1/me/password', strict, async (req, reply) => {
    if (!req.account) return unauthorized(reply);
    const body = z.object({ current: z.string().max(200), next: password }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'dados inválidos' });
    const [row] = await db.query<{ password_hash: string; token_version: number }>('SELECT password_hash, token_version FROM accounts WHERE id = $1', [req.account.id]);
    if (!(await checkPassword(row?.password_hash, body.data.current))) return reply.code(401).send({ error: 'senha atual incorreta' });
    const [upd] = await db.query<{ token_version: number }>(
      'UPDATE accounts SET password_hash = $1, token_version = token_version + 1 WHERE id = $2 RETURNING token_version',
      [await hashPassword(body.data.next), req.account.id],
    );
    return issueToken(jwtSecret, req.account, upd!.token_version);
  });
}
