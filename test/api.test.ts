import { describe, it, expect, beforeAll } from 'vitest';
import { gzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { makeApp, snapshot, ADMIN, ID, USERS, IMG, PROXY } from './helpers.js';
import type { Db } from '../src/db/client.js';
import { cleanHtml } from '../src/content.js';

let app: FastifyInstance;
let db: Db;
const admin = { authorization: `Bearer ${ADMIN}` };
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

async function invite(fid: string) {
  const r = await app.inject({ method: 'POST', url: '/v1/admin/invites', headers: admin, payload: { foundryUserId: fid } });
  expect(r.statusCode).toBe(200);
  return r.json().url.split('#')[1] as string;
}
async function signup(fid: string, username: string, password = 'senha-forte-123') {
  const token = await invite(fid);
  const r = await app.inject({ method: 'POST', url: '/v1/auth/invite/accept', payload: { token, username, password } });
  expect(r.statusCode).toBe(200);
  return r.json().token as string;
}

beforeAll(async () => {
  ({ app, db } = await makeApp());
  const r = await app.inject({
    method: 'POST', url: '/v1/admin/snapshot',
    headers: { ...admin, 'content-type': 'application/gzip' },
    payload: gzipSync(Buffer.from(JSON.stringify(snapshot()))),
  });
  expect(r.statusCode, r.body).toBe(200);
});

describe('importação', () => {
  it('guarda o que só o mestre vê, sem nenhum leitor, e conta o resto', async () => {
    const stats = (await db.query<{ stats: Record<string, number> }>('SELECT stats FROM snapshots'))[0]!.stats;
    expect(stats).toMatchObject({ journals: 2, pages: 4, actors: 2, gmOnly: 2 });
    for (const id of [ID.gmP, ID.npc]) {
      const [r] = await db.query<{ is_public: boolean; readers: string[] }>('SELECT is_public, readers FROM documents WHERE id = $1', [id]);
      expect(r).toMatchObject({ is_public: false, readers: [] });
    }
  });

  it('guarda cifrado tudo o que não é público, inclusive o nome', async () => {
    const rows = await db.query<{ id: string; sealed: Uint8Array | null; public_name: string | null }>('SELECT id, sealed, public_name FROM documents WHERE NOT is_public');
    expect(rows.length).toBe(6);
    for (const r of rows) {
      expect(r.public_name).toBeNull();
      const raw = Buffer.from(r.sealed!).toString('latin1');
      for (const word of ['Quetzalcoatl', 'Beto', 'Ana', 'Demétrius', 'Pista']) expect(raw).not.toContain(word);
    }
    const [img] = await db.query<{ data: Uint8Array }>('SELECT data FROM images WHERE id = $1', [IMG.priv]);
    expect(Buffer.from(img!.data).toString('latin1')).not.toContain('private');
  });

  it('limpa HTML perigoso e traduz a sintaxe do Foundry', async () => {
    const r = await app.inject({ url: `/v1/docs/${ID.pubP}` });
    const html = r.json().body.html as string;
    expect(html).not.toMatch(/script|onclick|onerror|javascript:/i);
    expect(html).toContain(`<a href="/doc/${encodeURIComponent(ID.secretJ)}">o segredo</a>`);
    expect(html).toContain('1d6');
    expect(html).toContain(`<img src="/img/${IMG.pub}"`);
  });

  it('recusa retrato sem token de administrador ou malformado', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/admin/snapshot', payload: snapshot() })).statusCode).toBe(401);
    const bad = await app.inject({ method: 'POST', url: '/v1/admin/snapshot', headers: { ...admin, 'content-type': 'application/json' }, payload: JSON.stringify({ version: 2 }) });
    expect(bad.statusCode).toBe(400);
  });
});

describe('visitante', () => {
  it('vê só o que é público', async () => {
    const t = (await app.inject({ url: '/v1/tree' })).json();
    expect(t.journals.map((j: { name: string }) => j.name)).toEqual(['Atlas de Elis']);
    expect(t.journals[0].pages.map((p: { name: string }) => p.name)).toEqual(['Visão Geral']);
    expect(t.actors).toEqual([]);
    expect(JSON.stringify(t)).not.toMatch(/Quetzalcoatl|Diário da Ana|Demétrius/);
  });

  it('recebe 404 em conteúdo restrito, sem revelar que existe', async () => {
    for (const id of [ID.privP, ID.secretJ, ID.heroA, ID.gmP, 'JournalEntry.naoexiste0000000']) {
      const r = await app.inject({ url: `/v1/docs/${id}` });
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ error: 'não encontrado' });
    }
    const pub = (await app.inject({ url: `/v1/docs/${ID.pubJ}` })).json();
    expect(pub.children.map((c: { name: string }) => c.name)).toEqual(['Visão Geral']);
  });

  it('busca só no público', async () => {
    expect((await app.inject({ url: '/v1/search?q=mortos' })).json().results).toHaveLength(1);
    expect((await app.inject({ url: '/v1/search?q=Pista' })).json().results).toHaveLength(0);
  });

  it('vê imagens públicas e não as restritas', async () => {
    const r = await app.inject({ url: `/v1/images/${IMG.pub}` });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect((await app.inject({ url: `/v1/images/${IMG.priv}` })).statusCode).toBe(404);
  });
});

describe('jogadores', () => {
  let ana = '';
  let beto = '';
  beforeAll(async () => {
    ana = await signup(USERS.a, 'ana');
    beto = await signup(USERS.b, 'beto');
  });

  it('o convite só vale uma vez', async () => {
    const token = await invite(USERS.a);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/invite/inspect', payload: { token } })).json().foundryUser).toBe('Ana');
    const again = await app.inject({ method: 'POST', url: '/v1/auth/invite/accept', payload: { token, username: 'ana2', password: 'senha-forte-123' } });
    expect(again.statusCode).toBe(409);
    const reuse = await app.inject({ method: 'POST', url: '/v1/auth/invite/accept', payload: { token, username: 'ana3', password: 'senha-forte-123' } });
    expect(reuse.statusCode).toBe(404);
  });

  it('login certo entra, errado não, e a senha é guardada com argon2id', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'ANA', password: 'senha-forte-123' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'ana', password: 'errada-errada' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'ninguem', password: 'errada-errada' } })).statusCode).toBe(401);
    const [row] = await db.query<{ password_hash: string }>('SELECT password_hash FROM accounts WHERE username = $1', ['ana']);
    expect(row!.password_hash).toMatch(/^\$argon2id\$/);
  });

  it('cada um vê o que o Foundry permite', async () => {
    const ta = (await app.inject({ url: '/v1/tree', headers: bearer(ana) })).json();
    expect(ta.journals.map((j: { name: string }) => j.name)).toEqual(['Atlas de Elis']);
    expect(ta.journals[0].pages.map((p: { name: string }) => p.name)).toEqual(['Visão Geral', 'Diário da Ana']);
    expect(ta.actors).toEqual([expect.objectContaining({ name: 'Demétrius', isMine: true })]);

    const tb = (await app.inject({ url: '/v1/tree', headers: bearer(beto) })).json();
    expect(tb.journals.map((j: { name: string }) => j.name)).toEqual(['Atlas de Elis', 'Notas Secretas de Quetzalcoatl']);
    expect(tb.actors).toEqual([]);

    expect((await app.inject({ url: `/v1/docs/${ID.heroA}`, headers: bearer(beto) })).statusCode).toBe(404);
    const sheet = (await app.inject({ url: `/v1/docs/${ID.heroA}`, headers: bearer(ana) })).json();
    expect(sheet.body.sheet).toEqual({ level: 4, featuresHtml: '<p>ok</p>' });
    expect((await app.inject({ url: `/v1/images/${IMG.priv}`, headers: bearer(ana) })).statusCode).toBe(200);
    expect((await app.inject({ url: `/v1/images/${IMG.priv}`, headers: bearer(beto) })).statusCode).toBe(404);
    expect((await app.inject({ url: '/v1/search?q=Pista', headers: bearer(ana) })).json().results).toHaveLength(1);
  });

  it('token adulterado vale como visitante', async () => {
    const [h, p, s] = ana.split('.');
    const forged = `${h}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, 'base64url').toString()), role: 'gm' })).toString('base64url')}.${s}`;
    expect((await app.inject({ url: '/v1/me', headers: bearer(forged) })).statusCode).toBe(401);
    expect((await app.inject({ url: `/v1/docs/${ID.privP}`, headers: bearer(forged) })).statusCode).toBe(404);
  });

  it('trocar a senha derruba os logins antigos', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/me/password', headers: bearer(beto), payload: { current: 'senha-forte-123', next: 'outra-senha-456' } });
    expect(r.statusCode).toBe(200);
    expect((await app.inject({ url: '/v1/me', headers: bearer(beto) })).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/me', headers: bearer(r.json().token) })).statusCode).toBe(200);
  });

  it('a conta de mestre vê tudo, inclusive o que é só do mestre', async () => {
    const gm = await signup(USERS.gm, 'mestre');
    expect((await app.inject({ url: '/v1/me', headers: bearer(gm) })).json().role).toBe('gm');
    for (const id of [ID.gmP, ID.npc, ID.privP, ID.secretJ, ID.heroA]) {
      expect((await app.inject({ url: `/v1/docs/${id}`, headers: bearer(gm) })).statusCode, id).toBe(200);
    }
    expect((await app.inject({ url: '/v1/admin/players', headers: bearer(gm) })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/v1/admin/snapshot', headers: { ...bearer(gm), 'content-type': 'application/json' }, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/admin/players', headers: bearer(ana) })).statusCode).toBe(401);
    // Bloco secreto do Foundry só sobrevive onde apenas o mestre lê.
    expect((await app.inject({ url: `/v1/docs/${ID.npc}`, headers: bearer(gm) })).json().body.sheet.notaHtml).toContain('emboscada');
    const tree = (await app.inject({ url: '/v1/tree', headers: bearer(gm) })).json();
    expect(tree.actors).toHaveLength(2);
    for (const t of [ana, '']) {
      for (const id of [ID.gmP, ID.npc]) {
        expect((await app.inject({ url: `/v1/docs/${id}`, headers: t ? bearer(t) : {} })).statusCode).toBe(404);
      }
    }
  });

  it('o administrador vê os jogadores ligados', async () => {
    const players = (await app.inject({ url: '/v1/admin/players', headers: admin })).json().players;
    expect(players.find((p: { name: string }) => p.name === 'Ana').username).toBe('ana');
  });
});

describe('limite de tentativas', () => {
  it('conta por visitante quando o site prova quem é, e ignora IP informado sem a prova', async () => {
    const tryLogin = (headers: Record<string, string>, remoteAddress = '203.0.113.9') =>
      app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress, headers, payload: { username: 'x', password: 'y' } });
    for (let i = 0; i < 10; i++) await tryLogin({ 'x-site-proxy': PROXY, 'x-client-ip': '198.51.100.1' });
    expect((await tryLogin({ 'x-site-proxy': PROXY, 'x-client-ip': '198.51.100.1' })).statusCode).toBe(429);
    expect((await tryLogin({ 'x-site-proxy': PROXY, 'x-client-ip': '198.51.100.2' })).statusCode).toBe(401);
    // Sem a prova, o IP informado não vale: conta pelo IP de quem conectou.
    for (let i = 0; i < 10; i++) await tryLogin({ 'x-client-ip': `198.51.100.${10 + i}` }, '203.0.113.50');
    expect((await tryLogin({ 'x-client-ip': '198.51.100.99' }, '203.0.113.50')).statusCode).toBe(429);
  });
});

describe('textos do Foundry', () => {
  it('traduz testes, danos e marcações de livros, e esconde blocos secretos', () => {
    expect(cleanHtml('[[/save dex dc=15 format=long]]')).toBe('CD 15 de Destreza');
    expect(cleanHtml('[[/damage 1d8 type=fire average=true]]')).toBe('1d8 fire');
    expect(cleanHtml('@variantrule[Hit Points [Hit Dice]|XPHB] @spell[Fireball|XPHB|bola]')).toBe('Hit Points bola');
    const secret = '<p>a</p><section class="secret"><p>b <i>c</i></p></section><section class="secret revealed"><p>d</p></section>';
    expect(cleanHtml(secret)).not.toMatch(/b|<i>/);
    expect(cleanHtml(secret)).toContain('d');
    expect(cleanHtml(secret, true)).toContain('b');
  });
});

describe('envio parcial', () => {
  type Snap = ReturnType<typeof snapshot> & { keep?: { id: string; ownership: Record<string, number> }[] };
  const keepOf = (s: ReturnType<typeof snapshot>) => [
    ...s.journals.flatMap((j) => [{ id: j.id, ownership: j.ownership }, ...j.pages.map((p) => ({ id: p.id, ownership: p.ownership }))]),
    ...s.actors.map((a) => ({ id: a.id, ownership: a.ownership })),
  ] as { id: string; ownership: Record<string, number> }[];
  const setup = async () => {
    const m = await makeApp();
    const send = async (body: unknown) => {
      const r = await m.app.inject({ method: 'POST', url: '/v1/admin/snapshot', headers: { ...admin, 'content-type': 'application/gzip' }, payload: gzipSync(Buffer.from(JSON.stringify(body))) });
      return { status: r.statusCode, body: r.json() };
    };
    expect((await send(snapshot())).status).toBe(200);
    const get = async (id: string) => (await m.app.inject({ url: `/v1/docs/${id}` })).statusCode;
    const image = async (id: string) => (await m.app.inject({ url: `/v1/images/${id}` })).statusCode;
    return { ...m, send, get, image };
  };
  const only = (actors: boolean, keep: Snap['keep']): Snap => {
    const s = snapshot() as Snap;
    return { ...s, version: 2 as never, journals: [], actors: actors ? s.actors.filter((a) => a.id === ID.heroA) : [], images: [], keep };
  };

  it('troca só o que veio e mantém o resto, imagens incluídas', async () => {
    const { send, get, image, db } = await setup();
    const s = only(true, keepOf(snapshot()).filter((k) => k.id !== ID.heroA));
    s.actors[0]!.name = 'Demétrius II';
    const r = await send(s);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.stats).toMatchObject({ journals: 2, pages: 4, actors: 2, images: 2, gmOnly: 2, partial: { actors: 1, journals: 0, removed: 0, missing: 0 } });
    expect(await get(ID.pubP)).toBe(200);
    expect(await image(IMG.pub)).toBe(200);
    expect(await image(IMG.priv)).toBe(404);
    expect(await db.query('SELECT 1 FROM documents')).toHaveLength(8);
  });

  it('apaga o que sumiu do mundo e a imagem que ficou sem uso', async () => {
    const { send, get, db } = await setup();
    const r = await send(only(false, keepOf(snapshot()).filter((k) => !k.id.startsWith(ID.pubJ))));
    expect(r.body.stats.partial.removed).toBe(4);
    expect(await get(ID.pubJ)).toBe(404);
    expect(await db.query('SELECT 1 FROM images')).toHaveLength(0);
  });

  it('esconder algo no Foundry vale mesmo sem reenviar a pasta', async () => {
    const { send, get, image, db } = await setup();
    const keep = keepOf(snapshot()).map((k) => (k.id === ID.pubJ ? { ...k, ownership: { default: 0 } } : k));
    expect((await send(only(false, keep))).status).toBe(200);
    expect(await get(ID.pubP)).toBe(404);
    expect(await image(IMG.pub)).toBe(404);
    const [d] = await db.query<{ public_body: unknown; sealed: Uint8Array | null }>('SELECT public_body, sealed FROM documents WHERE id = $1', [ID.pubP]);
    expect(d!.public_body).toBeNull();
    expect(d!.sealed).not.toBeNull();
    const [img] = await db.query<{ data: Uint8Array }>('SELECT data FROM images WHERE id = $1', [IMG.pub]);
    expect(Buffer.from(img!.data).toString('latin1')).not.toContain('public');
    // E liberar de novo devolve o conteúdo e a imagem.
    expect((await send(only(false, keepOf(snapshot())))).status).toBe(200);
    expect(await get(ID.pubP)).toBe(200);
    expect(await image(IMG.pub)).toBe(200);
  });

  it('liberar algo que era só do mestre não leva os blocos secretos junto', async () => {
    const { app, send } = await setup();
    await send(only(false, keepOf(snapshot()).map((k) => (k.id === ID.npc ? { ...k, ownership: { default: 2 } } : k))));
    const doc = (await app.inject({ url: `/v1/docs/${ID.npc}` })).json();
    expect(doc.name).toBe('Ladrão');
    expect(JSON.stringify(doc)).not.toContain('emboscada');
  });

  it('recusa parcial sem a lista do que existe', async () => {
    const { send, get } = await setup();
    const { keep: _k, ...rest } = only(true, []);
    expect((await send(rest)).status).toBe(400);
    expect(await get(ID.pubP)).toBe(200);
  });
});

describe('comentários', () => {
  const setup = async () => {
    const m = await makeApp();
    const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, token = '', payload?: object) =>
      m.app.inject({ method, url, headers: token ? bearer(token) : {}, ...(payload ? { payload } : {}) });
    const load = (body: object) => m.app.inject({ method: 'POST', url: '/v1/admin/snapshot', headers: { ...admin, 'content-type': 'application/gzip' }, payload: gzipSync(Buffer.from(JSON.stringify(body))) });
    await load(snapshot());
    const join = async (fid: string, username: string) => {
      const inv = await m.app.inject({ method: 'POST', url: '/v1/admin/invites', headers: admin, payload: { foundryUserId: fid } });
      const r = await m.app.inject({ method: 'POST', url: '/v1/auth/invite/accept', payload: { token: inv.json().url.split('#')[1], username, password: 'senha-forte-123' } });
      return r.json().token as string;
    };
    return { ...m, call, load, ana: await join(USERS.a, 'ana'), beto: await join(USERS.b, 'beto'), gm: await join(USERS.gm, 'mestre') };
  };
  const at = (id: string) => `/v1/docs/${id}/comments`;

  it('visitante não lê nem escreve, nem em página pública', async () => {
    const { call, ana } = await setup();
    await call('POST', at(ID.pubP), ana, { text: 'oi' });
    expect((await call('GET', at(ID.pubP))).statusCode).toBe(401);
    expect((await call('POST', at(ID.pubP), '', { text: 'x' })).statusCode).toBe(401);
    expect((await call('GET', '/v1/comments/recent')).statusCode).toBe(401);
    expect(JSON.stringify((await call('GET', `/v1/docs/${ID.pubJ}`)).json())).not.toContain('oi');
  });

  it('quem não pode ler a página não vê nem comenta nela', async () => {
    const { call, ana, beto, gm } = await setup();
    const made = await call('POST', at(ID.privP), ana, { text: 'segredo da Ana' });
    expect(made.statusCode).toBe(201);
    const id = made.json().id;
    for (const r of [await call('GET', at(ID.privP), beto), await call('POST', at(ID.privP), beto, { text: 'x' }), await call('PATCH', `/v1/comments/${id}`, beto, { text: 'x' }), await call('DELETE', `/v1/comments/${id}`, beto), await call('POST', at(ID.gmP), ana, { text: 'x' })]) {
      expect(r.statusCode).toBe(404);
    }
    // Pelo diário inteiro e pela lista de recentes também não vaza.
    expect((await call('GET', at(ID.pubJ), beto)).json().comments).toEqual([]);
    expect((await call('GET', '/v1/comments/recent', beto)).json().comments).toEqual([]);
    expect((await call('GET', at(ID.pubJ), gm)).json().comments).toHaveLength(1);
    expect((await call('GET', '/v1/comments/recent', ana)).json().comments[0]).toMatchObject({ text: 'segredo da Ana', pageName: 'Diário da Ana', journalName: 'Atlas de Elis' });
  });

  it('cada um edita o seu; o mestre apaga qualquer um', async () => {
    const { call, ana, beto, gm } = await setup();
    const id = (await call('POST', at(ID.pubP), ana, { text: ' <b>primeiro</b> ' })).json().id;
    const seen = (await call('GET', at(ID.pubP), beto)).json().comments[0];
    expect(seen).toMatchObject({ author: 'Ana', authorIsGm: false, text: '<b>primeiro</b>', canEdit: false, canDelete: false, editedAt: null });
    expect((await call('PATCH', `/v1/comments/${id}`, beto, { text: 'x' })).statusCode).toBe(403);
    expect((await call('PATCH', `/v1/comments/${id}`, gm, { text: 'x' })).statusCode).toBe(403);
    expect((await call('DELETE', `/v1/comments/${id}`, beto)).statusCode).toBe(403);
    expect((await call('PATCH', `/v1/comments/${id}`, ana, { text: 'segundo' })).json()).toMatchObject({ text: 'segundo', editedAt: expect.any(String) });
    expect((await call('DELETE', `/v1/comments/${id}`, gm)).statusCode).toBe(200);
    expect((await call('GET', at(ID.pubP), ana)).json().comments).toEqual([]);
  });

  it('recusa vazio, longo demais e id inválido', async () => {
    const { call, ana } = await setup();
    expect((await call('POST', at(ID.pubP), ana, { text: '   ' })).statusCode).toBe(400);
    expect((await call('POST', at(ID.pubP), ana, { text: 'a'.repeat(2001) })).statusCode).toBe(400);
    expect((await call('DELETE', '/v1/comments/abc', ana)).statusCode).toBe(404);
    expect((await call('POST', at(ID.pubJ), ana, { text: 'x' })).statusCode).toBe(404);
  });

  it('a ficha aceita anotações, só de quem pode abri-la', async () => {
    const { call, load, ana, beto, gm } = await setup();
    const made = await call('POST', at(ID.heroA), ana, { text: 'dever 10 PO ao ferreiro' });
    expect(made.statusCode).toBe(201);
    const id = made.json().id;
    for (const r of [await call('GET', at(ID.heroA), beto), await call('POST', at(ID.heroA), beto, { text: 'x' }), await call('PATCH', `/v1/comments/${id}`, beto, { text: 'x' }), await call('DELETE', `/v1/comments/${id}`, beto), await call('POST', at(ID.npc), ana, { text: 'x' })]) {
      expect(r.statusCode).toBe(404);
    }
    expect((await call('GET', at(ID.heroA))).statusCode).toBe(401);
    expect((await call('GET', '/v1/comments/recent', beto)).json().comments).toEqual([]);
    expect((await call('GET', '/v1/comments/recent', gm)).json().comments[0]).toMatchObject({ text: 'dever 10 PO ao ferreiro', docId: ID.heroA, journalName: null });
    expect((await call('POST', at(ID.heroA), gm, { text: 'ele cobrou' })).statusCode).toBe(201);
    expect((await load(snapshot())).statusCode).toBe(200);
    expect((await call('GET', at(ID.heroA), ana)).json().comments.map((c: { text: string }) => c.text)).toEqual(['dever 10 PO ao ferreiro', 'ele cobrou']);
  });

  it('fica cifrado no banco e sobrevive a uma nova exportação', async () => {
    const { call, load, db, ana } = await setup();
    await call('POST', at(ID.pubP), ana, { text: 'Tiamat vem aí' });
    const [row] = await db.query<{ sealed: Uint8Array }>('SELECT sealed FROM comments');
    expect(Buffer.from(row!.sealed).toString('latin1')).not.toContain('Tiamat');
    expect((await load(snapshot())).statusCode).toBe(200);
    expect((await call('GET', at(ID.pubP), ana)).json().comments[0].text).toBe('Tiamat vem aí');
  });
});

describe('ajustes da mesa', () => {
  it('o link de criação de ficha só sai para quem está logado, e só o mestre troca', async () => {
    const url = 'https://www.dndbeyond.com/campaigns/join/123456';
    const put = (token: string, characterJoinUrl: string) => app.inject({ method: 'PUT', url: '/v1/settings', headers: token ? bearer(token) : {}, payload: { characterJoinUrl } });
    const login = async (username: string) => (await app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress: '192.0.2.77', payload: { username, password: 'senha-forte-123' } })).json().token as string;
    const [ana, gm] = [await login('ana'), await login('mestre')];
    expect((await app.inject({ url: '/v1/settings' })).statusCode).toBe(401);
    expect((await put('', url)).statusCode).toBe(401);
    expect((await put(ana, url)).statusCode).toBe(403);
    for (const bad of ['javascript:alert(1)', 'https://mau.exemplo/campaigns/join/1', 'https://www.dndbeyond.com.mau.exemplo/campaigns/join/1']) expect((await put(gm, bad)).statusCode).toBe(400);
    expect((await put(gm, url)).json()).toEqual({ characterJoinUrl: url });
    expect((await app.inject({ url: '/v1/settings', headers: bearer(ana) })).json()).toEqual({ characterJoinUrl: url });
    expect((await put(gm, '')).json()).toEqual({ characterJoinUrl: null });
  });
});
