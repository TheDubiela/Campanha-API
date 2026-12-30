// Gera os segredos da API. Uso: npm run keys
import { randomBytes } from 'node:crypto';
console.log(`JWT_SECRET=${randomBytes(48).toString('base64url')}`);
console.log(`DATA_KEY=${randomBytes(32).toString('base64')}`);
console.log(`ADMIN_TOKEN=${randomBytes(32).toString('base64url')}`);
console.log(`SITE_PROXY_SECRET=${randomBytes(32).toString('base64url')}   # vai na API e no site`);
