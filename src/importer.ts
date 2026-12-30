import { gunzipSync } from 'node:zlib';
import { toBuffer, type Db } from './db/client.js';
import { open, openJson, sealJson, seal, sha256 } from './crypto.js';
import { cleanDeep, cleanHtml, plainText, stripSecrets } from './content.js';
import type { DocRow } from './access.js';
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
  /** Só em envio parcial: o que veio, o que foi apagado e o que existe no mundo mas nunca foi enviado. */
  partial?: { journals: number; actors: number; removed: number; missing: number };
}

/** Aplica o retrato: completo substitui tudo, parcial troca só o que veio. O que só o mestre lê fica cifrado e só a conta de mestre abre. */
export async function importSnapshot(db: Db, key: Buffer, snap: Snapshot): Promise<ImportStats> {
  const players = snap.users.filter((u) => !u.isGM).map((u) => u.id);
  const who = (own: Ownership, parent?: Ownership) => ({
    isPublic: levelFor(own, null, parent) >= OBSERVER,
    readers: players.filter((u) => levelFor(own, u, parent) >= OBSERVER),
    owners: players.filter((u) => levelFor(own, u, parent) >= OWNER),
  });
  const gmOnly = (a: { isPublic: boolean; readers: string[] }) => !a.isPublic && !a.readers.length;
  const imgRefs = (html: string) => [...html.matchAll(/\/img\/([a-f0-9]{64})/g)].map((m) => m[1]!);

  const bodyImages = (body: Record<string, unknown>) => [
    ...imgRefs(JSON.stringify(body)),
    ...[body.image, body.img].filter((v): v is string => typeof v === 'string' && !!v),
  ];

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

  const write = async (t: Db, r: Row) => {
    await t.query(
      `INSERT INTO documents (id, kind, parent_id, sort, is_public, readers, owners, public_name, public_body, search_text, sealed)
       VALUES ($1,$2,$3,$4,$5,$6::text[],$7::text[],$8,$9::text::jsonb,$10,$11)
       ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, parent_id = EXCLUDED.parent_id, sort = EXCLUDED.sort, is_public = EXCLUDED.is_public,
         readers = EXCLUDED.readers, owners = EXCLUDED.owners, public_name = EXCLUDED.public_name, public_body = EXCLUDED.public_body,
         search_text = EXCLUDED.search_text, sealed = EXCLUDED.sealed`,
      [
        r.id, r.kind, r.parent, r.sort, r.isPublic, r.readers, r.owners,
        r.isPublic ? r.name : null,
        r.isPublic ? JSON.stringify(r.body) : null,
        r.isPublic ? r.searchText.slice(0, 200_000) : null,
        r.isPublic ? null : sealJson(key, { name: r.name, body: r.body }, r.id),
      ],
    );
  };

  /** Envio parcial: apaga o que sumiu do mundo e reaplica as permissões atuais no que não veio. */
  const reconcile = async (t: Db) => {
    const keep = new Map(snap.keep!.map((k) => [k.id, k.ownership]));
    const fresh = new Set([...snap.journals.map((j) => j.id), ...snap.actors.map((a) => a.id)]);
    const stored = await t.query<DocRow>('SELECT id, kind, parent_id, sort, is_public, readers, owners, public_name, public_body, sealed FROM documents');
    const gone: string[] = [];
    const kept: Row[] = [];
    const before = new Map<string, string>();
    const mark = (r: { isPublic: boolean; readers: string[]; owners: string[] }) => JSON.stringify([r.isPublic, [...r.readers].sort(), [...r.owners].sort()]);
    let removed = 0;
    for (const d of stored) {
      const resent = fresh.has(d.parent_id ?? d.id);
      const own = keep.get(d.id);
      const parentOwn = d.parent_id ? keep.get(d.parent_id) : undefined;
      if (resent || !own || (d.parent_id && !parentOwn)) {
        gone.push(d.id);
        if (!resent) removed++;
        continue;
      }
      const plain = d.is_public
        ? { name: d.public_name ?? '', body: d.public_body ?? {} }
        : openJson<{ name: string; body: Record<string, unknown> }>(key, toBuffer(d.sealed), d.id);
      const acc = who(own, parentOwn);
      before.set(d.id, mark({ isPublic: d.is_public, readers: d.readers, owners: d.owners }));
      kept.push({ id: d.id, kind: d.kind, parent: d.parent_id, sort: d.sort, ...acc, name: plain.name, body: plain.body, searchText: '', images: bodyImages(plain.body) });
    }
    for (const j of kept.filter((r) => r.kind === 'journal')) {
      const pages = kept.filter((p) => p.parent === j.id);
      j.isPublic ||= pages.some((p) => p.isPublic);
      j.readers = [...new Set([...j.readers, ...pages.flatMap((p) => p.readers)])];
    }
    if (gone.length) await t.query('DELETE FROM documents WHERE id = ANY($1::text[])', [gone]);
    for (const r of kept) {
      if (mark(r) === before.get(r.id)) continue;
      if (!gmOnly(r)) r.body = stripSecrets(r.body);
      r.searchText = `${r.name} ${plainText(String(r.body.html ?? ''))}`;
      await write(t, r);
    }
    const have = new Set(kept.map((r) => r.id));
    const missing = snap.keep!.filter((k) => !k.id.includes('.JournalEntryPage.') && !have.has(k.id)).length;
    return { kept, removed, missing };
  };

  /** Cada imagem herda o acesso dos documentos que a usam; imagem sem uso é apagada. */
  const syncImages = async (t: Db, docs: Row[]) => {
    const access = new Map<string, { isPublic: boolean; readers: Set<string> }>();
    for (const r of docs) for (const i of r.images) {
      const a = access.get(i) ?? { isPublic: false, readers: new Set<string>() };
      a.isPublic ||= r.isPublic;
      r.readers.forEach((u) => a.readers.add(u));
      access.set(i, a);
    }
    const stored = new Map((await t.query<{ id: string; is_public: boolean; readers: string[] }>('SELECT id, is_public, readers FROM images')).map((i) => [i.id, i]));
    const unused = [...stored.keys()].filter((id) => !access.has(id));
    if (unused.length) await t.query('DELETE FROM images WHERE id = ANY($1::text[])', [unused]);
    const encode = (id: string, plain: Buffer, isPublic: boolean) => (isPublic ? plain : seal(key, plain, `img:${id}`));
    let count = 0;
    for (const [id, acc] of access) {
      const old = stored.get(id);
      if (!old) continue;
      count++;
      const readers = [...acc.readers].sort();
      if (old.is_public !== acc.isPublic) {
        const [row] = await t.query<{ data: Uint8Array }>('SELECT data FROM images WHERE id = $1', [id]);
        const plain = old.is_public ? toBuffer(row!.data) : open(key, toBuffer(row!.data), `img:${id}`);
        await t.query('UPDATE images SET is_public = $2, readers = $3::text[], data = $4 WHERE id = $1', [id, acc.isPublic, readers, encode(id, plain, acc.isPublic)]);
      } else if (JSON.stringify([...old.readers].sort()) !== JSON.stringify(readers)) {
        await t.query('UPDATE images SET readers = $2::text[] WHERE id = $1', [id, readers]);
      }
    }
    for (const img of snap.images) {
      const acc = access.get(img.id);
      if (!acc || stored.has(img.id)) continue;
      const data = Buffer.from(img.data, 'base64');
      if (sha256(data) !== img.id) throw new Error(`imagem ${img.id.slice(0, 8)}: o conteúdo não bate com o hash`);
      await t.query('INSERT INTO images (id, mime, is_public, readers, data) VALUES ($1,$2,$3,$4::text[],$5)', [img.id, img.mime, acc.isPublic, [...acc.readers].sort(), encode(img.id, data, acc.isPublic)]);
      count++;
    }
    return count;
  };

  return db.tx(async (t) => {
    const sent = { journals: snap.journals.length, actors: snap.actors.length };
    let kept: Row[] = [];
    let removed = 0;
    let missing = 0;
    if (snap.keep) ({ kept, removed, missing } = await reconcile(t));
    else {
      await t.query('DELETE FROM documents');
      await t.query('DELETE FROM images');
    }
    for (const u of snap.users) {
      await t.query(
        `INSERT INTO foundry_users (id, name, is_gm) VALUES ($1,$2,$3)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_gm = EXCLUDED.is_gm`,
        [u.id, u.name, u.isGM],
      );
    }
    for (const r of rows) await write(t, r);
    const all = [...rows, ...kept];
    const images = await syncImages(t, all);
    const stats: ImportStats = {
      journals: all.filter((r) => r.kind === 'journal').length,
      pages: all.filter((r) => r.kind === 'page').length,
      actors: all.filter((r) => r.kind === 'actor').length,
      images,
      public: all.filter((r) => r.isPublic).length,
      restricted: all.filter((r) => !r.isPublic).length,
      gmOnly: all.filter((r) => !r.isPublic && !r.readers.length).length,
      ...(snap.keep ? { partial: { ...sent, removed, missing } } : {}),
    };
    await t.query('INSERT INTO snapshots (world_title, exported_at, stats) VALUES ($1,$2,$3::text::jsonb)', [
      snap.world.title, snap.exportedAt, JSON.stringify(stats),
    ]);
    return stats;
  });
}
