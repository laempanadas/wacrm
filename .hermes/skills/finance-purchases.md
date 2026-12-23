---
name: finance-purchases
description: Integração do Agente Hermes (Telegram + Cronjob de segunda-feira) com o Módulo Financeiro, Compras, Insumos e DRE da La Empanadas.
version: 1.0.0
author: La Empanadas, Hermes Agent
license: MIT
platforms: [linux, macos, windows]
---

# Hermes Finance & Purchases Connector — La Empanadas CRM

## Objetivo

Conectar o Agente Hermes (que recebe fotos de cupons/notas de compra no Telegram e roda cronjob toda segunda-feira) diretamente ao CRM (`wacrm`) para:
1. Registrar compras/despesas automaticamente no Plano de Contas do DRE;
2. Atualizar o preço de compra dos insumos (`financial_ingredients`) e gravar o histórico de inflação (`financial_ingredient_price_history`), recalculando automaticamente o **CMV e Markup** das empanadas e combos;
3. Consultar toda segunda-feira o cruzamento **Compras Reais vs. CMV Teórico das Vendas** + **DRE Multi-Canal** para enviar o fechamento executivo no Telegram.

---

## 1. Autenticação Segura (API Key)

No CRM, acesse **`Configurações → API Keys`** e gere uma chave dedicada para o Hermes marcando apenas os escopos:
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

Sempre envie `external_ref` único por nota/foto (ex: chave de 44 dígitos da NFC-e ou `tg:<chat_id>:<message_id>`). Se o Hermes enviar na hora da foto e reenviar no lote de segunda-feira, o CRM ignora duplicatas automaticamente (`skippedDuplicatesCount`).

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
      "competence_date": "2026-12-22",
      "paid_date": "2026-12-22",
      "status": "paid",
      "payment_method": "pix",
      "items": [
        {
          "name": "Queijo Mussarela",
          "quantity": 5,
          "unit": "kg",
          "total_brl": 224.50
        },
        {
          "name": "Farinha de Trigo Especial",
          "quantity": 25,
          "unit": "kg",
          "total_brl": 165.00
        }
      ]
    },
    {
      "external_ref": "tg:998877:4519",
      "supplier": "Distribuidora Coca-Cola",
      "category": "bebidas",
      "total_brl": 189.60,
      "competence_date": "2026-12-22",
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

## 3. Consultar Cruzamento Semanal no Cronjob de Segunda-feira

**Endpoint:** `GET /api/v1/finance/summary?start=YYYY-MM-DD&end=YYYY-MM-DD&regime=competence`

Retorna em `data`:
- `kpis_brl.gross_revenue_brl` e `net_revenue_brl`: faturamento da semana;
- `kpis_brl.theoretical_cmv_brl`: quanto de insumo deveria ter sido gasto pelas vendas;
- `kpis_brl.purchases_cmv_brl`: quanto foi realmente comprado nas notas enviadas ao Hermes;
- `kpis_brl.cmv_gap_brl` e `cmv_cross_diagnosis`: cruzamento automático (alinhado, estoque formado/alerta de desperdício ou consumo de estoque anterior);
- `kpis_brl.net_income_brl`: lucro líquido do período;
- `channels_brl`: desempenho separado de `CARDAPIO_PROPRIO`, `WHATSAPP`, `IFOOD`, `KEETA` e `99FOOD`;
- `ingredient_price_changes`: lista dos insumos que subiram ou caíram de preço na semana!
