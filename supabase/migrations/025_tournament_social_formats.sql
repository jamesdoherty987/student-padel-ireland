-- Social formats (Americano / Mexicano) + pairing teams created at draw time.

ALTER TABLE tournaments
  ADD COLUMN IF NOT EXISTS social_rounds INTEGER NOT NULL DEFAULT 8;

ALTER TABLE teams
  ADD COLUMN IF NOT EXISTS is_pairing BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN tournaments.social_rounds IS
  'Target number of rounds for Americano/Mexicano social formats.';
COMMENT ON COLUMN teams.is_pairing IS
  'Ephemeral side created for a social-format match; not a registered entry.';
