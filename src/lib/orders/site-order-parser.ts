/**
 * Normalizador para pedidos estruturados vindos do Site (laempanadas.com.br).
 *
 * Regra de segurança (delivery-core.md Canal 1):
 * - Texto/total/frete/forma de pagamento enviados pelo navegador são tratados apenas
 *   como INTENÇÃO do cliente — nunca como autoridade de cobrança.
 * - Preços e disponibilidade são sempre recalculados no servidor a partir de `menu_items`,
 *   com frete R$ 0,00 (GRÁTIS) e confirmação explícita do cliente antes do checkout.
 */

function stripMarkdownBold(text: string): string {
  return text.replace(/^\*+|\*+$/g, '').trim();
}

export function isSiteOrderMessage(text: string): boolean {
  if (!text) return false;
  return /\*?\s*LA\s+EMPANADAS\s*[-–—]\s*NOVO\s+PEDIDO\s*\*?/i.test(text);
}

/**
 * Converte a mensagem estruturada do Site em linhas limpas de pedido
 * (`<qtd>x <produto>`, modalidade ou endereço, e observação real),
 * descartando cabeçalho, cliente, telefone, subtotal, taxa, total e pagamento.
 */
export function normalizeSiteOrderText(text: string): string {
  if (!isSiteOrderMessage(text)) return text;

  const lines = text.split(/\r?\n/);
  const itemLines: string[] = [];
  let deliveryKind: 'delivery' | 'retirada' | null = null;
  let addressLine: string | null = null;
  const noteLines: string[] = [];
  let section: 'header' | 'items' | 'other' = 'header';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Ignora cabeçalho e rodapé padrão do site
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

    // Detecta campos rotulados (`*Chave:* valor` ou `Chave: valor`)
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
          const cleanedItem = cleanSiteItemLine(value);
          if (cleanedItem) itemLines.push(cleanedItem);
        }
        continue;
      }

      if (
        label === 'cliente' ||
        label === 'nome' ||
        label === 'telefone' ||
        label === 'whatsapp' ||
        label === 'subtotal' ||
        label === 'taxa' ||
        label === 'taxa de entrega' ||
        label === 'frete' ||
        label === 'total' ||
        label === 'valor total' ||
        label === 'total estimado' ||
        label === 'valor estimado' ||
        label === 'pagamento' ||
        label === 'forma de pagamento'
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
        } else if (
          value &&
          !/^(?:nao se aplica|-)$/i.test(normalizedAddr)
        ) {
          deliveryKind = 'delivery';
          // Só emite `Endereço:` estruturado quando houver número de imóvel;
          // caso contrário mantém `deliveryKind = 'delivery'` para o bot pedir o número.
          if (/\b\d+[a-z]?\b/i.test(value)) {
            addressLine = value;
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
        if (
          value &&
          !/^(?:nenhuma|sem observacoes|nao|-)$/.test(valNorm)
        ) {
          noteLines.push(value);
        }
        continue;
      }
    }

    // Linha de item explícita (com marcador `•`, `-`, `*`, ou começando com quantidade)
    const isBulletOrQty =
      /^[•*-]\s+/.test(trimmed) ||
      /^\d+\s*x?\s+[A-Za-zÀ-ÿ]/i.test(trimmed);
    if (section === 'items' || isBulletOrQty) {
      const cleaned = cleanSiteItemLine(trimmed);
      if (cleaned) {
        itemLines.push(cleaned);
        continue;
      }
    }
  }

  if (itemLines.length === 0) {
    return text;
  }

  const output: string[] = [...itemLines];
  if (deliveryKind === 'retirada') {
    output.push('retirada');
  } else if (addressLine) {
    output.push(`Endereço: ${addressLine}`);
  } else if (deliveryKind === 'delivery') {
    output.push('entrega');
  }
  if (noteLines.length > 0) {
    output.push(...noteLines);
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
