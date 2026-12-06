-- Business schema mirroring the Expo SQLite schema (v8) for future sync.
-- No sync endpoints exist yet.
--
-- Ownership:
--   * owner_id is always taken from the authenticated server session, never
--     from client input.
--   * Composite primary keys allow deterministic app IDs (for example
--     default_food, sphere_travel) to repeat for different owners.
--   * Every business relationship uses a composite foreign key containing
--     owner_id, so a row cannot reference another owner's category, sphere,
--     trip or fund.
--
-- Money:
--   * Amounts and rates are PostgreSQL numeric without scale, preserving the
--     exact decimal value supplied by the app. This schema intentionally does
--     not recompute or normalize historical amounts.
--   * App timestamps are Unix epoch milliseconds stored as bigint, matching
--     the mobile schema. Do not silently convert them.
--
-- RLS:
--   * FORCE ROW LEVEL SECURITY is enabled so even the table owner is subject
--     to the policy. The runtime sets app.owner_id with SET LOCAL inside a
--     short transaction (see src/db/tenant.ts).

CREATE TABLE spheres (
  owner_id      text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  id            text NOT NULL,
  name          text NOT NULL,
  icon          text,
  monthly_limit numeric,
  daily_limit   numeric,
  is_default    integer NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  sort_order    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, id)
);

CREATE TABLE categories (
  owner_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  id         text NOT NULL,
  name       text NOT NULL,
  icon       text,
  is_default integer NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  sort_order integer NOT NULL DEFAULT 0,
  kind       text NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'income')),
  sphere_id  text,
  PRIMARY KEY (owner_id, id),
  CONSTRAINT categories_sphere_same_owner
    FOREIGN KEY (owner_id, sphere_id)
    REFERENCES spheres (owner_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX categories_owner_kind_idx ON categories (owner_id, kind);
CREATE INDEX categories_owner_sphere_idx ON categories (owner_id, sphere_id);

CREATE TABLE trips (
  owner_id      text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  id            text NOT NULL,
  name          text NOT NULL,
  base_currency text NOT NULL DEFAULT 'RUB',
  budget        numeric,
  start_date    bigint,
  end_date      bigint,
  created_at    bigint NOT NULL,
  PRIMARY KEY (owner_id, id)
);

CREATE INDEX trips_owner_idx ON trips (owner_id, created_at DESC);

CREATE TABLE transactions (
  owner_id     text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  id           text NOT NULL,
  type         text NOT NULL DEFAULT 'expense' CHECK (type IN ('expense', 'income')),
  amount       numeric NOT NULL,
  currency     text NOT NULL,
  amount_home  numeric,
  rate_home    numeric,
  amount_base  numeric,
  rate_used    numeric,
  category_id  text NOT NULL,
  sphere_id    text,
  trip_id      text,
  note         text,
  one_time     integer NOT NULL DEFAULT 0 CHECK (one_time IN (0, 1)),
  spent_at     bigint NOT NULL,
  created_at   bigint NOT NULL,
  PRIMARY KEY (owner_id, id),
  CONSTRAINT transactions_category_same_owner
    FOREIGN KEY (owner_id, category_id)
    REFERENCES categories (owner_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT transactions_sphere_same_owner
    FOREIGN KEY (owner_id, sphere_id)
    REFERENCES spheres (owner_id, id)
    ON DELETE SET NULL (sphere_id),
  CONSTRAINT transactions_trip_same_owner
    FOREIGN KEY (owner_id, trip_id)
    REFERENCES trips (owner_id, id)
    ON DELETE SET NULL (trip_id)
);

CREATE INDEX transactions_owner_spent_idx ON transactions (owner_id, spent_at DESC);
CREATE INDEX transactions_owner_trip_idx ON transactions (owner_id, trip_id);
CREATE INDEX transactions_owner_type_idx ON transactions (owner_id, type);

CREATE TABLE templates (
  owner_id    text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  id          text NOT NULL,
  name        text NOT NULL,
  amount      numeric,
  currency    text,
  category_id text NOT NULL,
  note        text,
  sort_order  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, id),
  CONSTRAINT templates_category_same_owner
    FOREIGN KEY (owner_id, category_id)
    REFERENCES categories (owner_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX templates_owner_idx ON templates (owner_id, sort_order);

CREATE TABLE rates (
  owner_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  base       text NOT NULL,
  currency   text NOT NULL,
  rate       numeric NOT NULL,
  updated_at bigint NOT NULL,
  manual     integer NOT NULL DEFAULT 0 CHECK (manual IN (0, 1)),
  PRIMARY KEY (owner_id, base, currency)
);

CREATE TABLE funds (
  owner_id    text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  id          text NOT NULL,
  name        text NOT NULL,
  currency    text NOT NULL DEFAULT 'RUB',
  budget      numeric,
  goal        numeric,
  target_date bigint,
  created_at  bigint NOT NULL,
  PRIMARY KEY (owner_id, id)
);

CREATE INDEX funds_owner_idx ON funds (owner_id, created_at DESC);

CREATE TABLE fund_entries (
  owner_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  id         text NOT NULL,
  fund_id    text NOT NULL,
  type       text NOT NULL CHECK (type IN ('deposit', 'expense')),
  amount     numeric NOT NULL,
  source     text CHECK (source IN ('me', 'my_parents', 'partner_parents')),
  note       text,
  spent_at   bigint NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (owner_id, id),
  CONSTRAINT fund_entries_fund_same_owner
    FOREIGN KEY (owner_id, fund_id)
    REFERENCES funds (owner_id, id)
    ON DELETE CASCADE
);

CREATE INDEX fund_entries_owner_fund_spent_idx
  ON fund_entries (owner_id, fund_id, spent_at DESC);

CREATE TABLE settings (
  owner_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  key      text NOT NULL,
  value    text NOT NULL,
  PRIMARY KEY (owner_id, key)
);

ALTER TABLE spheres ENABLE ROW LEVEL SECURITY;
ALTER TABLE spheres FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON spheres
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON categories
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE trips FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON trips
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transactions
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE templates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON templates
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE rates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON rates
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE funds ENABLE ROW LEVEL SECURITY;
ALTER TABLE funds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON funds
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE fund_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE fund_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fund_entries
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));

ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON settings
  FOR ALL
  USING (owner_id = nullif(current_setting('app.owner_id', true), ''))
  WITH CHECK (owner_id = nullif(current_setting('app.owner_id', true), ''));
