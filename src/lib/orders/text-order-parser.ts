/**
 * Parser de Pedidos por Texto Livre para WhatsApp.
 *
 * Utiliza o cardápio oficial (assets/js/cardapio.json) para:
 * 1. Detectar intenção de pedido por texto (hasOrderIntent)
 * 2. Extrair sabores/itens, quantidades e calcular valores (parseTextOrder)
 * 3. Identificar endereço de entrega na mensagem (extractAddressFromText)
 * 4. Identificar confirmação de endereço anterior (isAddressConfirmation)
 */

import {
  appendKitchenNotes,
  classifyItemNotes,
  classifyNote,
} from './kitchen-notes';
import {
  isSiteOrderMessage,
  normalizeSiteOrderText,
  parseSiteOrderToJson,
  type SiteOrderJsonItem,
  type SiteOrderJsonPayload,
} from './site-order-parser';
import { findOfficialCatalogMetadata } from '@/lib/cardapio/unified-catalog';

export interface ParsedOrderItem {
  id: string;
  title: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  notes?: string;
  requestedText?: string;
  comboFlavorsCount?: number;
}

export interface ParsedOrderResult {
  hasItems: boolean;
  items: ParsedOrderItem[];
  total: number;
  totalFormatted: string;
  deliveryAddress?: string;
  deliveryKind?: 'delivery' | 'retirada';
  rawText: string;
  unresolved?: string[];
  requiresKitchenReview?: boolean;
  /** Transient scope from this inbound, never a new persisted draft field. */
  orderNotes?: string[];
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/** Mapa de palavras de números para dígitos numéricos */
const WORD_TO_NUMBER: Record<string, number> = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  'meia duzia': 6,
  'uma duzia': 12,
};

export interface ProductCatalogEntry {
  id: string;
  sku?: string;
  nome: string;
  preco: number;
  aliases: string[];
  comboFlavorsCount?: number;
}

export const CATALOG_PRODUCTS: ProductCatalogEntry[] = [
  // Combos
  {
    id: 'combo_quatro_ovomaltine',
    nome: 'Combo 4 Empanadas + Tortinha de Ovomaltine',
    preco: 69.0,
    aliases: [
      'combo de 4 empanadas + tortinha de ovomaltine',
      'combo de 4 empanadas e tortinha de ovomaltine',
      'combo 4 empanadas + tortinha de ovomaltine',
      'combo 4 empanadas e tortinha de ovomaltine',
      'combo de 4 ovomaltine',
      'combo 4 ovomaltine',
      'combo ovomaltine',
      'combo tortinha',
    ],
  },
  {
    id: 'combo_quatro_cheesecake',
    nome: 'Combo 4 Empanadas + Cheesecake de Frutas Vermelhas',
    preco: 69.0,
    aliases: [
      'combo de 4 empanadas + cheesecake de frutas vermelhas',
      'combo de 4 empanadas e cheesecake',
      'combo 4 empanadas + cheesecake de frutas vermelhas',
      'combo 4 empanadas e cheesecake',
      'combo de 4 cheesecake',
      'combo 4 cheesecake',
      'combo cheesecake',
    ],
  },
  {
    id: 'combo_familia',
    nome: 'Combo Família (8 Empanadas Assadas)',
    preco: 102.0,
    aliases: [
      'combo familia (8 empanadas assadas)',
      'combo familia de 8 empanadas',
      'combo familia 8 empanadas',
      'combo familia',
      'combo de 8 empanadas',
      'combo de oito empanadas',
      'combo com 8 empanadas',
      'combo 8 empanadas',
      'combo oito empanadas',
      'combo de 8',
      'combo 8',
    ],
  },
  {
    id: 'combo_coca',
    nome: 'Combo Coca-Cola',
    preco: 62.9,
    aliases: [
      'combo de 4 empanadas com coca',
      'combo 4 empanadas com coca',
      'combo com coca-cola',
      'combo com coca',
      'combo coca-cola',
      'combo coca cola',
      'combo coca',
    ],
  },
  {
    id: 'combo_quatro',
    nome: 'Combo 4 Empanadas',
    preco: 52.9,
    aliases: [
      'combo de 4 empanadas',
      'combo de quatro empanadas',
      'combo com 4 empanadas',
      'combo com quatro empanadas',
      'combo 4 empanadas',
      'combo quatro empanadas',
      'combo de 4',
      'combo de quatro',
      'combo 4',
      'combo quatro',
    ],
  },

  // Bebidas
  {
    id: 'beb_coca_zero_2l',
    nome: 'Coca-Cola zero 2L',
    preco: 25.0,
    aliases: [
      'coca-cola zero 2l',
      'coca zero 2l',
      'coca zero 2 litros',
      'coca zero 2 litro',
      'coca zero dois litros',
      'coca 2l zero',
      'coca 2 litros zero',
    ],
  },
  {
    id: 'beb_coca_2l',
    nome: 'Coca-Cola 2L',
    preco: 25.0,
    aliases: [
      'coca-cola 2l',
      'coca 2l',
      'coca 2 litros',
      'coca 2 litro',
      'coca dois litros',
      'coca garrafa 2l',
      'coca 2 litros original',
      'coca grande',
    ],
  },
  {
    id: 'beb_coca_zero_600',
    nome: 'Coca-Cola Zero 600ml',
    preco: 15.0,
    aliases: [
      'coca-cola zero 600ml',
      'coca zero 600ml',
      'coca zero 600',
      'coca-cola zero 600',
      'coca 600ml zero',
      'coca 600 zero',
    ],
  },
  {
    id: 'beb_coca_600',
    nome: 'Coca-Cola Original 600ml',
    preco: 15.0,
    aliases: [
      'coca-cola original 600ml',
      'coca original 600ml',
      'coca 600ml',
      'coca 600',
      'coca-cola 600ml',
      'coca-cola 600',
      'coca media',
    ],
  },
  {
    id: 'beb_coca_zero_350',
    nome: 'Coca-Cola sem Açúcar 350ml',
    preco: 8.5,
    aliases: [
      'coca-cola sem acucar 350ml',
      'coca sem acucar 350ml',
      'coca sem acucar lata',
      'coca-cola sem acucar lata',
      'coca-cola sem acucar',
      'coca sem acucar',
      'coca zero lata',
      'coca lata zero',
      'coca-cola zero lata',
      'coca-cola zero 350ml',
      'coca zero 350ml',
      'coca zero 350',
      'coca zero',
    ],
  },
  {
    id: 'beb_coca_original_350',
    nome: 'Coca-Cola Original 350ml',
    preco: 8.5,
    aliases: [
      'coca-cola original 350ml',
      'coca original 350ml',
      'coca original lata',
      'coca lata original',
      'coca normal lata',
      'coca lata normal',
      'coca-cola lata',
      'coca lata',
      'coca original',
      'coca normal',
      'coca 350ml',
      'coca 350',
      'coca-cola',
      'coca',
    ],
  },

  // Vinhos
  {
    id: 'vin_san_telmo',
    nome: 'Vinho Tinto Argentino San Telmo Malbec 750ml',
    preco: 79.9,
    aliases: [
      'vinho san telmo malbec',
      'vinho san telmo',
      'san telmo malbec',
      'san telmo',
      'vinho malbec',
    ],
  },
  {
    id: 'vin_la_plata',
    nome: 'Vinho La Plata Branco Argentino 750ml',
    preco: 55.9,
    aliases: [
      'vinho la plata branco',
      'vinho la plata',
      'la plata branco',
      'la plata',
    ],
  },
  {
    id: 'vin_cavic',
    nome: 'Vinho Tinto Seco Argentino Cavic 750ml',
    preco: 40.0,
    aliases: ['vinho cavic', 'vinho tinto cavic', 'cavic tinto', 'cavic'],
  },

  // Empanadas Salgadas e Doces
  {
    id: 'emp_queijo_cebola',
    nome: 'Empanada de Queijo com Cebola Caramelizada',
    preco: 14.0,
    aliases: [
      'queijo com cebola caramelizada',
      'queijo e cebola caramelizada',
      'queijo cebola caramelizada',
      'cebola caramelizada com queijo',
      'cebola caramelizada',
      'queijo com cebola',
      'queijo e cebola',
      'queijo cebola',
    ],
  },
  {
    id: 'emp_queijo_tomate',
    nome: 'Empanada de Queijo, Tomate, Manjericão e Orégano',
    preco: 14.0,
    aliases: [
      'queijo, tomate, manjericao e oregano',
      'queijo tomate manjericao e oregano',
      'queijo, tomate e manjericao',
      'queijo tomate manjericao',
      'queijo tomate e manjericao',
      'queijo com tomate e manjericao',
      'queijo e tomate',
      'queijo com tomate',
      'queijo tomate',
      'caprese',
      'manjericao',
      'queijo',
    ],
  },
  {
    id: 'emp_carne',
    nome: 'Empanada de Carne com Ovos',
    preco: 14.0,
    aliases: [
      'empanada carne com ovo',
      'carne com ovos',
      'carne com ovo',
      'carne e ovo',
      'carne e ovos',
      'carne bovina',
      'carne moida',
      'carne tradicional',
      'carne',
    ],
  },
  {
    id: 'emp_ Frango com Espinafre e Cheddar',
    nome: 'Empanada de Frango com Espinafre e Cheddar',
    preco: 14.0,
    aliases: [
      'frango com espinafre e cheddar',
      'frango, espinafre e cheddar',
      'frango e espinafre com cheddar',
      'frango espinafre cheddar',
      'frango com cheddar',
      'frango cheddar',
      'frango com espinafre',
      'frango',
    ],
  },
  {
    id: 'emp_Espinafre com Ricota e Tomate Seco',
    nome: 'Empanada de Espinafre com Ricota e Tomate Seco',
    preco: 14.0,
    aliases: [
      'espinafre com ricota e tomate seco',
      'espinafre, ricota e tomate seco',
      'espinafre ricota tomate seco',
      'ricota, espinafre e tomate seco',
      'ricota espinafre e tomate seco',
      'ricota com espinafre e tomate seco',
      'ricota e espinafre com tomate seco',
      'espinafre com ricota',
      'espinafre e ricota',
      'espinafre ricota',
      'ricota com espinafre',
      'ricota e espinafre',
      'ricota e tomate seco',
      'ricota',
      'espinafre',
    ],
  },
  {
    id: 'emp_Escarola com Queijo',
    nome: 'Empanada de Escarola com Queijo',
    preco: 14.0,
    aliases: [
      'escarola com queijo',
      'escarola e queijo',
      'escarola queijo',
      'escarola',
    ],
  },
  {
    id: 'emp_Bacon Cheeseburger',
    nome: 'Empanada Bacon Cheeseburger',
    preco: 14.0,
    aliases: [
      'bacon cheeseburger',
      'bacon cheeseburguer',
      'bacon x burger',
      'bacon x burguer',
      'bacon x-burger',
      'cheeseburger',
      'cheeseburguer',
      'bacon burger',
      'bacon',
    ],
  },
  {
    id: 'emp_hamburguer',
    nome: 'Empanada Hamburguer',
    preco: 14.0,
    aliases: [
      'empanada hamburguer',
      'empanada de hamburguer',
      'hamburguer',
    ],
  },
  {
    id: 'empcalabresa',
    nome: 'Empanada de Calabresa com Cream Cheese',
    preco: 14.0,
    aliases: [
      'calabresa com cream cheese',
      'calabresa e cream cheese',
      'calabresa cream cheese',
      'calabresa creamcheese',
      'calabreza com cream cheese',
      'calabresa',
      'calabreza',
    ],
  },
  {
    id: 'emp_palmito',
    nome: 'Empanada de Palmito',
    preco: 14.0,
    aliases: ['palmito pupunha', 'palmito cremoso', 'palmito'],
  },
  {
    id: 'emp_Atum',
    nome: 'Empanada de Atum com Queijo',
    preco: 14.0,
    aliases: [
      'atum com queijo',
      'atum e queijo',
      'atum queijo',
      'atun com queijo',
      'atum',
      'atun',
    ],
  },
  {
    id: 'empchocolate',
    nome: 'Empanada de Chocolate ao Leite com Morango',
    preco: 16.9,
    aliases: [
      'chocolate ao leite com morango',
      'chocolate com morango',
      'chocolate e morango',
      'chocolate morango',
      'morango com chocolate',
      'chocolate',
    ],
  },
  {
    id: 'emp_romeu',
    nome: 'Empanada Romeu e Julieta',
    preco: 14.5,
    aliases: [
      'romeu e julieta',
      'romeu julieta',
      'goiabada com queijo',
      'goiabada e queijo',
      'romeu',
      'goiabada',
    ],
  },
];

/** Alias dictionary only. The legacy prices are NEVER used by the live order flow. */
export function aliasesForCatalogName(
  name: string,
  extraAliases?: readonly string[] | null
): string[] {
  const full = normalize(name);
  const short = full.replace(/^empanadas?\s+(?:de\s+)?/, '');
  const known = CATALOG_PRODUCTS.find(
    (product) => normalize(product.nome) === full
  );
  const shorthand =
    /^(carne|calabresa|escarola|palmito|frango|atum|espinafre)\b/.exec(
      short
    )?.[1];
  const custom = (extraAliases ?? [])
    .filter((a): a is string => typeof a === 'string')
    .map((a) => normalize(a))
    .filter(Boolean);
  return Array.from(
    new Set([
      full,
      short,
      ...(known?.aliases ?? []),
      ...custom,
      ...(shorthand ? [shorthand] : []),
    ])
  );
}

// Palavras-chave que indicam intenção de pedir
const ORDER_VERB_PATTERNS = [
  'quero',
  'queria',
  'vou querer',
  'gostaria',
  'manda',
  'mandar',
  'envia',
  'enviar',
  'entrega',
  'entregar',
  'me ve',
  'me vê',
  'pedir',
  'pedido',
  'fazer pedido',
  'faz um pedido',
  'anota',
  'traz',
  'trazer',
];

/**
 * Detecta mensagens de abertura/consulta inicial de atendimento ("Olá, quero fazer um pedido,
 * vocês estão abertos?", "Posso fazer um pedido por aqui?", "Vocês têm combo?") que ainda NÃO
 * contêm sabores nem itens específicos do cardápio.
 */
export function isOrderOpeningWithoutItems(text: string): boolean {
  if (!text || !text.trim()) return false;
  if (/LA\s+EMPANADAS\s*[-–—]\s*NOVO\s+PEDIDO/i.test(text)) return false;
  const norm = normalize(text).replace(/\s+/g, ' ').trim();
  if (!norm) return false;

  // Se houver dígito numérico (ex: "2 carne", "combo 4"), não é saudação vazia
  if (/\d/.test(norm)) return false;

  const openingOrderQuestion =
    /^(?:(?:oi|ola|alo|opa|muito\s+boa\s+noite|boa\s+noite|boa\s+tarde|bom\s+dia|tudo\s+bem)[,!.\s?]*)*(?:(?:quero|gostaria(?:\s+de)?|vou\s+querer|queria|posso|da\s+pra|consigo|como\s+faco\s+(?:para|pra))\s+(?:fazer\s+(?:um\s+)?pedido|pedir(?:\s+empanadas?)?)(?:\s+(?:por\s+aqui|aqui|pelo\s+whatsapp|no\s+whatsapp))?(?:\s+(?:na|no|da|em|pelo)\s+la\s+empanadas(?:\s+argentinas)?)?)(?:[,;.\s?!]+(?:voces\s+)?(?:estao\s+(?:abertos?|atendendo|funcionando)|ta\s+aberto|esta\s+aberto)(?:\s+agora|\s+hoje)?)?[.!?]*$/;
  if (openingOrderQuestion.test(norm)) return true;

  const reverseOpeningQuestion =
    /^(?:(?:oi|ola|alo|opa|boa\s+noite|boa\s+tarde|bom\s+dia)[,!.\s?]*)*(?:voces\s+)?(?:estao\s+(?:abertos?|atendendo|funcionando)|ta\s+aberto|esta\s+aberto)(?:\s+agora|\s+hoje)?(?:[,;.\s?!]+(?:quero|gostaria(?:\s+de)?|queria|posso)\s+(?:fazer\s+(?:um\s+)?pedido|pedir)(?:\s+por\s+aqui)?)?[.!?]*$/;
  if (reverseOpeningQuestion.test(norm)) return true;

  const genericComboQuestion =
    /^(?:(?:oi|ola|boa\s+noite|boa\s+tarde|bom\s+dia)[,!.\s?]*)*(?:voces\s+)?(?:tem|trabalham\s+com|quais(?:\s+sao)?\s+os)\s+combos?[.!?]*$/;
  if (genericComboQuestion.test(norm)) return true;

  return false;
}

/**
 * 1. Pré-checagem: detecta se a mensagem possui indicativos de pedido.
 * Utilizado pelo Fast-Path para NÃO disparar saudações ou cardápio estático.
 */
export function hasOrderIntent(text: string): boolean {
  if (!text || text.trim().length === 0) return false;
  if (isSiteOrderMessage(text)) {
    const sitePayload = parseSiteOrderToJson(text);
    if (sitePayload && sitePayload.items.length > 0) return true;
  }
  const cleanedText = normalizeSiteOrderText(text);
  const normalized = normalize(cleanedText);

  // Perguntas puramente informativas sobre cardápio/horário sem números nem sabores específicos
  const isPureFaq =
    (normalized.includes('cardapio') ||
      normalized.includes('menu') ||
      normalized.includes('horario') ||
      normalized.includes('qual o pix') ||
      normalized.includes('chave pix')) &&
    !/\d/.test(normalized) &&
    !Object.keys(WORD_TO_NUMBER).some((w) =>
      new RegExp(`\\b${w}\\b`).test(normalized)
    );

  if (isPureFaq) return false;

  // Saudações genéricas de abertura ("Olá, quero fazer um pedido na La Empanadas, vocês estão abertos agora?", "Posso fazer um pedido por aqui?") sem sabor nem quantidade
  if (isOrderOpeningWithoutItems(cleanedText)) return false;

  // Se o parser determinístico já consegue extrair itens válidos do cardápio, tem intenção de pedido garantida!
  const parsed = parseTextOrder(cleanedText);
  if (parsed.hasItems || parsed.unresolved?.length) {
    return true;
  }

  // Verifica se há verbos de pedido combinados com termos de cardápio (ignorando o nome da própria loja)
  const withoutBrand = normalized.replace(
    /\bla\s+empanadas(?:\s+argentinas)?\b/g,
    ' '
  );
  const hasVerb = ORDER_VERB_PATTERNS.some((v) => withoutBrand.includes(v));
  const hasFoodTerm = [
    'empanada',
    'empanadas',
    'sabor',
    'sabores',
    'carne',
    'calabresa',
    'queijo',
    'coca',
    'refrigerante',
    'combo',
  ].some((t) => withoutBrand.includes(t));

  if (hasVerb && hasFoodTerm) {
    return true;
  }

  // Verifica padrão de quantidade + qualquer sabor (ex: "2 carne", "1 calabresa", "3 de queijo")
  const quantityNumberMatch =
    /\b(?:\d+|um|uma|dois|duas|tres|quatro|cinco|seis)\s*(?:x\s*)?(?:de\s*)?(?:empanadas?\s*(?:de\s*)?)?[a-z]+/i.test(
      normalized
    );
  if (quantityNumberMatch && hasFoodTerm) {
    return true;
  }

  return false;
}

function rangesOverlap(
  r1: { start: number; end: number },
  r2: { start: number; end: number }
): boolean {
  return r1.start < r2.end && r2.start < r1.end;
}

const RETIRADA_CLAUSE_PATTERNS = [
  /^(?:para|pra|quero|prefiro|vai ser|pode ser|por)?\s*(?:retirada|retirar|retiro)(?:\s+(?:na loja|no local|no balcao|ai))?$/,
  /^(?:vou\s+)?(?:retirar|buscar|pegar)(?:\s+(?:na loja|no local|no balcao|ai))?$/,
  /^(?:no\s+)?balcao$/,
];

const DELIVERY_CLAUSE_PATTERNS = [
  /^(?:para|pra|quero|prefiro|vai ser|pode ser|por)?\s*(?:entrega|delivery|tele[\s-]?entrega)$/,
  /^(?:entrega|entregar|receber)\s+(?:em casa|no\s+(?:meu\s+)?endereco(?:\s+cadastrado)?)$/,
  /^(?:para|pra|quero|prefiro|vai ser|pode ser)?\s*entregar(?:\s+em casa)?$/,
  /^pode entregar$/,
];

const TRAILING_DELIVERY_KIND_REGEX =
  /\s+((?:para|pra)\s+(?:retirada|retirar(?:\s+(?:na\s+loja|no\s+local|no\s+balc[aã]o))?|entrega|delivery|entregar(?:\s+em\s+casa)?)|e\s+(?:para\s+|pra\s+)?(?:retirada|retirar(?:\s+(?:na\s+loja|no\s+local|no\s+balc[aã]o))?|entrega|delivery))\.?$/i;

function matchDeliveryKindClause(
  clause: string
): 'delivery' | 'retirada' | null {
  const cleaned = normalize(clause)
    .replace(/^(?:ok|okay|certo|beleza|sim|entendi)\s+/, '')
    .replace(/[.!]+$/, '')
    .trim();
  if (!cleaned) return null;
  if (RETIRADA_CLAUSE_PATTERNS.some((pattern) => pattern.test(cleaned))) {
    return 'retirada';
  }
  if (DELIVERY_CLAUSE_PATTERNS.some((pattern) => pattern.test(cleaned))) {
    return 'delivery';
  }
  return null;
}

/**
 * Identifica preferência explícita de entrega (delivery) ou retirada na loja.
 * Retorna null em perguntas, negações, mensagens ambíguas ou endereços parciais.
 */
export function extractDeliveryKindFromText(
  text: string
): 'delivery' | 'retirada' | null {
  if (!text || !text.trim()) return null;
  const trimmed = text.trim();
  if (/[?？]\s*$/.test(trimmed)) return null;
  const norm = normalize(trimmed);
  if (
    /\b(?:qual|quais|quanto|como|onde|aceita|posso|da pra)\b/.test(norm) ||
    /\b(?:nao|nunca|nem|sem)\b/.test(norm)
  ) {
    return null;
  }
  const hasRetiradaTerm = /\b(?:retirada|retirar|retiro|balcao)\b/.test(norm);
  const hasDeliveryTerm =
    /\b(?:entrega|delivery|entregar|tele[\s-]?entrega)\b/.test(norm);
  if (hasRetiradaTerm && hasDeliveryTerm) return null;

  const fullMatch = matchDeliveryKindClause(norm);
  if (fullMatch) return fullMatch;

  const clauses = norm.split(/[\r\n,;!?]+|\s+[-–—]\s+/);
  let detected: 'delivery' | 'retirada' | null = null;
  for (const rawClause of clauses) {
    for (const part of rawClause.split(':')) {
      const candidate = matchDeliveryKindClause(part);
      if (!candidate) continue;
      if (detected && detected !== candidate) return null;
      detected = candidate;
    }
  }
  if (detected) return detected;

  const trailingMatch = TRAILING_DELIVERY_KIND_REGEX.exec(trimmed);
  if (trailingMatch) {
    return matchDeliveryKindClause(trailingMatch[1]);
  }
  return null;
}

function stripDeliveryKindClauses(
  input: string,
  expectedKind: 'delivery' | 'retirada'
): string {
  const cleanedLines: string[] = [];
  for (const line of input.split(/\r?\n/)) {
    if (matchDeliveryKindClause(line) === expectedKind) continue;
    const colonParts = line.split(/(\s*:\s*)/);
    if (
      colonParts.length >= 3 &&
      matchDeliveryKindClause(colonParts[0]) === expectedKind
    ) {
      const rest = colonParts.slice(2).join('').trim();
      if (rest) cleanedLines.push(rest);
      continue;
    }
    const parts = line.split(/(\s*[,;]\s*|\s+[-–—]\s+)/);
    const kept: string[] = [];
    for (let i = 0; i < parts.length; i += 2) {
      const segment = parts[i] ?? '';
      const sep = parts[i - 1] ?? '';
      if (matchDeliveryKindClause(segment) === expectedKind) {
        continue;
      }
      if (kept.length > 0 && sep) kept.push(sep);
      if (segment) kept.push(segment);
    }
    let nextLine = kept.join('').trim();
    const trailing = TRAILING_DELIVERY_KIND_REGEX.exec(nextLine);
    if (trailing && matchDeliveryKindClause(trailing[1]) === expectedKind) {
      nextLine = nextLine.slice(0, trailing.index).trim();
    }
    if (nextLine) cleanedLines.push(nextLine);
  }
  return cleanedLines.join('\n').trim();
}

/**
 * 2. Parser Determinístico de Itens do Cardápio:
 * Extrai itens e quantidades, calculando o valor total oficial.
 */
export function parseTextOrder(text: string): ParsedOrderResult {
  return parseCatalogOrder(
    text,
    CATALOG_PRODUCTS.map((product) => ({
      ...product,
      aliases: [product.nome, ...product.aliases],
    }))
  );
}

const SITE_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stripUnavailablePrefix(id: string): string {
  return id.startsWith('__unavailable__:')
    ? id.slice('__unavailable__:'.length)
    : id;
}

function resolveSiteItemInCatalog(
  siteItem: SiteOrderJsonItem,
  catalog: ProductCatalogEntry[]
): ProductCatalogEntry | null {
  const cleanSku = siteItem.sku?.trim();
  if (cleanSku) {
    if (SITE_UUID_REGEX.test(cleanSku)) {
      const byUuid = catalog.filter(
        (entry) =>
          stripUnavailablePrefix(entry.id).toLowerCase() ===
          cleanSku.toLowerCase()
      );
      if (byUuid.length === 1) return byUuid[0];
    }

    const skuKey = cleanSku.toLowerCase().replace(/\s+/g, '');
    const byExplicitSku = catalog.filter(
      (entry) =>
        typeof entry.sku === 'string' &&
        entry.sku.toLowerCase().replace(/\s+/g, '') === skuKey
    );
    if (byExplicitSku.length === 1) return byExplicitSku[0];

    const official = findOfficialCatalogMetadata(null, cleanSku);
    if (official) {
      const targetName = normalize(official.name);
      const byOfficialName = catalog.filter(
        (entry) => normalize(entry.nome) === targetName
      );
      if (byOfficialName.length === 1) return byOfficialName[0];
    }

    const byLegacyId = catalog.filter(
      (entry) =>
        stripUnavailablePrefix(entry.id).toLowerCase().replace(/\s+/g, '') ===
        skuKey
    );
    if (byLegacyId.length === 1) return byLegacyId[0];
  }

  if (siteItem.name?.trim()) {
    const targetNorm = normalize(siteItem.name);
    const shortNorm = targetNorm.replace(/^empanadas?\s+(?:de\s+)?/, '');
    const byAlias = catalog.filter((entry) =>
      [entry.nome, ...entry.aliases].some((alias) => {
        const aliasNorm = normalize(alias);
        return aliasNorm === targetNorm || aliasNorm === shortNorm;
      })
    );
    if (byAlias.length === 1) return byAlias[0];
  }

  return null;
}

function parseStructuredSitePayload(
  sitePayload: SiteOrderJsonPayload,
  rawText: string,
  catalog: ProductCatalogEntry[]
): ParsedOrderResult {
  const items: ParsedOrderItem[] = [];
  const unresolved: string[] = [];
  const orderNotes = sitePayload.notes.filter(Boolean);

  for (const siteItem of sitePayload.items) {
    const qty = siteItem.quantity;
    if (!Number.isSafeInteger(qty) || qty <= 0) {
      unresolved.push(
        `${siteItem.quantity}x ${siteItem.name || siteItem.sku || 'item'}`.trim()
      );
      continue;
    }

    const matched = resolveSiteItemInCatalog(siteItem, catalog);
    if (
      !matched ||
      !Number.isFinite(matched.preco) ||
      matched.preco <= 0
    ) {
      unresolved.push(
        `${qty}x ${siteItem.name || siteItem.sku || 'item'}`.trim()
      );
      continue;
    }

    let itemNotes = siteItem.notes?.trim() || undefined;
    if (siteItem.flavors && siteItem.flavors.length > 0) {
      const resolvedFlavors: string[] = [];
      for (const flavor of siteItem.flavors) {
        const fQty = flavor.quantity;
        const matchedFlavor = resolveSiteItemInCatalog(flavor, catalog);
        if (!matchedFlavor || !Number.isSafeInteger(fQty) || fQty <= 0) {
          unresolved.push(
            `${flavor.quantity}x ${flavor.name || flavor.sku || 'sabor'}`.trim()
          );
          continue;
        }
        if (matchedFlavor.id.startsWith('__unavailable__:')) {
          items.push({
            id: matchedFlavor.id,
            title: matchedFlavor.nome,
            quantity: fQty,
            unitPrice: matchedFlavor.preco,
            totalPrice:
              (Math.round(matchedFlavor.preco * 100) * fQty) / 100,
            requestedText: `${fQty}x ${flavor.name || matchedFlavor.nome}`,
          });
          continue;
        }
        resolvedFlavors.push(`${fQty}x ${matchedFlavor.nome}`);
        if (flavor.notes?.trim()) {
          itemNotes = appendKitchenNotes(itemNotes, [flavor.notes.trim()]);
        }
      }
      if (resolvedFlavors.length > 0) {
        const comboLine = `Sabores do combo: ${resolvedFlavors.join(', ')}`;
        itemNotes = itemNotes ? `${comboLine}\n${itemNotes}` : comboLine;
      }
    }

    if (orderNotes.length > 0) {
      itemNotes = appendKitchenNotes(itemNotes, orderNotes);
    }

    items.push({
      id: matched.id,
      title: matched.nome,
      quantity: qty,
      unitPrice: matched.preco,
      totalPrice: (Math.round(matched.preco * 100) * qty) / 100,
      ...(itemNotes ? { notes: itemNotes } : {}),
      ...(matched.comboFlavorsCount && matched.comboFlavorsCount > 0
        ? { comboFlavorsCount: matched.comboFlavorsCount }
        : {}),
      requestedText: `${qty}x ${siteItem.name || matched.nome}`.trim(),
    });
  }

  const total =
    items.reduce((sum, item) => sum + Math.round(item.totalPrice * 100), 0) /
    100;
  const deliveryKind = sitePayload.deliveryKind;
  const deliveryAddress =
    deliveryKind === 'retirada' ? undefined : sitePayload.deliveryAddress;

  return {
    hasItems: items.length > 0,
    items,
    total,
    totalFormatted: `R$ ${total.toFixed(2).replace('.', ',')}`,
    ...(deliveryAddress ? { deliveryAddress } : {}),
    ...(deliveryKind ? { deliveryKind } : {}),
    rawText,
    unresolved,
    ...(orderNotes.length > 0 ? { orderNotes } : {}),
    requiresKitchenReview: items.some(
      (item) => item.notes && classifyItemNotes(item.notes) === 'review'
    ),
  };
}

/** Production callers must supply the tenant's live catalog, never mock prices. */
export function parseCatalogOrder(
  text: string,
  catalog: ProductCatalogEntry[]
): ParsedOrderResult {
  const normalizedInput = (text || '').normalize('NFC').trim();
  const sitePayload = parseSiteOrderToJson(normalizedInput);
  if (sitePayload) {
    return parseStructuredSitePayload(sitePayload, text, catalog);
  }
  const source = normalizeSiteOrderText(normalizedInput);
  const address = extractAddressFromText(source);
  const addressStart = address ? source.indexOf(address) : -1;
  const extractedDeliveryKind = address
    ? null
    : extractDeliveryKindFromText(source);
  const deliveryKind: 'delivery' | 'retirada' | undefined = address
    ? 'delivery'
    : (extractedDeliveryKind ?? undefined);
  let orderText = (
    addressStart >= 0
      ? source
          .slice(0, addressStart)
          .replace(
            /(?:,?\s*(?:entregar|entrega|manda)\s*(?:na|no|em)?\s*|(?:vou\s+colocar\s+o\s+)?endere[cç]o(?:\s+de\s+entrega)?(?:\s+aqui)?\s*:\s*)$/i,
            ''
          ) +
        '\n' +
        source.slice(addressStart + address!.length)
      : source
  )
    // Replace only addition signs adjacent to an explicit quantity. Keep the
    // character width so matched spans still refer to the original wording;
    // literal '+' inside combo names and genuine kitchen notes stay intact.
    .replace(
      /(^|[\s,;])\+(?=\s*(?:\d+|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|meia\s+duzia|uma\s+duzia)\s*(?:x\s*)?(?:de\s*)?[a-z])/gi,
      '$1 '
    )
    .trim();
  if (extractedDeliveryKind) {
    orderText = stripDeliveryKindClauses(orderText, extractedDeliveryKind);
  }
  const normalized = normalize(orderText);
  const matches: Array<{
    start: number;
    end: number;
    quantity: number;
    product: ProductCatalogEntry;
  }> = [];
  const aliases = catalog
    .flatMap((product) =>
      product.aliases.map((alias) => ({ alias: normalize(alias), product }))
    )
    .sort((a, b) => b.alias.length - a.alias.length);
  const numPattern =
    '(?:\\d+|uma\\s+duzia|meia\\s+duzia|uma|um|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)';
  for (const { alias, product } of aliases) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(
      `\\b(${numPattern})\\s*(?:x\\s*)?(?:de\\s*)?(?:empanadas?\\s*(?:de\\s*)?)?${escaped}(?!\\w)`,
      'gi'
    );
    for (const match of normalized.matchAll(regex)) {
      const start = match.index!;
      const end = start + match[0].length;
      // A minus belongs to the requested amount, never an order-list separator.
      // Leave the clause unresolved rather than silently selling its magnitude.
      if (/[-−–—]\s*$/.test(normalized.slice(0, start))) continue;
      if (matches.some((range) => rangesOverlap(range, { start, end })))
        continue;
      const rawQty = match[1].trim();
      matches.push({
        start,
        end,
        quantity: WORD_TO_NUMBER[rawQty] ?? Number(rawQty),
        product,
      });
    }
  }
  // No-quantity fallback is restricted to explicit purchase verbs.
  if (
    matches.length === 0 &&
    /\b(?:quero|queria|gostaria(?:\s+de)?|manda|envia|me ve|vou querer)\b/.test(
      normalized
    ) &&
    !/\d/.test(normalized)
  ) {
    for (const { alias, product } of aliases) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = new RegExp(`\\b${escaped}(?!\\w)`).exec(normalized);
      if (!match) continue;
      const start = match.index;
      const end = start + match[0].length;
      if (!matches.some((range) => rangesOverlap(range, { start, end })))
        matches.push({ start, end, quantity: 1, product });
    }
  }
  matches.sort((a, b) => a.start - b.start);
  const NON_ITEM_NUMBER_NOUNS =
    /^(?:minuto|minutos|segundo|segundos|momento|momentos|instante|instantes|pouco|vez|vezes|duvida|duvidas|pergunta|perguntas|coisa|coisas|informacao|informacoes|favor|atendente|humano|pessoa|pedido|pedidos|entrega|entregas|cardapio|orcamento)\b/i;
  const quantityStarts = Array.from(
    normalized.matchAll(
      new RegExp(
        `\\b(?:\\d+\\s*(?:x\\s*)?(?:de\\s*)?|(?:uma\\s+duzia|meia\\s+duzia|uma|um|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)\\s+(?:x\\s*)?(?:de\\s*)?)(?=[a-z])`,
        'gi'
      )
    )
  )
    .filter((match) => {
      if (
        matches.some(
          (range) => match.index! > range.start && match.index! < range.end
        )
      ) {
        return false;
      }
      const afterNumber = normalized.slice(match.index! + match[0].length);
      return !NON_ITEM_NUMBER_NOUNS.test(afterNumber);
    })
    .map((match) => match.index!);
  const unresolved: string[] = [];
  // Only explicit conversational framing may be discarded before the first span.
  const firstSpan = Math.min(
    matches[0]?.start ?? orderText.length,
    quantityStarts[0] ?? orderText.length
  );
  if (firstSpan < orderText.length) {
    const prefix = orderText.slice(0, firstSpan).trim();
    const filler =
      /^(?:[\s,;.!]+|(?:boa noite|bom dia|boa tarde|oi|ola|(?:vou querer|quero|queria|gostaria(?: de)?)(?:\s+pedir)?(?:\s+(?:o|a|os|as))?|por favor|manda|envia|me ve|na verdade|adicione|adicionar|acrescente|acrescentar|mais|e)\b\s*)/;
    let remaining = normalize(prefix);
    while (filler.test(remaining)) remaining = remaining.replace(filler, '');
    if (remaining) unresolved.push(prefix);
  }
  for (const start of quantityStarts) {
    if (matches.some((match) => match.start === start)) continue;
    const end = quantityStarts.find((next) => next > start) ?? orderText.length;
    unresolved.push(
      orderText
        .slice(start, end)
        .replace(/[,\n;\s]+$/g, '')
        .trim()
    );
  }
  const orderNotes: string[] = [];
  const items: ParsedOrderItem[] = matches.flatMap((match) => {
    const next =
      quantityStarts.find((start) => start > match.start) ?? orderText.length;
    const suffix = orderText
      .slice(match.end, next)
      .split(/\r?\n/)
      .filter((line, index) => {
        // Only a whole safe line AFTER the last item is order-wide. Text on
        // the item's own line and all unknown instructions retain their scope.
        if (
          match === matches.at(-1) &&
          index > 0 &&
          classifyNote(line) === 'safe'
        ) {
          orderNotes.push(line.trim());
          return false;
        }
        return true;
      })
      .join('\n')
      .replace(/[,;.\n\s!]+$/g, '')
      .replace(/\s+e\s*$/i, '')
      .replace(
        /^(?:[:\-–—,\s]+)?(?:sendo|sabores(?:\s+do\s+combo)?|escolhas?)\s*[:\-–—]?\s*$/i,
        ''
      )
      .replace(/^[:\-–—]+$/, '')
      .trim();
    if (
      !Number.isSafeInteger(match.quantity) ||
      match.quantity <= 0 ||
      !Number.isFinite(match.product.preco) ||
      match.product.preco <= 0
    ) {
      unresolved.push(orderText.slice(match.start, next).trim());
      return [];
    }
    return [
      {
        id: match.product.id,
        title: match.product.nome,
        quantity: match.quantity,
        unitPrice: match.product.preco,
        totalPrice:
          (Math.round(match.product.preco * 100) * match.quantity) / 100,
        ...(suffix ? { notes: suffix } : {}),
        ...(match.product.comboFlavorsCount &&
        match.product.comboFlavorsCount > 0
          ? { comboFlavorsCount: match.product.comboFlavorsCount }
          : {}),
        requestedText: orderText.slice(match.start, match.end).trim(),
      },
    ];
  });
  if (orderNotes.length) {
    for (const item of items)
      item.notes = appendKitchenNotes(item.notes, orderNotes);
  }
  const total =
    items.reduce((sum, item) => sum + Math.round(item.totalPrice * 100), 0) /
    100;
  if (!items.length && !unresolved.length && address && orderText)
    unresolved.push(orderText);
  if (
    !items.length &&
    !unresolved.length &&
    /^(?:quero|manda|envia|me ve|vou querer)\s+/.test(normalized) &&
    !/\b(?:saber|ver|cardapio|menu|horario|preco|pix)\b/.test(normalized) &&
    !isOrderOpeningWithoutItems(orderText)
  )
    unresolved.push(orderText);
  return {
    hasItems: items.length > 0,
    items,
    total,
    totalFormatted: `R$ ${total.toFixed(2).replace('.', ',')}`,
    deliveryAddress: address || undefined,
    ...(deliveryKind ? { deliveryKind } : {}),
    rawText: text,
    unresolved,
    ...(orderNotes.length ? { orderNotes } : {}),
    requiresKitchenReview: items.some(
      (item) => item.notes && classifyItemNotes(item.notes) === 'review'
    ),
  };
}

/**
 * 3. Identifica se a mensagem contém um endereço de entrega.
 */
export function extractAddressFromText(text: string): string | null {
  if (!text) return null;
  const trimmed = text.trim();

  // Prefixos comuns de endereço no Brasil
  const addressPrefixMatch = trimmed.match(
    /\b(?:entregar\s+(?:na|no|em)\s+|endereco(?:\s+de\s+entrega)?(?:\s+e)?:\s*|manda\s+(?:na|no|em)\s+)?(\b(?:rua|r\.|r|av\.|av|avenida|alameda|al\.|al|travessa|tv\.|tv|rodovia|rod\.|rod|estrada|quadra|qd\.|condominio|bairro)\s+[^,\n]+(?:,\s*\d+)?(?:(?:\.\s*(?=cep\b)|[^.\n])*))/i
  );

  if (addressPrefixMatch && addressPrefixMatch[1]) {
    let candidate = addressPrefixMatch[1].trim();
    if (/^bairro\b/i.test(candidate)) return null;
    // After the house number, quantity and kitchen-note clauses are not address
    // locality. Preserve their full suffix for item extraction or clarification.
    // A number immediately after the street type belongs to its name (Rua 7
    // de Setembro), not the house. A later comma may introduce an order item.
    const houseNumber = Array.from(
      candidate.matchAll(/,\s*\d+[a-z]?\b|\s+\d+[a-z]?\b/gi)
    ).find((match) => {
      const before = normalize(candidate.slice(0, match.index));
      const after = candidate.slice(match.index + match[0].length);
      // CEPs and complement numbers cannot stand in for the house number.
      return (
        /\s/.test(before.trim()) &&
        !/\b(?:cep|apto|apt|ap|apartamento|bloco|torre|casa|lote|quadra|andar|sala|km)\s*\.?\s*$/.test(
          before
        ) &&
        !/\d{8}/.test(match[0]) &&
        !/^-\d/.test(after)
      );
    });
    if (!houseNumber) return null;
    if (houseNumber) {
      const numberEnd = houseNumber.index + houseNumber[0].length;
      // Once locality text is present, a new separated clause is NOT address
      // text by default. Recognize complete address complements, not a growing
      // denylist of kitchen vocabulary. Unknown suffixes stay in orderText so
      // the caller must clarify/review them before checkout.
      const tail = candidate.slice(numberEnd);
      const separators = Array.from(
        // A digit-to-digit hyphen is part of a CEP, not a clause boundary.
        tail.matchAll(/[,;:/()]|\.\s+(?=cep\b)|(?<!\d)[-–—]|[-–—](?!\d)|\s+e\s+/gi)
      );
      const unknownClause = separators.find((separator, index) => {
        if (!tail.slice(0, separator.index).trim()) return false;
        const clause = tail
          .slice(
            separator.index + separator[0].length,
            separators[index + 1]?.index ?? tail.length
          )
          .trim();
        if (!clause) return false;
        // A repeated street locality after an explicit neighborhood is a
        // bounded city label, not permission to consume arbitrary prose.
        const streetLocality = normalize(candidate.slice(0, houseNumber.index))
          .replace(/^\S+\s+/, '')
          .replace(/,\s*$/, '')
          .trim();
        if (
          separator[0] === ',' &&
          /\b(?:bairro|vila|jardim|parque)\s+[a-z\s]+$/.test(
            normalize(tail.slice(0, separator.index))
          ) &&
          normalize(clause) === streetLocality
        )
          return false;
        // A numbered apartment may precede the locality. Only accept an
        // explicit locality marker here, never arbitrary text after a complement.
        if (
          /^\s*(?:apto|apt|ap|apartamento)\s*\.?\s*\d+(?:\s*[a-z])?\s*$/i.test(
            tail.slice(0, separator.index)
          ) &&
          /^(?:centro|bairro\s+[a-z\s]+)$/i.test(normalize(clause))
        )
          return false;
        return !(
          /^(?:(?:(?:apto|apt|ap|apartamento|bloco|torre|lote|quadra|andar|sala|km)\s*\.?\s*[a-z0-9]+|(?:casa|sobrado|fundos|frente|terreo)(?:\s*\.?\s*[a-z0-9]+)?|\d+\s*(?:andar|bloco|torre|apartamento|apto|apt|ap|casa|lote|quadra|sala)|(?:cep\s*)?\d{5}-\d{3}|cep\s*\d{8}|sem\s+(?:numero(?:\s+no\s+portao)?|saida)|com\s+(?:portaria|acesso|entrada)|santo\s+andre|sao\s+caetano(?:\s+do\s+sul)?|sao\s+bernardo(?:\s+do\s+campo)?|sao\s+paulo|diadema|maua|ribeirao\s+pires|brasil)\s*)+$/.test(
            normalize(clause)
          ) ||
          /^(?:AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$/i.test(
            clause
          )
        );
      });
      if (unknownClause)
        candidate = candidate.slice(0, numberEnd + unknownClause.index).trim();
      const remainder = normalize(candidate).slice(numberEnd);
      const orderBoundary = Array.from(
        remainder.matchAll(
          /(?:[,;/-]\s*|\s+e\s+|\s+)((?:\d+|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|meia\s+duzia|uma\s+duzia)\b\s*(?:x\s*)?(?:de\s*)?(?=[a-z])|(?:sem|com|observacao|obs|quero|adicione|acrescente)\b)/g
        )
      ).find((match) => {
        const before = remainder.slice(0, match.index);
        const clause = remainder.slice(
          match.index! + match[0].length - match[1].length
        );
        // Address complements are not quantities or kitchen instructions. Keep
        // scanning so a commercial clause after a complement is still retained.
        if (
          /^(?:sem\s+(?:numero|saida)|com\s+(?:portaria|acesso|entrada))\b/.test(
            clause
          )
        )
          return false;
        if (
          /^(?:sem|com|observacao|obs|quero|adicione|acrescente)\b/.test(clause)
        )
          return true;
        return (
          !/(?:apto|apt|ap|apartamento|bloco|torre|casa|lote|quadra|andar|sala|km|cep|bairro|vila|jardim|parque|condominio)\s*\.?\s*$/i.test(
            before
          ) &&
          !/^(?:andar|bloco|torre|apartamento|apto|apt|ap|casa|lote|quadra|sala)\b/.test(
            remainder.slice(match.index! + match[0].length)
          )
        );
      });
      if (orderBoundary)
        candidate = candidate.slice(0, numberEnd + orderBoundary.index).trim();
    }
    if (candidate.length >= 8) {
      return candidate;
    }
  }

  return null;
}

/** Structural completeness, not a geocoding or service-area approval. */
export function isCompleteDeliveryAddress(text: string): boolean {
  const address = text.trim();
  if (!address || extractAddressFromText(address) !== address) return false;
  // A street name, explicit house number and locality text after it are required.
  return /^(?:rua|r\.?|avenida|av\.?|alameda|al\.?|travessa|tv\.?|rodovia|rod\.?|estrada|quadra|qd\.?|condominio)\s+[^\n]+?(?:,\s*|\s+)\d+[a-z]?(?:\s*[,;-]\s*|\s+)[^\n]*[a-z][^\n]*$/i.test(
    normalize(address)
  );
}

export type PartialDeliveryAddressInspection =
  | { status: 'empty' }
  | { status: 'complete'; formatted: string }
  | { status: 'missing_neighborhood'; formatted: string }
  | { status: 'missing_number_and_neighborhood'; formatted: string };

function formatStreetAndNumberDisplay(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  // Normalize "Rua Gustavo Teixeira 74" -> "Rua Gustavo Teixeira, 74" for friendly display
  if (!trimmed.includes(',')) {
    const m = /^(.+\S)\s+(\d{1,5}[a-z]?)$/i.exec(trimmed);
    if (m) return `${m[1]}, ${m[2]}`;
  }
  return trimmed;
}

export function inspectPartialDeliveryAddress(
  address?: string | null
): PartialDeliveryAddressInspection {
  const trimmed = address?.trim() ?? '';
  if (!trimmed) return { status: 'empty' };
  if (isCompleteDeliveryAddress(trimmed)) {
    return { status: 'complete', formatted: trimmed };
  }
  const extracted = extractAddressFromText(trimmed);
  if (extracted && extracted === trimmed) {
    return {
      status: 'missing_neighborhood',
      formatted: formatStreetAndNumberDisplay(trimmed),
    };
  }
  return {
    status: 'missing_number_and_neighborhood',
    formatted: trimmed,
  };
}

const NON_ADDRESS_FOLLOWUP_TOKENS =
  /\b(?:pode\s+fechar|podemos\s+fechar|fechar|pagar|pagamento|pix|cartao|mercado\s+pago|dinheiro|confirmo|confirmar|atendente|humano|cardapio|menu|sabores|empanadas?|combos?|coca|vinhos?|quero|adicione|acrescente|tira|remova|troca|sem\s+(?!numero\b|saida\b)|com\s+(?!portaria\b|acesso\b|entrada\b)|alergic|separad|embrulh|molho|assad|obs|observacao|quanto|quais|qual|como|onde|entrega\s+gratis)\b/i;

/**
 * Detecta quando o cliente informou apenas o logradouro sem o número do imóvel
 * durante a coleta de endereço (ex.: "Rua Gustavo Teixeira" ou "Entregar na Av. Dom Pedro II").
 */
export function extractStreetWithoutNumber(text: string): string | null {
  if (!text) return null;
  const trimmed = text.trim().replace(/[.!?]+$/, '').trim();
  if (!trimmed || trimmed.includes('\n')) return null;
  const norm = normalize(trimmed);
  if (NON_ADDRESS_FOLLOWUP_TOKENS.test(norm)) return null;
  // Rejeita CEP ou complementos soltos sem número
  if (/\b(?:cep|apto|apt|ap|apartamento|bloco|torre|condominio)\b/i.test(norm)) {
    return null;
  }

  const m =
    /^(?:entregar\s+(?:na|no|em)\s+|endereco(?:\s+de\s+entrega)?(?:\s+e)?:\s*|manda\s+(?:na|no|em)\s+)?((?:rua|r\.|avenida|av\.|alameda|al\.|travessa|tv\.|rodovia|rod\.|estrada)\s+[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s.'-]{2,65})$/i.exec(
      trimmed
    );
  if (!m?.[1]) return null;
  return m[1].replace(/\s+/g, ' ').trim();
}

/**
 * Combina de forma segura uma resposta complementar (bairro, número + bairro, ou só número)
 * com um endereço parcial previamente informado no rascunho.
 */
export function tryCompletePartialDeliveryAddress(
  partialAddress: string,
  followUpText: string
): { address: string; complete: boolean } | null {
  const base = partialAddress?.trim();
  const rawFollow = followUpText?.trim().replace(/[.!]+$/, '').trim();
  if (!base || !rawFollow || rawFollow.includes('\n')) return null;
  if (rawFollow.includes('?')) return null;

  const normFollow = normalize(rawFollow);
  if (!normFollow || NON_ADDRESS_FOLLOWUP_TOKENS.test(normFollow)) return null;
  if (
    /^(?:oi|ola|opa|bom\s+dia|boa\s+tarde|boa\s+noite|sim|nao|ok|certo|beleza|obrigad[oa]|valeu|entrega|retirada)$/i.test(
      normFollow
    )
  ) {
    return null;
  }

  const inspection = inspectPartialDeliveryAddress(base);

  if (inspection.status === 'missing_neighborhood') {
    // O cliente já informou Rua + Número (ex.: "Rua Gustavo Teixeira 74") e agora enviou o Bairro
    const cleanedNeighborhood = rawFollow
      .replace(
        /^(?:meu\s+bairro\s+[eé]\s+|fica\s+no(?:\s+bairro)?\s+|[eé]\s+no(?:\s+bairro)?\s+|bairro\s*:\s*)/i,
        ''
      )
      .trim();
    if (
      !cleanedNeighborhood ||
      cleanedNeighborhood.length < 3 ||
      cleanedNeighborhood.length > 60 ||
      /^\d/.test(cleanedNeighborhood)
    ) {
      return null;
    }
    const wordCount = cleanedNeighborhood.split(/\s+/).length;
    if (wordCount > 8) return null;

    const candidate = `${base} - ${cleanedNeighborhood}`;
    if (isCompleteDeliveryAddress(candidate)) {
      return { address: candidate, complete: true };
    }
    return null;
  }

  if (inspection.status === 'missing_number_and_neighborhood') {
    // 1) Cliente enviou apenas o número (ex.: "74" ou "nº 74")
    const onlyNum = /^(?:n[º°.]?\s*|numero\s*:?\s*)?(\d{1,5}[a-z]?)$/i.exec(
      rawFollow
    );
    if (onlyNum?.[1]) {
      const candidate = `${base}, ${onlyNum[1]}`;
      if (extractAddressFromText(candidate) === candidate) {
        return { address: candidate, complete: false };
      }
      return null;
    }

    // 2) Cliente enviou número + bairro na mesma mensagem (ex.: "74, Campestre" ou "nº 74 - Campestre")
    const numAndLoc =
      /^(?:n[º°.]?\s*|numero\s*:?\s*)?(\d{1,5}[a-z]?)\s*(?:[,;-]\s*|\s+)(.+)$/i.exec(
        rawFollow
      );
    if (numAndLoc?.[1] && numAndLoc[2]) {
      const rest = numAndLoc[2].replace(/^bairro\s*:\s*/i, '').trim();
      if (rest.length >= 3 && rest.length <= 60) {
        const candidate = `${base}, ${numAndLoc[1]} - ${rest}`;
        if (isCompleteDeliveryAddress(candidate)) {
          return { address: candidate, complete: true };
        }
      }
    }
  }

  return null;
}

/**
 * 4. Identifica se o cliente confirmou o endereço anterior cadastrado.
 * Ex: "sim", "no mesmo", "pode ser", "isso", "pode entregar aí", "confirmo"
 */
export function isAddressConfirmation(text: string): boolean {
  if (!text) return false;
  const normalized = normalize(text);

  const confirmationPatterns = [
    'sim',
    'pode ser',
    'no mesmo',
    'nesse mesmo',
    'no mesmo endereco',
    'nesse mesmo endereco',
    'confirmo',
    'confirmado',
    'isso',
    'esse mesmo',
    'pode entregar nesse',
    'pode mandar nesse',
    'o mesmo',
  ];

  return confirmationPatterns.includes(normalized);
}
