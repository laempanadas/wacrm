# Guia Prático — Estrutura de Ficha Técnica, CMV & Automação Hermes (La Empanadas)

Este guia documenta a estrutura completa das **27 Fichas Técnicas Oficiais** da La Empanadas integrada ao **Agente Hermes** e ao **DRE Multi-Canal (WhatsApp, Cardápio Próprio, iFood, Keeta e 99Food)**.

---

## 1. Como ativar as 27 Fichas Técnicas no banco (2 opções)

Como o banco de produção protege alterações diretas sem autorização administrativa, você pode ativar toda a estrutura agora mesmo de **duas formas equivalentes** (100% idempotentes — não apagam lançamentos do DRE e não sobrescrevem fichas que você já tenha editado):

### Opção A — Imediata (antes mesmo de novo deploy, via Supabase SQL Editor)
1. Abra o arquivo [`docs/montar-fichas-tecnicas-la-empanadas.sql`](./montar-fichas-tecnicas-la-empanadas.sql).
2. Copie todo o conteúdo, cole no **SQL Editor** do Supabase e clique em **Run**.
3. Pronto: os **9 itens avulsos** de mercado (*Monster, Bis, carvão, cerveja Amstel*, etc.) são arquivados da lista de receitas, as unidades `un → kg / l` são corrigidas, a sub-receita **`Massa Base de Empanada`** é criada e as **27 fichas técnicas** ficam ativas na hora.

### Opção B — Em 1 clique pelo Painel do CRM (após publicar o código)
1. Acesse **`Financeiro → Engenharia de Cardápio`**.
2. No topo, ao lado de `0 / 27 fichas ativas`, clique em **`Estruturar Fichas Padrão`**.
   *(Ou chame `POST /api/v1/finance/cost-sheets/bootstrap` usando a API Key do Hermes).*

---

## 2. Como a estrutura foi desenhada (3 camadas inteligentes)

### Camada 1 — Sub-receita `Massa Base de Empanada` (`7.000 g` / ~140 discos de `50 g`)
Em vez de repetir farinha, gordura, sal e vinagre em cada sabor, todas as **13 empanadas** puxam `50 g` da sub-receita **`Massa Base de Empanada`**:
- **5.000 g** de `farinha Nita pastel 5kg` *(preço real nota WMS: R$ 3,70/kg)*
- **750 g** de `gordura vegetal / margarina` *(`[REFERÊNCIA INICIAL]` R$ 16,90/kg)*
- **100 g** de `sal` *(preço real nota Sendas: R$ 3,89/kg)*
- **50 ml** de `vinagre` *(preço real nota Sendas: R$ 4,65/L)*
- **~1.100 ml** de água filtrada → **Rendimento total: `7.000 g`** (~**R$ 0,23 por disco de 50 g**).

> **Vantagem:** se você ajustar a receita da massa uma única vez em **`Financeiro → Insumos & Sub-receitas`**, todas as 13 empanadas e os 5 combos recalculam o CMV na mesma hora.

### Camada 2 — 13 Empanadas + 9 Bebidas/Vinhos vinculados a Insumos Reais
- **Empanadas (`technical_sheet`):** `50 g` de `Massa Base de Empanada` + **`~80 g` de recheio** conforme os ingredientes oficiais do cardápio + rateio de embalagem (`R$ 0,25` base + `R$ 0,15` extra delivery).
- **Bebidas e Vinhos (`resale`):** vinculados `1:1` ao insumo de revenda (`Coca-Cola Original 350ml`, `Coca-Cola Original 600ml`, `Vinho La Plata`, etc.). Quando o **Hermes** enviar uma nova nota da **SPAL / distribuidora**, o custo da bebida e do `Combo Coca-Cola` atualiza sozinho!

### Camada 3 — 5 Combos Dinâmicos (`combo`)
- Calculam automaticamente **`N × CMV Médio Simples das 12 Empanadas Ativas`** (`4x` ou `8x`) + **itens fixos**:
  - `combo_quatro` (*Combo 4 Empanadas*): `4x média` + `1x embalagem preta` *(nota Alcalima: R$ 1,00/un)*
  - `combo_coca` (*Combo Coca-Cola*): `4x média` + `1x Coca-Cola Original 600ml` + `1x embalagem preta`
  - `combo_familia` (*Combo Família 8 Empanadas*): `8x média` + `1x caixa retangular` *(nota Stillos: R$ 1,80/un)*
  - `combo_quatro_ovomaltine` / `combo_quatro_cheesecake` *(pausados)*: `4x média` + sobremesa + `1x embalagem preta`

---

## 3. O que conferir na Cozinha / Painel (Checklist rápido de 15 minutos)

### Passo 1 — Conferir os insumos marcados com `[REFERÊNCIA INICIAL]` ou peso de embalagem
Em **`Financeiro → Insumos & Sub-receitas`**, os preços de *mussarela (R$ 34,58/kg), calabresa (R$ 15,98/kg), acém (R$ 39,80/kg), ponta de peito (R$ 38,99/kg), farinha Nita (R$ 3,70/kg), embalagem preta (R$ 1,00/un) e caixa retangular (R$ 1,80/un)* **já vieram exatos das suas notas fiscais**. Confira apenas:
1. **Pesos estimados de embalagens fechadas da RARA / Sendas:**
   - `atum` (4 un por R$ 95,92 → estimado `2,0 kg` bruto c/ `85%` drenado: ajuste para o peso líquido real da lata/pouch que você compra);
   - `requeijão` (R$ 47,98 → estimado `1,8 kg`) e `requeijão cheddar` (R$ 24,90 → estimado `1,2 kg`);
   - `peito de frango` (R$ 37,04 → estimado `1,5 kg` c/ `80%` rendimento desfiado);
   - `ricota` (R$ 7,02 → estimado `0,400 kg`).
2. **Itens com `[REFERÊNCIA INICIAL]` (ainda sem nota detalhada item a item):**
   - `gordura vegetal / margarina`, `ovos`, `palmito pupunha picado`, `escarola`, `tomate seco`, `manjericão e orégano`, fardos de `Coca-Cola` e `Vinho La Plata`.

### Passo 2 — Validar na balança o peso do disco e da colher/porcionador de recheio
- Na estrutura padrão, cada empanada usa **`50 g` de massa** + **`75 g a 90 g` de recheio** (total cru ~`130 g`).
- Se o seu disco tiver outro peso (ex.: `45 g` ou `60 g`) ou algum sabor levar mais/menos queijo ou carne, clique no ícone de **lápis (`Editar`)** na aba **`Engenharia de Cardápio`** e altere apenas os gramas.

### Passo 3 — Preencher o Código PDV (`external_sku`) do iFood (opcional, mas recomendado)
- Ao abrir a ficha técnica de um produto em **`Engenharia de Cardápio`**, na seção **Mapeamento Multi-Canal**, informe o `external_sku` (código PDV configurado no Portal do Parceiro iFood) e o preço praticado no iFood caso seja diferente do WhatsApp/Site.
- Isso permite que o sync automático da **Order API v1.0 do iFood** identifique cada item vendido no iFood e grave o CMV exato pedido a pedido.

---

## 4. Rotina Semanal Automática com o Agente Hermes (Ciclo Fechado)

Com a nova rota **`POST /api/v1/finance/sync-channels`** adicionada ao CRM e documentada em [`.hermes/skills/finance-purchases.md`](../.hermes/skills/finance-purchases.md), o ciclo completo fica **100% automatizado**:

1. **Durante a semana (no Telegram do Hermes):**
   - Tirou foto de nota/cupom fiscal → Hermes envia `POST /api/v1/finance/purchases` com `external_ref` único e `unit` em `kg`/`l`/`un`.
   - O CRM lança a despesa no DRE (`3.01` / `3.02` / `5.05`), atualiza o custo do insumo, grava a inflação e recalcula o CMV das 27 fichas técnicas sozinho.
2. **Ao longo do dia (a cada 1h ou 3x/dia no cron do Hermes):**
   - Hermes chama `POST /api/v1/finance/sync-channels` com `{ "sync_ifood_finance": false, "sync_ifood_reviews": true }` → o Piloto Automático IA lê e responde avaliações novas do iFood dentro do prazo.
3. **Toda segunda-feira às `07:58 BRT` (pré-fechamento):**
   - Hermes chama `POST /api/v1/finance/sync-channels` com `{ "start": "YYYY-MM-DD", "end": "YYYY-MM-DD" }` → sincroniza vendas, taxas, repasses e CMV do iFood + avaliações da semana.
4. **Toda segunda-feira às `08:01 BRT` (relatório no Telegram):**
   - Hermes chama `GET /api/v1/finance/summary` + `GET /api/v1/finance/reviews-summary` e entrega no seu Telegram o DRE Multi-Canal + auditoria **Compras Reais vs. CMV Teórico** + resumo das avaliações iFood.
