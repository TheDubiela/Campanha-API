// Aplica um retrato completo e depois um parcial, e confere que só o que veio mudou.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { makeApp, ADMIN } from '../test/helpers.js';
const { app, db } = await makeApp();
const send = async (f: string) => {
  const t = Date.now();
  const r = await app.inject({ method: 'POST', url: '/v1/admin/snapshot', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/gzip' }, payload: gzipSync(readFileSync(f)) });
  console.log(r.statusCode, `${Date.now() - t} ms`, r.body);
};
const state = async () => new Map((await db.query<{ id: string; h: string }>("SELECT id, md5(coalesce(sealed, ''::bytea)) || md5(coalesce(public_body::text, '')) || is_public || readers::text AS h FROM documents")).map((r) => [r.id, r.h]));
await send(process.argv[2]!);
const a = await state();
await send(process.argv[3]!);
const b = await state();
const changed = [...b].filter(([id, h]) => a.get(id) !== h).map(([id]) => id);
console.log('antes', a.size, 'depois', b.size, 'mudaram', changed);
await app.close();
await db.close();
