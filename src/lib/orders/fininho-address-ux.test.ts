import { describe, expect, it } from 'vitest';
import { advanceOrderDraft, type OrderDraft } from './order-draft';
import { STORE_PICKUP_ADDRESS } from './delivery-templates';
import { checkZeroTokenMatch } from '@/lib/ai/fast-path';

const catalog = [
  {
    id: 'emp-queijo',
    nome: 'Empanada de Queijo, Tomate, Manjericão e Orégano',
    preco: 14,
    aliases: ['queijo', 'queijo com tomate'],
  },
  {
    id: 'emp-hamb',
    nome: 'Empanada Hamburguer',
    preco: 14,
    aliases: ['hamburguer', 'empanada hamburguer'],
  },
  {
    id: 'emp-frango',
    nome: 'Empanada de Frango com Espinafre e Cheddar',
    preco: 14,
    aliases: ['frango', 'frango com cheddar'],
  },
];

const emptyDraft = (): OrderDraft => ({
  id: 'draft-fininho',
  version: 0,
  stage: 'collecting',
  total: 0,
  items: [],
  unresolved: [],
});

describe('Fininho conversation UX & progressive address collection regressions', () => {
  it('never mixes Av. Industrial or any street address into the initial Entrega vs Retirada prompt', () => {
    const step1 = advanceOrderDraft(
      emptyDraft(),
      '2 queijo\n1 Hambúrguer\n1 frango',
      catalog
    );

    expect(step1.draft.stage).toBe('awaiting_address');
    expect(step1.draft.total).toBe(56);
    expect(step1.reply).toContain('Total: R$ 56,00');
    expect(step1.reply).toContain('ENTREGA');
    expect(step1.reply).toContain('RETIRADA');
    expect(step1.reply).not.toMatch(/Industrial/i);
    expect(step1.reply).not.toMatch(/Marina,\s*474/i);
  });

  it('shows the official Rua Marina, 474 pickup address only after the customer chooses RETIRADA', () => {
    const step1 = advanceOrderDraft(emptyDraft(), '2 queijo', catalog);
    const step2 = advanceOrderDraft(step1.draft, 'Retirada', catalog);

    expect(step2.draft.stage).toBe('awaiting_confirmation');
    expect(step2.draft.deliveryKind).toBe('retirada');
    expect(step2.reply).toContain(STORE_PICKUP_ADDRESS);
    expect(step2.reply).toContain('Rua Marina, 474');
    expect(step2.reply).not.toMatch(/Industrial/i);
  });

  it('acknowledges partial street+number ("Rua Gustavo Teixeira 74"), asks only for bairro, and merges "Campestre" on next turn', () => {
    const step1 = advanceOrderDraft(
      emptyDraft(),
      '2 queijo\n1 Hambúrguer\n1 frango',
      catalog
    );
    const step2 = advanceOrderDraft(step1.draft, 'Entrega', catalog);
    expect(step2.draft.stage).toBe('awaiting_address');
    expect(step2.draft.deliveryKind).toBe('delivery');

    // Fininho sends street + house number without neighborhood
    const step3 = advanceOrderDraft(
      step2.draft,
      'Rua Gustavo Teixeira 74',
      catalog
    );
    expect(step3.draft.stage).toBe('awaiting_address');
    expect(step3.draft.deliveryAddress).toBe('Rua Gustavo Teixeira 74');
    // Must NOT repeat the identical generic message from step2!
    expect(step3.reply).not.toBe(step2.reply);
    expect(step3.reply).toContain('Rua Gustavo Teixeira, 74');
    expect(step3.reply.toLowerCase()).toContain('bairro');

    // Fininho replies with just the missing neighborhood ("Campestre")
    const step4 = advanceOrderDraft(step3.draft, 'Campestre', catalog);
    expect(step4.draft.unresolved).toEqual([]);
    expect(step4.draft.stage).toBe('awaiting_confirmation');
    expect(step4.draft.deliveryAddress).toBe(
      'Rua Gustavo Teixeira 74 - Campestre'
    );
    expect(step4.reply).toContain('CONFIRMO O PEDIDO');
  });

  it('merges neighborhood with complement ("Bairro Campestre, casa") onto partial street+number without falling into needs_human', () => {
    const step1 = advanceOrderDraft(emptyDraft(), '2 frango', catalog);

    const step2 = advanceOrderDraft(
      step1.draft,
      'Rua Gustavo Teixeira, 74',
      catalog
    );
    expect(step2.draft.stage).toBe('awaiting_address');
    expect(step2.draft.unresolved).toEqual([]);
    expect(step2.reply).toContain('Rua Gustavo Teixeira, 74');
    expect(step2.reply.toLowerCase()).toContain('bairro');

    const step3 = advanceOrderDraft(
      step2.draft,
      'Bairro Campestre, casa',
      catalog
    );
    expect(step3.draft.stage).toBe('awaiting_confirmation');
    expect(step3.draft.unresolved).toEqual([]);
    expect(step3.draft.deliveryAddress).toContain('Rua Gustavo Teixeira');
    expect(step3.draft.deliveryAddress).toContain('74');
    expect(step3.draft.deliveryAddress).toContain('Campestre');
  });

  it('never mistakes conversational closing, payment questions or kitchen notes for a missing neighborhood', () => {
    const step1 = advanceOrderDraft(emptyDraft(), '2 frango', catalog);
    const step2 = advanceOrderDraft(
      step1.draft,
      'Rua Gustavo Teixeira 74',
      catalog
    );

    const closingAttempt = advanceOrderDraft(step2.draft, 'pode fechar', catalog);
    expect(closingAttempt.draft.stage).toBe('awaiting_address');
    expect(closingAttempt.checkout).toBe(false);

    const kitchenNoteAttempt = advanceOrderDraft(
      step2.draft,
      'sem cebola por favor',
      catalog
    );
    expect(kitchenNoteAttempt.draft.stage).toBe('needs_human');
    expect(kitchenNoteAttempt.checkout).toBe(false);
  });

  it('matches natural Brazilian follow-up greetings like "Tb com vcs" and "Opa, tudo bem?" in fast-path', () => {
    expect(checkZeroTokenMatch('Tb com vcs').matched).toBe(true);
    expect(checkZeroTokenMatch('Tudo bem com vocês?').matched).toBe(true);
    expect(checkZeroTokenMatch('Opa, td bem?').matched).toBe(true);
  });
});
