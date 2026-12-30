import { SignJWT, jwtVerify } from 'jose';
import { hash, verify } from '@node-rs/argon2';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db/client.js';

export interface Account {
  id: string;
  username: string;
  foundryUserId: string;
  role: 'player' | 'gm';
}

const TTL_SECONDS = 7 * 24 * 3600;
// Parâmetros recomendados pela OWASP para argon2id (19 MiB, 2 iterações).
const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
let dummyHash: Promise<string> | undefined;

export const hashPassword = (p: string) => hash(p, ARGON);

/** Verifica a senha; sem usuário, verifica um hash falso para o tempo de resposta não revelar quem existe. */
export async function checkPassword(stored: string | undefined, password: string): Promise<boolean> {
  if (!stored) {
    dummyHash ??= hash('senha-que-ninguem-tem', ARGON);
    await verify(await dummyHash, password).catch(() => false);
    return false;
  }
  return verify(stored, password).catch(() => false);
}

export async function issueToken(secret: Uint8Array, acc: Account, tokenVersion: number) {
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  const token = await new SignJWT({ fid: acc.foundryUserId, role: acc.role, tv: tokenVersion })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(acc.id)
    .setIssuedAt()
    .setExpirationTime(exp)
    .setAudience('campanha-grecia')
    .sign(secret);
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/** Lê o token, se houver. Token inválido, expirado ou revogado vira "sem login". */
export async function readAccount(db: Db, secret: Uint8Array, req: FastifyRequest): Promise<Account | null> {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return null;
  try {
    const { payload } = await jwtVerify(h.slice(7), secret, { audience: 'campanha-grecia', algorithms: ['HS256'] });
    const [row] = await db.query<{ id: string; username: string; foundry_user_id: string; role: 'player' | 'gm'; token_version: number }>(
      'SELECT id, username, foundry_user_id, role, token_version FROM accounts WHERE id = $1',
      [payload.sub],
    );
    if (!row || row.token_version !== payload.tv) return null;
    return { id: row.id, username: row.username, foundryUserId: row.foundry_user_id, role: row.role };
  } catch {
    return null;
  }
}

export function unauthorized(reply: FastifyReply) {
  return reply.code(401).send({ error: 'login necessário' });
}
