---
name: finance-purchases
description: Integração do Agente Hermes (Telegram + Cronjob de segunda-feira) com o Módulo Financeiro, Compras, Insumos, Fichas Técnicas, Sync iFood e DRE da La Empanadas.
version: 1.1.0
author: La Empanadas, Hermes Agent
license: MIT
platforms: [linux, macos, windows]
---

# Hermes Finance & Purchases Connector — La Empanadas CRM

## Objetivo

Conectar o Agente Hermes (que recebe fotos de cupons/notas de compra no Telegram e roda cronjob toda segunda-feira) diretamente ao CRM (`wacrm`) para:
1. Registrar compras/despesas automaticamente no Plano de Contas do DRE;
2. Atualizar o preço de compra dos insumos (`financial_ingredients`) e gravar o histórico de inflação (`financial_ingredient_price_history`), recalculando automaticamente o **CMV e Markup** das empanadas, bebidas e combos;
3. Sincronizar automaticamente o **iFood Financial v3.0 + Order API v1.0 (CMV)** e o **Piloto Automático de Avaliações iFood Review v2.0** antes do fechamento;
4. Consultar toda segunda-feira o cruzamento **Compras Reais vs. CMV Teórico das Vendas** + **DRE Multi-Canal** + **Resumo Executivo de Avaliações iFood** para enviar no Telegram.

---

## 1. Autenticação Segura (API Key)

No CRM, acesse **`Configurações → API Keys`** e gere uma chave dedicada para o Hermes marcando os escopos:
- `finance:write`
- `finance:read`

Envie em todas as chamadas HTTP o cabeçalho:
```http
Authorization: Bearer wacrm_live_SEU_TOKEN_AQUI
Content-Type: application/json
```

---

## 2. Enviar Compra (Na Hora da Foto OU Lote no Cronjob de Segunda)

**Endpoint:** `POST /api/v1/finance/purchases`

Sempre envie `external_ref` único por nota/foto (ex: chave de 44 dígitos da NFC-e ou `tg:<chat_id>:<message_id>`) e prefira enviar `unit` em `kg`, `g`, `l`, `ml` ou `un` reais da embalagem (evite `"1 lote"` quando a nota informar o peso em `kg`). Se o Hermes enviar na hora da foto e reenviar no lote de segunda-feira, o CRM ignora duplicatas automaticamente (`skippedDuplicatesCount`).

### Exemplo de Payload (Compra única ou Lote):
```json
{
  "auto_create_ingredients": true,
  "purchases": [
    {
      "external_ref": "tg:998877:4512",
      "supplier": "Atacadão S/A",
      "description": "Compra semanal laticínios e farinha",
      "category": "insumos",
      "total_brl": 389.50,
      "competence_date": "2026-12-28",
      "paid_date": "2026-12-28",
      "status": "paid",
      "payment_method": "pix",
      "items": [
        {
          "name": "mussarela",
          "quantity": 5,
          "unit": "kg",
          "total_brl": 224.50
        },
        {
          "name": "farinha Nita pastel 5kg",
          "quantity": 25,
          "unit": "kg",
          "total_brl": 165.00
        }
      ]
    },
    {
      "external_ref": "tg:998877:4519",
      "supplier": "SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A",
      "category": "bebidas",
      "total_brl": 189.60,
      "competence_date": "2026-12-28",
      "status": "paid",
      "payment_method": "boleto",
      "items": [
        {
          "name": "Coca-Cola Original 350ml",
          "quantity": 60,
          "unit": "un",
          "total_brl": 189.60,
          "kind": "resale"
        }
      ]
    }
  ]
}
```

### Categorias aceitas em `category` (mapeamento automático para o DRE):
- `insumos` ou `3.01` → **3.01 Compra de Insumos e Matéria-Prima (Cozinha)**
- `bebidas` ou `3.02` → **3.02 Compra de Bebidas e Vinhos para Revenda**
- `embalagens` ou `5.05` → **5.05 Embalagens Extras e Descartáveis**
- `gas` / `energia` / `agua` / `internet` ou `5.03` → **5.03 Utilidades**
- `folha` / `diaria` ou `5.01` → **5.01 Folha e Diárias**
- `aluguel` ou `5.02` → **5.02 Ocupação**
- `motoboy` / `logistica` ou `4.02` → **4.02 Logística e Entregadores**
- `marketing` ou `5.04` → **5.04 Marketing e Tráfego**
- `limpeza` / `manutencao` / `sistemas` ou `5.06` → **5.06 Administrativo**
- `imposto` / `das` ou `2.02` → **2.02 Impostos sobre Vendas**

---

## 3. Sincronizar iFood Financeiro v3.0 + Avaliações v2.0 (Diário e Pré-Fechamento)

**Endpoint:** `POST /api/v1/finance/sync-channels` (escopo `finance:write`)

Chame este endpoint:
- **Ao longo da semana (ex: a cada 1h ou 3x/dia)** com `{ "sync_ifood_finance": false, "sync_ifood_reviews": true }` para o Piloto Automático IA responder avaliações do iFood dentro da janela;
- **Toda segunda-feira às `07:58` (2–3 minutos antes do relatório das `08:01`)** com `{ "start": "YYYY-MM-DD", "end": "YYYY-MM-DD" }` para puxar vendas, comissões, repasses, CMV de pedidos iFood e avaliações da semana antes de gerar o DRE.

```json
{
  "start": "2026-12-21",
  "end": "2026-12-27",
  "sync_ifood_finance": true,
  "sync_ifood_reviews": true,
  "enrich_cmv": true
}
```

---

## 4. Consultar Fechamento Semanal no Cronjob de Segunda-feira (`08:01`)

1. **DRE + Cruzamento Compras Reais vs. CMV Teórico:**
   `GET /api/v1/finance/summary?start=YYYY-MM-DD&end=YYYY-MM-DD&regime=competence`
   - `kpis_brl.gross_revenue_brl` e `net_revenue_brl`: faturamento da semana;
   - `kpis_brl.theoretical_cmv_brl`: quanto de insumo deveria ter sido gasto pelas vendas (com base nas 27 fichas técnicas);
   - `kpis_brl.purchases_cmv_brl`: quanto foi realmente comprado nas notas enviadas ao Hermes;
   - `kpis_brl.cmv_gap_brl` e `cmv_cross_diagnosis`: cruzamento automático (alinhado, estoque formado/alerta de desperdício ou consumo de estoque anterior);
   - `kpis_brl.net_income_brl`: lucro líquido do período;
   - `channels_brl`: desempenho separado de `CARDAPIO_PROPRIO`, `WHATSAPP`, `IFOOD`, `KEETA` e `99FOOD`;
   - `ingredient_price_changes`: lista dos insumos que subiram ou caíram de preço na semana.

2. **Resumo Executivo de Avaliações iFood (5 linhas no Telegram):**
   `GET /api/v1/finance/reviews-summary?start=YYYY-MM-DD&end=YYYY-MM-DD`
   - `official_score`: nota média oficial da loja no iFood;
   - `digest`: total avaliado na semana, quantas respostas a IA publicou sozinha, elogios recorrentes e eventuais alertas de cozinha.

---

## 5. Estruturar / Reparar as 27 Fichas Técnicas Padrão (Opcional / Idempotente)

**Endpoint:** `POST /api/v1/finance/cost-sheets/bootstrap` (escopo `finance:write`)

Cria de forma idempotente (`{ "overwrite_existing": false }`) a sub-receita `Massa Base de Empanada`, normaliza unidades `un -> kg` de insumos vindos de CSV e monta as 27 fichas técnicas oficiais caso algum item novo ainda esteja sem ficha.
