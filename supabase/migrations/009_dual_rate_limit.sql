-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 009: Independent dual-bucket rate limits
--
-- Adds consume_dual_rate_limit() so the chat route can consume two named
-- buckets in one transaction without sharing keys across policies.
--
-- LLM policy (existing keys, preserved):
--   primary   = hashed visitor id
--   secondary = '__global__'
--
-- Directory policy (new keys, never touch LLM buckets):
--   primary   = 'dir:d:' || hashed visitor id   (daily)
--   secondary = 'dir:b:' || hashed visitor id   (burst)
--
-- Counters increment only when the request is allowed. A 429 does not write.
-- Semantics: accepted requests, not completed model generations.
--
-- consume_rate_limit() is kept with the same five-argument signature. Its
-- body now delegates to consume_dual_rate_limit() using '__global__', so
-- existing callers keep working.
--
-- Do not apply this migration to production from the application. Apply it
-- locally (or in a planned ops step) with the usual Supabase workflow.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION consume_dual_rate_limit(
  p_primary_key                text,
  p_primary_max                integer,
  p_primary_window_seconds     integer,
  p_secondary_key              text,
  p_secondary_max              integer,
  p_secondary_window_seconds   integer
)
RETURNS TABLE (
  allowed               boolean,
  reason                text,
  primary_remaining     integer,
  secondary_remaining   integer,
  retry_after_seconds   integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now                     timestamptz := now();

  v_primary_window_start    timestamptz;
  v_primary_count           integer     := 0;

  v_secondary_window_start  timestamptz;
  v_secondary_count         integer     := 0;

  v_retry                   integer     := 0;
BEGIN
  -- Lock in lexicographic key order so mixed-policy traffic cannot deadlock.
  IF p_primary_key <= p_secondary_key THEN
    PERFORM pg_advisory_xact_lock(hashtext(p_primary_key)::bigint);
    PERFORM pg_advisory_xact_lock(hashtext(p_secondary_key)::bigint);
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext(p_secondary_key)::bigint);
    PERFORM pg_advisory_xact_lock(hashtext(p_primary_key)::bigint);
  END IF;

  INSERT INTO rate_limit_buckets (key, window_start, count, updated_at)
  VALUES (p_primary_key, v_now, 0, v_now)
  ON CONFLICT (key) DO NOTHING;

  INSERT INTO rate_limit_buckets (key, window_start, count, updated_at)
  VALUES (p_secondary_key, v_now, 0, v_now)
  ON CONFLICT (key) DO NOTHING;

  SELECT window_start, count
  INTO   v_primary_window_start, v_primary_count
  FROM   rate_limit_buckets
  WHERE  key = p_primary_key;

  IF v_now - v_primary_window_start
       > make_interval(secs => p_primary_window_seconds) THEN
    v_primary_window_start := v_now;
    v_primary_count        := 0;
  END IF;

  SELECT window_start, count
  INTO   v_secondary_window_start, v_secondary_count
  FROM   rate_limit_buckets
  WHERE  key = p_secondary_key;

  IF v_now - v_secondary_window_start
       > make_interval(secs => p_secondary_window_seconds) THEN
    v_secondary_window_start := v_now;
    v_secondary_count        := 0;
  END IF;

  IF v_primary_count >= p_primary_max THEN
    v_retry := GREATEST(
      1,
      CEIL(EXTRACT(EPOCH FROM (
        v_primary_window_start
        + make_interval(secs => p_primary_window_seconds)
        - v_now
      )))::integer
    );
    RETURN QUERY
      SELECT
        false,
        'primary_rate_limit'::text,
        GREATEST(0, p_primary_max - v_primary_count)::integer,
        GREATEST(0, p_secondary_max - v_secondary_count)::integer,
        v_retry;
    RETURN;
  END IF;

  IF v_secondary_count >= p_secondary_max THEN
    v_retry := GREATEST(
      1,
      CEIL(EXTRACT(EPOCH FROM (
        v_secondary_window_start
        + make_interval(secs => p_secondary_window_seconds)
        - v_now
      )))::integer
    );
    RETURN QUERY
      SELECT
        false,
        'secondary_rate_limit'::text,
        GREATEST(0, p_primary_max - v_primary_count)::integer,
        GREATEST(0, p_secondary_max - v_secondary_count)::integer,
        v_retry;
    RETURN;
  END IF;

  INSERT INTO rate_limit_buckets (key, window_start, count, updated_at)
  VALUES (p_primary_key, v_primary_window_start, v_primary_count + 1, v_now)
  ON CONFLICT (key) DO UPDATE
    SET window_start = EXCLUDED.window_start,
        count        = EXCLUDED.count,
        updated_at   = v_now;

  INSERT INTO rate_limit_buckets (key, window_start, count, updated_at)
  VALUES (p_secondary_key, v_secondary_window_start, v_secondary_count + 1, v_now)
  ON CONFLICT (key) DO UPDATE
    SET window_start = EXCLUDED.window_start,
        count        = EXCLUDED.count,
        updated_at   = v_now;

  RETURN QUERY
    SELECT
      true,
      NULL::text,
      GREATEST(0, p_primary_max - v_primary_count - 1)::integer,
      GREATEST(0, p_secondary_max - v_secondary_count - 1)::integer,
      0;
END;
$$;

REVOKE ALL ON FUNCTION consume_dual_rate_limit(text, integer, integer, text, integer, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION consume_dual_rate_limit(text, integer, integer, text, integer, integer)
  TO service_role;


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
  v_row record;
  v_reason text;
BEGIN
  SELECT *
  INTO v_row
  FROM consume_dual_rate_limit(
    p_visitor_key,
    p_visitor_max,
    p_visitor_window_seconds,
    '__global__',
    p_global_max,
    p_global_window_seconds
  );

  IF v_row.reason = 'primary_rate_limit' THEN
    v_reason := 'visitor_rate_limit';
  ELSIF v_row.reason = 'secondary_rate_limit' THEN
    v_reason := 'global_budget_exceeded';
  ELSE
    v_reason := v_row.reason;
  END IF;

  RETURN QUERY
    SELECT
      v_row.allowed,
      v_reason,
      v_row.primary_remaining,
      v_row.secondary_remaining;
END;
$$;

REVOKE ALL ON FUNCTION consume_rate_limit(text, integer, integer, integer, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION consume_rate_limit(text, integer, integer, integer, integer)
  TO service_role;
