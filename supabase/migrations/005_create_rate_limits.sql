-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 005: Atomic rate limiting
--
-- consume_rate_limit() checks and increments two sliding-window counters:
--   - visitor bucket  (hashed IP, per-visitor limit)
--   - global bucket   (fixed key '__global__', whole-site budget)
--
-- Both counters are updated atomically in one transaction.
-- Advisory locks serialise concurrent calls and prevent race conditions.
--
-- Lock acquisition order: visitor key → global key (always).
-- This consistent ordering prevents deadlocks.
--
-- Note: Advisory lock values are int4 hashes. Different keys can collide,
-- causing unnecessary serialisation but never data corruption.
-- For a low-traffic portfolio site this is acceptable.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION consume_rate_limit(
  p_visitor_key              text,
  p_visitor_max              integer,
  p_visitor_window_seconds   integer,
  p_global_max               integer,
  p_global_window_seconds    integer
)
RETURNS TABLE (
  allowed           boolean,
  reason            text,
  visitor_remaining integer,
  global_remaining  integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now                   timestamptz := now();
  v_global_key            text        := '__global__';

  v_visitor_window_start  timestamptz;
  v_visitor_count         integer     := 0;

  v_global_window_start   timestamptz;
  v_global_count          integer     := 0;
BEGIN

  -- ── Advisory locks (always visitor first, then global) ────────────────────
  PERFORM pg_advisory_xact_lock(hashtext(p_visitor_key)::bigint);
  PERFORM pg_advisory_xact_lock(hashtext(v_global_key)::bigint);

  -- ── Ensure visitor bucket row exists ──────────────────────────────────────
  INSERT INTO rate_limit_buckets (key, window_start, count, updated_at)
  VALUES (p_visitor_key, v_now, 0, v_now)
  ON CONFLICT (key) DO NOTHING;

  -- ── Ensure global bucket row exists ───────────────────────────────────────
  INSERT INTO rate_limit_buckets (key, window_start, count, updated_at)
  VALUES (v_global_key, v_now, 0, v_now)
  ON CONFLICT (key) DO NOTHING;

  -- ── Read visitor bucket ────────────────────────────────────────────────────
  SELECT window_start, count
  INTO   v_visitor_window_start, v_visitor_count
  FROM   rate_limit_buckets
  WHERE  key = p_visitor_key;

  -- Expire visitor window
  IF v_now - v_visitor_window_start
       > make_interval(secs => p_visitor_window_seconds) THEN
    v_visitor_window_start := v_now;
    v_visitor_count        := 0;
  END IF;

  -- ── Read global bucket ─────────────────────────────────────────────────────
  SELECT window_start, count
  INTO   v_global_window_start, v_global_count
  FROM   rate_limit_buckets
  WHERE  key = v_global_key;

  -- Expire global window
  IF v_now - v_global_window_start
       > make_interval(secs => p_global_window_seconds) THEN
    v_global_window_start := v_now;
    v_global_count        := 0;
  END IF;

  -- ── Check visitor limit ────────────────────────────────────────────────────
  IF v_visitor_count >= p_visitor_max THEN
    RETURN QUERY
      SELECT
        false,
        'visitor_rate_limit'::text,
        (p_visitor_max - v_visitor_count)::integer,
        (p_global_max  - v_global_count)::integer;
    RETURN;
  END IF;

  -- ── Check global budget ────────────────────────────────────────────────────
  IF v_global_count >= p_global_max THEN
    RETURN QUERY
      SELECT
        false,
        'global_budget_exceeded'::text,
        (p_visitor_max - v_visitor_count)::integer,
        (p_global_max  - v_global_count)::integer;
    RETURN;
  END IF;

  -- ── Increment both ─────────────────────────────────────────────────────────
  INSERT INTO rate_limit_buckets (key, window_start, count, updated_at)
  VALUES (p_visitor_key, v_visitor_window_start, v_visitor_count + 1, v_now)
  ON CONFLICT (key) DO UPDATE
    SET window_start = EXCLUDED.window_start,
        count        = EXCLUDED.count,
        updated_at   = v_now;

  INSERT INTO rate_limit_buckets (key, window_start, count, updated_at)
  VALUES (v_global_key, v_global_window_start, v_global_count + 1, v_now)
  ON CONFLICT (key) DO UPDATE
    SET window_start = EXCLUDED.window_start,
        count        = EXCLUDED.count,
        updated_at   = v_now;

  -- ── Return success ─────────────────────────────────────────────────────────
  RETURN QUERY
    SELECT
      true,
      NULL::text,
      (p_visitor_max - v_visitor_count - 1)::integer,
      (p_global_max  - v_global_count  - 1)::integer;

END;
$$;

REVOKE ALL ON FUNCTION consume_rate_limit(text, integer, integer, integer, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION consume_rate_limit(text, integer, integer, integer, integer)
  TO service_role;


-- ── cleanup_rate_limits() ──────────────────────────────────────────────────────
-- Deletes expired buckets. Run periodically (e.g. once a day) if needed.

CREATE OR REPLACE FUNCTION cleanup_rate_limits(p_max_age_hours integer DEFAULT 48)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH deleted AS (
    DELETE FROM rate_limit_buckets
    WHERE updated_at < now() - make_interval(hours => p_max_age_hours)
    RETURNING 1
  )
  SELECT count(*)::integer FROM deleted;
$$;

REVOKE ALL ON FUNCTION cleanup_rate_limits(integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION cleanup_rate_limits(integer) TO service_role;
