import {
  appendKitchenNotes,
  classifyItemNotes,
  classifyNote,
} from './kitchen-notes';
import {
  extractAddressFromText,
  extractDeliveryKindFromText,
  inspectPartialDeliveryAddress,
  isCompleteDeliveryAddress,
  isAddressConfirmation,
  isOrderOpeningWithoutItems,
  parseCatalogOrder,
  tryCompletePartialDeliveryAddress,
  type ParsedOrderItem,
  type ProductCatalogEntry,
} from './text-order-parser';

import { STORE_FAQ } from './store-faq-config';
import { classifyFaq } from './store-faq';
import {
  DELIVERY_PAYMENT_CONFIRMATION_BLOCK,
  STORE_PICKUP_ADDRESS,
} from './delivery-templates';

export interface OrderDraft {
  id: string;
  version: number;
  items: ParsedOrderItem[];
  unresolved: string[];
  stage:
    | 'collecting'
    | 'awaiting_address'
    | 'awaiting_confirmation'
    | 'awaiting_restaurant'
    | 'needs_human'
    | 'payment_created';
  deliveryKind?: 'delivery' | 'retirada';
  deliveryAddress?: string;
  paymentReference?: string;
  cartUpdatedAt?: string;
  total: number;
}

export interface DraftTransition {
  draft: OrderDraft;
  reply: string;
  checkout: boolean;
}

const normalized = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
export const orderLineKey = (item: ParsedOrderItem) =>
  `${item.id}:${normalized(item.notes || '')}`;

export function comboRequiredFlavorsPerUnit(
  item: Pick<ParsedOrderItem, 'id' | 'title' | 'comboFlavorsCount'>
): number {
  if (
    typeof item.comboFlavorsCount === 'number' &&
    Number.isInteger(item.comboFlavorsCount) &&
    item.comboFlavorsCount > 0
  ) {
    return item.comboFlavorsCount;
  }
  const titleNorm = normalized(item.title);
  if (
    item.id === 'combo_familia' ||
    /\bcombo\s+familia\b|\b8\s+empanadas\b/.test(titleNorm)
  ) {
    return 8;
  }
  if (
    item.id === 'combo_quatro' ||
    item.id === 'combo_coca' ||
    item.id === 'combo_quatro_ovomaltine' ||
    item.id === 'combo_quatro_cheesecake' ||
    /\bcombo\s+(?:4|quatro|coca)\b/.test(titleNorm)
  ) {
    return 4;
  }
  return 0;
}

export function chosenComboFlavorsCount(notes?: string): number {
  if (!notes) return 0;
  let count = 0;
  for (const line of notes.split(/\r?\n/)) {
    if (!/^sabores do combo:/i.test(line.trim())) continue;
    for (const match of line.matchAll(/(\d+)x\s+/gi)) {
      count += Number(match[1]) || 0;
    }
  }
  return count;
}

export function missingComboFlavorsCount(
  draft: Pick<OrderDraft, 'items'>
): number {
  return draft.items.reduce((sum, item) => {
    const required = comboRequiredFlavorsPerUnit(item) * item.quantity;
    if (required <= 0) return sum;
    return sum + Math.max(0, required - chosenComboFlavorsCount(item.notes));
  }, 0);
}

function isIndividualEmpanadaItem(
  item: Pick<ParsedOrderItem, 'id' | 'title' | 'comboFlavorsCount'>
): boolean {
  return (
    comboRequiredFlavorsPerUnit(item) === 0 &&
    /^empanada\b/i.test(normalized(item.title))
  );
}

function appendComboFlavorSelections(
  comboItem: ParsedOrderItem,
  flavorItems: ParsedOrderItem[]
): void {
  if (!flavorItems.length) return;
  const formattedParts = flavorItems.map((f) => `${f.quantity}x ${f.title}`);
  const lines = (comboItem.notes ?? '').split(/\r?\n/).filter(Boolean);
  const existingIdx = lines.findIndex((l) =>
    /^sabores do combo:/i.test(l.trim())
  );
  if (existingIdx >= 0) {
    lines[existingIdx] = `${lines[existingIdx]}, ${formattedParts.join(', ')}`;
  } else {
    lines.unshift(`Sabores do combo: ${formattedParts.join(', ')}`);
  }
  for (const f of flavorItems) {
    if (f.notes) {
      for (const noteLine of f.notes.split(/\r?\n/).filter(Boolean)) {
        if (!lines.includes(noteLine)) lines.push(noteLine);
      }
    }
  }
  comboItem.notes = lines.join('\n');
}

function sharedOrderNotes(items: ParsedOrderItem[]): string[] {
  // No extra persisted scope field: display safe notes shared by every item
  // once. Item-specific and unknown instructions remain on their own lines.
  const first = items[0]?.notes?.split('\n') ?? [];
  return [...new Set(first)].filter(
    (note) =>
      classifyNote(note) === 'safe' &&
      items.every((item) => item.notes?.split('\n').includes(note))
  );
}

export function orderSummary(draft: OrderDraft): string {
  const commonNotes = sharedOrderNotes(draft.items);
  const lines = draft.items
    .map((item, index) => {
      const remaining = item.notes
        ?.split('\n')
        .filter((note) => !commonNotes.includes(note))
        .join('\n');
      const notes = !remaining
        ? ''
        : classifyItemNotes(remaining) === 'safe'
          ? `\n📝 Obs.: ${remaining.replace(/\n/g, '; ')}`
          : ` — ${remaining}`;
      return `${index + 1}. ${item.quantity}x ${item.title}${notes}`;
    })
    .join('\n');
  return `${lines}${commonNotes.length ? `\n📝 Obs. do pedido: ${commonNotes.join('; ')}` : ''}`;
}

function formatAvailableCatalogPreview(
  catalog: ProductCatalogEntry[],
  maxItems = 12
): string {
  if (!catalog.length) return '';
  const shown = catalog
    .slice(0, maxItems)
    .map((p) => `• ${p.nome} — R$ ${p.preco.toFixed(2).replace('.', ',')}`);
  const suffix =
    catalog.length > maxItems
      ? `\n...e mais ${catalog.length - maxItems} opções disponíveis!`
      : '';
  return `${shown.join('\n')}${suffix}`;
}

function formatAvailableEmpanadaFlavors(
  catalog: ProductCatalogEntry[]
): string {
  const empanadas = catalog.filter((p) => /^empanada\b/i.test(p.nome));
  const list = empanadas.length > 0 ? empanadas : catalog.slice(0, 12);
  return list.map((p) => `• ${p.nome}`).join('\n');
}

function unavailableReply(
  unavailableNames: string[],
  draft: OrderDraft,
  catalog: ProductCatalogEntry[]
): string {
  const namesList = Array.from(new Set(unavailableNames)).join(', ');
  const header = `No momento estamos sem *${namesList}* disponível no cardápio.`;
  const preview = formatAvailableCatalogPreview(catalog);
  const catalogBlock = preview ? `\n\nSabores e itens disponíveis agora:\n${preview}` : '';
  if (!draft.items.length) {
    return `${header}${catalogBlock}\n\nQual outro sabor ou item você gostaria de pedir?`;
  }
  const itemsText = orderSummary(draft);
  const total = `Total atual: R$ ${draft.total.toFixed(2).replace('.', ',')}`;
  const missingCombo = missingComboFlavorsCount(draft);
  const nextStep =
    missingCombo > 0
      ? `Faltam *${missingCombo} ${missingCombo === 1 ? 'sabor' : 'sabores'}* para completar seu combo — quais outros sabores você gostaria?`
      : draft.stage === 'awaiting_confirmation'
        ? 'Se quiser fechar assim, responda CONFIRMO O PEDIDO — ou me diga qual item deseja adicionar.'
        : draft.deliveryKind === 'delivery' || Boolean(draft.deliveryAddress)
          ? 'Se quiser adicionar outro sabor, é só mandar — ou envie o endereço completo (Rua, Número e Bairro).'
          : 'Quer escolher outro sabor para completar, ou fechar com *ENTREGA* (frete *GRÁTIS*) ou *RETIRADA*?';
  return `${header}\n\nSeu pedido até agora:\n${itemsText}\n${total}${catalogBlock}\n\n${nextStep}`;
}

function summaryReply(
  draft: OrderDraft,
  previous: OrderDraft,
  catalog: ProductCatalogEntry[] = []
): string {
  const itemsText = orderSummary(draft);
  const summary = `La Empanadas — Resumo do pedido\n${itemsText}`;
  if (draft.stage === 'needs_human')
    return `${summary}\n${draft.unresolved.length ? `Não confirmado: ${draft.unresolved.join('; ')}\n` : ''}As observações/itens precisam de esclarecimento ou aprovação da cozinha. Um atendente deve revisar. Nenhuma cobrança foi gerada.`;
  const total = `Total: R$ ${draft.total.toFixed(2).replace('.', ',')}`;
  const missingCombo = missingComboFlavorsCount(draft);
  if (draft.stage === 'collecting' && missingCombo > 0) {
    const flavorsList = formatAvailableEmpanadaFlavors(catalog);
    const flavorsBlock = flavorsList
      ? `\n\nSabores disponíveis agora:\n${flavorsList}`
      : '';
    return `Ótima escolha! 🥟 Seu pedido até agora:\n${itemsText}\n${total}\n\nQuais ${missingCombo === 1 ? 'o *1 sabor* de empanada que você gostaria' : `os *${missingCombo} sabores* de empanada você gostaria`} no seu combo?${flavorsBlock}`;
  }
  if (draft.stage === 'awaiting_address') {
    const partialCheck = inspectPartialDeliveryAddress(draft.deliveryAddress);
    if (partialCheck.status === 'missing_neighborhood') {
      return (
        `📍 Anotei *${partialCheck.formatted}*!\n` +
        `Só falta me confirmar o *bairro* (e complemento, se tiver — ex: casa, apto) para completar o endereço (Rua, Número e Bairro) e fecharmos seu pedido.`
      );
    }

    const quantity = draft.items.reduce((sum, item) => sum + item.quantity, 0);
    const noun = draft.items.every((item) => /^empanada\b/i.test(item.title))
      ? quantity === 1
        ? 'empanada'
        : 'empanadas'
      : quantity === 1
        ? 'item'
        : 'itens';
    if (draft.deliveryKind === 'delivery') {
      return `Combinado, *Entrega* (frete *GRÁTIS*)!\n${itemsText}\n${total}\nPor favor, envie o endereço completo (Rua, Número e Bairro).`;
    }
    return (
      `Anotado! Temos ${quantity} ${noun} no seu pedido:\n` +
      `${itemsText}\n` +
      `${total}\n\n` +
      `Quer adicionar mais algo (bebida, sobremesa)?\n` +
      `Como prefere receber?\n` +
      `• Responda *ENTREGA* (frete *GRÁTIS*) e envie o endereço completo (Rua, Número e Bairro)\n` +
      `• Ou responda *RETIRADA* para buscar no balcão`
    );
  }
  if (
    previous.stage === 'awaiting_confirmation' &&
    previous.version === draft.version
  )
    return 'Seu pedido continua salvo. Responda CONFIRMO O PEDIDO para gerar o pagamento, ou envie uma correção.';
  if (draft.deliveryKind === 'retirada') {
    return `${summary}\n🛍️ *Retirada na loja* (${STORE_PICKUP_ADDRESS})\n${total}\nPagamento online seguro via Mercado Pago ou Pix (ou na retirada). Confira todas as linhas e observações. Responda CONFIRMO O PEDIDO para confirmar os sabores com a cozinha e gerar o pagamento, ou envie uma correção.`;
  }
  return `${summary}\n🚚 Entrega: *GRÁTIS*\n${total}\nEndereço: ${draft.deliveryAddress}\n\n${DELIVERY_PAYMENT_CONFIRMATION_BLOCK}\n\nConfira todas as linhas e observações. Responda CONFIRMO O PEDIDO para confirmar os sabores com a cozinha e gerar o pagamento, ou envie uma correção.`;
}

/** Pure transition: no gateway, messages or inferred state from bot prose. */
export function advanceOrderDraft(
  previous: OrderDraft,
  text: string,
  catalog: ProductCatalogEntry[],
  savedAddress?: string | null,
  unavailableCatalog: ProductCatalogEntry[] = []
): DraftTransition {
  const input = normalized(text);
  const confirms =
    /^(?:confirmo(?: o pedido)?|confirmar(?: o)? pedido|confirmado|pedido confirmado|pode confirmar|sim)[.!?]*$/.test(
      input
    );
  if (previous.stage === 'payment_created')
    return {
      draft: previous,
      checkout: false,
      reply:
        'Este pedido já foi encaminhado para pagamento. Para alterar ou iniciar outro pedido, fale com um atendente; não geramos outra cobrança automaticamente.',
    };
  if (previous.stage === 'awaiting_restaurant') {
    if (
      /^(?:ok|okay|sim|certo|beleza|obrigado|obrigada|valeu|entendi|perfeito|combinado|aguardo|tudo bem)$/.test(
        input.replace(/[.!?]+$/, '').trim()
      ) ||
      confirms
    ) {
      return {
        draft: previous,
        checkout: false,
        reply:
          'Perfeito! Nossa equipe já está confirmando se todos os sabores escolhidos estão disponíveis na cozinha e já te envia o pagamento seguro por aqui.',
      };
    }
    const faqWhileWaiting = classifyFaq(text);
    if (faqWhileWaiting === 'como_pagar' && STORE_FAQ.como_pagar) {
      return {
        draft: previous,
        checkout: false,
        reply: STORE_FAQ.como_pagar,
      };
    }
    if (faqWhileWaiting === 'taxa_entrega' && STORE_FAQ.taxa_entrega) {
      return {
        draft: previous,
        checkout: false,
        reply: STORE_FAQ.taxa_entrega,
      };
    }
    const reviewDraft: OrderDraft = structuredClone(previous);
    reviewDraft.stage = 'needs_human';
    reviewDraft.unresolved = Array.from(
      new Set([...reviewDraft.unresolved, text.trim()])
    );
    reviewDraft.version += 1;
    return {
      draft: reviewDraft,
      checkout: false,
      reply: summaryReply(reviewDraft, previous),
    };
  }
  if (/^(?:oi|ola|alo|bom dia|boa tarde|boa noite)[\s.!?]*$/.test(input))
    return {
      draft: previous,
      checkout: false,
      reply:
        'Olá! Como posso ajudar com seu pedido? Seu carrinho continua salvo.',
    };
  if (isOrderOpeningWithoutItems(text)) {
    const isComboQuestion = /\bcombos?\b/.test(input);
    const combosPreview = isComboQuestion
      ? catalog
          .filter((p) => comboRequiredFlavorsPerUnit({ id: p.id, title: p.nome }) > 0)
          .map((p) => `• *${p.nome}* — R$ ${p.preco.toFixed(2).replace('.', ',')}`)
          .join('\n')
      : '';
    return {
      draft: previous,
      checkout: false,
      reply: previous.items.length
        ? 'Olá! Seu carrinho continua salvo por aqui. Quais sabores ou itens gostaria de adicionar?'
        : isComboQuestion && combosPreview
          ? `Temos sim! 🥟 Nossos combos disponíveis agora:\n${combosPreview}\n\nQual combo você gostaria de pedir?`
          : 'Olá! Estamos atendendo sim! 😊 Me envie os sabores e quantidades que deseja pedir (ou acesse https://www.laempanadas.com.br/) que já monto o resumo e calculo o valor para você!',
    };
  }
  if (
    /^(?:incorreto|esta incorreto|ta incorreto|errado|esta errado|ta errado|nao e isso|apaga tudo|recomecar|comecar de novo)[.!?]*$/.test(
      input
    )
  ) {
    const resetDraft: OrderDraft = {
      id: previous.id,
      version: previous.version + 1,
      items: [],
      unresolved: [],
      stage: 'collecting',
      total: 0,
    };
    return {
      draft: resetDraft,
      checkout: false,
      reply:
        'Sem problema! Zerei o rascunho anterior para corrigirmos. Pode me enviar novamente os sabores e quantidades do seu pedido?',
    };
  }
  const draft: OrderDraft = structuredClone(previous);
  // Stale catalog-unavailability markers are re-evaluated freshly below so
  // removing/replacing an unavailable flavor can cleanly unblock the cart.
  const staleUnavailablePrefixes = ['Item indisponível no catálogo: '];
  const isUnavailabilityClause = (entry: string): boolean => {
    if (staleUnavailablePrefixes.some((prefix) => entry.startsWith(prefix))) {
      return true;
    }
    if (!unavailableCatalog.length) return false;
    const parsedUnavailable = parseCatalogOrder(entry, unavailableCatalog);
    return (
      parsedUnavailable.hasItems &&
      (!parsedUnavailable.unresolved || parsedUnavailable.unresolved.length === 0)
    );
  };
  const previousWasEmptyStaleHandoff =
    previous.stage === 'needs_human' && previous.items.length === 0;
  const previousUnresolvedAllUnavailable =
    previous.stage === 'needs_human' &&
    previous.unresolved.length > 0 &&
    previous.unresolved.every(isUnavailabilityClause);
  if (previousUnresolvedAllUnavailable) {
    draft.unresolved = draft.unresolved.filter(
      (entry) => !entry.startsWith('Item indisponível no catálogo: ')
    );
  }
  const conversationalInput = input.replace(/[.!?]+$/, '').trim();
  const removeLine = /^(?:remova|retire|tire) (?:a )?linha (\d+)$/.exec(input);
  const removeFlavorMatch =
    !removeLine &&
    /^(?:remova|retire|tire)\s+(?:a\s+|o\s+)?(?:empanadas?\s+(?:de\s+)?)?(?:de\s+)?(.+)$/.exec(
      conversationalInput
    );
  let removeFlavorIndex = -1;
  if (removeFlavorMatch) {
    const targetName = normalized(removeFlavorMatch[1]);
    const matchingDraftIndices = draft.items
      .map((item, idx) => {
        const titleNorm = normalized(item.title);
        const catMatch = [...catalog, ...unavailableCatalog].find(
          (entry) => entry.id === item.id
        );
        const matchesTitle =
          titleNorm === targetName ||
          titleNorm.includes(targetName) ||
          (catMatch?.aliases.some((alias) => normalized(alias) === targetName) ??
            false);
        return matchesTitle ? idx : -1;
      })
      .filter((idx) => idx >= 0);
    if (matchingDraftIndices.length === 1) {
      removeFlavorIndex = matchingDraftIndices[0];
    }
  }
  const editLine =
    /^(?:altere|corrija|mude) (?:a )?linha (\d+) para (.+)$/i.exec(text.trim());
  const unavailablePrefix = '__unavailable__:';
  const combinedCatalog: ProductCatalogEntry[] = unavailableCatalog.length
    ? [
        ...catalog,
        ...unavailableCatalog
          .filter((u) => !catalog.some((c) => c.id === u.id))
          .map((u) => ({ ...u, id: `${unavailablePrefix}${u.id}` })),
      ]
    : catalog;
  const rawParsed = parseCatalogOrder(
    removeLine || removeFlavorIndex >= 0
      ? ''
      : editLine
        ? editLine[2]
        : text,
    combinedCatalog
  );
  const directUnavailableItems = rawParsed.items.filter((item) =>
    item.id.startsWith(unavailablePrefix)
  );
  const availableParsedItems = rawParsed.items.filter(
    (item) => !item.id.startsWith(unavailablePrefix)
  );
  const availableTotal =
    availableParsedItems.reduce(
      (sum, item) => sum + Math.round(item.totalPrice * 100),
      0
    ) / 100;
  const parsed =
    directUnavailableItems.length > 0
      ? {
          ...rawParsed,
          hasItems: availableParsedItems.length > 0,
          items: availableParsedItems,
          total: availableTotal,
          totalFormatted: `R$ ${availableTotal.toFixed(2).replace('.', ',')}`,
        }
      : rawParsed;
  // Match complete conversational replies only; kitchen notes and item changes
  // must still be preserved for review, never discarded as small talk.
  let conversationalReply: string | undefined;
  const hasModificationOrNoteToken =
    /\d|\b(?:sem|com|bem|mal|assad[ao]s?|pimentao|cebola|oregano|molho|separad[ao]s?|caprich|troc|substitu|remov|retir|tir|alter|corrig|mud|cancel|rua|av|avenida|alameda|travessa|estrada|rodovia|pluxee|na entrega)\b/.test(
      conversationalInput
    );
  if (
    !parsed.hasItems &&
    !parsed.unresolved?.length &&
    !parsed.deliveryAddress &&
    !parsed.deliveryKind
  ) {
    if (
      /^(?:vixi(?: esta)?(?: meio)? confuso|(?:esta|ficou)(?: meio)? confuso|nao entendi|seria (?:este|esse|o) pedido)$/.test(
        conversationalInput
      )
    )
      conversationalReply =
        'Sem problema! Seu pedido continua salvo, sem alterações.';
    else if (
      /^(?:qual (?:o )?(?:valor|preco|taxa)(?: da| de)? entrega|(?:a )?entrega e gratis|tem taxa de entrega)$/.test(
        conversationalInput
      )
    )
      conversationalReply = 'A entrega é GRÁTIS, sem taxa adicional.';
    else if (
      /^(?:ok|okay|certo|beleza|obrigado|obrigada|podemos fechar|pode fechar|fechar|finalizar|so isso|e so isso)$/.test(
        conversationalInput
      )
    )
      conversationalReply = 'Certo! Seu pedido está salvo.';
    else if (
      previous.stage !== 'needs_human' &&
      !hasModificationOrNoteToken
    ) {
      const faqIntent = classifyFaq(text);
      if (faqIntent === 'como_pagar' && STORE_FAQ.como_pagar) {
        conversationalReply = STORE_FAQ.como_pagar;
      } else if (
        faqIntent === 'taxa_entrega' &&
        STORE_FAQ.taxa_entrega
      ) {
        conversationalReply = STORE_FAQ.taxa_entrega;
      } else if (
        /^(?:quais?(?: sao)? os sabores|quais? sabores(?: voces)? tem|o que(?: voces)? tem|qual(?: o)? cardapio|manda o cardapio|ver cardapio|tem quais empanadas|quais opcoes)/.test(
          conversationalInput
        )
      ) {
        const preview = formatAvailableCatalogPreview(catalog);
        conversationalReply = preview
          ? `Esses são os itens disponíveis no momento:\n${preview}\nSeu pedido atual continua salvo.`
          : 'Seu pedido atual continua salvo! Qual sabor ou item gostaria de conferir?';
      } else if (
        /^(?:tudo bem|td bem|como vai|um momento|so um minuto|so um segundo|calma(?: ai)?|ja (?:mando|envio)|aguarde|espera ai)$/.test(
          conversationalInput
        )
      ) {
        conversationalReply = 'Sem pressa! Seu pedido continua salvo por aqui.';
      }
    }
  }
  const isCorrection = /^na verdade\b/.test(input);
  const hadItems = draft.items.length > 0;
  const replacement = /^(.+?) nao e (.+?),\s*e (?:o |a )?(.+?)[.!?]*$/.exec(
    input
  );
  let naturalChange:
    { index: number; product: ProductCatalogEntry } | undefined;
  if (replacement) {
    const [, subject, rejected, destination] = replacement;
    const sourceNames = [
      `${subject} ${rejected}`,
      `${subject} com ${rejected}`,
      `${subject} e ${rejected}`,
    ];
    const sources = catalog.filter((product) =>
      [product.nome, ...product.aliases].some((alias) =>
        sourceNames.includes(normalized(alias))
      )
    );
    const destinations = catalog.filter((product) =>
      [product.nome, ...product.aliases].some(
        (alias) => normalized(alias) === destination
      )
    );
    const targets = draft.items
      .map((item, index) => (item.id === sources[0]?.id ? index : -1))
      .filter((index) => index >= 0);
    if (
      sources.length === 1 &&
      destinations.length === 1 &&
      targets.length === 1
    )
      naturalChange = { index: targets[0], product: destinations[0] };
  }
  const ambiguousChange =
    !removeLine &&
    removeFlavorIndex < 0 &&
    !editLine &&
    !naturalChange &&
    !conversationalReply &&
    /\b(?:nao|troque|substitua|remova|retire|tire|cancele)\b/.test(input);
  const turnUnavailableNames: string[] = directUnavailableItems.map(
    (item) => item.title
  );
  if (removeFlavorIndex >= 0) {
    const [removed] = draft.items.splice(removeFlavorIndex, 1);
    if (removed && previousUnresolvedAllUnavailable) {
      draft.unresolved = draft.unresolved.filter((entry) => {
        const parsedEntry = parseCatalogOrder(entry, unavailableCatalog);
        return !parsedEntry.items.some((item) => item.id === removed.id);
      });
    }
    draft.version += 1;
  } else if (removeLine) {
    const index = Number(removeLine[1]) - 1;
    if (index < 0 || index >= draft.items.length)
      draft.unresolved.push('Qual linha deseja remover?');
    else {
      draft.items.splice(index, 1);
      draft.version += 1;
    }
  }
  if (naturalChange) {
    const { index, product } = naturalChange;
    draft.items[index] = {
      ...draft.items[index],
      id: product.id,
      title: product.nome,
      unitPrice: product.preco,
      requestedText: text.trim(),
    };
    draft.version += 1;
  } else if (ambiguousChange)
    draft.unresolved.push(`Esclarecer alteração: ${text.trim()}`);
  else if (
    parsed.hasItems ||
    parsed.unresolved?.length ||
    directUnavailableItems.length > 0
  ) {
    // Only explicitly requested corrections may change a previous-turn quantity.
    if (previousWasEmptyStaleHandoff && parsed.hasItems) {
      draft.unresolved = [];
    }
    const previousMissingCombo = missingComboFlavorsCount(previous);
    const unavailableEmpanadaQty = directUnavailableItems
      .filter(isIndividualEmpanadaItem)
      .reduce((s, item) => s + item.quantity, 0);
    const availableEmpanadaQty = parsed.items
      .filter(isIndividualEmpanadaItem)
      .reduce((s, item) => s + item.quantity, 0);

    // Case A: Previous draft has a combo waiting for flavor selection, and the
    // customer just sent individual empanada flavors for it.
    if (
      previousMissingCombo > 0 &&
      !editLine &&
      !isCorrection &&
      (parsed.items.length > 0 || directUnavailableItems.length > 0) &&
      parsed.items.every(isIndividualEmpanadaItem) &&
      directUnavailableItems.every(isIndividualEmpanadaItem) &&
      availableEmpanadaQty + unavailableEmpanadaQty <= previousMissingCombo
    ) {
      let remainingPool = [...parsed.items];
      for (const line of draft.items) {
        if (!remainingPool.length) break;
        const needed =
          comboRequiredFlavorsPerUnit(line) * line.quantity -
          chosenComboFlavorsCount(line.notes);
        if (needed <= 0) continue;
        const absorbed: ParsedOrderItem[] = [];
        let filled = 0;
        const nextPool: ParsedOrderItem[] = [];
        for (const candidate of remainingPool) {
          if (filled < needed) {
            const take = Math.min(needed - filled, candidate.quantity);
            absorbed.push({ ...candidate, quantity: take });
            filled += take;
            if (candidate.quantity > take) {
              nextPool.push({
                ...candidate,
                quantity: candidate.quantity - take,
              });
            }
          } else {
            nextPool.push(candidate);
          }
        }
        appendComboFlavorSelections(line, absorbed);
        remainingPool = nextPool;
      }
    } else if (!hadItems) {
      // Case B: Single-turn combo + flavors in the same message (e.g. "1 combo de 4 empanadas: 2 calabresa e 2 palmito")
      const combosInTurn = parsed.items.filter(
        (item) => comboRequiredFlavorsPerUnit(item) > 0
      );
      const empanadasInTurn = parsed.items.filter(isIndividualEmpanadaItem);
      const otherItemsInTurn = parsed.items.filter(
        (item) =>
          comboRequiredFlavorsPerUnit(item) === 0 &&
          !isIndividualEmpanadaItem(item)
      );
      const neededInTurn = combosInTurn.reduce(
        (s, item) =>
          s +
          Math.max(
            0,
            comboRequiredFlavorsPerUnit(item) * item.quantity -
              chosenComboFlavorsCount(item.notes)
          ),
        0
      );
      const empanadaQtyInTurn = empanadasInTurn.reduce(
        (s, item) => s + item.quantity,
        0
      );
      if (
        combosInTurn.length > 0 &&
        empanadasInTurn.length > 0 &&
        neededInTurn > 0 &&
        empanadaQtyInTurn === neededInTurn
      ) {
        let pool = [...empanadasInTurn];
        const clonedCombos = combosInTurn.map((c) => ({ ...c }));
        for (const combo of clonedCombos) {
          const needed =
            comboRequiredFlavorsPerUnit(combo) * combo.quantity -
            chosenComboFlavorsCount(combo.notes);
          if (needed <= 0) continue;
          const absorbed: ParsedOrderItem[] = [];
          let filled = 0;
          const nextPool: ParsedOrderItem[] = [];
          for (const candidate of pool) {
            if (filled < needed) {
              const take = Math.min(needed - filled, candidate.quantity);
              absorbed.push({ ...candidate, quantity: take });
              filled += take;
              if (candidate.quantity > take) {
                nextPool.push({
                  ...candidate,
                  quantity: candidate.quantity - take,
                });
              }
            } else {
              nextPool.push(candidate);
            }
          }
          appendComboFlavorSelections(combo, absorbed);
          pool = nextPool;
        }
        draft.items = [...clonedCombos, ...otherItemsInTurn];
      } else {
        // Sequential absorption when loose empanadas appear before a configured combo
        // (e.g. Site order or Gabriela's "1 queijo, 1 escarola, 1 combo 4 sendo 3 carne e 1 calabresa")
        const sequentialItems: ParsedOrderItem[] = [];
        let cursor = 0;
        let absorbedAnySequentially = false;
        while (cursor < parsed.items.length) {
          const current = parsed.items[cursor];
          const needed =
            comboRequiredFlavorsPerUnit(current) * current.quantity -
            chosenComboFlavorsCount(current.notes);
          if (needed > 0) {
            let lookahead = cursor + 1;
            let acc = 0;
            const absorbed: ParsedOrderItem[] = [];
            while (
              lookahead < parsed.items.length &&
              isIndividualEmpanadaItem(parsed.items[lookahead]) &&
              acc < needed
            ) {
              const candidate = parsed.items[lookahead];
              if (acc + candidate.quantity > needed) break;
              absorbed.push({ ...candidate });
              acc += candidate.quantity;
              lookahead += 1;
            }
            if (acc === needed && absorbed.length > 0) {
              const clonedCombo = { ...current };
              appendComboFlavorSelections(clonedCombo, absorbed);
              sequentialItems.push(clonedCombo);
              cursor = lookahead;
              absorbedAnySequentially = true;
              continue;
            }
          }
          sequentialItems.push(current);
          cursor += 1;
        }
        draft.items = absorbedAnySequentially ? sequentialItems : parsed.items;
      }
    } else if (editLine) {
      const index = Number(editLine[1]) - 1;
      if (index < 0 || index >= draft.items.length || parsed.items.length !== 1)
        draft.unresolved.push(
          'Informe uma linha válida e um único item para a correção.'
        );
      else draft.items[index] = parsed.items[0];
    } else {
      const incomingLineCounts = new Map<string, number>();
      for (const item of parsed.items) {
        const key = orderLineKey(item);
        incomingLineCounts.set(key, (incomingLineCounts.get(key) ?? 0) + 1);
      }
      for (const item of parsed.items) {
        // A line appended in this inbound is never a correction target.
        const targets = previous.items
          .map((line, index) =>
            orderLineKey(line) === orderLineKey(item) ? index : -1
          )
          .filter((index) => index >= 0);
        // Resolve the whole inbound group before applying any correction,
        // including no-op quantities. Reusing a target would drop a line.
        if (
          isCorrection &&
          targets.length &&
          (incomingLineCounts.get(orderLineKey(item)) ?? 0) > 1
        ) {
          draft.unresolved.push(
            `Esclarecer linhas repetidas na alteração: ${text.trim()}`
          );
          continue;
        }
        if (isCorrection && targets.length > 1)
          draft.unresolved.push(
            `Qual linha deve ser alterada: ${item.requestedText || item.title}?`
          );
        else if (
          targets.length === 1 &&
          (incomingLineCounts.get(orderLineKey(item)) ?? 0) === 1
        ) {
          const target = targets[0];
          if (isCorrection) draft.items[target] = item;
          else if (
            Number.isSafeInteger(draft.items[target].quantity + item.quantity)
          ) {
            draft.items[target].quantity += item.quantity;
          } else
            draft.unresolved.push(
              `Quantidade fora do limite: ${item.requestedText || item.title}`
            );
        } else draft.items.push(item);
      }
    }
    for (const clause of parsed.unresolved ?? []) {
      if (unavailableCatalog.length) {
        const pausedMatch = parseCatalogOrder(clause, unavailableCatalog);
        if (
          pausedMatch.hasItems &&
          (!pausedMatch.unresolved || pausedMatch.unresolved.length === 0)
        ) {
          for (const matchedItem of pausedMatch.items) {
            turnUnavailableNames.push(matchedItem.title);
          }
          continue;
        }
      }
      draft.unresolved.push(clause);
    }
    draft.version += 1;
  } else if (
    previousUnresolvedAllUnavailable &&
    (parsed.hasItems || removeFlavorIndex >= 0) &&
    !parsed.unresolved?.length &&
    turnUnavailableNames.length === 0
  ) {
    // Customer replaced or removed the previously unavailable flavor with valid
    // catalog items; drop stale unavailability clauses so recovery can proceed.
    draft.unresolved = [];
  }
  if (
    previousUnresolvedAllUnavailable &&
    parsed.hasItems &&
    draft.unresolved.length > 0 &&
    !turnUnavailableNames.length
  ) {
    draft.unresolved = draft.unresolved.filter(
      (entry) => !isUnavailabilityClause(entry)
    );
  }
  if (parsed.orderNotes?.length) {
    let notesChanged = false;
    for (const item of draft.items) {
      const notes = appendKitchenNotes(item.notes, parsed.orderNotes);
      if (notes !== item.notes) {
        item.notes = notes;
        notesChanged = true;
      }
    }
    if (notesChanged) draft.version += 1;
  }
  const address = parsed.deliveryAddress || extractAddressFromText(text);
  const explicitDeliveryKind =
    parsed.deliveryKind ?? extractDeliveryKindFromText(text);
  if (address) {
    if (
      address !== draft.deliveryAddress ||
      (draft.deliveryKind && draft.deliveryKind !== 'delivery')
    ) {
      draft.deliveryAddress = address;
      draft.deliveryKind = 'delivery';
      draft.version += 1;
    } else if (!draft.deliveryKind) {
      draft.deliveryKind = 'delivery';
    }
  } else if (
    previous.stage === 'awaiting_address' &&
    previous.deliveryKind !== 'retirada' &&
    isAddressConfirmation(text) &&
    savedAddress
  ) {
    draft.deliveryKind = 'delivery';
    draft.deliveryAddress = savedAddress;
    draft.version += 1;
  } else if (explicitDeliveryKind === 'retirada') {
    if (
      draft.deliveryKind !== 'retirada' ||
      draft.deliveryAddress !== undefined
    ) {
      draft.deliveryKind = 'retirada';
      draft.deliveryAddress = undefined;
      draft.version += 1;
    }
  } else if (explicitDeliveryKind === 'delivery') {
    if (draft.deliveryKind !== 'delivery') {
      draft.deliveryKind = 'delivery';
      draft.version += 1;
    }
  } else if (
    previous.stage === 'awaiting_address' &&
    previous.deliveryKind !== 'retirada' &&
    text.trim() &&
    !confirms &&
    !removeLine &&
    removeFlavorIndex < 0 &&
    !ambiguousChange &&
    !naturalChange &&
    !conversationalReply &&
    !parsed.hasItems &&
    !parsed.unresolved?.length &&
    directUnavailableItems.length === 0
  ) {
    const completedPartial = draft.deliveryAddress
      ? tryCompletePartialDeliveryAddress(draft.deliveryAddress, text)
      : null;

    if (completedPartial) {
      draft.deliveryAddress = completedPartial.address;
      draft.deliveryKind = 'delivery';
      draft.version += 1;
    } else {
      // A follow-up that was not consumed is not consent. Preserve it for review.
      draft.unresolved.push(text.trim());
      draft.version += 1;
    }
  } else if (
    text.trim() &&
    !confirms &&
    !removeLine &&
    removeFlavorIndex < 0 &&
    !ambiguousChange &&
    !naturalChange &&
    !conversationalReply &&
    !parsed.hasItems &&
    !parsed.unresolved?.length &&
    directUnavailableItems.length === 0
  ) {
    // A follow-up that was not consumed is not consent. Preserve it for review.
    draft.unresolved.push(text.trim());
    draft.version += 1;
  }

  // Revalidate all lines on every turn, including confirmation. Price changes invalidate consent.
  let catalogChanged = false;
  for (const item of draft.items) {
    const product = catalog.find((entry) => entry.id === item.id);
    if (!product) {
      draft.unresolved.push(`Item indisponível no catálogo: ${item.title}`);
      continue;
    }
    if (item.unitPrice !== product.preco || item.title !== product.nome)
      catalogChanged = true;
    item.unitPrice = product.preco;
    item.title = product.nome;
    item.totalPrice = (Math.round(product.preco * 100) * item.quantity) / 100;
  }
  if (catalogChanged) draft.version += 1;
  draft.total =
    draft.items.reduce(
      (sum, item) => sum + Math.round(item.totalPrice * 100),
      0
    ) / 100;
  draft.unresolved = Array.from(new Set(draft.unresolved));
  const isReadyForConfirmation =
    draft.deliveryKind === 'retirada' ||
    isCompleteDeliveryAddress(draft.deliveryAddress || '');
  const hasReviewNotes = draft.items.some(
    (item) => item.notes && classifyItemNotes(item.notes) === 'review'
  );
  const onlyUnavailableFailure =
    turnUnavailableNames.length > 0 &&
    !draft.unresolved.length &&
    !hasReviewNotes &&
    (previous.stage !== 'needs_human' || previousUnresolvedAllUnavailable);
  const unblockedPriorUnavailable =
    (previousUnresolvedAllUnavailable || previousWasEmptyStaleHandoff) &&
    !hasReviewNotes &&
    draft.unresolved.length === 0;
  const pendingComboFlavors = missingComboFlavorsCount(draft) > 0;
  draft.stage =
    draft.unresolved.length ||
    hasReviewNotes ||
    (previous.stage === 'needs_human' && !unblockedPriorUnavailable) ||
    (!draft.items.length && !onlyUnavailableFailure)
      ? 'needs_human'
      : !draft.items.length || pendingComboFlavors
        ? 'collecting'
        : isReadyForConfirmation
          ? 'awaiting_confirmation'
          : 'awaiting_address';
  const checkout =
    confirms &&
    previous.stage === 'awaiting_confirmation' &&
    draft.stage === 'awaiting_confirmation' &&
    draft.version === previous.version &&
    draft.items.length > 0 &&
    turnUnavailableNames.length === 0;
  const reply =
    onlyUnavailableFailure && turnUnavailableNames.length > 0
      ? unavailableReply(turnUnavailableNames, draft, catalog)
      : conversationalReply &&
          draft.stage !== 'needs_human' &&
          previous.version === draft.version
        ? `${conversationalReply} ${
            draft.stage === 'collecting' && pendingComboFlavors
              ? `Quais sabores de empanada você gostaria para completar seu combo?`
              : draft.stage === 'awaiting_address'
                ? (() => {
                    const partial = inspectPartialDeliveryAddress(
                      draft.deliveryAddress
                    );
                    if (partial.status === 'missing_neighborhood') {
                      return `Já anotei *${partial.formatted}*! Só falta me confirmar o *bairro* (e complemento, se tiver) para fecharmos seu pedido.`;
                    }
                    if (partial.status === 'missing_number_and_neighborhood') {
                      return `Já anotei *${partial.formatted}*! Qual é o *número* do imóvel e o *bairro* para a entrega?`;
                    }
                    if (draft.deliveryKind === 'delivery') {
                      return 'Por favor, envie o endereço completo (Rua, Número e Bairro).';
                    }
                    return 'Responda ENTREGA (frete GRÁTIS) e envie o endereço completo (Rua, Número e Bairro), ou responda RETIRADA para buscar no balcão.';
                  })()
                : 'Para gerar o pagamento, responda CONFIRMO O PEDIDO, ou envie uma correção.'
          }`
        : summaryReply(draft, previous, catalog);
  return { draft, checkout, reply };
}
