/**
 * delivery-templates.ts
 *
 * Módulo de templates padronizados e condensados para otimizar custos com Meta WhatsApp.
 * Implementa a estratégia CONDENSAÇÃO DE MENSAGENS:
 * - Máximo 2 mensagens por pedido
 * - Templates enxutos e diretos
 * - Links únicos para reduzir fragmentação
 *
 * Integra com a estratégia de Cost-Cap da Meta:
 * - Evita multi-part messages
 * - Agrupa informações essenciais
 * - Respeita limites de auto-reply
 */

/**
 * Chave Pix oficial da loja para clientes que preferem pagar via Pix sem abrir link externo.
 */
export const STORE_PIX_KEY =
  process.env.NEXT_PUBLIC_STORE_PIX_KEY?.trim() || '11 952906285';
export const STORE_PIX_HOLDER =
  process.env.NEXT_PUBLIC_STORE_PIX_HOLDER?.trim() ||
  'Banco iFood — La Empanadas';

/**
 * Endereço físico oficial para retirada no balcão (alinhado com laempanadas.com.br).
 */
export const STORE_PICKUP_ADDRESS =
  process.env.NEXT_PUBLIC_STORE_PICKUP_ADDRESS?.trim() ||
  'Rua Marina, 474 - Campestre, Santo André';

/**
 * Aviso curto e transparente sobre a política de pagamento no delivery.
 */
export const DELIVERY_PAYMENT_POLICY_SHORT =
  '🔒 *Pagamento Delivery:* antecipado com 100% de segurança pelo *Mercado Pago* (Cartão ou Pix Copia e Cola) ou *Pix direto* — nosso entregador parceiro apenas realiza a entrega e não leva maquininha.';

/**
 * Bloco estruturado exibido APENAS no fechamento do pedido (após itens + endereço),
 * nunca na saudação inicial.
 */
export const DELIVERY_PAYMENT_CONFIRMATION_BLOCK =
  `💳 *Pagamento do Delivery (após confirmarmos os sabores na cozinha):*\n` +
  `• *Link Seguro Mercado Pago* (Cartão de Crédito ou Pix Copia e Cola)\n` +
  `• *Ou Chave Pix Direta:* *${STORE_PIX_KEY}* (${STORE_PIX_HOLDER})\n` +
  `_Nosso entregador parceiro apenas realiza a entrega e não leva maquininha._`;

/**
 * Monta o texto acolhedor e seguro para cobrança de pedidos confirmados pela cozinha.
 * Compatível com botão interativo CTA do WhatsApp (sem URL crua no corpo e <= 1024 caracteres).
 */
export function buildSafePaymentMessageBody(args: {
  header?: string;
  orderLabel?: string;
  itemsSummary?: string;
  totalFormatted: string;
  deliveryKind?: 'delivery' | 'retirada';
  deliveryAddress?: string;
  observations?: string;
}): string {
  const lines: string[] = [
    args.header ?? '✅ *Sabores confirmados pela cozinha!*',
  ];
  if (args.orderLabel) {
    lines.push(args.orderLabel);
  }
  if (args.itemsSummary?.trim()) {
    lines.push(args.itemsSummary.trim());
  }
  if (args.deliveryKind === 'retirada') {
    lines.push(`🛍️ *Modalidade:* Retirada na loja (${STORE_PICKUP_ADDRESS})`);
  } else {
    lines.push('🚚 *Entrega:* GRÁTIS');
    if (args.deliveryAddress?.trim()) {
      lines.push(`📍 *Endereço:* ${args.deliveryAddress.trim()}`);
    }
  }
  if (
    args.observations?.trim() &&
    args.observations.trim().toLowerCase() !== 'nenhuma'
  ) {
    lines.push(`📝 *Obs.:* ${args.observations.trim()}`);
  }
  lines.push(`💵 *Total: ${args.totalFormatted}*`);
  lines.push('');
  lines.push(
    '🔒 *Pague com segurança pelo Mercado Pago* no botão abaixo (*Cartão de Crédito* ou escolha *Pix* no checkout para o *Pix Copia e Cola*).'
  );
  lines.push('');
  lines.push(
    `💠 *Prefere Pix sem abrir link?* Chave Pix (Celular): *${STORE_PIX_KEY}* (${STORE_PIX_HOLDER}) — envie o comprovante aqui no chat.`
  );
  if (args.deliveryKind !== 'retirada') {
    lines.push(
      '⚠️ _Nosso entregador apenas realiza a entrega (não leva maquininha). Assim que o pagamento for confirmado, iniciamos o preparo!_'
    );
  }
  return lines.join('\n');
}

/**
 * Template para saudação inicial com link de cardápio.
 * Usado no fast-path para atender pedidos de cardápio/menu.
 */
export const TEMPLATE_ATENDIMENTO_CARDAPIO = `🥟 *La Empanadas Argentinas*

Estamos atendendo! Faça seu pedido direto pelo nosso cardápio:
👉 https://www.laempanadas.com.br/

Ou nos envie os sabores e quantidades por aqui que já montamos e calculamos seu pedido! 😊`;

/**
 * Template para confirmação de pagamento e entrada do pedido na cozinha.
 * Trigger: Mercado Pago aprovado / Deal movido para estágio "Na Cozinha"
 */
export const TEMPLATE_PEDIDO_NA_COZINHA = `✅ *Pagamento Confirmado!*

🥟 Seu pedido já está no forno sendo preparado com muito carinho.
Em breve avisamos quando o entregador sair!`;

/**
 * Template para notificação de saída do entregador.
 * Trigger: Deal movido para "Pronto para Entrega" ou "Saiu para Entrega"
 */
export const TEMPLATE_SAIU_ENTREGA = `🛵💨 *Pedido a Caminho!*

Seu pedido acabou de sair com o entregador e logo chega aí quentinho.
Bom apetite!`;

/**
 * Template de fallback quando o bot atinge limite de mensagens automáticas.
 * Envia apenas o link do cardápio sem consumir mais tokens.
 * Trigger: autoReplyMaxPerConversation atingido
 */
export const TEMPLATE_LIMIT_REACHED = `👋 Obrigado por nos contactar!

Visite nosso cardápio: https://www.laempanadas.com.br/

Um agente responderá em breve. 🥟`;

/**
 * Template para respostas sobre horário de funcionamento.
 * Usado no fast-path para economizar tokens em perguntas frequentes.
 */
export const TEMPLATE_HORARIO_FUNCIONAMENTO = `🕐 *Horário de Funcionamento:*

⏰ Segunda a Domingo
📍 19h às 00h (meia-noite)

Você pode fazer seu pedido agora! 🥟`;

/**
 * Template para respostas sobre formas de pagamento.
 * Usado no fast-path para economizar tokens.
 */
export const TEMPLATE_FORMAS_PAGAMENTO = `💳 *Formas de Pagamento Seguras (Delivery):*

🔒 *Link Oficial Mercado Pago* — pague com total segurança no *Cartão de Crédito* ou *Pix Copia e Cola*
✅ *Pix Direto* (aprovação imediata — chave celular *${STORE_PIX_KEY}*, caso prefira não abrir link)

⚠️ *Importante:* Nosso entregador parceiro apenas entrega o pedido e *não leva maquininha*. Assim que a cozinha confirmar a disponibilidade dos sabores escolhidos, enviamos o pagamento seguro para você! 🥟`;

/**
 * Tipagem para templates de delivery.
 * Garante que todos os templates seguem a mesma estrutura.
 */
export type DeliveryTemplate = typeof TEMPLATE_ATENDIMENTO_CARDAPIO;

/**
 * Todos os templates disponíveis mapeados por chave.
 */
export const DELIVERY_TEMPLATES = {
  cardapio: TEMPLATE_ATENDIMENTO_CARDAPIO,
  pedido_na_cozinha: TEMPLATE_PEDIDO_NA_COZINHA,
  saiu_entrega: TEMPLATE_SAIU_ENTREGA,
  limit_reached: TEMPLATE_LIMIT_REACHED,
  horario: TEMPLATE_HORARIO_FUNCIONAMENTO,
  pagamento: TEMPLATE_FORMAS_PAGAMENTO,
} as const;

export type TemplateKey = keyof typeof DELIVERY_TEMPLATES;

/**
 * Função auxiliar para obter um template pelo nome.
 * Facilita extensibilidade futura (carregar de DB).
 */
export function getTemplate(key: TemplateKey): string {
  return DELIVERY_TEMPLATES[key];
}

/**
 * Valida se uma chave é um template válido.
 */
export function isValidTemplateKey(key: string): key is TemplateKey {
  return key in DELIVERY_TEMPLATES;
}
