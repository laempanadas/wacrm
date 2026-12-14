import type { ProductCatalogEntry } from '@/lib/orders/text-order-parser';
import type { Item } from '@/lib/orders/create-order-with-mercado-pago';
import { productNameFromCardapio } from '@/lib/cardapio/product-names';
import { findOfficialCatalogMetadata } from '@/lib/cardapio/unified-catalog';

interface CatalogLine {
  retailer_id: string;
  name?: string;
  quantity: number;
  unit_price: number;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Never trust Meta's price or synthesize a generic line. */
export function groundCatalogOrder(
  lines: CatalogLine[],
  catalog: ProductCatalogEntry[],
  notes?: string
): { items: Item[]; total: number } {
  if (!lines.length || notes?.trim())
    throw new Error('Pedido exige revisão humana: itens ou observações.');
  const items = lines.map((line) => {
    // A UUID is an authoritative identifier: never repair a wrong UUID by name.
    const normalize = (value: string) =>
      value.trim().toLocaleLowerCase('pt-BR');
    const officialBySku = findOfficialCatalogMetadata(null, line.retailer_id);
    const resolvedCardapioName =
      officialBySku?.name ?? productNameFromCardapio(line.retailer_id);
    const name = normalize(
      line.name ?? resolvedCardapioName ?? line.retailer_id
    );
    const skuNorm = normalize(line.retailer_id).replace(/\s+/g, '');
    const matches = catalog.filter((entry) => {
      if (uuid.test(line.retailer_id)) {
        return entry.id === line.retailer_id;
      }
      const entrySkuNorm = entry.sku
        ? normalize(entry.sku).replace(/\s+/g, '')
        : '';
      const officialEntrySkuNorm =
        findOfficialCatalogMetadata(entry.nome)?.sku
          ?.toLocaleLowerCase('pt-BR')
          .replace(/\s+/g, '') ?? '';
      return (
        normalize(entry.id).replace(/\s+/g, '') === skuNorm ||
        (entrySkuNorm !== '' && entrySkuNorm === skuNorm) ||
        (officialEntrySkuNorm !== '' && officialEntrySkuNorm === skuNorm) ||
        [entry.nome, ...entry.aliases].some(
          (alias) => normalize(alias) === name
        )
      );
    });
    if (
      matches.length !== 1 ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity <= 0
    )
      throw new Error('Item não validado no catálogo da conta.');
    const entry = matches[0];
    if (!Number.isFinite(entry.preco) || entry.preco <= 0)
      throw new Error('Preço inválido.');
    return {
      id: entry.id,
      title: entry.nome,
      description: entry.nome,
      quantity: line.quantity,
      unitPrice: entry.preco,
    };
  });
  return {
    items,
    total:
      items.reduce(
        (sum, item) => sum + Math.round(item.unitPrice * 100) * item.quantity,
        0
      ) / 100,
  };
}
