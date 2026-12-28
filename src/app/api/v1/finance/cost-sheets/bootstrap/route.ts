// ============================================================
// POST /api/v1/finance/cost-sheets/bootstrap — Monta Estrutura das 27 Fichas via API Key (`finance:write`)
// ============================================================

import { NextRequest } from 'next/server';
import { requireApiKey } from '@/lib/auth/api-context';
import { ok, toApiErrorResponse } from '@/lib/api/v1/respond';
import { bootstrapLaEmpanadasCostStructure } from '@/lib/finance/la-empanadas-cost-bootstrap';

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireApiKey(request, 'finance:write');
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    > | null;

    const summary = await bootstrapLaEmpanadasCostStructure(ctx.supabase, {
      accountId: ctx.accountId,
      overwriteExisting: body?.overwrite_existing === true,
    });

    return ok(summary, summary.costSheetsCreatedCount > 0 ? 201 : 200);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
