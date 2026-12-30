import { PGlite } from '@electric-sql/pglite';
import { createHash, randomBytes } from 'node:crypto';
import { postgresDb, type Db } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

export function pgliteDb(pg: PGlite): Db {
  const wrap = (q: { query: PGlite['query']; exec: PGlite['exec'] }): Db => ({
    query: async (sql, params = []) =>
      params.length ? ((await q.query(sql, params)).rows as never) : ((await q.exec(sql)).at(-1)?.rows ?? []) as never,
    tx: (fn) => pg.transaction((t) => fn(wrap(t as never))),
    close: () => pg.close(),
  });
  return wrap(pg);
}

export const ADMIN = 'a'.repeat(40);
export const PROXY = 'p'.repeat(40);

/**
 * Sem TEST_DATABASE_URL usa PGlite em memória. Com ela, usa um Postgres real com o mesmo driver
 * de produção, que trata alguns tipos (jsonb, por exemplo) de forma diferente do PGlite.
 * O banco é apagado, por isso só aceita endereço local.
 */
async function testDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return pgliteDb(new PGlite());
  if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('TEST_DATABASE_URL precisa ser um banco local');
  const db = postgresDb(url);
  await db.query('DROP SCHEMA public CASCADE');
  await db.query('CREATE SCHEMA public');
  return db;
}

export async function makeApp() {
  const db = await testDb();
  await migrate(db);
  const config = loadConfig({
    DATABASE_URL: 'pglite://memoria',
    JWT_SECRET: 'j'.repeat(40),
    DATA_KEY: randomBytes(32).toString('base64'),
    ADMIN_TOKEN: ADMIN,
    SITE_URL: 'https://site.exemplo',
    SITE_PROXY_SECRET: PROXY,
  });
  const app = await buildApp(config, db);
  return { app, db };
}

export const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
export const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const pub = Buffer.concat([png, Buffer.from('public')]);
const priv = Buffer.concat([png, Buffer.from('private')]);
export const IMG = { pub: sha(pub), priv: sha(priv) };

const J = (n: string) => `JournalEntry.${n.padEnd(16, '0')}`;
const P = (j: string, n: string) => `${J(j)}.JournalEntryPage.${n.padEnd(16, '0')}`;
export const ID = {
  pubJ: J('pubJ'), pubP: P('pubJ', 'pubP'), privP: P('pubJ', 'privP'), gmP: P('pubJ', 'gmP'),
  secretJ: J('secretJ'), secretP: P('secretJ', 'p1'),
  heroA: 'Actor.' + 'heroA'.padEnd(16, '0'), npc: 'Actor.' + 'npc'.padEnd(16, '0'),
};
export const USERS = { gm: 'gmUser'.padEnd(16, '0'), a: 'playerA'.padEnd(16, '0'), b: 'playerB'.padEnd(16, '0') };

export function snapshot() {
  return {
    version: 1,
    world: { title: 'Teste' },
    exportedAt: new Date().toISOString(),
    users: [
      { id: USERS.gm, name: 'Mestre', isGM: true },
      { id: USERS.a, name: 'Ana', isGM: false },
      { id: USERS.b, name: 'Beto', isGM: false },
    ],
    journals: [
      {
        id: ID.pubJ, name: 'Atlas de Elis', folderPath: ['Locais'], sort: 1, ownership: { default: 2 },
        pages: [
          { id: ID.pubP, name: 'Visão Geral', sort: 1, type: 'text', ownership: { default: -1 },
            html: `<p onclick="x()">Cidade <script>alert(1)</script>dos mortos. Veja @UUID[${ID.secretJ}]{o segredo} e [[/r 1d6]]. <img src="fvtt-img:${IMG.pub}" onerror="x"> <a href="javascript:alert(1)">mau</a></p>` },
          { id: ID.privP, name: 'Diário da Ana', sort: 2, type: 'text', ownership: { default: 0, [USERS.a]: 2 },
            html: `<p>Pista só da Ana <img src="fvtt-img:${IMG.priv}"></p>` },
          { id: ID.gmP, name: 'Segredo do Mestre', sort: 3, type: 'text', ownership: { default: 0 }, html: '<p>Tiamat é Perséfone</p>' },
        ],
      },
      {
        id: ID.secretJ, name: 'Notas Secretas de Quetzalcoatl', folderPath: ['Notas do Mestre'], sort: 2, ownership: { default: 0, [USERS.b]: 2 },
        pages: [{ id: ID.secretP, name: 'O Plano', sort: 1, type: 'text', ownership: { default: -1 }, html: '<p>Beto lê isto</p>' }],
      },
    ],
    actors: [
      { id: ID.heroA, name: 'Demétrius', type: 'character', folderPath: [], ownership: { default: 0, [USERS.a]: 3 }, sheet: { level: 4, featuresHtml: '<p>ok<script>x</script></p><section class="secret"><p>armadilha do mestre</p></section>' } },
      { id: ID.npc, name: 'Ladrão', type: 'npc', folderPath: [], ownership: { default: 0 }, sheet: { notaHtml: '<section class="secret"><p>emboscada</p></section>' } },
    ],
    images: [
      { id: IMG.pub, mime: 'image/png', data: pub.toString('base64') },
      { id: IMG.priv, mime: 'image/png', data: priv.toString('base64') },
    ],
  };
}
