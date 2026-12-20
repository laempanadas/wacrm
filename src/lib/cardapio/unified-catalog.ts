/**
 * Catálogo Unificado — normalização, geração de SKU, projeção para o Site
 * (`laempanadas.com.br`) e geração do Feed CSV oficial do Meta Commerce Manager.
 */

export const SITE_BASE_URL = 'https://www.laempanadas.com.br';

export const DEFAULT_PRODUCT_PLACEHOLDER_IMAGE = `${SITE_BASE_URL}/assets/js/img/empanada_carne.webp`;

export interface OfficialCatalogMetadata {
  sku: string;
  name: string;
  category: string;
  siteCategoryId: string;
  price: number;
  description: string;
  imageUrl: string;
  comboFlavorsCount: number;
  sortOrder: number;
  aliases: string[];
}

export const SITE_CATEGORY_DEFINITIONS = [
  { id: 'salgada', nome: 'Empanadas Salgadas', emoji: '🫔' },
  { id: 'doce', nome: 'Empanadas Doces', emoji: '🍰' },
  { id: 'combo', nome: 'Combos', emoji: '📦' },
  { id: 'bebida', nome: 'Bebidas', emoji: '🥤' },
  { id: 'vinho', nome: 'Vinhos', emoji: '🍷' },
] as const;

export const OFFICIAL_CATALOG_ITEMS: OfficialCatalogMetadata[] = [
  {
    sku: 'combo_coca',
    name: 'Combo Coca-Cola',
    category: 'Combos',
    siteCategoryId: 'combo',
    price: 62.9,
    description:
      'Contém 4 Empanadas à sua escolha + 1 Refrigerante Coca-Cola de 600ml.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_combo_coca_600ml.webp`,
    comboFlavorsCount: 4,
    sortOrder: 10,
    aliases: [
      'combo coca-cola',
      'combo coca',
      'combo de 4 empanadas com coca',
    ],
  },
  {
    sku: 'combo_familia',
    name: 'Combo Família (8 Empanadas Assadas)',
    category: 'Combos',
    siteCategoryId: 'combo',
    price: 102.0,
    description:
      '8 empanadas assadas à sua escolha para dividir com quem você gosta.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanadas_combo_8.webp`,
    comboFlavorsCount: 8,
    sortOrder: 20,
    aliases: ['combo familia', 'combo de 8 empanadas', 'combo 8 empanadas'],
  },
  {
    sku: 'combo_quatro',
    name: 'Combo 4 Empanadas',
    category: 'Combos',
    siteCategoryId: 'combo',
    price: 52.9,
    description:
      'Leve 4 empanadas assadas de qualquer sabor com preço promocional.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanadas_combo_4.webp`,
    comboFlavorsCount: 4,
    sortOrder: 30,
    aliases: ['combo de 4 empanadas', 'combo 4 empanadas', 'combo 4'],
  },
  {
    sku: 'combo_quatro_ovomaltine',
    name: 'Combo 4 Empanadas + Tortinha de Ovomaltine',
    category: 'Combos',
    siteCategoryId: 'combo',
    price: 69.0,
    description:
      'Leve 4 empanadas assadas de qualquer sabor com preço promocional + Tortinha de Ovomaltine.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/COMBO_4_OVOMALTINE.webp`,
    comboFlavorsCount: 4,
    sortOrder: 40,
    aliases: ['combo ovomaltine', 'combo 4 ovomaltine', 'combo tortinha'],
  },
  {
    sku: 'combo_quatro_cheesecake',
    name: 'Combo 4 Empanadas + Cheesecake de Frutas Vermelhas',
    category: 'Combos',
    siteCategoryId: 'combo',
    price: 69.0,
    description:
      'Leve 4 empanadas assadas de qualquer sabor com preço promocional + Cheesecake de Frutas Vermelhas.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/COMBO-4-EMPANADAS-CHEESECAKE-_1_.webp`,
    comboFlavorsCount: 4,
    sortOrder: 50,
    aliases: ['combo cheesecake', 'combo 4 cheesecake'],
  },
  {
    sku: 'emp_romeu',
    name: 'Empanada Romeu e Julieta',
    category: 'Empanadas Doces',
    siteCategoryId: 'doce',
    price: 14.5,
    description: 'Massa recheada com goiabada cascão e muçarela.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_romeu.webp`,
    comboFlavorsCount: 0,
    sortOrder: 110,
    aliases: ['romeu e julieta', 'goiabada com queijo', 'romeu'],
  },
  {
    sku: 'empchocolate',
    name: 'Empanada de Chocolate ao Leite com Morango',
    category: 'Empanadas Doces',
    siteCategoryId: 'doce',
    price: 16.9,
    description:
      'Saborosa combinação de chocolate ao leite cremoso com pedaços de morango.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_chocolate_morango.webp`,
    comboFlavorsCount: 0,
    sortOrder: 120,
    aliases: ['chocolate com morango', 'chocolate e morango', 'chocolate'],
  },
  {
    sku: 'emp_queijo_tomate',
    name: 'Empanada de Queijo, Tomate, Manjericão e Orégano',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Leveza do estilo caprese com queijo, tomates frescos picados e manjericão aromático.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_queijo.webp`,
    comboFlavorsCount: 0,
    sortOrder: 210,
    aliases: ['queijo com tomate', 'queijo e tomate', 'caprese'],
  },
  {
    sku: 'emp_queijo_cebola',
    name: 'Empanada de Queijo com Cebola Caramelizada',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Contraste agridoce do queijo derretido com cebolas lentamente douradas.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_queijo_cebola.webp`,
    comboFlavorsCount: 0,
    sortOrder: 220,
    aliases: [
      'queijo com cebola caramelizada',
      'cebola caramelizada',
      'queijo com cebola',
    ],
  },
  {
    sku: 'emp_palmito',
    name: 'Empanada de Palmito',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description: 'Recheio cremoso com pedaços macios de palmito pupunha.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_palmito.webp`,
    comboFlavorsCount: 0,
    sortOrder: 230,
    aliases: ['palmito pupunha', 'palmito'],
  },
  {
    sku: 'emp_carne',
    name: 'Empanada de Carne com Ovos',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Tradicional recheio de carne bovina moída com ovos cozidos picados.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_carne.webp`,
    comboFlavorsCount: 0,
    sortOrder: 240,
    aliases: [
      'empanada carne com ovo',
      'carne com ovo',
      'carne com ovos',
      'carne',
    ],
  },
  {
    sku: 'emp_ Frango com Espinafre e Cheddar',
    name: 'Empanada de Frango com Espinafre e Cheddar',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Combinação suave de peito de frango, folhas frescas de espinafre e cheddar.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_frango_cheddar.webp`,
    comboFlavorsCount: 0,
    sortOrder: 250,
    aliases: [
      'frango com espinafre e cheddar',
      'frango com cheddar',
      'frango',
    ],
  },
  {
    sku: 'emp_Espinafre com Ricota e Tomate Seco',
    name: 'Empanada de Espinafre com Ricota e Tomate Seco',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Recheio vegetariano leve de espinafre fresco, ricota macia e tomate seco.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_espinafre.webp`,
    comboFlavorsCount: 0,
    sortOrder: 260,
    aliases: [
      'espinafre com ricota',
      'ricota com espinafre',
      'ricota',
      'espinafre',
    ],
  },
  {
    sku: 'emp_Escarola com Queijo',
    name: 'Empanada de Escarola com Queijo',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Escarola refogada no alho e azeite com uma generosa camada de queijo.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_escarola.webp`,
    comboFlavorsCount: 0,
    sortOrder: 270,
    aliases: ['escarola com queijo', 'escarola'],
  },
  {
    sku: 'emp_Bacon Cheeseburger',
    name: 'Empanada Bacon Cheeseburger',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Hambúrguer bovino, queijo derretido e pedaços crocantes de bacon frito.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_bacon_cheesburguer.webp`,
    comboFlavorsCount: 0,
    sortOrder: 280,
    aliases: [
      'bacon cheeseburger',
      'bacon cheeseburguer',
      'cheeseburger',
      'bacon',
    ],
  },
  {
    sku: 'emp_hamburguer',
    name: 'Empanada Hamburguer',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Hambúrguer bovino artesanal com queijo cheddar derretido e bacon.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_bacon_cheesburguer.webp`,
    comboFlavorsCount: 0,
    sortOrder: 285,
    aliases: [
      'empanada hamburguer',
      'empanada de hamburguer',
      'hamburguer',
    ],
  },
  {
    sku: 'empcalabresa',
    name: 'Empanada de Calabresa com Cream Cheese',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Calabresa moída de alta qualidade unida à cremosidade do cream cheese.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_calabresa.webp`,
    comboFlavorsCount: 0,
    sortOrder: 290,
    aliases: ['calabresa com cream cheese', 'calabresa'],
  },
  {
    sku: 'emp_Atum',
    name: 'Empanada de Atum com Queijo',
    category: 'Empanadas Salgadas',
    siteCategoryId: 'salgada',
    price: 14.0,
    description:
      'Atum sólido conservado mesclado com queijo muçarela derretido.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/empanada_atum.webp`,
    comboFlavorsCount: 0,
    sortOrder: 300,
    aliases: ['atum com queijo', 'atum'],
  },
  {
    sku: 'beb_coca_original_350',
    name: 'Coca-Cola Original 350ml',
    category: 'Bebidas',
    siteCategoryId: 'bebida',
    price: 8.5,
    description: 'Lata de 350ml de Coca-Cola sabor original gelada.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/coca_cola_350ml.webp`,
    comboFlavorsCount: 0,
    sortOrder: 410,
    aliases: ['coca lata', 'coca 350ml'],
  },
  {
    sku: 'beb_coca_zero_350',
    name: 'Coca-Cola sem Açúcar 350ml',
    category: 'Bebidas',
    siteCategoryId: 'bebida',
    price: 8.5,
    description: 'Lata de 350ml de Coca-Cola sabor zero açúcar gelada.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/coca_cola_zero_350ml.webp`,
    comboFlavorsCount: 0,
    sortOrder: 420,
    aliases: ['coca zero lata', 'coca zero 350ml'],
  },
  {
    sku: 'beb_coca_600',
    name: 'Coca-Cola Original 600ml',
    category: 'Bebidas',
    siteCategoryId: 'bebida',
    price: 15.0,
    description: 'Garrafa de 600ml ideal para acompanhar sua empanada.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/coca_cola_original_600ml.webp`,
    comboFlavorsCount: 0,
    sortOrder: 430,
    aliases: ['coca 600ml', 'coca 600'],
  },
  {
    sku: 'beb_coca_zero_600',
    name: 'Coca-Cola Zero 600ml',
    category: 'Bebidas',
    siteCategoryId: 'bebida',
    price: 15.0,
    description: 'Garrafa de 600ml de Coca-Cola sabor zero açúcar.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/coca_cola_zero_600ml.webp`,
    comboFlavorsCount: 0,
    sortOrder: 440,
    aliases: ['coca zero 600ml', 'coca zero 600'],
  },
  {
    sku: 'beb_coca_2l',
    name: 'Coca-Cola 2L',
    category: 'Bebidas',
    siteCategoryId: 'bebida',
    price: 25.0,
    description: 'Tamanho família. Garrafa de 2 litros.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/coca_cola_original_2lts.webp`,
    comboFlavorsCount: 0,
    sortOrder: 450,
    aliases: ['coca 2l', 'coca 2 litros'],
  },
  {
    sku: 'beb_coca_zero_2l',
    name: 'Coca-Cola zero 2L',
    category: 'Bebidas',
    siteCategoryId: 'bebida',
    price: 25.0,
    description: 'Tamanho família. Garrafa de 2 litros.',
    imageUrl: `${SITE_BASE_URL}/assets/js/img/coca_cola_zero_2lts.webp`,
    comboFlavorsCount: 0,
    sortOrder: 460,
    aliases: ['coca zero 2l', 'coca zero 2 litros'],
  },
  {
    sku: 'vin_la_plata',
    name: 'Vinho La Plata Branco Argentino 750ml',
    category: 'Vinhos',
    siteCategoryId: 'vinho',
    price: 55.9,
    description:
      'Vinho argentino branco jovem e refrescante, ideal para empanadas vegetarianas.',
    imageUrl:
      'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?w=500&auto=format&fit=crop&q=60',
    comboFlavorsCount: 0,
    sortOrder: 510,
    aliases: ['vinho la plata', 'vinho branco'],
  },
  {
    sku: 'vin_san_telmo',
    name: 'Vinho Tinto Argentino San Telmo Malbec 750ml',
    category: 'Vinhos',
    siteCategoryId: 'vinho',
    price: 79.9,
    description:
      'Clássico Malbec de Mendoza de aroma frutado, perfeito com empanada de carne ou costela.',
    imageUrl:
      'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?w=500&auto=format&fit=crop&q=60',
    comboFlavorsCount: 0,
    sortOrder: 520,
    aliases: ['vinho san telmo', 'san telmo malbec'],
  },
  {
    sku: 'vin_cavic',
    name: 'Vinho Tinto Seco Argentino Cavic 750ml',
    category: 'Vinhos',
    siteCategoryId: 'vinho',
    price: 40.0,
    description:
      'Vinho de mesa tinto seco argentino, fácil de beber no dia a dia.',
    imageUrl:
      'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?w=500&auto=format&fit=crop&q=60',
    comboFlavorsCount: 0,
    sortOrder: 530,
    aliases: ['vinho cavic', 'cavic'],
  },
];

function normalizeKey(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

const OFFICIAL_BY_NAME = new Map<string, OfficialCatalogMetadata>(
  OFFICIAL_CATALOG_ITEMS.map((item) => [normalizeKey(item.name), item])
);

const OFFICIAL_BY_SKU = new Map<string, OfficialCatalogMetadata>(
  OFFICIAL_CATALOG_ITEMS.map((item) => [
    item.sku.toLowerCase().replace(/\s+/g, ''),
    item,
  ])
);

export function findOfficialCatalogMetadata(
  name?: string | null,
  sku?: string | null
): OfficialCatalogMetadata | undefined {
  if (sku && sku.trim()) {
    const bySku = OFFICIAL_BY_SKU.get(sku.toLowerCase().replace(/\s+/g, ''));
    if (bySku) return bySku;
  }
  if (name && name.trim()) {
    return OFFICIAL_BY_NAME.get(normalizeKey(name));
  }
  return undefined;
}

export function categoryToSiteId(category: string): string {
  const norm = normalizeKey(category || 'Outros');
  if (norm.includes('salgad')) return 'salgada';
  if (norm.includes('doce')) return 'doce';
  if (norm.includes('combo')) return 'combo';
  if (norm.includes('bebida') || norm.includes('refrigerante')) return 'bebida';
  if (norm.includes('vinho')) return 'vinho';
  return (
    norm
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'outros'
  );
}

export function generateSkuFromName(
  name: string,
  category: string,
  existingSkus?: Iterable<string>
): string {
  const official = findOfficialCatalogMetadata(name);
  const used = new Set(
    Array.from(existingSkus ?? [], (s) => s.toLowerCase().trim()).filter(
      Boolean
    )
  );
  if (official && !used.has(official.sku.toLowerCase())) {
    return official.sku;
  }

  const siteCat = categoryToSiteId(category);
  const prefix =
    siteCat === 'salgada' || siteCat === 'doce'
      ? 'emp_'
      : siteCat === 'combo'
        ? 'combo_'
        : siteCat === 'bebida'
          ? 'beb_'
          : siteCat === 'vinho'
            ? 'vin_'
            : 'item_';

  let slug = normalizeKey(name)
    .replace(/^(?:empanadas?\s+(?:de\s+)?|combo\s+|vinho\s+)/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);

  if (!slug) slug = 'produto';
  const baseSku = `${prefix}${slug}`;
  if (!used.has(baseSku.toLowerCase())) return baseSku;

  let suffix = 2;
  while (used.has(`${baseSku}_${suffix}`.toLowerCase())) {
    suffix += 1;
  }
  return `${baseSku}_${suffix}`;
}

export function parseAliasesInput(input: unknown): string[] {
  const rawList: string[] = Array.isArray(input)
    ? input.filter((v): v is string => typeof v === 'string')
    : typeof input === 'string'
      ? input.split(/[,;\r\n]+/)
      : [];

  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of rawList) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = normalizeKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
  }
  return cleaned;
}

export function inferComboFlavorsFromName(name: string): number {
  const norm = normalizeKey(name);
  if (!/\bcombo\b/.test(norm)) return 0;
  if (/\bcombo\s+familia\b|\b8\s+empanadas\b|\boito\s+empanadas\b/.test(norm)) {
    return 8;
  }
  const explicitMatch = /\b(\d+)\s+empanadas\b/.exec(norm);
  if (explicitMatch) {
    const parsed = Number(explicitMatch[1]);
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 30) return parsed;
  }
  if (/\bcombo\s+(?:4|quatro|coca)\b/.test(norm)) return 4;
  return 0;
}

export function resolvePublicImageUrl(
  rawImageUrl?: string | null,
  fallbackImageUrl?: string
): string {
  const trimmed = rawImageUrl?.trim() ?? '';
  const isLegacyPlaceholder =
    trimmed.includes('photo-1604382355076') ||
    trimmed.includes('photo-1622483767028');

  if (!trimmed || (isLegacyPlaceholder && fallbackImageUrl)) {
    return fallbackImageUrl || DEFAULT_PRODUCT_PLACEHOLDER_IMAGE;
  }
  if (/^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed)) {
    return trimmed;
  }
  const cleanPath = trimmed.replace(/^\/+/, '');
  return `${SITE_BASE_URL}/${cleanPath}`;
}

export interface RawMenuItemRecord {
  id: string;
  account_id?: string;
  name: string;
  price: number | string;
  category: string;
  is_available?: boolean | null;
  description?: string | null;
  image_url?: string | null;
  sku?: string | null;
  aliases?: string[] | string | null;
  combo_flavors_count?: number | string | null;
  sort_order?: number | string | null;
  archived_at?: string | null;
  meta_sync_status?: string | null;
  meta_synced_at?: string | null;
  meta_last_error?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface NormalizedUnifiedMenuItem {
  id: string;
  account_id?: string;
  sku: string;
  name: string;
  price: number;
  category: string;
  siteCategoryId: string;
  is_available: boolean;
  description: string | null;
  image_url: string;
  aliases: string[];
  combo_flavors_count: number;
  sort_order: number;
  archived_at: string | null;
  meta_sync_status: 'pending' | 'synced' | 'error' | 'skipped';
  meta_synced_at: string | null;
  meta_last_error: string | null;
  created_at?: string;
  updated_at?: string;
}

export function normalizeUnifiedMenuItem(
  row: RawMenuItemRecord
): NormalizedUnifiedMenuItem {
  const official = findOfficialCatalogMetadata(row.name, row.sku);
  const sku =
    (typeof row.sku === 'string' && row.sku.trim()) ||
    official?.sku ||
    generateSkuFromName(row.name, row.category);

  const parsedCombo = Number(row.combo_flavors_count);
  const combo_flavors_count =
    Number.isInteger(parsedCombo) && parsedCombo > 0
      ? parsedCombo
      : row.combo_flavors_count === 0 && official === undefined
        ? inferComboFlavorsFromName(row.name)
        : (official?.comboFlavorsCount ?? inferComboFlavorsFromName(row.name));

  const parsedSort = Number(row.sort_order);
  const sort_order =
    Number.isFinite(parsedSort) && parsedSort > 0
      ? parsedSort
      : (official?.sortOrder ?? 999);

  const parsedAliases = parseAliasesInput(row.aliases);
  const aliases =
    parsedAliases.length > 0 ? parsedAliases : (official?.aliases ?? []);

  const priceNum = Number(row.price);
  const price = Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : 0;

  const statusRaw = row.meta_sync_status;
  const meta_sync_status: NormalizedUnifiedMenuItem['meta_sync_status'] =
    statusRaw === 'synced' ||
    statusRaw === 'error' ||
    statusRaw === 'skipped' ||
    statusRaw === 'pending'
      ? statusRaw
      : 'pending';

  return {
    id: row.id,
    ...(row.account_id ? { account_id: row.account_id } : {}),
    sku,
    name: row.name,
    price,
    category: row.category || official?.category || 'Empanadas Salgadas',
    siteCategoryId: categoryToSiteId(
      row.category || official?.category || 'Empanadas Salgadas'
    ),
    is_available: row.is_available !== false,
    description:
      typeof row.description === 'string' && row.description.trim()
        ? row.description.trim()
        : (official?.description ?? null),
    image_url: resolvePublicImageUrl(row.image_url, official?.imageUrl),
    aliases,
    combo_flavors_count,
    sort_order,
    archived_at: row.archived_at ?? null,
    meta_sync_status,
    meta_synced_at: row.meta_synced_at ?? null,
    meta_last_error: row.meta_last_error ?? null,
    ...(row.created_at ? { created_at: row.created_at } : {}),
    ...(row.updated_at ? { updated_at: row.updated_at } : {}),
  };
}

export interface PublicSiteCardapioCategory {
  id: string;
  nome: string;
}

export interface PublicSiteCardapioItem {
  id: string;
  uuid: string;
  nome: string;
  descricao: string;
  preco: number;
  imagem: string;
  categoriaId: string;
  disponivel: boolean;
  disponivelCadastro: boolean;
  comboQtdSabores: number;
}

export interface PublicSiteCardapioPayload {
  updatedAt: string;
  lojaAberta: boolean;
  motivoPausa: string | null;
  categorias: PublicSiteCardapioCategory[];
  itens: PublicSiteCardapioItem[];
}

export interface BuildPublicSiteCardapioOptions {
  isStoreOpen?: boolean;
  siteEnabled?: boolean;
  pauseReason?: string | null;
}

export function buildPublicSiteCardapioPayload(
  rows: RawMenuItemRecord[],
  options?: BuildPublicSiteCardapioOptions
): PublicSiteCardapioPayload {
  const lojaAberta = Boolean(
    (options?.isStoreOpen ?? true) && (options?.siteEnabled ?? true)
  );
  const motivoPausa = lojaAberta
    ? null
    : options?.pauseReason?.trim() ||
      'Pedidos pausados no momento. Voltamos em breve!';

  const activeItems = rows
    .filter((row) => !row.archived_at)
    .map(normalizeUnifiedMenuItem)
    .sort((a, b) => {
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      return a.name.localeCompare(b.name, 'pt-BR');
    });

  const categoriesMap = new Map<string, string>();
  for (const def of SITE_CATEGORY_DEFINITIONS) {
    categoriesMap.set(def.id, def.nome);
  }
  for (const item of activeItems) {
    if (!categoriesMap.has(item.siteCategoryId)) {
      categoriesMap.set(item.siteCategoryId, item.category);
    }
  }

  const categorias: PublicSiteCardapioCategory[] = Array.from(
    categoriesMap.entries()
  ).map(([id, nome]) => ({ id, nome }));

  const itens: PublicSiteCardapioItem[] = activeItems.map((item) => ({
    id: item.sku,
    uuid: item.id,
    nome: item.name,
    descricao: item.description || item.name,
    preco: Number(item.price.toFixed(2)),
    imagem: item.image_url,
    categoriaId: item.siteCategoryId,
    disponivel: lojaAberta ? item.is_available : false,
    disponivelCadastro: item.is_available,
    comboQtdSabores: item.combo_flavors_count,
  }));

  return {
    updatedAt: new Date().toISOString(),
    lojaAberta,
    motivoPausa,
    categorias,
    itens,
  };
}

function escapeCsvCell(value: string): string {
  const sanitized = /^[=+\-@]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(sanitized)) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

/**
 * Gera o Feed CSV oficial do Meta Commerce Manager (Scheduled Data Feed).
 * Colunas oficiais Meta: id,title,description,availability,condition,price,link,image_link,brand
 */
export function buildMetaCatalogCsv(
  rows: RawMenuItemRecord[],
  siteBaseUrl: string = SITE_BASE_URL,
  options?: { forceOutOfStock?: boolean }
): string {
  const cleanSiteUrl = siteBaseUrl.replace(/\/+$/, '');
  const forceOutOfStock = Boolean(options?.forceOutOfStock);
  const header = [
    'id',
    'title',
    'description',
    'availability',
    'condition',
    'price',
    'link',
    'image_link',
    'brand',
  ].join(',');

  const activeItems = rows
    .filter((row) => !row.archived_at)
    .map(normalizeUnifiedMenuItem)
    .filter((item) => item.price > 0)
    .sort((a, b) => a.sort_order - b.sort_order);

  const lines = activeItems.map((item) => {
    const imageLink = /^https?:\/\//i.test(item.image_url)
      ? item.image_url
      : DEFAULT_PRODUCT_PLACEHOLDER_IMAGE;
    const isAvailable = forceOutOfStock ? false : item.is_available;
    return [
      escapeCsvCell(item.sku),
      escapeCsvCell(item.name),
      escapeCsvCell(item.description || item.name),
      escapeCsvCell(isAvailable ? 'in stock' : 'out of stock'),
      'new',
      escapeCsvCell(`${item.price.toFixed(2)} BRL`),
      escapeCsvCell(`${cleanSiteUrl}/#cardapio`),
      escapeCsvCell(imageLink),
      escapeCsvCell('La Empanadas'),
    ].join(',');
  });

  return [header, ...lines].join('\n');
}
