import type { Db } from './db/client.js';
import { openJson } from './crypto.js';
import type { Account } from './auth.js';

export interface DocRow {
  id: string;
  kind: 'journal' | 'page' | 'actor';
  parent_id: string | null;
  sort: number;
  is_public: boolean;
  readers: string[];
  owners: string[];
  public_name: string | null;
  public_body: Record<string, unknown> | null;
  sealed: Uint8Array | null;
}

export interface Doc {
  id: string;
  kind: DocRow['kind'];
  parentId: string | null;
  sort: number;
  isPublic: boolean;
  isMine: boolean;
  name: string;
  body: Record<string, unknown>;
}

export const canRead = (r: Pick<DocRow, 'is_public' | 'readers'>, acc: Account | null) =>
  r.is_public || (!!acc && (acc.role === 'gm' || r.readers.includes(acc.foundryUserId)));

/** Decifra só depois de checar o acesso. */
export function reveal(key: Buffer, r: DocRow, acc: Account | null): Doc {
  const plain = r.is_public
    ? { name: r.public_name ?? '', body: r.public_body ?? {} }
    : openJson<{ name: string; body: Record<string, unknown> }>(key, Buffer.from(r.sealed!), r.id);
  return {
    id: r.id, kind: r.kind, parentId: r.parent_id, sort: r.sort, isPublic: r.is_public,
    isMine: !!acc && r.owners.includes(acc.foundryUserId),
    name: plain.name, body: plain.body,
  };
}

const COLS = 'id, kind, parent_id, sort, is_public, readers, owners, public_name, public_body, sealed';

export async function visibleDocs(db: Db, acc: Account | null, kind?: DocRow['kind']): Promise<DocRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (kind) { params.push(kind); where.push(`kind = $${params.length}`); }
  if (!acc) where.push('is_public');
  else if (acc.role !== 'gm') { params.push(acc.foundryUserId); where.push(`(is_public OR $${params.length} = ANY(readers))`); }
  return db.query<DocRow>(`SELECT ${COLS} FROM documents ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY sort, id`, params);
}

export async function getDoc(db: Db, id: string): Promise<DocRow | undefined> {
  return (await db.query<DocRow>(`SELECT ${COLS} FROM documents WHERE id = $1`, [id]))[0];
}

export async function childrenOf(db: Db, id: string): Promise<DocRow[]> {
  return db.query<DocRow>(`SELECT ${COLS} FROM documents WHERE parent_id = $1 ORDER BY sort, id`, [id]);
}
