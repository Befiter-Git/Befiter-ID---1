-- MANUAL DATA CORRECTION ONLY. Not a schema migration or deployment hook.
-- An authorized administrator must confirm the production database target.
-- Default: dry run. ROLLBACK below ensures nothing is saved.
-- Before any committed run, review the result on a disposable fork, verify
-- production recovery availability, and coordinate a brief write-maintenance
-- window. The table lock is bounded by the timeouts below.
-- This does not change identities, accounts, Store links, API keys or webhooks.
-- Do not wire this file into Publish, application startup or build scripts.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
LOCK TABLE public.app_links IN SHARE ROW EXCLUSIVE MODE;

DO $cleanup$
DECLARE
  pair record;
  removed integer;
  matched integer;
  original_link_count bigint;
  original_store_rows jsonb;
  original_member_rows jsonb;
  original_retained_rows jsonb;
  target_identity_ids text[] := ARRAY[
    'd3bdb6d3-4606-4d1c-96bb-d48e3e435825',
    '868599cb-1ac9-4439-9d6c-f57362116980',
    '4ddb2552-f621-4356-823c-fa6f8c424f71'
  ];
  keep_ids text[] := ARRAY[
    '15ca76fa-2e08-4344-a057-a1fc6b018407',
    'e5ad9681-6dd9-4e6e-bd92-d36029ab8b9d',
    'efa0edfd-8a75-4fe7-aae0-06aab53681e2'
  ];
  remove_ids text[] := ARRAY[
    '7ec6ca58-c4f1-49b4-a8ef-56c7448d0979',
    '83518371-8919-4831-89c2-a383414d0bf6',
    '80a25bc3-c6a2-4f22-ae9f-e79a3bb43d85'
  ];
BEGIN
  -- Abort if dependencies changed since the read-only review.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE contype = 'f' AND confrelid = 'public.app_links'::regclass
  ) OR EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.app_links'::regclass
      AND NOT tgisinternal AND tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'Link dependencies changed; stop and review before cleanup';
  END IF;

  SELECT count(*) INTO original_link_count FROM public.app_links;
  SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) INTO original_store_rows
    FROM public.app_links a WHERE a.app_name = 'befiter_store';
  SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) INTO original_member_rows
    FROM public.befiter_ids b WHERE b.id = ANY(target_identity_ids);
  SELECT count(*) INTO matched FROM public.befiter_ids
    WHERE id = ANY(target_identity_ids);
  IF matched <> 3 THEN
    RAISE EXCEPTION 'Expected three existing members; stop and review';
  END IF;

  SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) INTO original_retained_rows
    FROM public.app_links a WHERE a.id = ANY(keep_ids);

  -- Validate all pairs before deleting anything. No age-based or broad dedupe.
  FOR pair IN SELECT * FROM (VALUES
    ('19', 'd3bdb6d3-4606-4d1c-96bb-d48e3e435825',
      '15ca76fa-2e08-4344-a057-a1fc6b018407',
      '7ec6ca58-c4f1-49b4-a8ef-56c7448d0979'),
    ('217', '868599cb-1ac9-4439-9d6c-f57362116980',
      'e5ad9681-6dd9-4e6e-bd92-d36029ab8b9d',
      '83518371-8919-4831-89c2-a383414d0bf6'),
    ('250', '4ddb2552-f621-4356-823c-fa6f8c424f71',
      'efa0edfd-8a75-4fe7-aae0-06aab53681e2',
      '80a25bc3-c6a2-4f22-ae9f-e79a3bb43d85')
  ) AS expected(social_id, identity_id, keep_id, remove_id)
  LOOP
    SELECT count(*) INTO matched
      FROM public.app_links k JOIN public.app_links r
        ON r.befiter_id = k.befiter_id
       AND r.app_name = k.app_name AND r.app_user_id = k.app_user_id
      WHERE k.id = pair.keep_id AND r.id = pair.remove_id
        AND k.befiter_id = pair.identity_id
        AND k.app_name = 'befiter_com' AND k.app_user_id = pair.social_id
        AND jsonb_typeof(k.metadata) = 'object' AND k.metadata ? 'tag'
        AND k.metadata - 'tag' = '{}'::jsonb
        AND r.metadata = '{}'::jsonb;
    IF matched <> 1 THEN
      RAISE EXCEPTION 'A reviewed link pair changed; cleanup aborted';
    END IF;

    SELECT count(*) INTO matched FROM public.app_links
      WHERE (app_name = 'befiter_com' AND app_user_id = pair.social_id)
         OR (befiter_id = pair.identity_id AND app_name = 'befiter_com');
    IF matched <> 2 THEN
      RAISE EXCEPTION 'Unexpected association count; cleanup aborted';
    END IF;
  END LOOP;

  DELETE FROM public.app_links
    WHERE id = ANY(remove_ids) AND app_name = 'befiter_com'
      AND metadata = '{}'::jsonb;
  GET DIAGNOSTICS removed = ROW_COUNT;
  IF removed <> 3 THEN
    RAISE EXCEPTION 'Expected exactly three removed connection rows; aborted';
  END IF;
  IF (SELECT count(*) FROM public.app_links) <> original_link_count - 3 THEN
    RAISE EXCEPTION 'Unexpected total link count; cleanup aborted';
  END IF;
  IF original_retained_rows IS DISTINCT FROM (
    SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id)
    FROM public.app_links a WHERE a.id = ANY(keep_ids)
  ) OR original_store_rows IS DISTINCT FROM (
    SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id)
    FROM public.app_links a WHERE a.app_name = 'befiter_store'
  ) OR original_member_rows IS DISTINCT FROM (
    SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id)
    FROM public.befiter_ids b WHERE b.id = ANY(target_identity_ids)
  ) THEN
    RAISE EXCEPTION 'Preservation check failed; cleanup aborted';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.app_links GROUP BY app_name, app_user_id
      HAVING count(*) > 1
  ) OR EXISTS (
    SELECT 1 FROM public.app_links GROUP BY befiter_id, app_name
      HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Other duplicate links remain; stop and reassess';
  END IF;

  RAISE NOTICE 'Validation passed: 3 duplicate connection rows removed in transaction; member rows, retained links and Store links unchanged';
END;
$cleanup$;

-- This rehearsal saves NOTHING. A reviewed, authorized committed run would
-- replace this ROLLBACK with COMMIT. Never run only selected DELETE lines.
-- ROLLBACK works before commit; after commit, recovery requires an approved
-- recovery procedure. Do not assume recovery/PITR is enabled without checking.
-- Until uniqueness constraints are published, new duplicates remain possible.
ROLLBACK;
