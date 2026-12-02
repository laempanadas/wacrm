import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { resolveFallbackPolicy } from '@/lib/flows/fallback';

/**
 * Sweep abandoned active flow runs.
 *
 * Reads each active run's parent-flow `fallback_policy.on_timeout_hours`
 * to compute the staleness cutoff (default 24h), then marks any run
 * past its cutoff as `timed_out`. Writes a matching `flow_run_events`
 * row for the audit trail.
 *
 * Without this sweep, a customer who abandons a flow mid-conversation
 * keeps a row in `idx_one_active_run_per_contact` (the partial unique
 * index on `flow_runs WHERE status='active'`) forever — blocking any
 * new triggers for them. The cron is therefore not optional.
 *
 * Auth: re-uses `AUTOMATION_CRON_SECRET` so operators only have one
 * secret to provision. The two endpoints (`/api/automations/cron`
 * and this one) are independent operations; we keep them on separate
 * URLs so one failing doesn't block the other.
 *
 * Hosting: hit on a schedule (Vercel Cron / GitHub Actions / external
 * pinger). A 5-minute interval is more than enough for a 24h timeout
 * default; once per hour would also be acceptable for low-volume
 * tenants.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET;
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 });
  }
  // Constant-time compare so an attacker who can hit the endpoint
  // can't recover the secret byte-by-byte from response-time deltas.
  // Length pre-check is required by timingSafeEqual (throws otherwise)
  // and leaks only the length itself, which isn't sensitive.
  const supplied = request.headers.get('x-cron-secret') ?? '';
  const suppliedBuf = Buffer.from(supplied);
  const expectedBuf = Buffer.from(expected);
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const admin = supabaseAdmin();
  const now = new Date();
  let swept = 0;

  // Pull all currently-active runs along with their parent flow's
  // fallback_policy. Joined in one query — the small set of active
  // runs per tenant keeps this cheap.
  const { data: runs, error } = await admin
    .from('flow_runs')
    .select(
      'id, flow_id, user_id, contact_id, last_advanced_at, flows ( fallback_policy )'
    )
    .eq('status', 'active');

  if (error) {
    console.error('[flows-cron] active-run scan failed:', error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  type Row = {
    id: string;
    flow_id: string;
    user_id: string;
    contact_id: string | null;
    last_advanced_at: string;
    flows: { fallback_policy: unknown } | { fallback_policy: unknown }[] | null;
  };

  for (const r of (runs ?? []) as Row[]) {
    const flowsField = Array.isArray(r.flows) ? r.flows[0] : r.flows;
    const policy = resolveFallbackPolicy(flowsField?.fallback_policy ?? null);
    const lastAdvanced = new Date(r.last_advanced_at);
    const ageHours =
      (now.getTime() - lastAdvanced.getTime()) / (1000 * 60 * 60);
    if (ageHours < policy.on_timeout_hours) continue;

    // Mark timed_out — guarded by the precondition `status='active'`
    // so concurrent advance from a late inbound doesn't overwrite a
    // legitimate update.
    const { data: updated } = await admin
      .from('flow_runs')
      .update({
        status: 'timed_out',
        ended_at: now.toISOString(),
        end_reason: 'stale_sweep',
      })
      .eq('id', r.id)
      .eq('status', 'active')
      .select('id');

    if (Array.isArray(updated) && updated.length > 0) {
      await admin.from('flow_run_events').insert({
        flow_run_id: r.id,
        event_type: 'timeout',
        payload: {
          age_hours: Math.round(ageHours * 10) / 10,
          policy_hours: policy.on_timeout_hours,
        },
      });
      swept += 1;
    }
  }

  const reopened = await reopenExpiredConversations(admin, now);
  return NextResponse.json({ swept, reopened });
}

/**
 * Reopen conversations whose 30-minute recoverable pause (`human_active`,
 * `technical_error`, `order_review`, or closed-order `payment_review`) already
 * expired without waiting for the next customer message. `handle_conversation_handoff`
 * enforces active-human and open-checkout checks atomically.
 */
async function reopenExpiredConversations(
  admin: ReturnType<typeof supabaseAdmin>,
  now: Date
): Promise<number> {
  try {
    const { data: expiredRows, error } = await admin
      .from('conversations')
      .select('id, account_id, contact_id, bot_pause_reason')
      .eq('ai_autoreply_disabled', true)
      .in('bot_pause_reason', [
        'human_active',
        'technical_error',
        'order_review',
        'payment_review',
      ])
      .lte('bot_resume_after', now.toISOString())
      .limit(100);

    if (error || !Array.isArray(expiredRows) || expiredRows.length === 0) {
      return 0;
    }

    let reopened = 0;
    for (const row of expiredRows) {
      if (!row.account_id || !row.id || !row.contact_id) continue;
      const { data: decision, error: rpcError } = await admin.rpc(
        'handle_conversation_handoff',
        {
          p_account_id: row.account_id,
          p_conversation_id: row.id,
          p_contact_id: row.contact_id,
          p_request: false,
          p_reason: row.bot_pause_reason ?? 'human_active',
          p_resume: false,
          p_new_order: false,
        }
      );
      if (
        !rpcError &&
        decision &&
        (decision as { resumed?: boolean }).resumed === true
      ) {
        reopened += 1;
      }
    }
    return reopened;
  } catch (err) {
    console.error('[flows-cron] expired pause sweep failed:', err);
    return 0;
  }
}
