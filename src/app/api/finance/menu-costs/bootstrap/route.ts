// ============================================================
// POST /api/finance/menu-costs/bootstrap — Monta Estrutura Padrão das 27 Fichas Técnicas (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { bootstrapLaEmpanadasCostStructure } from '@/lib/finance/la-empanadas-cost-bootstrap';
import {
  isFinancialMigrationMissingError,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';

export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    > | null;

    const overwriteExisting = body?.overwrite_existing === true;

    const summary = await bootstrapLaEmpanadasCostStructure(supabase, {
      accountId,
      overwriteExisting,
    });

    return NextResponse.json({ ok: true, summary });
  } catch (err) {
    if (isFinancialMigrationMissingError(err)) {
      return migrationPendingResponse();
    }
    return toErrorResponse(err);
  }
}
