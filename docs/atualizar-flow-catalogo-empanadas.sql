-- ============================================================================
-- Atualização do Flow de Catálogo Meta (PEDIDO_EMPANADAS_FLOW oficial)
-- Substitui os nós legados (ask_name / confirm_cartao_delivery / Pix placeholder
-- sem create_order_deal) do flow da052d93-5824-4d2e-a284-7db06f430357 pelos 19
-- nós oficiais validados do código (src/lib/flows/pedido-empanadas-flow.ts).
-- ============================================================================

BEGIN;

DELETE FROM public.flow_nodes
WHERE flow_id = 'da052d93-5824-4d2e-a284-7db06f430357';

INSERT INTO public.flow_nodes (flow_id, node_key, node_type, config)
VALUES
  ('da052d93-5824-4d2e-a284-7db06f430357', 'start', 'start', '{"next_node_key":"pedido_recebido"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'pedido_recebido', 'send_buttons', '{"text":"🫔 *Pedido recebido!* ({{vars.total_formatado}})\n{{vars.itens_lista}}\n\nComo prefere receber?","buttons":[{"reply_id":"delivery","title":"🛵 Delivery","next_node_key":"set_delivery"},{"reply_id":"retirada","title":"🛍️ Retirar na loja","next_node_key":"set_retirada"}]}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'set_delivery', 'set_var', '{"var_key":"tipo_entrega","value":"delivery","next_node_key":"tem_endereco_salvo"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'tem_endereco_salvo', 'condition', '{"subject":"var","subject_key":"ultimo_endereco","operator":"present","true_next":"ask_mesmo_endereco","false_next":"ask_endereco"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'ask_mesmo_endereco', 'send_buttons', '{"text":"📍 Entregar no endereço cadastrado?\n_{{vars.ultimo_endereco}}_","buttons":[{"reply_id":"mesmo_endereco","title":"✅ Confirmar","next_node_key":"usar_ultimo_endereco"},{"reply_id":"outro_endereco","title":"✏️ Outro endereço","next_node_key":"ask_endereco"}]}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'usar_ultimo_endereco', 'set_var', '{"var_key":"endereco","value":"{{vars.ultimo_endereco}}","next_node_key":"confirmar_delivery"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'ask_endereco', 'collect_input', '{"prompt_text":"📍 Por favor, digite seu endereço de entrega (Rua, Número e Bairro):","var_key":"endereco","next_node_key":"confirmar_delivery"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'confirmar_delivery', 'send_buttons', '{"text":"Confira seu pedido antes do pagamento:\n{{vars.itens_lista}}\n🚚 Entrega: *GRÁTIS*\nTotal: {{vars.total_formatado}}\nEntrega: {{vars.endereco}}\nObservações: {{vars.observacoes}}\n\n💳 *Pagamento do Delivery:*\n• *Link Seguro Mercado Pago* (Cartão ou Pix Copia e Cola)\n• *Ou Chave Pix:* *11 952906285* (Banco iFood)\n_Nosso entregador apenas realiza a entrega e não leva maquininha._\n\nConfirmar?","buttons":[{"reply_id":"confirmar_pedido","title":"Confirmar pedido","next_node_key":"set_confirmado_delivery"},{"reply_id":"corrigir_pedido","title":"Corrigir pedido","next_node_key":"handoff_correcao"}]}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'set_confirmado_delivery', 'set_var', '{"var_key":"pedido_confirmado","value":"true","next_node_key":"gerar_pagamento"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'confirmar_retirada', 'send_buttons', '{"text":"Confira seu pedido:\n{{vars.itens_lista}}\nTotal: {{vars.total_formatado}}\nRetirada na loja — pagamento na retirada.\nObservações: {{vars.observacoes}}\nConfirmar?","buttons":[{"reply_id":"confirmar_pedido","title":"Confirmar pedido","next_node_key":"set_confirmado_retirada"},{"reply_id":"corrigir_pedido","title":"Corrigir pedido","next_node_key":"handoff_correcao"}]}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'set_confirmado_retirada', 'set_var', '{"var_key":"pedido_confirmado","value":"true","next_node_key":"registrar_retirada"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'handoff_correcao', 'handoff', '{"note":"Revisar pedido antes de cobrar: {{vars.itens_texto}} | Observações: {{vars.observacoes}} | Endereço: {{vars.endereco}}"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'gerar_pagamento', 'custom_action', '{"action":"create_order_deal","next_node_key":"link_pagamento"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'link_pagamento', 'send_message', '{"text":"🫔 *Pedido confirmado!*\n{{vars.itens_lista}}\nTotal: {{vars.total_formatado}}\nEntrega: {{vars.endereco}}\nObservações: {{vars.observacoes}}\n\nPague com Pix ou cartão pelo botão abaixo. Após a aprovação, seu pedido entra em preparo.","next_node_key":"handoff_delivery"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'handoff_delivery', 'handoff', '{"note":"🛵 Pedido DELIVERY (aguardando pagamento online) — Cliente: {{vars.nome}} | Total: {{vars.total_formatado}} | Endereço: {{vars.endereco}}"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'set_retirada', 'set_var', '{"var_key":"tipo_entrega","value":"retirada","next_node_key":"confirmar_retirada"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'registrar_retirada', 'custom_action', '{"action":"create_order_deal","next_node_key":"confirm_retirada"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'confirm_retirada', 'send_message', '{"text":"✅ *Pedido confirmado!*\n\n📍 Retire na *Rua Marina, 474 - Campestre, Santo André*\n⏱️ Fica pronto em 20-30 minutos\n💵 Pagamento na retirada: *{{vars.total_formatado}}*","next_node_key":"handoff_retirada"}'::jsonb),
  ('da052d93-5824-4d2e-a284-7db06f430357', 'handoff_retirada', 'handoff', '{"note":"🛍️ Pedido RETIRADA (pagar na loja) — Cliente: {{vars.nome}} | Total: {{vars.total_formatado}}"}'::jsonb);

UPDATE public.flows
SET
  name = 'Pedido de Empanadas — Catálogo Meta',
  description = 'Dispara quando o cliente envia a sacola do catálogo. Delivery: pede o endereço e envia o link do Mercado Pago. Retirada: confirma com pagamento na loja.',
  entry_node_id = 'start',
  status = 'active',
  updated_at = now()
WHERE id = 'da052d93-5824-4d2e-a284-7db06f430357';

COMMIT;
