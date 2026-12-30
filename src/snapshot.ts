import { z } from 'zod';

const ownership = z.record(z.string(), z.number().int().min(-1).max(3));
const id16 = z.string().regex(/^[A-Za-z0-9]{16}$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);

export const pageSchema = z.object({
  id: z.string().regex(/^JournalEntry\.[A-Za-z0-9]{16}\.JournalEntryPage\.[A-Za-z0-9]{16}$/),
  name: z.string().max(300),
  sort: z.number().int().default(0),
  type: z.enum(['text', 'image']),
  ownership,
  html: z.string().max(2_000_000).optional(),
  image: sha.optional(),
  caption: z.string().max(2000).optional(),
});

export const journalSchema = z.object({
  id: z.string().regex(/^JournalEntry\.[A-Za-z0-9]{16}$/),
  name: z.string().max(300),
  folderPath: z.array(z.string().max(200)).max(10).default([]),
  sort: z.number().int().default(0),
  ownership,
  pages: z.array(pageSchema).max(500),
});

export const actorSchema = z.object({
  id: z.string().regex(/^Actor\.[A-Za-z0-9]{16}$/),
  name: z.string().max(300),
  type: z.string().max(40),
  folderPath: z.array(z.string().max(200)).max(10).default([]),
  ownership,
  img: sha.optional(),
  sheet: z.record(z.string(), z.unknown()),
});

/**
 * Versão 1: retrato completo, substitui tudo.
 * Versão 2: parcial. Traz só as pastas escolhidas, e `keep` lista tudo o que ainda existe no mundo
 * fora delas, com a permissão atual. O que não vem nem está em `keep` foi apagado no Foundry.
 * O número muda para que uma API antiga recuse o parcial em vez de tratá-lo como completo.
 */
export const snapshotSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  keep: z.array(z.object({
    id: z.string().regex(/^(?:JournalEntry\.[A-Za-z0-9]{16}(?:\.JournalEntryPage\.[A-Za-z0-9]{16})?|Actor\.[A-Za-z0-9]{16})$/),
    ownership,
  })).max(50_000).optional(),
  world: z.object({ title: z.string().max(200) }),
  exportedAt: z.string().datetime(),
  users: z.array(z.object({ id: id16, name: z.string().max(100), isGM: z.boolean() })).max(200),
  journals: z.array(journalSchema).max(5000),
  actors: z.array(actorSchema).max(5000),
  images: z
    .array(z.object({ id: sha, mime: z.enum(['image/webp', 'image/png', 'image/jpeg']), data: z.string() }))
    .max(5000),
}).refine((s) => (s.version === 2) === !!s.keep, { message: 'retrato parcial precisa de versão 2 e da lista keep', path: ['keep'] });

export type Snapshot = z.infer<typeof snapshotSchema>;
export type Ownership = z.infer<typeof ownership>;

export const OBSERVER = 2;
export const OWNER = 3;
export const INHERIT = -1;

/** Nível de um usuário, como o Foundry calcula: próprio valor, senão o padrão; -1 herda do pai. */
export function levelFor(own: Ownership, userId: string | null, parent?: Ownership): number {
  let lvl = userId !== null && own[userId] !== undefined ? own[userId]! : (own.default ?? 0);
  if (lvl === INHERIT) lvl = parent ? levelFor(parent, userId) : 0;
  return lvl;
}
