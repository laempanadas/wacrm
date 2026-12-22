// ============================================================
// /api/finance/reconcile-orders — Materializa snapshots para pedidos pagos históricos (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  buildOrderFinancialSnapshot,
  loadAccountComputedCatalog,
  type RawPaidOrderForSnapshot,
} from '@/lib/finance/order-snapshot';
import {
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';

export async function POST() {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);
    if (seedState.migrationPending) {
      return migrationPendingResponse();
    }

    const [ordersRes, snapsRes, catalog] = await Promise.all([
      supabase
        .from('orders')
        .select(
          'id, account_id, total, total_amount, items, delivery_kind, payment_method, paid_online, external_reference, preference_id, created_at'
        )
        .eq('account_id', accountId)
        .in('status', ['paid', 'payment_approved'])
        .order('created_at', { ascending: false })
        .limit(1000),
      supabase
        .from('order_financial_snapshots')
        .select('order_id')
        .eq('account_id', accountId),
      loadAccountComputedCatalog(supabase, accountId),
    ]);

    if (ordersRes.error) throw ordersRes.error;
    if (snapsRes.error) {
      if (isFinancialMigrationMissingError(snapsRes.error)) {
        return migrationPendingResponse();
      }
      throw snapsRes.error;
    }

    const existingIds = new Set(
      (snapsRes.data ?? []).map((r: { order_id: string }) => String(r.order_id))
    );

    const paidOrders = (ordersRes.data ?? []) as RawPaidOrderForSnapshot[];
    const missing = paidOrders.filter((o) => !existingIds.has(o.id));

    if (missing.length === 0) {
      return NextResponse.json({
        scanned: paidOrders.length,
        created: 0,
      });
    }

    const rowsToInsert = missing.map((order) =>
      buildOrderFinancialSnapshot({
        order,
        computedCatalogCosts: catalog.computedCosts,
        settings: catalog.settings,
        settledAtIso: order.created_at ?? new Date().toISOString(),
      })
    );

    const ins = await supabase
      .from('order_financial_snapshots')
      .upsert(rowsToInsert, {
        onConflict: 'order_id',
        ignoreDuplicates: true,
      });

    if (ins.error) {
      if (isFinancialMigrationMissingError(ins.error)) {
        return migrationPendingResponse();
      }
      throw ins.error;
    }

    return NextResponse.json({
      scanned: paidOrders.length,
      created: rowsToInsert.length,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
