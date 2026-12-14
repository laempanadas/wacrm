/**
 * Nomes dos produtos do catálogo da Meta e do site a partir do catálogo unificado
 * e de `assets/js/cardapio.json`.
 */

import cardapio from '../../../assets/js/cardapio.json';
import { findOfficialCatalogMetadata } from './unified-catalog';

const normalize = (id: string) => id.toLowerCase().replace(/\s+/g, '');

const NAMES = new Map<string, string>(
  (cardapio.itens as Array<{ id: string; nome: string }>).map((item) => [
    normalize(item.id),
    item.nome,
  ])
);

export function productNameFromCardapio(
  retailerId: string
): string | undefined {
  if (!retailerId) return undefined;
  return (
    findOfficialCatalogMetadata(null, retailerId)?.name ??
    NAMES.get(normalize(retailerId))
  );
}
