/**
 * Parser e normalizador estruturado (JSON + template WhatsApp) para pedidos
 * vindos do Site (`laempanadas.com.br`).
 *
 * Regra de segurança (delivery-core.md Canal 1):
 * - Texto/JSON/total/frete/forma de pagamento enviados pelo navegador são tratados apenas
 *   como INTENÇÃO do cliente — nunca como autoridade de cobrança.
 * - Preços e disponibilidade são sempre recalculados no servidor a partir de `menu_items`,
 *   com frete R$ 0,00 (GRÁTIS) e confirmação explícita antes do checkout.
 */

export interface SiteOrderJsonItem {
  sku?: string;
  name?: string;
  quantity: number;
  flavors?: SiteOrderJsonItem[];
  notes?: string;
}

export interface SiteOrderJsonPayload {
  source: 'site';
  customerName?: string;
  deliveryKind?: 'delivery' | 'retirada';
  deliveryAddress?: string;
  paymentIntent?: string;
  items: SiteOrderJsonItem[];
  notes: string[];
}

function stripMarkdownBold(text: string): string {
  return text.replace(/^\*+|\*+$/g, '').trim();
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function pickString(
  obj: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

function pickPositiveInt(
  obj: Record<string, unknown>,
  keys: readonly string[]
): number | undefined {
  for (const k of keys) {
    const v = obj[k];
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  return undefined;
}

function extractJsonCandidate(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  let rawJson: string | null = null;
  const fenced = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/i.exec(trimmed);
  if (fenced?.[1]) {
    rawJson = fenced[1];
  } else if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    rawJson = trimmed;
  } else {
    const prefixed = /\bSITE_ORDER_JSON\s*:\s*(\{[\s\S]*\})$/i.exec(trimmed);
    if (prefixed?.[1]) rawJson = prefixed[1];
  }

  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson);
    const root = asRecord(parsed);
    if (!root) return null;
    const inner = asRecord(root.pedido) ?? asRecord(root.order) ?? root;
    const rawItems = inner.itens ?? inner.items ?? inner.produtos;
    if (!Array.isArray(rawItems) || rawItems.length === 0) return null;
    const hasValidItemShape = rawItems.some((entry) => {
      const rec = asRecord(entry);
      if (!rec) return false;
      return Boolean(
        pickString(rec, ['id', 'sku', 'uuid', 'nome', 'name', 'title', 'produto'])
      );
    });
    return hasValidItemShape ? inner : null;
  } catch {
    return null;
  }
}

function formatAddressObject(addr: Record<string, unknown>): string {
  const street = pickString(addr, ['rua', 'logradouro', 'street', 'endereco']);
  const number = pickString(addr, ['numero', 'number', 'num']);
  const neighborhood = pickString(addr, ['bairro', 'neighborhood']);
  const city = pickString(addr, ['cidade', 'city']);
  const state = pickString(addr, ['uf', 'estado', 'state']);
  const complement = pickString(addr, ['complemento', 'complement', 'referencia']);
  const cep = pickString(addr, ['cep', 'zip', 'postalCode']);

  const head = [street, number].filter(Boolean).join(', ');
  const loc = [neighborhood, [city, state].filter(Boolean).join(' - ')]
    .filter(Boolean)
    .join(', ');
  let full = [head, loc].filter(Boolean).join(' - ');
  if (cep) full = `${full}, CEP ${cep}`;
  if (complement) full = `${full} (${complement})`;
  return full.trim();
}

function parseFlavorClauseList(raw: string): SiteOrderJsonItem[] {
  const results: SiteOrderJsonItem[] = [];
  for (const part of raw.split(/\s*[,;]\s*/)) {
    const parsed = parseStructuredSiteItemLine(part);
    if (parsed) results.push(parsed);
  }
  return results;
}

function parseJsonItemEntry(entry: unknown): SiteOrderJsonItem | null {
  if (typeof entry === 'string') {
    return parseStructuredSiteItemLine(entry);
  }
  const rec = asRecord(entry);
  if (!rec) return null;
  const sku = pickString(rec, ['sku', 'id', 'uuid', 'codigo']);
  const name = pickString(rec, ['nome', 'name', 'title', 'produto']);
  if (!sku && !name) return null;
  const quantity =
    pickPositiveInt(rec, ['quantidade', 'quantity', 'qtd', 'qty']) ?? 1;
  const notes = pickString(rec, ['obs', 'observacao', 'observacoes', 'notes']);

  let flavors: SiteOrderJsonItem[] | undefined;
  const rawFlavors = rec.sabores ?? rec.flavors ?? rec.escolhas;
  if (Array.isArray(rawFlavors)) {
    const parsedFlavors = rawFlavors
      .map(parseJsonItemEntry)
      .filter((f): f is SiteOrderJsonItem => Boolean(f));
    if (parsedFlavors.length > 0) flavors = parsedFlavors;
  } else if (typeof rawFlavors === 'string' && rawFlavors.trim()) {
    const parsedFlavors = parseFlavorClauseList(rawFlavors);
    if (parsedFlavors.length > 0) flavors = parsedFlavors;
  }

  return {
    ...(sku ? { sku } : {}),
    ...(name ? { name } : {}),
    quantity,
    ...(flavors ? { flavors } : {}),
    ...(notes ? { notes } : {}),
  };
}

function parseStructuredSiteItemLine(rawLine: string): SiteOrderJsonItem | null {
  const withoutBullet = rawLine.trim().replace(/^[•*-]\s+/, '').trim();
  if (!withoutBullet) return null;

  let sku: string | undefined;
  const skuMatch = /\[([A-Za-z0-9_\s.-]+)\]/.exec(withoutBullet);
  if (skuMatch?.[1]?.trim()) {
    sku = skuMatch[1].trim();
  }

  const cleaned = cleanSiteItemLine(withoutBullet);
  if (!cleaned) return null;

  const qtyMatch = /^(\d+)\s*x?\s+(.+)$/i.exec(cleaned);
  if (qtyMatch) {
    const quantity = Number(qtyMatch[1]);
    const name = qtyMatch[2].trim();
    if (Number.isSafeInteger(quantity) && quantity > 0 && name) {
      return {
        ...(sku ? { sku } : {}),
        name,
        quantity,
      };
    }
  }

  if (sku) {
    return {
      sku,
      name: cleaned,
      quantity: 1,
    };
  }

  return null;
}

function isSiteBannerHeader(text: string): boolean {
  return /\*?\s*LA\s+EMPANADAS\s*[-–—]\s*NOVO\s+PEDIDO\s*\*?/i.test(text);
}

export function isSiteOrderMessage(text: string): boolean {
  if (!text) return false;
  if (isSiteBannerHeader(text)) return true;
  return extractJsonCandidate(text) !== null;
}

/**
 * Converte tanto um payload JSON direto do site quanto a mensagem estruturada
 * `*LA EMPANADAS - NOVO PEDIDO*` em um objeto JSON canônico de intenção de pedido,
 * preservando os SKUs (`[emp_carne]`, `[emp_hamburguer]`, etc.), sabores de combo
 * e endereço completo (incluindo complementos como `(Casa)`), descartando preços
 * e taxas vindos do navegador.
 */
export function parseSiteOrderToJson(text: string): SiteOrderJsonPayload | null {
  if (!text || !text.trim()) return null;

  const jsonCandidate = extractJsonCandidate(text);
  if (jsonCandidate) {
    const rawItems = (jsonCandidate.itens ??
      jsonCandidate.items ??
      jsonCandidate.produtos) as unknown[];
    const items = rawItems
      .map(parseJsonItemEntry)
      .filter((item): item is SiteOrderJsonItem => Boolean(item));
    if (items.length === 0) return null;

    const customerName = pickString(jsonCandidate, [
      'cliente',
      'customerName',
      'customer',
      'nome',
      'name',
    ]);
    const paymentIntent = pickString(jsonCandidate, [
      'pagamento',
      'formaPagamento',
      'paymentMethod',
      'paymentIntent',
    ]);

    let deliveryKind: 'delivery' | 'retirada' | undefined;
    const rawKind = pickString(jsonCandidate, [
      'modalidade',
      'deliveryKind',
      'tipo',
      'entrega',
      'recebimento',
    ]);
    if (rawKind) {
      const normKind = rawKind
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (/\b(?:retirada|retirar|balcao|loja)\b/.test(normKind)) {
        deliveryKind = 'retirada';
      } else if (/\b(?:entrega|delivery|entregar)\b/.test(normKind)) {
        deliveryKind = 'delivery';
      }
    }

    let deliveryAddress: string | undefined;
    const rawAddrObj =
      asRecord(jsonCandidate.endereco) ??
      asRecord(jsonCandidate.deliveryAddress) ??
      asRecord(jsonCandidate.address);
    const rawAddrStr = rawAddrObj
      ? formatAddressObject(rawAddrObj)
      : pickString(jsonCandidate, [
          'endereco',
          'entregarEm',
          'enderecoEntrega',
          'deliveryAddress',
          'address',
        ]);

    if (rawAddrStr) {
      const normAddr = rawAddrStr
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (/^(?:retirada|na loja)\b/i.test(normAddr)) {
        deliveryKind = 'retirada';
      } else if (!/^(?:nao se aplica|-)$/i.test(normAddr)) {
        deliveryKind = deliveryKind ?? 'delivery';
        if (deliveryKind === 'delivery' && /\b\d+[a-z]?\b/i.test(rawAddrStr)) {
          deliveryAddress = rawAddrStr;
        }
      }
    }

    const notes: string[] = [];
    const rawNotes =
      jsonCandidate.observacoes ??
      jsonCandidate.observacao ??
      jsonCandidate.obs ??
      jsonCandidate.notes;
    if (typeof rawNotes === 'string' && rawNotes.trim()) {
      const normNote = rawNotes
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (!/^(?:nenhuma|sem observacoes|nao|-)$/.test(normNote)) {
        notes.push(rawNotes.trim());
      }
    } else if (Array.isArray(rawNotes)) {
      for (const n of rawNotes) {
        if (typeof n === 'string' && n.trim()) notes.push(n.trim());
      }
    }

    return {
      source: 'site',
      ...(customerName ? { customerName } : {}),
      ...(deliveryKind ? { deliveryKind } : {}),
      ...(deliveryAddress ? { deliveryAddress } : {}),
      ...(paymentIntent ? { paymentIntent } : {}),
      items,
      notes,
    };
  }

  if (!isSiteBannerHeader(text)) return null;

  const lines = text.split(/\r?\n/);
  const items: SiteOrderJsonItem[] = [];
  let customerName: string | undefined;
  let paymentIntent: string | undefined;
  let deliveryKind: 'delivery' | 'retirada' | undefined;
  let deliveryAddress: string | undefined;
  const notes: string[] = [];
  let section: 'header' | 'items' | 'other' = 'header';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^\*?\s*LA\s+EMPANADAS\s*[-–—]\s*NOVO\s+PEDIDO\b/i.test(trimmed)) {
      continue;
    }
    const plainTrimmed = trimmed
      .replace(/^[_*~]+|[_*~]+$/g, '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
    if (/^por favor,?\s*confirme\s+meu\s+pedido\b/i.test(plainTrimmed)) {
      continue;
    }

    const labelMatch = /^\*?([A-Za-zÀ-ÿ0-9\s/.-]{2,30}?)\s*\*?\s*:\*?\s*(.*)$/.exec(
      trimmed
    );
    if (labelMatch) {
      const label = stripMarkdownBold(labelMatch[1])
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      const value = stripMarkdownBold(labelMatch[2]);

      if (
        label === 'itens' ||
        label === 'itens do pedido' ||
        label === 'pedido' ||
        label === 'produtos'
      ) {
        section = 'items';
        if (value) {
          const parsedItem = parseStructuredSiteItemLine(value);
          if (parsedItem) items.push(parsedItem);
        }
        continue;
      }

      if (
        section === 'items' &&
        (label === 'sabores' || label === 'sabores do combo')
      ) {
        if (value) {
          const parsedFlavors = parseFlavorClauseList(value);
          const lastItem = items.at(-1);
          if (lastItem && parsedFlavors.length > 0) {
            lastItem.flavors = [...(lastItem.flavors ?? []), ...parsedFlavors];
          } else if (parsedFlavors.length > 0) {
            items.push(...parsedFlavors);
          }
        }
        continue;
      }

      if (label === 'cliente' || label === 'nome') {
        section = 'other';
        if (value) customerName = value;
        continue;
      }

      if (label === 'pagamento' || label === 'forma de pagamento') {
        section = 'other';
        if (value) paymentIntent = value;
        continue;
      }

      if (
        label === 'telefone' ||
        label === 'whatsapp' ||
        label === 'subtotal' ||
        label === 'taxa' ||
        label === 'taxa de entrega' ||
        label === 'frete' ||
        label === 'total' ||
        label === 'valor total' ||
        label === 'total estimado' ||
        label === 'valor estimado'
      ) {
        section = 'other';
        continue;
      }

      if (
        label === 'entrega' ||
        label === 'tipo' ||
        label === 'modalidade' ||
        label === 'recebimento'
      ) {
        section = 'other';
        const valNorm = value
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        if (/\b(?:retirada|retirar|balcao|loja)\b/.test(valNorm)) {
          deliveryKind = 'retirada';
        } else if (/\b(?:entrega|delivery|entregar)\b/.test(valNorm)) {
          deliveryKind = 'delivery';
        }
        continue;
      }

      if (
        label === 'endereco' ||
        label === 'endereco de entrega' ||
        label === 'entregar em' ||
        label === 'local de entrega'
      ) {
        section = 'other';
        const normalizedAddr = value
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        if (/^(?:retirada|na loja)\b/i.test(normalizedAddr)) {
          deliveryKind = 'retirada';
        } else if (value && !/^(?:nao se aplica|-)$/i.test(normalizedAddr)) {
          deliveryKind = 'delivery';
          if (/\b\d+[a-z]?\b/i.test(value)) {
            deliveryAddress = value;
          }
        }
        continue;
      }

      if (label === 'obs' || label === 'observacao' || label === 'observacoes') {
        section = 'other';
        const valNorm = value
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        if (value && !/^(?:nenhuma|sem observacoes|nao|-)$/.test(valNorm)) {
          notes.push(value);
        }
        continue;
      }
    }

    const isBulletOrQty =
      /^[•*-]\s+/.test(trimmed) ||
      /^\d+\s*x?\s+[A-Za-zÀ-ÿ]/i.test(trimmed);
    if (section === 'items' || isBulletOrQty) {
      const parsedItem = parseStructuredSiteItemLine(trimmed);
      if (parsedItem) {
        items.push(parsedItem);
        continue;
      }
    }
  }

  if (items.length === 0) return null;

  return {
    source: 'site',
    ...(customerName ? { customerName } : {}),
    ...(deliveryKind ? { deliveryKind } : {}),
    ...(deliveryAddress ? { deliveryAddress } : {}),
    ...(paymentIntent ? { paymentIntent } : {}),
    items,
    notes,
  };
}

/**
 * Converte a mensagem estruturada do Site (ou JSON do Site) em linhas limpas de pedido
 * (`<qtd>x <produto>`, modalidade ou endereço, e observação real),
 * descartando cabeçalho, cliente, telefone, subtotal, taxa, total e pagamento.
 */
export function normalizeSiteOrderText(text: string): string {
  const payload = parseSiteOrderToJson(text);
  if (!payload) return text;

  const itemLines: string[] = [];
  for (const item of payload.items) {
    const label = item.name || item.sku || '';
    if (label) itemLines.push(`${item.quantity}x ${label}`);
    if (item.flavors?.length) {
      const flavorParts = item.flavors
        .map((f) => `${f.quantity}x ${f.name || f.sku || ''}`.trim())
        .filter(Boolean);
      if (flavorParts.length > 0) {
        itemLines.push(flavorParts.join(', '));
      }
    }
  }

  if (itemLines.length === 0) return text;

  const output: string[] = [...itemLines];
  if (payload.deliveryKind === 'retirada') {
    output.push('retirada');
  } else if (payload.deliveryAddress) {
    output.push(`Endereço: ${payload.deliveryAddress}`);
  } else if (payload.deliveryKind === 'delivery') {
    output.push('entrega');
  }
  if (payload.notes.length > 0) {
    output.push(...payload.notes);
  }
  return output.join('\n');
}

function cleanSiteItemLine(line: string): string {
  return line
    .replace(/^[•*-]\s+/, '')
    // Remove SKU entre colchetes adicionado pelo site (ex.: `[combo_quatro_cheesecake]`)
    .replace(/\s*\[[A-Za-z0-9_\s.-]+\]/g, '')
    // Remove preços unitários/subtotais vindos do navegador (nunca confiáveis)
    .replace(/\(\s*R\$\s*[\d.,]+\s*\)/gi, '')
    .replace(/\s*(?:[-–—:]\s*|\s+)R\$\s*[\d.,]+\s*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}
