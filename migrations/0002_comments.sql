-- Comentários dos jogadores nas páginas dos diários.
-- Sem chave estrangeira para documents: a exportação apaga e regrava documentos, e os comentários precisam sobreviver.
CREATE TABLE IF NOT EXISTS comments (
  id               uuid PRIMARY KEY,
  doc_id           text NOT NULL,           -- página do diário
  foundry_user_id  text NOT NULL REFERENCES foundry_users(id),
  sealed           bytea NOT NULL,          -- texto cifrado (AES-256-GCM), autenticado com id do comentário e da página
  created_at       timestamptz NOT NULL DEFAULT now(),
  edited_at        timestamptz
);
CREATE INDEX IF NOT EXISTS comments_doc ON comments (doc_id, created_at);
CREATE INDEX IF NOT EXISTS comments_recent ON comments (created_at DESC);
