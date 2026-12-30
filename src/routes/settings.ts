import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import { unauthorized } from '../auth.js';

const JOIN = 'character_join_url';
/** Só links de campanha do D&D Beyond, para o campo não virar porta para outro endereço. Vazio apaga. */
const joinUrl = z.union([z.literal(''), z.string().trim().max(200).regex(/^https:\/\/www\.dndbeyond\.com\/campaigns\/join\/\d+$/, 'use o link de convite da campanha no D&D Beyond')]);

export async function settingsRoutes(app: FastifyInstance, { db }: Ctx) {
  const read = async () => {
    const [row] = await db.query<{ value: string }>('SELECT value FROM settings WHERE key = $1', [JOIN]);
    return { characterJoinUrl: row?.value ?? null };
  };

  /** O link dá acesso à campanha, então só sai para quem tem conta. */
  app.get('/v1/settings', async (req, reply) => (req.account ? read() : unauthorized(reply)));

  app.put('/v1/settings', async (req, reply) => {
    if (!req.account) return unauthorized(reply);
    if (req.account.role !== 'gm') return reply.code(403).send({ error: 'só o mestre' });
    const body = z.object({ characterJoinUrl: joinUrl }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'use o link de convite da campanha no D&D Beyond' });
    if (body.data.characterJoinUrl) {
      await db.query('INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()', [JOIN, body.data.characterJoinUrl]);
    } else await db.query('DELETE FROM settings WHERE key = $1', [JOIN]);
    return read();
  });
}
