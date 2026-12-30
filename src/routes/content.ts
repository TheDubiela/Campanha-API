import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import { canRead, childrenOf, getDoc, reveal, visibleDocs } from '../access.js';
import { open } from '../crypto.js';
import { plainText } from '../content.js';
import { toBuffer } from '../db/client.js';

const notFound = { error: 'não encontrado' };

export async function contentRoutes(app: FastifyInstance, { db, key }: Ctx) {
  /** Índice do mundo: diários e páginas que quem pede pode ler, mais as fichas visíveis. */
  app.get('/v1/tree', async (req) => {
    const acc = req.account;
    const rows = await visibleDocs(db, acc);
    const docs = rows.map((r) => reveal(key, r, acc));
    const pagesBy = new Map<string, typeof docs>();
    for (const d of docs) if (d.kind === 'page') pagesBy.set(d.parentId!, [...(pagesBy.get(d.parentId!) ?? []), d]);
    return {
      journals: docs.filter((d) => d.kind === 'journal').map((j) => ({
        id: j.id, name: j.name, isPublic: j.isPublic, folderPath: (j.body.folderPath as string[]) ?? [],
        pages: (pagesBy.get(j.id) ?? []).map((p) => ({ id: p.id, name: p.name, isPublic: p.isPublic })),
      })),
      actors: docs.filter((d) => d.kind === 'actor').map((a) => ({
        id: a.id, name: a.name, type: a.body.type, folderPath: (a.body.folderPath as string[]) ?? [], img: a.body.img ?? null, isPublic: a.isPublic, isMine: a.isMine,
      })),
    };
  });

  app.get<{ Params: { id: string } }>('/v1/docs/:id', async (req, reply) => {
    const acc = req.account;
    const row = await getDoc(db, req.params.id);
    if (!row || !canRead(row, acc)) return reply.code(404).send(notFound);
    const doc = reveal(key, row, acc);
    const children = row.kind === 'journal'
      ? (await childrenOf(db, row.id)).filter((c) => canRead(c, acc)).map((c) => reveal(key, c, acc))
      : [];
    let parent: { id: string; name: string } | null = null;
    if (row.parent_id) {
      const p = await getDoc(db, row.parent_id);
      if (p && canRead(p, acc)) parent = { id: p.id, name: reveal(key, p, acc).name };
    }
    return { ...doc, parent, children };
  });

  app.get<{ Querystring: { q?: string } }>('/v1/search', async (req, reply) => {
    const q = z.string().trim().min(2).max(80).safeParse(req.query.q);
    if (!q.success) return reply.code(400).send({ error: 'a busca precisa de 2 a 80 caracteres' });
    const needle = q.data.toLocaleLowerCase('pt-BR');
    const acc = req.account;
    const hits = (await visibleDocs(db, acc))
      .map((r) => reveal(key, r, acc))
      .map((d) => {
        const text = d.kind === 'page' && d.body.type === 'text' ? plainText(String(d.body.html ?? '')) : '';
        const hay = `${d.name} ${text}`.toLocaleLowerCase('pt-BR');
        const at = hay.indexOf(needle);
        if (at < 0) return null;
        const start = Math.max(0, at - d.name.length - 60);
        return { id: d.id, kind: d.kind, name: d.name, isPublic: d.isPublic, snippet: `${d.name} ${text}`.slice(start, start + 180) };
      })
      .filter(Boolean)
      .slice(0, 40);
    return { results: hits };
  });

  app.get<{ Params: { id: string } }>('/v1/images/:id', async (req, reply) => {
    if (!/^[a-f0-9]{64}$/.test(req.params.id)) return reply.code(404).send(notFound);
    const [img] = await db.query<{ id: string; mime: string; is_public: boolean; readers: string[]; data: Uint8Array }>(
      'SELECT id, mime, is_public, readers, data FROM images WHERE id = $1',
      [req.params.id],
    );
    if (!img || !canRead(img, req.account)) return reply.code(404).send(notFound);
    const data = img.is_public ? toBuffer(img.data) : open(key, toBuffer(img.data), `img:${img.id}`);
    return reply
      .header('content-type', img.mime)
      .header('cache-control', img.is_public ? 'public, max-age=604800, immutable' : 'private, max-age=3600')
      .header('x-content-type-options', 'nosniff')
      .send(data);
  });
}
