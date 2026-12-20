# Integração em Tempo Real do Site (`laempanadas.com.br`) com o CRM

Verificamos diretamente no ar que `https://www.laempanadas.com.br/assets/js/script.js` ainda estava lendo o arquivo estático local `/assets/js/cardapio.json`, motivo pelo qual pausas feitas no CRM não apareciam no site.

O arquivo pronto em `docs/site-laempanadas/assets/js/script.js` é uma atualização **drop-in (100% compatível)** do `assets/js/script.js` atual do site, mantendo todo o layout, SEO, Google Places / ViaCEP, Meta Pixel e combos, e adicionando:

1. **Consumo em tempo real de `https://wacrm-eta-ten.vercel.app/api/public/cardapio`** (com fallback automático para `/assets/js/cardapio.json` caso a rede oscile e atualização automática quando o cliente volta para a aba do navegador).
2. **Pausa Global da Loja (`lojaAberta: false`)**:
   - Muda o selo do topo para **"Pausado no momento"**;
   - Exibe um aviso claro acima do cardápio com o motivo configurado no CRM (`motivoPausa`);
   - Bloqueia todos os botões de compra (`Pedidos pausados`) e impede envio de novos pedidos pelo modal.
3. **Pausa por Produto ou Categoria (`disponivel: false`)**:
   - Marca automaticamente os produtos pausados como **"Esgotado hoje"**;
   - Remove itens pausados de sacolas antigas salvas no `localStorage`, do seletor de sabores dos Combos, dos atalhos do topo e do upsell do carrinho.
4. **Novos Produtos, Preços e Fotos**:
   - Atualiza preços/descrições/fotos nos cards existentes e injeta automaticamente na seção correta qualquer novo sabor ou combo criado em `/cardapio`.

## Como publicar no repositório do site (`laempanadas.com.br`)

Substitua o arquivo `assets/js/script.js` do repositório do site pelo conteúdo de:

- `docs/site-laempanadas/assets/js/script.js`

E faça o deploy normal do site. Nenhuma alteração no `index.html` ou no CSS é necessária.
