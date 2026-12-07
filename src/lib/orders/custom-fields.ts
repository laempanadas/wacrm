/**
 * src/lib/orders/custom-fields.ts
 *
 * Padronização dos Campos Personalizados (Custom Fields) do CRM para Delivery.
 * Define os campos oficiais, parsing de endereço e persistência resiliente.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { formatOrderSummary } from './order-history';

/**
 * Campos personalizados oficiais e canônicos do CRM para Delivery (Migration 048).
 */
export const CANONICAL_CUSTOM_FIELDS = [
  'endereco_entrega',
  'bairro',
  'ponto_referencia',
  'forma_pagamento_preferida',
  'ultimo_pedido_resumo',
  'ultimo_pedido_data',
  'total_pedidos',
] as const;

export type CanonicalCustomField = (typeof CANONICAL_CUSTOM_FIELDS)[number];

export const STANDARD_DELIVERY_CUSTOM_FIELDS = CANONICAL_CUSTOM_FIELDS;
export type StandardDeliveryCustomField = CanonicalCustomField;

export interface ContactOrderFieldsInput {
  itens?: unknown;
  itensUltimoPedido?: unknown;
  endereco?: string;
  enderecoCompleto?: string;
  bairro?: string;
  cidade?: string;
  pontoReferencia?: string;
  formaPagamento?: string;
  nomeCliente?: string;
}

/**
 * Extrai componentes estruturados de um endereço textual livre.
 */
export function parseAddressComponents(rawAddress?: string): {
  endereco_completo?: string;
  bairro?: string;
  cidade?: string;
  ponto_referencia?: string;
} {
  if (!rawAddress || !rawAddress.trim()) return {};
  const trimmed = rawAddress.trim();
  const res: {
    endereco_completo: string;
    bairro?: string;
    cidade?: string;
    ponto_referencia?: string;
  } = {
    endereco_completo: trimmed,
  };

  // Tenta extrair Ponto de Referência / Complemento
  const refMatch = trimmed.match(
    /(?:ref(?:erência)?|ponto de ref(?:erência)?|próximo [aà]o?|prox [aà]o?)\s*[:\-]?\s*([^\n\r,]+)/i
  );
  if (refMatch && refMatch[1] && refMatch[1].trim().length > 2) {
    res.ponto_referencia = refMatch[1].trim();
  } else {
    const parenMatch = trimmed.match(/\(([^)]+)\)/);
    if (parenMatch && parenMatch[1] && parenMatch[1].trim().length > 2) {
      res.ponto_referencia = parenMatch[1].trim();
    }
  }

  // Tenta extrair Bairro
  const bairroExplicit = trimmed.match(
    /bairro\s*[:\-]?\s*([a-zA-ZÀ-ÿ0-9\s]+?)(?:,|-|\(|$)/i
  );
  if (
    bairroExplicit &&
    bairroExplicit[1] &&
    bairroExplicit[1].trim().length > 1
  ) {
    res.bairro = bairroExplicit[1].trim();
  } else {
    const parts = trimmed.split(/[-–]/).map((p) => p.trim());
    if (parts.length >= 2) {
      const afterDash = parts[1].split(',').map((p) => p.trim());
      if (
        afterDash[0] &&
        afterDash[0].length > 1 &&
        !afterDash[0].toLowerCase().includes('apto')
      ) {
        res.bairro = afterDash[0];
      }
      if (afterDash.length >= 2 && afterDash[1] && afterDash[1].length > 1) {
        res.cidade = afterDash[1];
      }
    }
  }

  return res;
}

/**
 * Busca endereço anterior do contato no CRM (custom_values, orders ou deals)
 */
export async function getSavedCustomerAddress(
  supabase: SupabaseClient,
  accountId: string,
  contactId: string
): Promise<string | null> {
  try {
    // Validate ownership before reading any contact address sources.
    const { data: contact, error: contactError } = await supabase
      .from('contacts')
      .select('id')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (contactError || !contact) return null;

    // 1. Tenta buscar em contact_custom_values (endereco_entrega canônico + compatibilidade legada)
    const { data: defs, error: defsError } = await supabase
      .from('custom_fields')
      .select('id, field_name')
      .eq('account_id', accountId)
      .in('field_name', [
        'endereco_entrega',
        'endereco_completo',
        'Endereco_entrega',
        'endereco',
        'Endereço',
        'Endereço de entrega',
        'Endereco',
      ]);
    if (defsError) return null;

    if (defs && defs.length > 0) {
      const sortedDefs = [...defs].sort(
        (a: { field_name?: string }, b: { field_name?: string }) =>
          (a.field_name === 'endereco_entrega' ? 0 : 1) -
          (b.field_name === 'endereco_entrega' ? 0 : 1)
      );
      const fieldIds = sortedDefs.map((d: { id: string }) => d.id);
      const { data: val, error: valueError } = await supabase
        .from('contact_custom_values')
        .select('value')
        .eq('contact_id', contactId)
        .in('custom_field_id', fieldIds)
        .limit(1)
        .maybeSingle();
      if (valueError) return null;

      if (val?.value && val.value.trim().length > 5) {
        return val.value.trim();
      }
    }

    // 2. Tenta buscar no último pedido da tabela orders
    const { data: lastOrder, error: orderError } = await supabase
      .from('orders')
      .select('delivery_address')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .not('delivery_address', 'is', null)
      .neq('delivery_address', '')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (orderError) return null;

    if (
      lastOrder?.delivery_address &&
      lastOrder.delivery_address.trim().length > 5
    ) {
      return lastOrder.delivery_address.trim();
    }

    // 3. Tenta buscar nas anotações dos últimos deals
    const { data: lastDeals, error: dealsError } = await supabase
      .from('deals')
      .select('notes')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: false })
      .limit(3);
    if (dealsError) return null;

    if (lastDeals && lastDeals.length > 0) {
      for (const d of lastDeals) {
        const match = d.notes?.match(/Endereço:\s*([^\n\r]+)/i);
        if (
          match &&
          match[1] &&
          match[1].trim().length > 5 &&
          !match[1].includes('(não informado)')
        ) {
          return match[1].trim();
        }
      }
    }
  } catch (err) {
    console.warn(
      '[getSavedCustomerAddress] Erro ao buscar endereço salvo:',
      err
    );
  }

  return null;
}

/**
 * Salva campos customizados padronizados do contato de forma resiliente e idempotente.
 * Grava exclusivamente nos campos oficiais de Delivery:
 * - 'endereco_completo'
 * - 'bairro'
 * - 'cidade'
 * - 'ponto_referencia'
 * - 'forma_pagamento'
 * - 'itens_ultimo_pedido'
 */
export async function saveContactOrderFields(
  supabase: SupabaseClient,
  accountId: string,
  contactId: string,
  fields: ContactOrderFieldsInput
): Promise<void> {
  try {
    const parsedAddr = parseAddressComponents(
      fields.enderecoCompleto || fields.endereco
    );

    const byName: Record<string, string> = {};

    // Grava exclusivamente nos 7 campos canônicos oficiais de delivery
    const fullAddr = (
      fields.enderecoCompleto ||
      parsedAddr.endereco_completo ||
      fields.endereco ||
      ''
    ).trim();
    if (fullAddr && fullAddr.toLowerCase() !== 'retirada') {
      byName['endereco_entrega'] = fullAddr;
    }

    const bairro = (fields.bairro || parsedAddr.bairro || '').trim();
    if (bairro) byName['bairro'] = bairro;

    const pontoRef = (
      fields.pontoReferencia ||
      parsedAddr.ponto_referencia ||
      ''
    ).trim();
    if (pontoRef) byName['ponto_referencia'] = pontoRef;

    const payment = (fields.formaPagamento || '').trim();
    if (payment) {
      byName['forma_pagamento_preferida'] = payment;
    }

    const items = formatOrderSummary(
      fields.itensUltimoPedido ?? fields.itens
    );
    if (items) {
      byName['ultimo_pedido_resumo'] = items;
    }

    const names = Object.keys(byName);
    if (names.length === 0) return;

    // Busca definições existentes no banco
    let defsQuery = supabase
      .from('custom_fields')
      .select('id, field_name')
      .eq('account_id', accountId);

    if (
      typeof (
        defsQuery as unknown as { in?: (k: string, v: string[]) => unknown }
      ).in === 'function'
    ) {
      defsQuery = (
        defsQuery as unknown as {
          in: (k: string, v: string[]) => typeof defsQuery;
        }
      ).in('field_name', names);
    }

    const { data: defs, error: defsErr } = await defsQuery;

    if (defsErr) {
      console.warn(
        '[saveContactOrderFields] Erro ao buscar custom_fields:',
        defsErr
      );
    }

    if (!defs || defs.length === 0) return;

    // Reconta total de pedidos válidos de forma idempotente se aplicável
    const { count: validOrdersCount } = await supabase
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .in('status', ['paid', 'payment_approved', 'completed']);

    if (typeof validOrdersCount === 'number' && validOrdersCount > 0) {
      byName['total_pedidos'] = String(validOrdersCount);
      byName['ultimo_pedido_data'] = new Date().toISOString();
    }

    const rows = defs
      .filter(
        (d: { id: string; field_name: string }) =>
          byName[d.field_name] !== undefined
      )
      .map((d: { id: string; field_name: string }) => ({
        contact_id: contactId,
        custom_field_id: d.id,
        value: byName[d.field_name],
      }));

    if (rows.length > 0) {
      await supabase.from('contact_custom_values').upsert(rows, {
        onConflict: 'contact_id,custom_field_id',
      });
    }
  } catch (err) {
    console.error(
      '[custom-fields] Falha não bloqueante ao salvar campos customizados:',
      {
        contactId,
        accountId,
        campos: Object.keys(fields),
        error: err instanceof Error ? err.message : String(err),
      }
    );
  }
}

/**
 * Atualiza o perfil e custom fields do contato após a confirmação de um pedido.
 * Nunca bloqueia nem quebra o fluxo de atendimento em caso de falha.
 */
export async function updateContactAfterOrder(
  supabase: SupabaseClient,
  accountId: string,
  contactId: string,
  order: {
    deliveryAddress?: string | null;
    deliveryKind?: 'delivery' | 'retirada';
    paymentMethod?: string | null;
    itemsSummary?: string | null;
    customerName?: string | null;
  }
): Promise<void> {
  try {
    const cleanSummary = formatOrderSummary(order.itemsSummary);
    await saveContactOrderFields(supabase, accountId, contactId, {
      endereco:
        order.deliveryKind !== 'retirada' && order.deliveryAddress
          ? order.deliveryAddress.trim()
          : undefined,
      enderecoCompleto:
        order.deliveryKind !== 'retirada' && order.deliveryAddress
          ? order.deliveryAddress.trim()
          : undefined,
      formaPagamento: order.paymentMethod ?? undefined,
      itens: cleanSummary || undefined,
      itensUltimoPedido: cleanSummary || undefined,
      nomeCliente: order.customerName ?? undefined,
    });
  } catch (err) {
    console.error('[updateContactAfterOrder] Erro ao sincronizar contato pós-pedido:', {
      contactId,
      accountId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
