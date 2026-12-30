-- Esquema inicial. Aplicado por src/db/migrate.ts, uma vez, em ordem alfabética.

CREATE TABLE IF NOT EXISTS foundry_users (
  id          text PRIMARY KEY,           -- id do usuário no Foundry
  name        text NOT NULL,
  is_gm       boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS accounts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username         text NOT NULL UNIQUE,
  password_hash    text NOT NULL,         -- argon2id
  foundry_user_id  text NOT NULL UNIQUE,
  role             text NOT NULL DEFAULT 'player' CHECK (role IN ('player','gm')),
  token_version    integer NOT NULL DEFAULT 0,  -- incrementar invalida os tokens emitidos
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_login_at    timestamptz
);

CREATE TABLE IF NOT EXISTS invites (
  token_hash       text PRIMARY KEY,      -- sha256 do token; o token em si nunca é guardado
  foundry_user_id  text NOT NULL,
  role             text NOT NULL DEFAULT 'player' CHECK (role IN ('player','gm')),
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS snapshots (
  id           serial PRIMARY KEY,
  world_title  text NOT NULL,
  exported_at  timestamptz NOT NULL,
  imported_at  timestamptz NOT NULL DEFAULT now(),
  stats        jsonb NOT NULL
);

-- Um documento do Foundry: diário, página de diário ou ficha.
-- Conteúdo público fica em texto claro; conteúdo restrito fica cifrado (AES-256-GCM),
-- inclusive o nome, e só sai para quem está em "readers".
CREATE TABLE IF NOT EXISTS documents (
  id           text PRIMARY KEY,          -- uuid do Foundry, ex.: JournalEntry.abc.JournalEntryPage.def
  kind         text NOT NULL CHECK (kind IN ('journal','page','actor')),
  parent_id    text,
  sort         integer NOT NULL DEFAULT 0,
  is_public    boolean NOT NULL,
  readers      text[] NOT NULL DEFAULT '{}',   -- ids de usuários do Foundry com acesso de observador ou mais
  owners       text[] NOT NULL DEFAULT '{}',   -- ids com acesso de dono (as "fichas deles")
  public_name  text,                      -- só quando is_public
  public_body  jsonb,                     -- só quando is_public
  search_text  text,                      -- só quando is_public
  sealed       bytea                      -- só quando não é público: {name, body} cifrado
);
CREATE INDEX IF NOT EXISTS documents_parent ON documents (parent_id);
CREATE INDEX IF NOT EXISTS documents_readers ON documents USING gin (readers);

CREATE TABLE IF NOT EXISTS images (
  id         text PRIMARY KEY,            -- sha256 do arquivo
  mime       text NOT NULL,
  is_public  boolean NOT NULL,
  readers    text[] NOT NULL DEFAULT '{}',
  data       bytea NOT NULL               -- cifrado quando não é público
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  name        text PRIMARY KEY,
  applied_at  timestamptz NOT NULL DEFAULT now()
);
