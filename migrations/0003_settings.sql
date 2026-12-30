-- Ajustes da mesa que não podem ficar no código (que é público), como o link de convite do D&D Beyond.
CREATE TABLE IF NOT EXISTS settings (
  key         text PRIMARY KEY,
  value       text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
