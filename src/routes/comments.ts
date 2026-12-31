import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { canRead, childrenOf, getDoc, reveal, visibleDocs, type DocRow } from '../access.js';
import type { Ctx } from '../app.js';
import { unauthorized, type Account } from '../auth.js';
import { openJson, sealJson } from '../crypto.js';
import { toBuffer } from '../db/client.js';

interface CommentRow {
  id: string;
  doc_id: string;
  foundry_user_id: string;
  name: string;
  is_gm: boolean;
  sealed: Uint8Array;
  created_at: Date | string;
  edited_at: Date | string | null;
}

const notFound = { error: 'não encontrado' };
const text = z.object({ text: z.string().trim().min(1, 'escreva alguma coisa').max(2000, 'o comentário passa de 2000 caracteres') });
const uuid = z.string().uuid();
const COLS = 'c.id, c.doc_id, c.foundry_user_id, f.name, f.is_gm, c.sealed, c.created_at, c.edited_at';
const FROM = 'FROM comments c JOIN foundry_users f ON f.id = c.foundry_user_id';
const writeLimit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

export async function commentRoutes(app: FastifyInstance, { db, key }: Ctx) {
  const aad = (c: { id: string; doc_id: string }) => `comment:${c.id}:${c.doc_id}`;
  const show = (c: CommentRow, acc: Account) => ({
    id: c.id, docId: c.doc_id, author: c.name, authorIsGm: c.is_gm,
    text: openJson<{ text: string }>(key, toBuffer(c.sealed), aad(c)).text,
    createdAt: new Date(c.created_at).toISOString(),
    editedAt: c.edited_at ? new Date(c.edited_at).toISOString() : null,
    canEdit: c.foundry_user_id === acc.foundryUserId,
    canDelete: c.foundry_user_id === acc.foundryUserId || acc.role === 'gm',
  });

  /** Documento que a conta pode ler; restrito e inexistente respondem igual. */
  const readable = async (id: string, acc: Account): Promise<DocRow | null> => {
    const d = await getDoc(db, id);
    return d && canRead(d, acc) ? d : null;
  };
  /** Comentário numa página ou ficha que a conta ainda pode ler. */
  const comment = async (id: string, acc: Account): Promise<CommentRow | null> => {
    if (!uuid.safeParse(id).success) return null;
    const [c] = await db.query<CommentRow>(`SELECT ${COLS} ${FROM} WHERE c.id = $1`, [id]);
    return c && (await readable(c.doc_id, acc)) ? c : null;
  };

  /** De uma página ou ficha, ou de todas as páginas legíveis quando o id é de um diário. */
  app.get<{ Params: { id: string } }>('/v1/docs/:id/comments', async (req, reply) => {
    const acc = req.account;
    if (!acc) return unauthorized(reply);
    const doc = await readable(req.params.id, acc);
    if (!doc) return reply.code(404).send(notFound);
    const ids = doc.kind !== 'journal' ? [doc.id] : (await childrenOf(db, doc.id)).filter((p) => canRead(p, acc)).map((p) => p.id);
    const rows = await db.query<CommentRow>(`SELECT ${COLS} ${FROM} WHERE c.doc_id = ANY($1::text[]) ORDER BY c.created_at LIMIT 1000`, [ids]);
    return { comments: rows.map((c) => show(c, acc)) };
  });

  app.post<{ Params: { id: string } }>('/v1/docs/:id/comments', writeLimit, async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const acc = req.account;
    if (!acc) return unauthorized(reply);
    const body = text.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'dados inválidos' });
    const doc = await readable(req.params.id, acc);
    if (!doc || doc.kind === 'journal') return reply.code(404).send(notFound);
    const c = { id: randomUUID(), doc_id: doc.id };
    await db.query('INSERT INTO comments (id, doc_id, foundry_user_id, sealed) VALUES ($1,$2,$3,$4)', [c.id, c.doc_id, acc.foundryUserId, sealJson(key, body.data, aad(c))]);
    return reply.code(201).send(show((await comment(c.id, acc))!, acc));
  });

  app.patch<{ Params: { id: string } }>('/v1/comments/:id', writeLimit, async (req, reply) => {
    const acc = req.account;
    if (!acc) return unauthorized(reply);
    const body = text.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? 'dados inválidos' });
    const c = await comment(req.params.id, acc);
    if (!c) return reply.code(404).send(notFound);
    if (c.foundry_user_id !== acc.foundryUserId) return reply.code(403).send({ error: 'só quem escreveu pode editar' });
    await db.query('UPDATE comments SET sealed = $2, edited_at = now() WHERE id = $1', [c.id, sealJson(key, body.data, aad(c))]);
    return show((await comment(c.id, acc))!, acc);
  });

  /** O autor apaga o próprio comentário; o mestre apaga qualquer um. */
  app.delete<{ Params: { id: string } }>('/v1/comments/:id', writeLimit, async (req, reply) => {
    const acc = req.account;
    if (!acc) return unauthorized(reply);
    const c = await comment(req.params.id, acc);
    if (!c) return reply.code(404).send(notFound);
    if (c.foundry_user_id !== acc.foundryUserId && acc.role !== 'gm') return reply.code(403).send({ error: 'só quem escreveu ou o mestre pode apagar' });
    await db.query('DELETE FROM comments WHERE id = $1', [c.id]);
    return { ok: true };
  });

  /** Últimos comentários nas páginas e anotações nas fichas que a conta pode ler. */
  app.get('/v1/comments/recent', async (req, reply) => {
    const acc = req.account;
    if (!acc) return unauthorized(reply);
    const docs = [...await visibleDocs(db, acc, 'page'), ...await visibleDocs(db, acc, 'actor')];
    const pages = new Map(docs.map((p) => [p.id, p]));
    const rows = await db.query<CommentRow>(`SELECT ${COLS} ${FROM} WHERE c.doc_id = ANY($1::text[]) ORDER BY c.created_at DESC LIMIT 5`, [[...pages.keys()]]);
    const out = [];
    for (const c of rows) {
      const page = pages.get(c.doc_id)!;
      const journal = page.parent_id ? await getDoc(db, page.parent_id) : undefined;
      out.push({ ...show(c, acc), pageName: reveal(key, page, acc).name, journalName: journal && canRead(journal, acc) ? reveal(key, journal, acc).name : null });
    }
    return { comments: out };
  });
}
