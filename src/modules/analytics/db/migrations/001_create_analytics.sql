-- The analytics module owns the `analytics` schema.
CREATE SCHEMA IF NOT EXISTS analytics;

-- One row per click (append-only, written in batches by the worker).
CREATE TABLE analytics.clicks (
  id          bigserial PRIMARY KEY,
  -- Queues deliver "at least once": after a crash the same job can run twice.
  -- The UNIQUE event_id turns a duplicate insert into a no-op (idempotency).
  event_id    uuid NOT NULL UNIQUE,
  code        text NOT NULL,
  at          timestamptz NOT NULL,   -- when the click happened
  referrer    text,                   -- referrer host only, e.g. "news.ycombinator.com"
  ua          text,
  ip_hash     text,
  inserted_at timestamptz NOT NULL DEFAULT now() -- when the row was written (see rollup)
);
-- For per-link queries over time ("clicks for code X in the last week").
CREATE INDEX clicks_code_at_idx ON analytics.clicks (code, at);

-- Pre-aggregated counts. The stats endpoint reads these few rows instead of
-- counting millions of raw clicks on every request.
CREATE TABLE analytics.daily_stats (
  code   text NOT NULL,
  day    date NOT NULL,   -- UTC day
  clicks bigint NOT NULL,
  PRIMARY KEY (code, day)
);

CREATE TABLE analytics.daily_referrers (
  code     text NOT NULL,
  day      date NOT NULL,
  referrer text NOT NULL, -- host, or '(direct)'
  clicks   bigint NOT NULL,
  PRIMARY KEY (code, day, referrer)
);

-- Watermark: the highest clicks.id already rolled up.
CREATE TABLE analytics.rollup_state (
  name    text PRIMARY KEY,
  last_id bigint NOT NULL
);
INSERT INTO analytics.rollup_state (name, last_id) VALUES ('clicks', 0);
