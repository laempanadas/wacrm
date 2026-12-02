import {
  appendKitchenNotes,
  classifyItemNotes,
  classifyNote,
} from './kitchen-notes';
import {
  extractAddressFromText,
  extractDeliveryKindFromText,
  isCompleteDeliveryAddress,
  isAddressConfirmation,
  parseCatalogOrder,
  type ParsedOrderItem,
  type ProductCatalogEntry,
} from './text-order-parser';

import { STORE_FAQ } from './store-faq-config';
import { classifyFaq } from './store-faq';

export interface OrderDraft {
  id: string;
  version: number;
  items: ParsedOrderItem[];
  unresolved: string[];
  stage:
    | 'collecting'
    | 'awaiting_address'
    | 'awaiting_confirmation'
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
  const nextStep =
    draft.stage === 'awaiting_confirmation'
      ? 'Se quiser fechar assim, responda CONFIRMO O PEDIDO — ou me diga qual item deseja adicionar.'
      : draft.deliveryKind === 'delivery' || Boolean(draft.deliveryAddress)
        ? 'Se quiser adicionar outro sabor, é só mandar — ou envie o endereço completo (Rua, Número e Bairro).'
        : 'Quer escolher outro sabor para completar, ou fechar com *ENTREGA* (frete *GRÁTIS*) ou *RETIRADA*?';
  return `${header}\n\nSeu pedido até agora:\n${itemsText}\n${total}${catalogBlock}\n\n${nextStep}`;
}

function summaryReply(draft: OrderDraft, previous: OrderDraft): string {
  const itemsText = orderSummary(draft);
  const summary = `La Empanadas — Resumo do pedido\n${itemsText}`;
  if (draft.stage === 'needs_human')
    return `${summary}\n${draft.unresolved.length ? `Não confirmado: ${draft.unresolved.join('; ')}\n` : ''}As observações/itens precisam de esclarecimento ou aprovação da cozinha. Um atendente deve revisar. Nenhuma cobrança foi gerada.`;
  const total = `Total: R$ ${draft.total.toFixed(2).replace('.', ',')}`;
  if (draft.stage === 'awaiting_address') {
    const quantity = draft.items.reduce((sum, item) => sum + item.quantity, 0);
    const noun = draft.items.every((item) => /^empanada\b/i.test(item.title))
      ? quantity === 1
        ? 'empanada'
        : 'empanadas'
      : quantity === 1
        ? 'item'
        : 'itens';
    if (draft.deliveryKind === 'delivery' || Boolean(draft.deliveryAddress)) {
      return `Combinado, *Entrega* (frete *GRÁTIS*)!\n${itemsText}\n${total}\nPor favor, envie o endereço completo (Rua, Número e Bairro).`;
    }
    return `Anotado! Temos ${quantity} ${noun} no seu pedido:\n${itemsText}\n${total}\n\nQuer adicionar mais algo (bebida, sobremesa)?\nPara fechar, responda *ENTREGA* (frete *GRÁTIS*) ou *RETIRADA* (Av. Industrial, 750) — ou já envie o endereço completo (Rua, Número e Bairro).`;
  }
  if (
    previous.stage === 'awaiting_confirmation' &&
    previous.version === draft.version
  )
    return 'Seu pedido continua salvo. Responda CONFIRMO O PEDIDO para gerar o pagamento, ou envie uma correção.';
  if (draft.deliveryKind === 'retirada') {
    return `${summary}\n🛍️ *Retirada na loja* (Av. Industrial, 750)\n${total}\nPagamento online via Mercado Pago. Confira todas as linhas e observações. Responda CONFIRMO O PEDIDO para gerar o pagamento, ou envie uma correção.`;
  }
  return `${summary}\n🚚 Entrega: *GRÁTIS*\n${total}\nEndereço: ${draft.deliveryAddress}\nConfira todas as linhas e observações. Responda CONFIRMO O PEDIDO para gerar o pagamento, ou envie uma correção.`;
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
  const confirms = /^(?:confirmo(?: o pedido)?|confirmar pedido|sim)$/.test(
    input
  );
  if (previous.stage === 'payment_created')
    return {
      draft: previous,
      checkout: false,
      reply:
        'Este pedido já foi encaminhado para pagamento. Para alterar ou iniciar outro pedido, fale com um atendente; não geramos outra cobrança automaticamente.',
    };
  if (/^(?:oi|ola|alo|bom dia|boa tarde|boa noite)[\s.!?]*$/.test(input))
    return {
      draft: previous,
      checkout: false,
      reply:
        'Olá! Como posso ajudar com seu pedido? Seu carrinho continua salvo.',
    };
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
  const parsed = parseCatalogOrder(
    removeLine || removeFlavorIndex >= 0
      ? ''
      : editLine
        ? editLine[2]
        : text,
    catalog
  );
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
  const turnUnavailableNames: string[] = [];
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
  else if (parsed.hasItems || parsed.unresolved?.length) {
    // Only explicitly requested corrections may change a previous-turn quantity.
    if (!hadItems) draft.items = parsed.items;
    else if (editLine) {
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
    text.trim() &&
    !confirms &&
    !removeLine &&
    removeFlavorIndex < 0 &&
    !ambiguousChange &&
    !naturalChange &&
    !conversationalReply &&
    !parsed.hasItems &&
    !parsed.unresolved?.length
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
    previousUnresolvedAllUnavailable &&
    !hasReviewNotes &&
    draft.unresolved.length === 0;
  draft.stage =
    draft.unresolved.length ||
    hasReviewNotes ||
    (previous.stage === 'needs_human' && !unblockedPriorUnavailable) ||
    (!draft.items.length && !onlyUnavailableFailure)
      ? 'needs_human'
      : !draft.items.length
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
            draft.stage === 'awaiting_address'
              ? draft.deliveryKind === 'delivery' || Boolean(draft.deliveryAddress)
                ? 'Por favor, envie o endereço completo (Rua, Número e Bairro).'
                : 'Responda ENTREGA (frete GRÁTIS) ou RETIRADA (Av. Industrial, 750), ou envie o endereço completo (Rua, Número e Bairro).'
              : 'Para gerar o pagamento, responda CONFIRMO O PEDIDO, ou envie uma correção.'
          }`
        : summaryReply(draft, previous);
  return { draft, checkout, reply };
}
