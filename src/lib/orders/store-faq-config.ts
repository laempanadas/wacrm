/** Informação aprovada pela loja. Preencha null somente após confirmar a política.
 * Não adicionar prazos, horários ou aceitação de benefícios por suposição.
 */
export interface StoreFaqConfig {
  prazo: string | null;
  taxa_entrega: string | null;
  horario: string | null;
  como_pagar: string | null;
  formas_pagamento: string | null;
  pagar_na_entrega: string | null;
  pluxee: string | null;
}

export const STORE_FAQ: Readonly<StoreFaqConfig> = Object.freeze({
  prazo: null,
  taxa_entrega: 'A entrega é GRÁTIS, sem taxa adicional e sem valor mínimo.',
  horario: null,
  como_pagar:
    'O pagamento do delivery é antecipado e 100% seguro pelo link oficial do Mercado Pago (aceita Cartão de Crédito ou Pix Copia e Cola) ou via Pix direto (chave celular 11 952906285 — Banco iFood, enviando o comprovante aqui). Nosso entregador apenas realiza a entrega e não leva maquininha. O link gerado não significa que o pagamento já foi aprovado.',
  formas_pagamento: null,
  pagar_na_entrega: null,
  pluxee: null,
});

export const STORE_FAQ_UNCONFIRMED =
  'Vou confirmar essa informação com a equipe. Um atendente vai te responder.';
