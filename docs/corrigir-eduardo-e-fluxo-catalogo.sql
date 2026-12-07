-- ============================================================
-- Correção imediata no Supabase (executar no SQL Editor):
-- 1. Marca o pedido devolvido do Eduardo (R$ 102,00) como Cancelado/Perdido
-- 2. Atualiza os nós legados (agosto/2026) do fluxo "Pedido de empanadas"
--    para o fluxo oficial com validação de catálogo e pagamento seguro
--    Mercado Pago + Pix (sem "cartão na entrega" nem chave fictícia).
-- ============================================================

BEGIN;

-- 1) Corrigir Deal e Order do Eduardo (05/12)
UPDATE public.deals
SET
  stage_id = '66f74718-1535-4fcc-b7ef-894f4ce643f5', -- Cancelado
  status = 'lost',
  notes = COALESCE(notes, '') || E'\n[Cancelado] Pedido retornou: cliente recusou pagamento na entrega.',
  updated_at = NOW()
WHERE id = '00a25bb8-314f-40d3-9a63-7c7df7239b5f';

UPDATE public.orders
SET
  status = 'cancelled',
  expired_at = NOW()
WHERE id = '1f3c9f17-da06-4abd-a7b9-b7decb7274d1';

-- 2) Atualizar flow_nodes do fluxo ativo do Catálogo Meta (da052d93-5824-4d2e-a284-7db06f430357)
DELETE FROM public.flow_nodes
WHERE flow_id = 'da052d93-5824-4d2e-a284-7db06f430357';

INSERT INTO public.flow_nodes (flow_id, node_key, node_type, config, position_x, position_y)
VALUES
  ('da052d93-5824-4d2e-a284-7db06f430357', 'start', 'start', '{"next_node_key":"pedido_recebido"}'::jsonb, 450, 0),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'pedido_recebido', 'send_buttons', '{"text":"🫔 *Pedido recebido!* ({{vars.total_formatado}})\n{{vars.itens_lista}}\n\nComo prefere receber?","buttons":[{"reply_id":"delivery","title":"🛵 Delivery","next_node_key":"set_delivery"},{"reply_id":"retirada","title":"🛍️ Retirar na loja","next_node_key":"set_retirada"}]}'::jsonb, 450, 170),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'set_delivery', 'set_var', '{"var_key":"tipo_entrega","value":"delivery","next_node_key":"tem_endereco_salvo"}'::jsonb, 650, 340),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'tem_endereco_salvo', 'condition', '{"subject":"var","subject_key":"ultimo_endereco","operator":"present","true_next":"ask_mesmo_endereco","false_next":"ask_endereco"}'::jsonb, 650, 510),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'ask_mesmo_endereco', 'send_buttons', '{"text":"📍 Entregar no endereço cadastrado?\n_{{vars.ultimo_endereco}}_","buttons":[{"reply_id":"mesmo_endereco","title":"✅ Confirmar","next_node_key":"usar_ultimo_endereco"},{"reply_id":"outro_endereco","title":"✏️ Outro endereço","next_node_key":"ask_endereco"}]}'::jsonb, 500, 680),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'usar_ultimo_endereco', 'set_var', '{"var_key":"endereco","value":"{{vars.ultimo_endereco}}","next_node_key":"confirmar_delivery"}'::jsonb, 500, 850),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'ask_endereco', 'collect_input', '{"prompt_text":"📍 Por favor, digite seu endereço de entrega (Rua, Número e Bairro):","var_key":"endereco","next_node_key":"confirmar_delivery"}'::jsonb, 800, 680),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'confirmar_delivery', 'send_buttons', '{"text":"Confira seu pedido antes do pagamento:\n{{vars.itens_lista}}\n🚚 Entrega: *GRÁTIS*\nTotal: {{vars.total_formatado}}\nEntrega: {{vars.endereco}}\nObservações: {{vars.observacoes}}\n\n💳 *Pagamento do Delivery:*\n• *Link Seguro Mercado Pago* (Cartão ou Pix Copia e Cola)\n• *Ou Chave Pix:* *11 952906285* (Banco iFood)\n_Nosso entregador apenas realiza a entrega e não leva maquininha._\n\nConfirmar?","buttons":[{"reply_id":"confirmar_pedido","title":"Confirmar pedido","next_node_key":"set_confirmado_delivery"},{"reply_id":"corrigir_pedido","title":"Corrigir pedido","next_node_key":"handoff_correcao"}]}'::jsonb, 650, 1020),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'set_confirmado_delivery', 'set_var', '{"var_key":"pedido_confirmado","value":"true","next_node_key":"gerar_pagamento"}'::jsonb, 650, 1190),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'gerar_pagamento', 'custom_action', '{"action":"create_order_deal","next_node_key":"link_pagamento"}'::jsonb, 650, 1360),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'link_pagamento', 'send_message', '{"text":"🫔 *Pedido confirmado!*\n{{vars.itens_lista}}\nTotal: {{vars.total_formatado}}\nEntrega: {{vars.endereco}}\nObservações: {{vars.observacoes}}\n\nPague com Pix ou cartão pelo botão abaixo. Após a aprovação, seu pedido entra em preparo.","next_node_key":"handoff_delivery"}'::jsonb, 650, 1530),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'handoff_delivery', 'handoff', '{"note":"🛵 Pedido DELIVERY (aguardando pagamento online) — Cliente: {{vars.nome}} | Total: {{vars.total_formatado}} | Endereço: {{vars.endereco}}"}'::jsonb, 650, 1700),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'set_retirada', 'set_var', '{"var_key":"tipo_entrega","value":"retirada","next_node_key":"confirmar_retirada"}'::jsonb, 250, 340),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'confirmar_retirada', 'send_buttons', '{"text":"Confira seu pedido:\n{{vars.itens_lista}}\nTotal: {{vars.total_formatado}}\nRetirada na loja — pagamento na retirada.\nObservações: {{vars.observacoes}}\nConfirmar?","buttons":[{"reply_id":"confirmar_pedido","title":"Confirmar pedido","next_node_key":"set_confirmado_retirada"},{"reply_id":"corrigir_pedido","title":"Corrigir pedido","next_node_key":"handoff_correcao"}]}'::jsonb, 250, 510),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'set_confirmado_retirada', 'set_var', '{"var_key":"pedido_confirmado","value":"true","next_node_key":"registrar_retirada"}'::jsonb, 250, 680),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'registrar_retirada', 'custom_action', '{"action":"create_order_deal","next_node_key":"confirm_retirada"}'::jsonb, 250, 850),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'confirm_retirada', 'send_message', '{"text":"✅ *Pedido confirmado!*\n\n📍 Retire na *Av. Industrial, 750*\n⏱️ Fica pronto em 20-30 minutos\n💵 Pagamento na retirada: *{{vars.total_formatado}}*","next_node_key":"handoff_retirada"}'::jsonb, 250, 1020),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'handoff_retirada', 'handoff', '{"note":"🛍️ Pedido RETIRADA (pagar na loja) — Cliente: {{vars.nome}} | Total: {{vars.total_formatado}}"}'::jsonb, 250, 1190),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'handoff_correcao', 'handoff', '{"note":"Revisar pedido antes de cobrar: {{vars.itens_texto}} | Observações: {{vars.observacoes}} | Endereço: {{vars.endereco}}"}'::jsonb, 450, 1190);

-- 3) Limpar rascunhos travados com saudações em "unresolved" (06/12: Felipe e Rafael)
DELETE FROM public.order_drafts
WHERE conversation_id IN (
  '06edd75d-fb45-4aa0-8651-64bac0d57d53',
  'f137936f-99cb-4797-99eb-d0fdc9cc076e'
)
AND COALESCE(state->>'stage', '') <> 'payment_created';

COMMIT;
