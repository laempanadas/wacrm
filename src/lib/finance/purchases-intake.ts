// ============================================================
// Ingestão e Cruzamento de Compras (Hermes Agent Telegram / Notas Fiscais -> CRM Financeiro)
//
// Responsabilidades:
//   1. Classifica automaticamente cada compra no Plano de Contas do DRE (3.01 Insumos, 3.02 Bebidas,
//      5.05 Embalagens, 5.03 Gás/Energia, etc.).
//   2. Garante idempotência por `external_ref` (ex: chave NFC-e ou `tg:<chat>:<msg>`), evitando duplicidade
//      quando o agente envia na hora da foto e reenvia no relatório consolidado de segunda-feira.
//   3. Cruza os itens da nota com `financial_ingredients`, atualizando o custo de compra, gravando
//      histórico de inflação em `financial_ingredient_price_history` e retornando alertas de variação.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { fromCents, toCents } from './money';
import { ensureAccountFinancialSeeded, isValidIsoDate } from './server-helpers';
import type { IngredientKind, MeasurementUnit } from './types';

const VALID_UNITS: readonly MeasurementUnit[] = [
  'kg',
  'g',
  'l',
  'ml',
  'un',
] as const;

export interface PurchaseLineItemInput {
  name: string;
  quantity: number;
  unit?: MeasurementUnit | string;
  /** Custo da embalagem/lote correspondente a `quantity` (em R$) OU use `total_cents`. */
  total_brl?: number;
  total_cents?: number;
  /** Alternativa: custo por 1 `unit` (ex: R$ 44,90 por 1 kg). */
  unit_cost_brl?: number;
  unit_cost_cents?: number;
  kind?: IngredientKind;
  yield_pct?: number;
}

export interface PurchaseIntakeItemInput {
  /** Identificador único da nota/mensagem p/ idempotência (ex: chave NFC-e ou `tg:12345:678`). */
  external_ref?: string;
  supplier?: string;
  description?: string;
  /** Código (ex: `3.01`, `3.02`, `5.05`) ou apelido (`insumos`, `bebidas`, `embalagens`, `gas`, etc.). */
  category?: string;
  total_brl?: number;
  amount_cents?: number;
  competence_date: string; // YYYY-MM-DD
  due_date?: string; // YYYY-MM-DD
  paid_date?: string | null; // YYYY-MM-DD
  status?: 'paid' | 'pending';
  payment_method?: string;
  notes?: string;
  items?: PurchaseLineItemInput[];
}

export interface IngredientPriceVariationAlert {
  ingredientId: string;
  name: string;
  action: 'updated' | 'created';
  unit: MeasurementUnit;
  quantity: number;
  previousCostBrl: number | null;
  newCostBrl: number;
  variationPct: number | null;
}

export interface PurchaseIntakeSummary {
  processedCount: number;
  createdEntriesCount: number;
  skippedDuplicatesCount: number;
  totalCreatedAmountCents: number;
  totalCreatedAmountBrl: number;
  ingredientsUpdatedCount: number;
  ingredientsCreatedCount: number;
  priceAlerts: IngredientPriceVariationAlert[];
  entryIds: string[];
}

export function normalizeTextKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function resolveCategoryCodeFromHint(rawCategory?: string): string {
  const raw = (rawCategory ?? '').trim();
  if (/^\d\.\d{2}$/.test(raw)) return raw;

  const key = normalizeTextKey(raw);
  if (!key) return '3.01';

  if (
    /\b(bebida|bebidas|vinho|vinhos|refrigerante|refrigerantes|coca|cerveja|agua mineral|suco|revenda)\b/.test(
      key
    )
  ) {
    return '3.02';
  }
  if (/\b(embalagem|embalagens|caixa|caixas|sacola|sacolas|papel|descartavel|descartaveis|adesivo|lacre)\b/.test(key)) {
    return '5.05';
  }
  if (/\b(gas|glp|energia|luz|eletricidade|agua|esgoto|internet|telefone)\b/.test(key)) {
    return '5.03';
  }
  if (/\b(aluguel|condominio|iptu|locacao)\b/.test(key)) {
    return '5.02';
  }
  if (/\b(folha|salario|diaria|diarista|pro labore|encargo|funcionario|motoboy fixo)\b/.test(key)) {
    return '5.01';
  }
  if (/\b(motoboy|entregador|frete|logistica|entrega)\b/.test(key)) {
    return '4.02';
  }
  if (/\b(marketing|trafego|anuncio|meta ads|google ads|panfleto)\b/.test(key)) {
    return '5.04';
  }
  if (/\b(imposto|das|simples nacional|darf|iss|icms)\b/.test(key)) {
    return '2.02';
  }
  if (/\b(juros|tarifa bancaria|antecipacao|taxa banco|iof)\b/.test(key)) {
    return '6.01';
  }
  if (/\b(sistema|software|contabilidade|contador|limpeza|manutencao|administrativo)\b/.test(key)) {
    return '5.06';
  }

  // Default para compras operacionais enviadas por foto: Insumos e Matéria-Prima (3.01)
  return '3.01';
}

function normalizeMeasurementUnit(raw?: string): MeasurementUnit {
  const clean = (raw ?? 'un').trim().toLowerCase();
  if (clean === 'quilo' || clean === 'quilos' || clean === 'kilo') return 'kg';
  if (clean === 'grama' || clean === 'gramas' || clean === 'gr') return 'g';
  if (clean === 'litro' || clean === 'litros' || clean === 'lt') return 'l';
  if (clean === 'mililitro' || clean === 'mililitros') return 'ml';
  if ((VALID_UNITS as readonly string[]).includes(clean)) {
    return clean as MeasurementUnit;
  }
  return 'un';
}

function buildRefTag(externalRef: string): string {
  return `[REF:${externalRef.trim().slice(0, 120)}]`;
}

export async function ingestFinancialPurchases(
  db: SupabaseClient,
  params: {
    accountId: string;
    createdBy?: string | null;
    purchases: PurchaseIntakeItemInput[];
    autoCreateIngredients?: boolean;
  }
): Promise<PurchaseIntakeSummary> {
  await ensureAccountFinancialSeeded(db, params.accountId);

  const [catsRes, existingRefsRes, ingredientsRes] = await Promise.all([
    db
      .from('financial_categories')
      .select('id, code, direction')
      .eq('account_id', params.accountId)
      .is('archived_at', null),
    db
      .from('financial_entries')
      .select('id, notes')
      .eq('account_id', params.accountId)
      .not('notes', 'is', null)
      .limit(2000),
    db
      .from('financial_ingredients')
      .select(
        'id, name, kind, purchase_unit, purchase_qty, purchase_cost_cents, supplier'
      )
      .eq('account_id', params.accountId)
      .is('archived_at', null),
  ]);

  if (catsRes.error) throw catsRes.error;
  if (existingRefsRes.error) throw existingRefsRes.error;
  if (ingredientsRes.error) throw ingredientsRes.error;

  const categoryByCode = new Map<
    string,
    { id: string; direction: 'inflow' | 'outflow' }
  >();
  for (const c of (catsRes.data ?? []) as Record<string, unknown>[]) {
    categoryByCode.set(String(c.code).trim(), {
      id: String(c.id),
      direction: (c.direction as 'inflow' | 'outflow') ?? 'outflow',
    });
  }

  const existingRefTags = new Set<string>();
  for (const row of (existingRefsRes.data ?? []) as Record<string, unknown>[]) {
    if (typeof row.notes === 'string') {
      const matches = row.notes.match(/\[REF:[^\]]+\]/g);
      matches?.forEach((tag) => existingRefTags.add(tag));
    }
  }

  const ingredientByNormName = new Map<
    string,
    {
      id: string;
      name: string;
      purchase_unit: MeasurementUnit;
      purchase_qty: number;
      purchase_cost_cents: number;
    }
  >();
  for (const ing of (ingredientsRes.data ?? []) as Record<string, unknown>[]) {
    ingredientByNormName.set(normalizeTextKey(String(ing.name)), {
      id: String(ing.id),
      name: String(ing.name),
      purchase_unit: ing.purchase_unit as MeasurementUnit,
      purchase_qty: Number(ing.purchase_qty) || 1,
      purchase_cost_cents: Number(ing.purchase_cost_cents) || 0,
    });
  }

  let createdEntriesCount = 0;
  let skippedDuplicatesCount = 0;
  let totalCreatedAmountCents = 0;
  let ingredientsUpdatedCount = 0;
  let ingredientsCreatedCount = 0;
  const priceAlerts: IngredientPriceVariationAlert[] = [];
  const entryIds: string[] = [];

  for (const item of params.purchases) {
    const compDate = (item.competence_date ?? '').trim();
    if (!isValidIsoDate(compDate)) {
      throw new Error(
        `Data de competência inválida (${item.competence_date}). Use YYYY-MM-DD.`
      );
    }

    const amountCents =
      typeof item.amount_cents === 'number' && Number.isFinite(item.amount_cents)
        ? Math.round(item.amount_cents)
        : typeof item.total_brl === 'number' && Number.isFinite(item.total_brl)
          ? toCents(item.total_brl)
          : 0;

    if (amountCents <= 0) {
      throw new Error(
        `Valor da compra inválido (${item.description ?? item.supplier ?? compDate}). Informe total_brl ou amount_cents > 0.`
      );
    }

    const refTag =
      typeof item.external_ref === 'string' && item.external_ref.trim()
        ? buildRefTag(item.external_ref)
        : null;

    if (refTag && existingRefTags.has(refTag)) {
      skippedDuplicatesCount += 1;
      continue;
    }

    const targetCode = resolveCategoryCodeFromHint(item.category);
    const cat =
      categoryByCode.get(targetCode) ??
      categoryByCode.get('3.01') ??
      Array.from(categoryByCode.values())[0];

    if (!cat) {
      throw new Error(
        'Plano de contas financeiro não encontrado para esta conta.'
      );
    }

    const status: 'paid' | 'pending' =
      item.status === 'pending' ? 'pending' : 'paid';
    const dueDate =
      item.due_date && isValidIsoDate(item.due_date.trim())
        ? item.due_date.trim()
        : compDate;
    const paidDate =
      status === 'paid'
        ? item.paid_date && isValidIsoDate(item.paid_date.trim())
          ? item.paid_date.trim()
          : compDate
        : null;

    const supplier =
      typeof item.supplier === 'string' && item.supplier.trim()
        ? item.supplier.trim()
        : null;

    const defaultDesc = supplier
      ? `Compra ${supplier}`
      : `Compra registrada via Hermes (${targetCode})`;
    const description =
      typeof item.description === 'string' && item.description.trim()
        ? item.description.trim()
        : defaultDesc;

    const itemsSummary =
      Array.isArray(item.items) && item.items.length > 0
        ? `Itens: ${item.items
            .slice(0, 15)
            .map((li) => `${li.name} (${li.quantity}${li.unit ?? 'un'})`)
            .join(', ')}`
        : null;

    const combinedNotes = [refTag, item.notes?.trim(), itemsSummary]
      .filter(Boolean)
      .join(' | ')
      .slice(0, 1000);

    const insEntry = await db
      .from('financial_entries')
      .insert({
        account_id: params.accountId,
        category_id: cat.id,
        direction: cat.direction,
        status,
        description,
        counterparty: supplier,
        amount_cents: amountCents,
        competence_date: compDate,
        due_date: dueDate,
        paid_date: paidDate,
        payment_method:
          typeof item.payment_method === 'string' && item.payment_method.trim()
            ? item.payment_method.trim()
            : 'pix',
        recurrence: 'none',
        notes: combinedNotes || null,
        created_by: params.createdBy ?? null,
      })
      .select('id')
      .single();

    if (insEntry.error) throw insEntry.error;

    if (refTag) existingRefTags.add(refTag);
    createdEntriesCount += 1;
    totalCreatedAmountCents += amountCents;
    entryIds.push(String(insEntry.data.id));

    // Cruzamento automático de itens comprados com `financial_ingredients` + histórico de inflação
    for (const lineItem of item.items ?? []) {
      const rawName = (lineItem.name ?? '').trim();
      const normName = normalizeTextKey(rawName);
      const qty = Number(lineItem.quantity) || 0;
      if (!normName || qty <= 0) continue;

      const unit = normalizeMeasurementUnit(lineItem.unit);
      const packCostCents =
        typeof lineItem.total_cents === 'number' &&
        Number.isFinite(lineItem.total_cents)
          ? Math.round(lineItem.total_cents)
          : typeof lineItem.total_brl === 'number' &&
              Number.isFinite(lineItem.total_brl)
            ? toCents(lineItem.total_brl)
            : typeof lineItem.unit_cost_cents === 'number' &&
                Number.isFinite(lineItem.unit_cost_cents)
              ? Math.round(lineItem.unit_cost_cents * qty)
              : typeof lineItem.unit_cost_brl === 'number' &&
                  Number.isFinite(lineItem.unit_cost_brl)
                ? toCents(lineItem.unit_cost_brl * qty)
                : 0;

      if (packCostCents <= 0) continue;

      const existingIng = ingredientByNormName.get(normName);
      if (existingIng) {
        // Normaliza custo equivalente para comparar variação unitária real quando a mesma unidade é usada
        const prevUnitCost =
          existingIng.purchase_qty > 0
            ? existingIng.purchase_cost_cents / existingIng.purchase_qty
            : existingIng.purchase_cost_cents;
        const newUnitCost = packCostCents / qty;

        const sameUnit = existingIng.purchase_unit === unit;
        const variationPct =
          sameUnit && prevUnitCost > 0
            ? Math.round(((newUnitCost - prevUnitCost) / prevUnitCost) * 10000) /
              100
            : null;

        await db
          .from('financial_ingredients')
          .update({
            purchase_unit: unit,
            purchase_qty: qty,
            purchase_cost_cents: packCostCents,
            ...(supplier ? { supplier } : {}),
          })
          .eq('account_id', params.accountId)
          .eq('id', existingIng.id);

        if (
          existingIng.purchase_cost_cents !== packCostCents ||
          existingIng.purchase_qty !== qty ||
          !sameUnit
        ) {
          await db.from('financial_ingredient_price_history').insert({
            account_id: params.accountId,
            ingredient_id: existingIng.id,
            previous_cost_cents: existingIng.purchase_cost_cents,
            new_cost_cents: packCostCents,
            purchase_qty: qty,
            purchase_unit: unit,
            changed_by: params.createdBy ?? null,
          });
        }

        ingredientsUpdatedCount += 1;
        priceAlerts.push({
          ingredientId: existingIng.id,
          name: existingIng.name,
          action: 'updated',
          unit,
          quantity: qty,
          previousCostBrl: fromCents(existingIng.purchase_cost_cents),
          newCostBrl: fromCents(packCostCents),
          variationPct,
        });

        ingredientByNormName.set(normName, {
          ...existingIng,
          purchase_unit: unit,
          purchase_qty: qty,
          purchase_cost_cents: packCostCents,
        });
      } else if (params.autoCreateIngredients) {
        const inferredKind: IngredientKind =
          lineItem.kind ??
          (targetCode === '3.02'
            ? 'resale'
            : targetCode === '5.05'
              ? 'packaging'
              : 'ingredient');

        const createdIng = await db
          .from('financial_ingredients')
          .insert({
            account_id: params.accountId,
            name: rawName,
            kind: inferredKind,
            purchase_unit: unit,
            purchase_qty: qty,
            purchase_cost_cents: packCostCents,
            yield_pct:
              typeof lineItem.yield_pct === 'number' &&
              lineItem.yield_pct > 0 &&
              lineItem.yield_pct <= 100
                ? lineItem.yield_pct
                : 100,
            supplier,
            notes: 'Criado automaticamente via compra Hermes',
          })
          .select('id, name')
          .single();

        if (!createdIng.error && createdIng.data) {
          const newId = String(createdIng.data.id);
          ingredientsCreatedCount += 1;
          ingredientByNormName.set(normName, {
            id: newId,
            name: rawName,
            purchase_unit: unit,
            purchase_qty: qty,
            purchase_cost_cents: packCostCents,
          });
          priceAlerts.push({
            ingredientId: newId,
            name: rawName,
            action: 'created',
            unit,
            quantity: qty,
            previousCostBrl: null,
            newCostBrl: fromCents(packCostCents),
            variationPct: null,
          });
        }
      }
    }
  }

  return {
    processedCount: params.purchases.length,
    createdEntriesCount,
    skippedDuplicatesCount,
    totalCreatedAmountCents,
    totalCreatedAmountBrl: fromCents(totalCreatedAmountCents),
    ingredientsUpdatedCount,
    ingredientsCreatedCount,
    priceAlerts,
    entryIds,
  };
}
