import { describe, expect, it } from 'vitest';
import cardapio from '../../../assets/js/cardapio.json';
import { catalogEntries } from './order-catalog';
import { isSiteOrderMessage, normalizeSiteOrderText } from './site-order-parser';
import { hasOrderIntent, parseCatalogOrder } from './text-order-parser';
import { hasValidatedQuantifiedOrderIntent } from './order-intent';
import { advanceOrderDraft, type OrderDraft } from './order-draft';
import { TEMPLATE_ATENDIMENTO_CARDAPIO } from './delivery-templates';
import { checkZeroTokenMatch } from '@/lib/ai/fast-path';
import { groundCatalogOrder } from '@/lib/flows/catalog-order';

const fullCatalog = () =>
  catalogEntries(
    cardapio.itens.map((item) => ({
      id: item.id,
      name: item.nome,
      price: item.preco,
      is_available: true,
    }))
  );

const emptyDraft = (): OrderDraft => ({
  id: 'draft-test',
  version: 0,
  stage: 'collecting',
  total: 0,
  items: [],
  unresolved: [],
});

describe('regressions from real Dec 5 production conversations', () => {
  it('parses Tiago real site order with emoji header, Entregar em without number, [sku] tags, and footer', () => {
    const tiagoSiteMessage = `*LA EMPANADAS - NOVO PEDIDO* 🥟

*Cliente:* Tiago Deliberali Santos
*Entregar em:* Rua Venezuela - Vila Assunção, Santo André - SP
*Pagamento:* Cartão de Crédito

*Itens do Pedido:*
- 2x Combo 4 Empanadas + Cheesecake de Frutas Vermelhas [combo_quatro_cheesecake]
- 1x Coca-Cola Zero 600ml [beb_coca_zero_600]
- 1x Coca-Cola Original 600ml [beb_coca_600]

*Total Estimado:* R$ 168.00

_Por favor, confirme meu pedido para iniciarmos o preparo!_ ✨`;

    expect(isSiteOrderMessage(tiagoSiteMessage)).toBe(true);
    const normalized = normalizeSiteOrderText(tiagoSiteMessage);
    expect(normalized).not.toContain('[combo_quatro_cheesecake]');
    expect(normalized).not.toContain('Por favor, confirme meu pedido');

    // When Combo Cheesecake is paused in menu_items, available Cocas are kept and unavailable combo is reported cleanly
    const availableCatalog = fullCatalog().filter(
      (item) => item.id !== 'combo_quatro_cheesecake'
    );
    const unavailableCatalog = fullCatalog().filter(
      (item) => item.id === 'combo_quatro_cheesecake'
    );

    const transition = advanceOrderDraft(
      emptyDraft(),
      tiagoSiteMessage,
      availableCatalog,
      null,
      unavailableCatalog
    );
    expect(transition.draft.unresolved).toEqual([]);
    expect(transition.draft.stage).toBe('awaiting_address');
    expect(transition.draft.deliveryKind).toBe('delivery');
    expect(transition.draft.items).toHaveLength(2);
    expect(transition.draft.total).toBe(30);
    expect(transition.reply).toContain(
      'Combo 4 Empanadas + Cheesecake de Frutas Vermelhas'
    );
  });

  it('does not treat Fabricio wa.me opening greeting "Olá, quero fazer um pedido na La Empanadas." as unresolved items', () => {
    const greeting = 'Olá, quero fazer um pedido na La Empanadas.';
    expect(hasOrderIntent(greeting)).toBe(false);

    const parsed = parseCatalogOrder(greeting, fullCatalog());
    expect(parsed.hasItems).toBe(false);
    expect(parsed.unresolved).toEqual([]);

    const step1 = advanceOrderDraft(emptyDraft(), greeting, fullCatalog());
    expect(step1.draft.unresolved).toEqual([]);
    expect(step1.draft.stage).toBe('collecting');

    const step2 = advanceOrderDraft(
      step1.draft,
      '2 de atum\n2 queijo com cebola caramelizada',
      fullCatalog()
    );
    expect(step2.draft.unresolved).toEqual([]);
    expect(step2.draft.stage).toBe('awaiting_address');
    expect(step2.draft.total).toBe(56);
  });

  it('grounds Meta Catalog SKUs (empcalabresa, empchocolate) even when Meta omits item name', () => {
    const catalog = fullCatalog();
    const grounded = groundCatalogOrder(
      [
        { retailer_id: 'empcalabresa', quantity: 1, unit_price: 14 },
        { retailer_id: 'empchocolate', quantity: 1, unit_price: 14 },
      ],
      catalog
    );
    expect(grounded.items).toEqual([
      expect.objectContaining({
        id: 'empcalabresa',
        title: 'Empanada de Calabresa com Cream Cheese',
        unitPrice: 14,
      }),
      expect.objectContaining({
        id: 'empchocolate',
        title: 'Empanada de Chocolate ao Leite com Morango',
        unitPrice: 16.9,
      }),
    ]);
    expect(grounded.total).toBe(30.9);
  });

  it('keeps initial greeting clean (no upfront payment/card-machine lecture) and reserves structured payment notice for order closing', () => {
    expect(TEMPLATE_ATENDIMENTO_CARDAPIO).not.toContain('Mercado Pago');
    expect(TEMPLATE_ATENDIMENTO_CARDAPIO).not.toContain('maquininha');

    const catalog = fullCatalog();
    const opening = advanceOrderDraft(
      emptyDraft(),
      'Olá, quero fazer um pedido na La Empanadas.',
      catalog
    );
    expect(opening.reply).not.toContain('Mercado Pago');
    expect(opening.reply).not.toContain('maquininha');
  });

  it('handles Felipe Patricio real Dec 6 flow: opening + "Queria um combo de 4 empanadas" + paused flavor recovery + apt/torre/CEP address + structured closing payment', () => {
    const availableCatalog = fullCatalog().filter(
      (item) => item.id !== 'emp_hamburguer'
    );
    const unavailableCatalog = fullCatalog().filter(
      (item) => item.id === 'emp_hamburguer'
    );

    // 1. Opening question ("Olá, quero fazer um pedido na La Empanadas, vocês estão abertos agora?")
    const openingMsg =
      'Olá, quero fazer um pedido na La Empanadas, vocês estão abertos agora?';
    expect(hasOrderIntent(openingMsg)).toBe(false);
    const fast = checkZeroTokenMatch(openingMsg);
    expect(fast.matched).toBe(true);
    expect(fast.response).toBe(TEMPLATE_ATENDIMENTO_CARDAPIO);

    const step1 = advanceOrderDraft(
      emptyDraft(),
      openingMsg,
      availableCatalog,
      null,
      unavailableCatalog
    );
    expect(step1.draft.stage).toBe('collecting');
    expect(step1.draft.unresolved).toEqual([]);

    // 2. Combo request ("Queria um combo de 4 empanadas") resumes bot & asks for 4 flavors
    const comboMsg = 'Queria um combo de 4 empanadas';
    expect(hasValidatedQuantifiedOrderIntent(comboMsg, availableCatalog)).toBe(
      true
    );
    const step2 = advanceOrderDraft(
      step1.draft,
      comboMsg,
      availableCatalog,
      null,
      unavailableCatalog
    );
    expect(step2.draft.stage).toBe('collecting');
    expect(step2.draft.unresolved).toEqual([]);
    expect(step2.draft.total).toBe(52.9);
    expect(step2.reply).toContain('4 sabores');

    // 3. Customer picks 2 carne (paused!), 1 frango, 1 ricota -> warns about carne, keeps R$ 52,90, asks remaining 2 flavors
    const step3 = advanceOrderDraft(
      step2.draft,
      'Duas de carne, uma de frango com espinafre e cheddar e uma de ricota, espinafre e tomate seco.',
      availableCatalog,
      null,
      unavailableCatalog
    );
    expect(step3.draft.stage).toBe('collecting');
    expect(step3.draft.unresolved).toEqual([]);
    expect(step3.draft.total).toBe(52.9);
    expect(step3.reply).toContain('Empanada de Carne com Ovos');
    expect(step3.reply).toContain('2 sabores');

    // 4. Customer completes remaining 2 flavors -> advances to awaiting_address with R$ 52,90
    const step4 = advanceOrderDraft(
      step3.draft,
      'Duas de calabresa',
      availableCatalog,
      null,
      unavailableCatalog
    );
    expect(step4.draft.stage).toBe('awaiting_address');
    expect(step4.draft.total).toBe(52.9);
    expect(step4.draft.items).toHaveLength(1);
    expect(step4.draft.items[0].notes).toContain('Sabores do combo:');

    // 5. Customer sends real condo address with "apt 48 torre 4. Cep 09080-501" -> structured payment block shown ONLY now!
    const step5 = advanceOrderDraft(
      step4.draft,
      'Av industrial, 1600 apt 48 torre 4. Cep 09080-501',
      availableCatalog,
      null,
      unavailableCatalog
    );
    expect(step5.draft.unresolved).toEqual([]);
    expect(step5.draft.stage).toBe('awaiting_confirmation');
    expect(step5.draft.total).toBe(52.9);
    expect(step5.reply).toContain('Entrega: *GRÁTIS*');
    expect(step5.reply).toContain('Link Seguro Mercado Pago');
    expect(step5.reply).toContain('11 952906285');
    expect(step5.reply).toContain('não leva maquininha');
    expect(step5.reply).toContain('CONFIRMO O PEDIDO');
  });

  it('handles Rafael Leandro Iafelix real Dec 6 opening ("Posso fazer um pedido por aqui?") and "Incorreto" reset without tripling items', () => {
    const catalog = fullCatalog();
    const rafaelOpening = 'Olá, boa noite!\nPosso fazer um pedido por aqui?';
    expect(hasOrderIntent(rafaelOpening)).toBe(false);
    expect(checkZeroTokenMatch(rafaelOpening).matched).toBe(true);

    const step1 = advanceOrderDraft(emptyDraft(), rafaelOpening, catalog);
    expect(step1.draft.stage).toBe('collecting');
    expect(step1.draft.unresolved).toEqual([]);

    // Even if a legacy conversation had a stale empty needs_human draft, valid items clean it up
    const staleEmpty: OrderDraft = {
      id: 'stale-1',
      version: 1,
      stage: 'needs_human',
      total: 0,
      items: [],
      unresolved: ['Olá, boa noite!\nPosso fazer', 'um pedido por aqui?'],
    };
    const recovered = advanceOrderDraft(
      staleEmpty,
      '2 de calabresa e 2 de palmito',
      catalog
    );
    expect(recovered.draft.unresolved).toEqual([]);
    expect(recovered.draft.stage).toBe('awaiting_address');
    expect(recovered.draft.total).toBe(56);

    // Saying "Incorreto" resets uncharged draft cleanly instead of stacking duplicates
    const reset = advanceOrderDraft(recovered.draft, 'Incorreto', catalog);
    expect(reset.draft.items).toEqual([]);
    expect(reset.draft.stage).toBe('collecting');
    expect(reset.draft.total).toBe(0);
  });
});
