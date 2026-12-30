import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const VERSION = 1;

/** Cifra com AES-256-GCM. Formato: [versão 1 byte][iv 12][tag 16][dados]. */
export function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const data = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), data]);
}

export function open(key: Buffer, box: Buffer, aad: string): Buffer {
  if (box[0] !== VERSION) throw new Error('versão de cifra desconhecida');
  const d = createDecipheriv('aes-256-gcm', key, box.subarray(1, 13));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(box.subarray(13, 29));
  return Buffer.concat([d.update(box.subarray(29)), d.final()]);
}

export const sealJson = (key: Buffer, value: unknown, aad: string) =>
  seal(key, Buffer.from(JSON.stringify(value)), aad);
export const openJson = <T>(key: Buffer, box: Buffer, aad: string): T =>
  JSON.parse(open(key, box, aad).toString('utf8')) as T;

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

/** Comparação em tempo constante para segredos de tamanho variável. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}
