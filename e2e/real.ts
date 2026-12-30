// Teste com o retrato real do mundo (não vai para o repositório).
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { makeApp, ADMIN } from '../test/helpers.js';
const admin = { authorization: `Bearer ${ADMIN}` };
const raw = readFileSync(process.argv[2]!);
const snap = JSON.parse(raw.toString());
const { app: real, db } = await makeApp();
// Cada chamada com um IP diferente, para o limite de requisições não interferir no teste.
let ipN = 0;
const app = { inject: (o: any) => real.inject({ ...o, remoteAddress: `10.0.${(++ipN >> 8) & 255}.${ipN & 255}` }), close: () => real.close() };
let t = Date.now();
const r = await app.inject({ method: 'POST', url: '/v1/admin/snapshot', headers: { ...admin, 'content-type': 'application/gzip' }, payload: gzipSync(raw) });
console.log('import', r.statusCode, Date.now() - t, 'ms', r.body.slice(0, 400));
const users = snap.users as { id: string; name: string; isGM: boolean }[];
const tok: Record<string, string> = {};
for (const u of users) {
  const inv = await app.inject({ method: 'POST', url: '/v1/admin/invites', headers: admin, payload: { foundryUserId: u.id } });
  const token = inv.json().url.split('#')[1];
  const name = u.name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '').padEnd(3, 'x').slice(0, 32);
  const a = await app.inject({ method: 'POST', url: '/v1/auth/invite/accept', payload: { token, username: name + u.id.slice(0, 4).toLowerCase(), password: 'senha-de-teste-123' } });
  if (a.statusCode !== 200) console.log('falhou', u.name, a.body); else tok[u.name] = a.json().token;
}
const tree = async (k?: string) => (await app.inject({ url: '/v1/tree', headers: k ? { authorization: `Bearer ${k}` } : {} })).json();
const anon = await tree();
const count = (x: any) => ({ j: x.journals.length, p: x.journals.reduce((n: number, j: any) => n + j.pages.length, 0), a: x.actors.length });
console.log('anônimo', count(anon));
for (const u of users) if (tok[u.name]) { const x = await tree(tok[u.name]); console.log(u.isGM ? 'MESTRE' : 'jogador', u.name, count(x), x.actors.map((a: any) => a.name).join(', ')); }
// Vazamento: nenhum nome de documento não público pode aparecer para visitante.
const secret = (await db.query<{ id: string }>('SELECT id FROM documents WHERE NOT is_public')).map((d) => d.id);
let leaks = 0;
for (const id of secret) if ((await app.inject({ url: `/v1/docs/${encodeURIComponent(id)}` })).statusCode === 200) leaks++;
const anonText = JSON.stringify(anon);
console.log('restritos', secret.length, 'acessíveis por visitante:', leaks, 'Heliana visível a visitante:', /Heliana/.test(anonText));
const imgs = await db.query<{ id: string; is_public: boolean }>('SELECT id, is_public FROM images');
let imgLeak = 0;
for (const i of imgs.filter((i) => !i.is_public)) if ((await app.inject({ url: `/v1/images/${i.id}` })).statusCode === 200) imgLeak++;
console.log('imagens', imgs.length, 'públicas', imgs.filter((i) => i.is_public).length, 'restritas vazando', imgLeak);
// Páginas reais renderizam? pega uma pública com imagem
const s = await app.inject({ url: '/v1/search?q=Sparta' }); console.log('busca Sparta', s.json().results.length);
const sizes = await db.query<{ n: string }>("SELECT pg_size_pretty(sum(octet_length(data))) n FROM images"); console.log('tamanho imagens', sizes[0]);
await app.close();
