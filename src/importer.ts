import { gunzipSync } from 'node:zlib';
import type { Db } from './db/client.js';
import { sealJson, seal, sha256 } from './crypto.js';
import { cleanDeep, cleanHtml, plainText } from './content.js';
import { levelFor, OBSERVER, OWNER, snapshotSchema, type Ownership, type Snapshot } from './snapshot.js';

export const MAX_UNZIPPED = 300 * 1024 * 1024;

export function parseSnapshot(raw: Buffer, gzipped: boolean): Snapshot {
  const buf = gzipped ? gunzipSync(raw, { maxOutputLength: MAX_UNZIPPED }) : raw;
  return snapshotSchema.parse(JSON.parse(buf.toString('utf8')));
}

interface Row {
  id: string;
  kind: 'journal' | 'page' | 'actor';
  parent: string | null;
  sort: number;
  isPublic: boolean;
  readers: string[];
  owners: string[];
  name: string;
  body: Record<string, unknown>;
  searchText: string;
  images: string[];
}

export interface ImportStats {
  journals: number;
  pages: number;
  actors: number;
  images: number;
  public: number;
  restricted: number;
  gmOnly: number;
}

/** Substitui todo o conteúdo pelo retrato. O que só o mestre lê fica cifrado e só a conta de mestre abre. */
export async function importSnapshot(db: Db, key: Buffer, snap: Snapshot): Promise<ImportStats> {
  const players = snap.users.filter((u) => !u.isGM).map((u) => u.id);
  const who = (own: Ownership, parent?: Ownership) => ({
    isPublic: levelFor(own, null, parent) >= OBSERVER,
    readers: players.filter((u) => levelFor(own, u, parent) >= OBSERVER),
    owners: players.filter((u) => levelFor(own, u, parent) >= OWNER),
  });
  const gmOnly = (a: { isPublic: boolean; readers: string[] }) => !a.isPublic && !a.readers.length;
  const imgRefs = (html: string) => [...html.matchAll(/\/img\/([a-f0-9]{64})/g)].map((m) => m[1]!);

  const rows: Row[] = [];
  for (const j of snap.journals) {
    const pages: Row[] = [];
    for (const p of j.pages) {
      const acc = who(p.ownership, j.ownership);
      const html = p.type === 'text' ? cleanHtml(p.html, gmOnly(acc)) : '';
      const body = p.type === 'text'
        ? { type: 'text', html }
        : { type: 'image', image: p.image ?? null, caption: p.caption ? plainText(p.caption) : '' };
      pages.push({
        id: p.id, kind: 'page', parent: j.id, sort: p.sort, ...acc, name: p.name, body,
        searchText: `${p.name} ${plainText(html)}`,
        images: [...imgRefs(html), ...(p.image ? [p.image] : [])],
      });
    }
    const acc = who(j.ownership);
    // O diário aparece para quem lê ele ou alguma página dele.
    const isPublic = acc.isPublic || pages.some((p) => p.isPublic);
    const readers = [...new Set([...acc.readers, ...pages.flatMap((p) => p.readers)])];
    rows.push({
      id: j.id, kind: 'journal', parent: null, sort: j.sort, isPublic, readers, owners: acc.owners,
      name: j.name, body: { folderPath: j.folderPath }, searchText: j.name, images: [],
    }, ...pages);
  }
  for (const a of snap.actors) {
    const acc = who(a.ownership);
    const sheet = cleanDeep(a.sheet, gmOnly(acc));
    rows.push({
      id: a.id, kind: 'actor', parent: null, sort: 0, ...acc, name: a.name,
      body: { type: a.type, folderPath: a.folderPath, img: a.img ?? null, sheet },
      searchText: a.name,
      images: [...(a.img ? [a.img] : []), ...imgRefs(JSON.stringify(sheet))],
    });
  }

  // Cada imagem herda o acesso dos documentos que a usam; imagem sem uso é descartada.
  const imgAccess = new Map<string, { isPublic: boolean; readers: Set<string> }>();
  for (const r of rows) for (const i of r.images) {
    const a = imgAccess.get(i) ?? { isPublic: false, readers: new Set<string>() };
    a.isPublic ||= r.isPublic;
    r.readers.forEach((u) => a.readers.add(u));
    imgAccess.set(i, a);
  }

  return db.tx(async (t) => {
    await t.query('DELETE FROM documents');
    await t.query('DELETE FROM images');
    for (const u of snap.users) {
      await t.query(
        `INSERT INTO foundry_users (id, name, is_gm) VALUES ($1,$2,$3)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_gm = EXCLUDED.is_gm`,
        [u.id, u.name, u.isGM],
      );
    }
    for (const r of rows) {
      await t.query(
        `INSERT INTO documents (id, kind, parent_id, sort, is_public, readers, owners, public_name, public_body, search_text, sealed)
         VALUES ($1,$2,$3,$4,$5,$6::text[],$7::text[],$8,$9::text::jsonb,$10,$11)`,
        [
          r.id, r.kind, r.parent, r.sort, r.isPublic, r.readers, r.owners,
          r.isPublic ? r.name : null,
          r.isPublic ? JSON.stringify(r.body) : null,
          r.isPublic ? r.searchText.slice(0, 200_000) : null,
          r.isPublic ? null : sealJson(key, { name: r.name, body: r.body }, r.id),
        ],
      );
    }
    let images = 0;
    for (const img of snap.images) {
      const acc = imgAccess.get(img.id);
      if (!acc) continue;
      const data = Buffer.from(img.data, 'base64');
      if (sha256(data) !== img.id) throw new Error(`imagem ${img.id.slice(0, 8)}: o conteúdo não bate com o hash`);
      await t.query(
        'INSERT INTO images (id, mime, is_public, readers, data) VALUES ($1,$2,$3,$4::text[],$5)',
        [img.id, img.mime, acc.isPublic, [...acc.readers], acc.isPublic ? data : seal(key, data, `img:${img.id}`)],
      );
      images++;
    }
    const stats: ImportStats = {
      journals: rows.filter((r) => r.kind === 'journal').length,
      pages: rows.filter((r) => r.kind === 'page').length,
      actors: rows.filter((r) => r.kind === 'actor').length,
      images,
      public: rows.filter((r) => r.isPublic).length,
      restricted: rows.filter((r) => !r.isPublic).length,
      gmOnly: rows.filter((r) => !r.isPublic && !r.readers.length).length,
    };
    await t.query('INSERT INTO snapshots (world_title, exported_at, stats) VALUES ($1,$2,$3::text::jsonb)', [
      snap.world.title, snap.exportedAt, JSON.stringify(stats),
    ]);
    return stats;
  });
}
