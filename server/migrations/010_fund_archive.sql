-- Protected accounts keep this flag inside the encrypted fund payload only.
ALTER TABLE funds ADD COLUMN is_archived boolean NOT NULL DEFAULT false;
