import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET precisa de pelo menos 32 caracteres'),
  DATA_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'DATA_KEY precisa ser 32 bytes em base64'),
  ADMIN_TOKEN: z.string().min(32, 'ADMIN_TOKEN precisa de pelo menos 32 caracteres'),
  SITE_URL: z.string().url().default('http://localhost:3000'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  /** Segredo que o site envia junto com o IP do visitante, para o limite de tentativas valer por pessoa. */
  SITE_PROXY_SECRET: z.string().min(32).optional(),
  /** Quantos proxies confiáveis ficam na frente da API (Render: 1). */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.string().default('development'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuração inválida:\n${msg}`);
  }
  return parsed.data;
}
