// ============================================================
// /api/v1/finance/purchases — Ingestão de Compras via API Key (Hermes Agent Telegram / Cronjob)
//
// Autenticação: `Authorization: Bearer wacrm_...`
//   - GET  (escopo `finance:read`): lista compras/despesas lançadas no período
//   - POST (escopo `finance:write`): registra 1 compra (foto na hora) ou um lote semanal
//     (`purchases: [...]`), com proteção idempotente por `external_ref` e atualização
//     automática do custo dos insumos + histórico de inflação.
// ============================================================

import { NextRequest } from 'next/server';
import { requireApiKey } from '@/lib/auth/api-context';
import { badRequest, ok, toApiErrorResponse } from '@/lib/api/v1/respond';
import {
  ingestFinancialPurchases,
  type PurchaseIntakeItemInput,
} from '@/lib/finance/purchases-intake';
import { isValidIsoDate } from '@/lib/finance/server-helpers';

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireApiKey(request, 'finance:read');
    const sp = request.nextUrl.searchParams;
    const start = sp.get('start');
    const end = sp.get('end');

    let query = ctx.supabase
      .from('financial_entries')
      .select(
        'id, category_id, direction, status, description, counterparty, amount_cents, competence_date, due_date, paid_date, payment_method, notes, created_at'
      )
      .eq('account_id', ctx.accountId)
      .eq('direction', 'outflow')
      .neq('status', 'cancelled')
      .order('competence_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(250);

    if (start && isValidIsoDate(start)) {
      query = query.gte('competence_date', start);
    }
    if (end && isValidIsoDate(end)) {
      query = query.lte('competence_date', end);
    }

    const { data, error } = await query;
    if (error) throw error;

    return ok({
      purchases: data ?? [],
      count: (data ?? []).length,
    });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'finance:write');
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    if (!body || typeof body !== 'object') {
      throw badRequest('Envie um objeto JSON com a compra ou lista purchases.');
    }

    const rawList = Array.isArray(body.purchases)
      ? body.purchases
      : body.purchase && typeof body.purchase === 'object'
        ? [body.purchase]
        : [body];

    const purchases = rawList.filter(
      (x): x is PurchaseIntakeItemInput => Boolean(x && typeof x === 'object')
    );

    if (purchases.length === 0) {
      throw badRequest('Nenhuma compra informada em purchases.');
    }
    if (purchases.length > 200) {
      throw badRequest('Limite máximo de 200 compras por lote.');
    }

    const autoCreateIngredients = body.auto_create_ingredients === true;

    try {
      const summary = await ingestFinancialPurchases(ctx.supabase, {
        accountId: ctx.accountId,
        createdBy: ctx.createdBy,
        purchases,
        autoCreateIngredients,
      });
      return ok(summary, summary.createdEntriesCount > 0 ? 201 : 200);
    } catch (domainErr) {
      if (domainErr instanceof Error) {
        throw badRequest(domainErr.message);
      }
      throw domainErr;
    }
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
