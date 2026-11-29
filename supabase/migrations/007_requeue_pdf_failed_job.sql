-- Requeue one permanent PDF ingest failure on its current generation.
-- Does not create a second job, reopen a succeeded job, or change content_generation.
-- Not applied to production until explicitly approved.

CREATE OR REPLACE FUNCTION public.requeue_pdf_failed_job(p_document_key text)
RETURNS TABLE (
  job_id bigint,
  content_generation integer,
  previous_error text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_doc_id uuid;
  v_gen integer;
  v_search integer;
  v_active boolean;
  v_deleted timestamptz;
  v_kind text;
  v_job_id bigint;
  v_status text;
  v_failure text;
  v_prev text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_document_key)::bigint);

  SELECT id, documents.content_generation, searchable_generation, is_active, deleted_at, source_kind
  INTO v_doc_id, v_gen, v_search, v_active, v_deleted, v_kind
  FROM public.documents
  WHERE document_key = p_document_key
  FOR UPDATE;

  IF v_doc_id IS NULL THEN
    RAISE EXCEPTION 'requeue_pdf_failed_job: document % not found', p_document_key;
  END IF;

  IF v_kind <> 'pdf' OR v_active IS NOT TRUE OR v_deleted IS NOT NULL THEN
    RAISE EXCEPTION 'requeue_pdf_failed_job: document % is not an active PDF', p_document_key;
  END IF;

  IF v_search IS NOT NULL AND v_search = v_gen THEN
    RAISE EXCEPTION
      'requeue_pdf_failed_job: document % is already published at generation %',
      p_document_key, v_gen;
  END IF;

  SELECT id, status, failure_class, last_error
  INTO v_job_id, v_status, v_failure, v_prev
  FROM public.pdf_ingestion_jobs
  WHERE document_id = v_doc_id
    AND job_kind = 'ingest'
    AND pdf_ingestion_jobs.content_generation = v_gen
  FOR UPDATE;

  IF v_job_id IS NULL THEN
    RAISE EXCEPTION
      'requeue_pdf_failed_job: no ingest job for % generation %',
      p_document_key, v_gen;
  END IF;

  IF v_status = 'succeeded' THEN
    RAISE EXCEPTION 'requeue_pdf_failed_job: refusing to reopen a succeeded job';
  END IF;

  IF v_status <> 'failed' OR v_failure IS DISTINCT FROM 'permanent' THEN
    RAISE EXCEPTION
      'requeue_pdf_failed_job: job % is %/%; only a permanent failure can be requeued',
      v_job_id, v_status, v_failure;
  END IF;

  UPDATE public.pdf_ingestion_jobs
  SET status = 'queued',
      failure_class = NULL,
      attempts = 0,
      lock_token = NULL,
      locked_until = NULL,
      next_attempt_at = now(),
      last_error = 'requeued at ' || now()
        || ' on generation ' || v_gen
        || ' without changing generation. previous: ' || COALESCE(v_prev, ''),
      updated_at = now()
  WHERE id = v_job_id;

  job_id := v_job_id;
  content_generation := v_gen;
  previous_error := v_prev;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.requeue_pdf_failed_job(text)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.requeue_pdf_failed_job(text)
  TO service_role;
