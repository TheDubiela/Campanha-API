// Servidor local de teste: API em memória com o retrato real e duas contas de teste.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { makeApp, ADMIN } from '../test/helpers.js';
const { app } = await makeApp();
const admin = { authorization: `Bearer ${ADMIN}` };
const raw = readFileSync(process.argv[2]!);
const snap = JSON.parse(raw.toString());
await app.inject({ method: 'POST', url: '/v1/admin/snapshot', headers: { ...admin, 'content-type': 'application/gzip' }, payload: gzipSync(raw) });
for (const [name, user] of [['Max', 'max'], ['GM', 'mestre'], ['Iuri', 'iuri']]) {
  const u = snap.users.find((x: any) => x.name === name);
  const inv = await app.inject({ method: 'POST', url: '/v1/admin/invites', headers: admin, payload: { foundryUserId: u.id } });
  const token = inv.json().url.split('#')[1];
  if (user === 'iuri') { console.log('CONVITE', token); continue; }
  await app.inject({ method: 'POST', url: '/v1/auth/invite/accept', remoteAddress: '10.9.9.' + user.length, payload: { token, username: user, password: 'senha-de-teste-123' } });
}
await app.listen({ port: 4000, host: '127.0.0.1' });
console.log('API pronta');
