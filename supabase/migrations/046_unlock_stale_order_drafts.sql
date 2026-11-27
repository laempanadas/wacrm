-- Migration 046: Safe release of provably orphaned order turn locks
-- (keeping ambiguous/uncertain checkouts and outbox claims locked for reconciliation)
-- and one-time cleanup of stale zombie locks & blocked test turns.
BEGIN;

-- 1. Close orphaned inbound events that failed/stalled without creating any
--    outbox message or checkout attempt, then release their draft locks.
UPDATE public.order_inbound_events e
   SET status = 'failed',
       error_detail = coalesce(e.error_detail, 'Orphaned turn lock released by migration 046')
  FROM public.order_drafts d
 WHERE e.account_id = d.account_id
   AND e.meta_message_id = d.processing_message_id
   AND e.status = 'processing'
   AND d.updated_at < now() - interval '5 minutes'
   AND NOT EXISTS (
     SELECT 1 FROM public.order_message_outbox m
      WHERE m.account_id = d.account_id
        AND m.conversation_id = d.conversation_id
        AND m.status IN ('sending', 'uncertain')
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.order_checkouts oc
      WHERE oc.account_id = d.account_id
        AND oc.external_reference = coalesce(
          d.state->>'paymentReference',
          concat('TEXT-', d.state->>'id', '-', d.state->>'version')
        )
        AND oc.status <> 'completed'
   );

UPDATE public.order_drafts d
   SET processing_message_id = NULL,
       updated_at = now()
 WHERE d.processing_message_id IS NOT NULL
   AND (
     EXISTS (
       SELECT 1 FROM public.order_inbound_events e
        WHERE e.account_id = d.account_id
          AND e.meta_message_id = d.processing_message_id
          AND e.status IN ('failed', 'completed', 'blocked')
     )
     OR d.updated_at < now() - interval '15 minutes'
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.order_message_outbox m
      WHERE m.account_id = d.account_id
        AND m.conversation_id = d.conversation_id
        AND m.status IN ('sending', 'uncertain')
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.order_checkouts oc
      WHERE oc.account_id = d.account_id
        AND oc.external_reference = coalesce(
          d.state->>'paymentReference',
          concat('TEXT-', d.state->>'id', '-', d.state->>'version')
        )
        AND oc.status <> 'completed'
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.orders o
      WHERE o.account_id = d.account_id
        AND o.external_reference = coalesce(
          d.state->>'paymentReference',
          concat('TEXT-', d.state->>'id', '-', d.state->>'version')
        )
        AND o.status IN ('checkout_processing', 'checkout_uncertain')
   );

-- 2. Reopen conversations stuck solely due to the orphaned-lock technical_error
--    (or already past bot_resume_after without open checkout).
UPDATE public.conversations c
   SET status = 'open',
       ai_autoreply_disabled = false,
       bot_pause_reason = NULL,
       bot_paused_at = NULL,
       bot_resume_after = NULL,
       bot_handoff_id = NULL,
       updated_at = now()
 WHERE c.ai_autoreply_disabled = true
   AND c.bot_pause_reason = 'technical_error'
   AND NOT EXISTS (
     SELECT 1
       FROM public.order_drafts d
       LEFT JOIN public.orders o
         ON o.account_id = d.account_id
        AND o.external_reference = coalesce(
          d.state->>'paymentReference',
          concat('TEXT-', d.state->>'id', '-', d.state->>'version')
        )
      WHERE d.account_id = c.account_id
        AND d.conversation_id = c.id
        AND (
          d.processing_message_id IS NOT NULL
          OR o.status IN ('checkout_processing', 'checkout_uncertain')
        )
   );

-- 3. Update claim_order_turn: reclaim provably orphaned locks (failed/completed/blocked
--    inbound event OR processing stalled > 5m, with ZERO sending/uncertain outbox and
--    ZERO open/uncertain checkouts) while leaving truly ambiguous legacy claims ('busy')
--    locked for reconciliation.
CREATE OR REPLACE FUNCTION public.claim_order_turn(
  p_account_id uuid, p_conversation_id uuid, p_contact_id uuid,
  p_message_id text, p_text text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  draft public.order_drafts;
  inserted integer;
  lock_ref text;
  lock_orphaned boolean := false;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.conversations
     WHERE id = p_conversation_id
       AND account_id = p_account_id
       AND contact_id = p_contact_id
  ) THEN
    RAISE EXCEPTION 'Conversation/contact does not belong to account';
  END IF;

  INSERT INTO public.order_inbound_events(account_id, meta_message_id, conversation_id, raw_text, status)
    VALUES (p_account_id, p_message_id, p_conversation_id, p_text, 'processing')
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted = 0 THEN
    RETURN jsonb_build_object('outcome', 'duplicate');
  END IF;

  INSERT INTO public.order_drafts(account_id, conversation_id, contact_id)
    VALUES (p_account_id, p_conversation_id, p_contact_id)
    ON CONFLICT (account_id, conversation_id) DO NOTHING;

  SELECT * INTO draft
    FROM public.order_drafts
   WHERE account_id = p_account_id
     AND conversation_id = p_conversation_id
   FOR UPDATE;

  IF draft.processing_message_id IS NOT NULL THEN
    lock_ref := coalesce(
      draft.state->>'paymentReference',
      concat('TEXT-', draft.state->>'id', '-', draft.state->>'version')
    );

    SELECT (
      EXISTS (
        SELECT 1
          FROM public.order_inbound_events e
         WHERE e.account_id = p_account_id
           AND e.meta_message_id = draft.processing_message_id
           AND (
             e.status IN ('failed', 'completed', 'blocked')
             OR (e.status = 'processing' AND draft.updated_at < now() - interval '5 minutes')
           )
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.order_message_outbox m
         WHERE m.account_id = p_account_id
           AND m.conversation_id = p_conversation_id
           AND m.status IN ('sending', 'uncertain')
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.order_checkouts oc
         WHERE oc.account_id = p_account_id
           AND oc.external_reference = lock_ref
           AND oc.status <> 'completed'
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.orders o
         WHERE o.account_id = p_account_id
           AND o.external_reference = lock_ref
           AND o.status IN ('checkout_processing', 'checkout_uncertain')
      )
    ) INTO lock_orphaned;

    IF lock_orphaned THEN
      UPDATE public.order_inbound_events
         SET status = 'failed',
             error_detail = coalesce(error_detail, 'Turn timed out before completion (>5m)')
       WHERE account_id = p_account_id
         AND meta_message_id = draft.processing_message_id
         AND status = 'processing';
    ELSE
      UPDATE public.order_inbound_events
         SET status = 'blocked'
       WHERE account_id = p_account_id
         AND meta_message_id = p_message_id;
      RETURN jsonb_build_object('outcome', 'busy');
    END IF;
  END IF;

  UPDATE public.order_drafts
     SET state = CASE
           WHEN state->>'cartUpdatedAt' IS NULL
           THEN jsonb_set(state, '{cartUpdatedAt}', to_jsonb(updated_at))
           ELSE state
         END,
         processing_message_id = p_message_id,
         updated_at = now()
   WHERE id = draft.id
  RETURNING * INTO draft;

  RETURN jsonb_build_object('outcome', 'claimed', 'id', draft.id, 'state', draft.state);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_order_turn(uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_order_turn(uuid, uuid, uuid, text, text) TO service_role;

COMMIT;
