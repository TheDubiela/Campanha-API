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
