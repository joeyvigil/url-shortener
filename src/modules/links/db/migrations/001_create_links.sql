-- The links module owns the `links` schema. No other module may touch these tables;
-- they go through src/modules/links/api.ts instead.
CREATE SCHEMA IF NOT EXISTS links;

CREATE TABLE links.links (
  id         bigserial PRIMARY KEY,
  -- UNIQUE creates a B-tree index on code, so the redirect lookup
  -- (WHERE code = $1) is an index lookup, not a scan of the whole table.
  code       text NOT NULL UNIQUE,
  url        text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
