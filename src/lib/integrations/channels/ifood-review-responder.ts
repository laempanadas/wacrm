// ============================================================
// Motor Inteligente de Respostas & Guard-rails da Política de Avaliações iFood
//
// Resolve o gargalo operacional de responder avaliações manualmente:
//   - Faixa 1 (5★ sem texto): Rotação determinística entre 10 respostas humanas calorosas (0 tokens IA).
//   - Faixa 2 (4★-5★ positivas com texto): Personalizada via IA (Claude Haiku / OpenAI) + fallback humano.
//   - Faixa 3 (1★-3★ ou com tag de alerta): Retratação empática e profissional via IA + fallback seguro.
//   - Guard-rail obrigatório iFood: remove links, telefones/WhatsApp, e-mails, @redes e garante 10..300 chars.
// ============================================================

import { createHash } from 'node:crypto';
import type { AiConfig } from '@/lib/ai/types';
import { generateReply } from '@/lib/ai/generate';
import {
  IFOOD_REVIEW_MAX_ANSWER_LENGTH,
  IFOOD_REVIEW_MIN_ANSWER_LENGTH,
  type IfoodReviewQuestionV2Dto,
} from './ifood-review-connector';

export type KitchenAttentionTag =
  | 'alerta_atraso'
  | 'alerta_temperatura'
  | 'alerta_embalagem'
  | 'alerta_item_errado_faltando'
  | 'alerta_preparo_sabor'
  | 'elogio_sabor'
  | 'elogio_massa'
  | 'elogio_entrega'
  | 'elogio_capricho';

export const KITCHEN_TAG_LABELS: Record<
  KitchenAttentionTag,
  { label: string; kind: 'alert' | 'praise' }
> = {
  alerta_atraso: { label: 'Tempo / Atraso na Entrega', kind: 'alert' },
  alerta_temperatura: { label: 'Temperatura (Chegou fria)', kind: 'alert' },
  alerta_embalagem: { label: 'Embalagem / Transporte', kind: 'alert' },
  alerta_item_errado_faltando: {
    label: 'Item Trocado ou Faltando',
    kind: 'alert',
  },
  alerta_preparo_sabor: { label: 'Ponto / Preparo na Cozinha', kind: 'alert' },
  elogio_sabor: { label: 'Sabor & Recheio Elogiados', kind: 'praise' },
  elogio_massa: { label: 'Massa Assada / Crocância', kind: 'praise' },
  elogio_entrega: { label: 'Entrega Rápida / Quentinha', kind: 'praise' },
  elogio_capricho: { label: 'Capricho & Embalagem', kind: 'praise' },
};

const FIVE_STAR_NO_COMMENT_TEMPLATES: readonly string[] = [
  'Muito obrigado pelas 5 estrelas! Preparamos nossas empanadas assadas na hora com muito carinho. Esperamos te atender novamente em breve!',
  'Que alegria receber sua nota máxima! Ficamos muito felizes que tenha gostado das nossas empanadas. Até o próximo pedido!',
  'Agradecemos demais pela avaliação 5 estrelas! Nossa cozinha prepara cada empanada com todo capricho para chegar perfeita até você.',
  'Obrigado pela nota 5 e pela preferência! É um prazer enorme preparar nossas empanadas artesanais para você. Volte sempre!',
  'Muito obrigado pelo carinho da avaliação! Saber que tivemos uma experiência 5 estrelas motiva toda a nossa equipe na cozinha.',
  'Ficamos super felizes com as 5 estrelas! Conte sempre com a nossa equipe quando bater aquela vontade de empanadas assadas quentinhas.',
  'Nota 5 que aquece o coração da nossa cozinha! Muito obrigado pela confiança e preferência. Esperamos você no próximo pedido!',
  'Agradecemos de coração pelas 5 estrelas! Seguimos dedicados em entregar sempre empanadas fresquinhas e bem recheadas para você.',
  'Muito obrigado pela avaliação máxima! É uma satisfação enorme ter você como cliente. Até a próxima fornada!',
  'Que ótimo receber suas 5 estrelas! Obrigado por escolher a La Empanadas, estaremos sempre prontos para o seu próximo pedido.',
];

function normalizeAccents(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function extractFirstName(fullName?: string | null): string | null {
  if (!fullName) return null;
  const cleaned = fullName
    .replace(/[^A-Za-zÀ-ÖØ-öø-ÿ\s-]/g, ' ')
    .trim()
    .split(/\s+/)[0];
  if (!cleaned || cleaned.length < 2 || cleaned.length > 20) return null;
  const norm = normalizeAccents(cleaned);
  if (['cliente', 'consumidor', 'usuario', 'ifood'].includes(norm)) return null;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase();
}

/**
 * Detecta tags operacionais (alertas de cozinha/entrega e elogios) a partir
 * do comentário livre e das respostas estruturadas (`questions`) da Review API v2.0.
 */
export function detectKitchenAttentionTags(input: {
  score: number;
  comment?: string | null;
  questions?: IfoodReviewQuestionV2Dto[];
}): KitchenAttentionTag[] {
  const questionTexts = (input.questions ?? [])
    .flatMap((q) => [q.title, ...q.answers.map((a) => a.title)])
    .join(' ');
  const combined = normalizeAccents(`${input.comment ?? ''} ${questionTexts}`);
  if (!combined.trim()) return [];

  const tags = new Set<KitchenAttentionTag>();

  // Alertas operacionais
  if (
    /\b(atras\w*|demor\w*|1\s*hora|duas\s*horas|muito\s+tempo|esperando)\b/.test(
      combined
    )
  ) {
    tags.add('alerta_atraso');
  }
  if (/\b(fri[ao]s?|gelad[ao]s?|morn[ao]s?)\b/.test(combined)) {
    tags.add('alerta_temperatura');
  }
  if (
    /\b(embalagem|amassad\w*|vazou|abert[ao]|rasgad\w*|revirad\w*|saco\s+molhado)\b/.test(
      combined
    ) &&
    input.score <= 4
  ) {
    tags.add('alerta_embalagem');
  }
  if (
    /\b(faltou|faltando|errad[ao]s?|trocad[ao]s?|nao\s+veio|esqueceram)\b/.test(
      combined
    )
  ) {
    tags.add('alerta_item_errado_faltando');
  }
  if (
    /\b(cru[ao]s?|queimad\w*|salgad\w+\s+demais|sem\s+recheio|pouco\s+recheio|murch\w*|sec[ao]s?|duro|dura|ruim|horrivel|pessim\w*)\b/.test(
      combined
    )
  ) {
    tags.add('alerta_preparo_sabor');
  }

  // Elogios operacionais (quando nota >= 4 e sem crítica direta no mesmo eixo)
  if (input.score >= 4) {
    if (
      /\b(delici\w*|maravilhos\w*|saboros\w*|perfeit\w*|muito\s+bo[am]|excelente|sensacional|amei|bem\s+rechead\w*|melhor\s+empanada)\b/.test(
        combined
      )
    ) {
      tags.add('elogio_sabor');
    }
    if (/\b(massa|crocant\w*|assad\w*|levinha|fresquinh\w*)\b/.test(combined)) {
      tags.add('elogio_massa');
    }
    if (
      /\b(rapid\w*|quentinh\w*|antes\s+do\s+prazo|pontual)\b/.test(combined) &&
      !tags.has('alerta_atraso') &&
      !tags.has('alerta_temperatura')
    ) {
      tags.add('elogio_entrega');
    }
    if (
      /\b(caprich\w*|bem\s+embalad\w*|impecavel|cuidado)\b/.test(combined) &&
      !tags.has('alerta_embalagem')
    ) {
      tags.add('elogio_capricho');
    }
  }

  return Array.from(tags);
}

export function hasCriticalAlertTag(tags: readonly string[]): boolean {
  return tags.some((t) => t.startsWith('alerta_'));
}

/**
 * Guard-rail obrigatório da Política de Avaliações do iFood:
 *   1. Remove URLs externas, e-mails, @perfis e números de telefone/WhatsApp (proibidos pelo iFood).
 *   2. Remove aspas externas de respostas de LLM e normaliza espaços.
 *   3. Trunca de forma inteligente em fronteira de frase/palavra respeitando `<= 300` caracteres.
 *   4. Valida mínimo oficial de `>= 10` caracteres.
 */
export function sanitizeAndValidateIfoodReply(rawText: string): {
  valid: boolean;
  text: string;
  reason?: string;
} {
  let cleaned = rawText
    .replace(/^["'“”«»]+|["'“”«»]+$/g, '')
    // Remove URLs (https://..., www...., dominio.com.br)
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/\b[a-z0-9-]+\.(?:com|com\.br|net|org|app|io)(?:\/\S*)?/gi, '')
    // Remove e-mails
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '')
    // Remove @handles (Instagram/redes sociais)
    .replace(/(?:^|\s)@[a-z0-9._]{2,30}\b/gi, ' ')
    // Remove telefones brasileiros / WhatsApp (ex: (11) 95290-6285, 11 952906285, +55 11 ...)
    .replace(
      /(?:\+?55\s*)?(?:\(?\d{2}\)?\s*)?9?\d{4}[-\s.]?\d{4}\b/g,
      ''
    )
    .replace(/\s+/g, ' ')
    .replace(/\s+([,!.;:?])/g, '$1')
    .trim();

  if (cleaned.length > IFOOD_REVIEW_MAX_ANSWER_LENGTH) {
    const slice = cleaned.slice(0, IFOOD_REVIEW_MAX_ANSWER_LENGTH - 1);
    const lastSentenceEnd = Math.max(
      slice.lastIndexOf('. '),
      slice.lastIndexOf('! ')
    );
    if (lastSentenceEnd >= 80) {
      cleaned = slice.slice(0, lastSentenceEnd + 1).trim();
    } else {
      const lastSpace = slice.lastIndexOf(' ');
      cleaned = (lastSpace > 40 ? slice.slice(0, lastSpace) : slice)
        .replace(/[,;:\s]+$/, '')
        .trim() + '.';
    }
  }

  if (cleaned.length < IFOOD_REVIEW_MIN_ANSWER_LENGTH) {
    return {
      valid: false,
      text: cleaned,
      reason: `A resposta precisa ter no mínimo ${IFOOD_REVIEW_MIN_ANSWER_LENGTH} caracteres.`,
    };
  }

  return { valid: true, text: cleaned };
}

function buildDeterministicFallbackReply(params: {
  reviewId: string;
  score: number;
  comment?: string | null;
  customerName?: string | null;
  orderItemsSummary?: string | null;
  attentionTags: KitchenAttentionTag[];
  brandSignature?: string;
}): string {
  const firstName = extractFirstName(params.customerName);
  const greeting = firstName ? `Olá, ${firstName}! ` : 'Olá! ';
  const sig = params.brandSignature?.trim()
    ? ` — ${params.brandSignature.trim()}`
    : '';
  const hasAlerts = hasCriticalAlertTag(params.attentionTags);

  if (params.score >= 4 && !hasAlerts) {
    if (!params.comment?.trim() && params.score >= 5) {
      const hash = createHash('sha256').update(params.reviewId).digest()[0];
      const base =
        FIVE_STAR_NO_COMMENT_TEMPLATES[
          hash % FIVE_STAR_NO_COMMENT_TEMPLATES.length
        ];
      const candidate = firstName ? `Olá, ${firstName}! ${base}` : base;
      return sanitizeAndValidateIfoodReply(candidate).text;
    }

    const itemMention =
      params.orderItemsSummary && params.orderItemsSummary.length <= 65
        ? ` saber que aprovou seu pedido (${params.orderItemsSummary})`
        : ' receber seu elogio e sua avaliação';
    const candidate = `${greeting}Ficamos muito felizes em${itemMention}! Preparamos cada empanada assada na hora com muito carinho. Esperamos te atender novamente em breve!${sig}`;
    return sanitizeAndValidateIfoodReply(candidate).text;
  }

  // Retratação acolhedora e específica para notas 1-3 ou alertas operacionais
  let specificApology =
    'Sentimos muito que sua experiência não tenha sido perfeita como prezamos.';
  if (params.attentionTags.includes('alerta_atraso')) {
    specificApology =
      'Pedimos sinceras desculpas pela demora na entrega deste pedido.';
  } else if (params.attentionTags.includes('alerta_temperatura')) {
    specificApology =
      'Pedimos sinceras desculpas pelas empanadas não terem chegado quentinhas como saem do nosso forno.';
  } else if (params.attentionTags.includes('alerta_item_errado_faltando')) {
    specificApology =
      'Pedimos sinceras desculpas pela falha na conferência dos itens do seu pedido.';
  } else if (params.attentionTags.includes('alerta_embalagem')) {
    specificApology =
      'Pedimos sinceras desculpas pelo ocorrido com a embalagem no transporte.';
  } else if (params.attentionTags.includes('alerta_preparo_sabor')) {
    specificApology =
      'Pedimos sinceras desculpas por não termos atingido nosso padrão de preparo neste pedido.';
  }

  const candidate = `${greeting}${specificApology} Agradecemos seu feedback sincero e já alinhamos internamente com nossa equipe da cozinha e expedição para corrigir imediatamente.${sig}`;
  return sanitizeAndValidateIfoodReply(candidate).text;
}

export interface GenerateReviewReplyParams {
  reviewId: string;
  score: number;
  comment?: string | null;
  customerName?: string | null;
  orderItemsSummary?: string | null;
  questions?: IfoodReviewQuestionV2Dto[];
  attentionTags?: KitchenAttentionTag[];
  brandSignature?: string;
  aiConfig?: AiConfig | null;
}

export interface GeneratedReviewReplyResult {
  text: string;
  tier: 'template_5star' | 'ai_positive' | 'ai_recovery' | 'fallback_template';
  isNegativeOrCritical: boolean;
  attentionTags: KitchenAttentionTag[];
}

/**
 * Gera resposta pronta para publicação na Review API v2.0 (sempre validada entre 10 e 300 caracteres):
 *   - 5★ sem texto -> rotação humana instantânea (0 custo de IA).
 *   - Com texto ou 1★-4★ -> usa IA da conta (Claude Haiku / OpenAI) quando disponível,
 *     com fallback determinístico imediato para nunca travar a fila.
 */
export async function generateSmartReviewReply(
  params: GenerateReviewReplyParams
): Promise<GeneratedReviewReplyResult> {
  const attentionTags =
    params.attentionTags ??
    detectKitchenAttentionTags({
      score: params.score,
      comment: params.comment,
      questions: params.questions,
    });
  const isNegativeOrCritical =
    params.score <= 3 || hasCriticalAlertTag(attentionTags);

  // Faixa 1: 5★ sem comentário e sem alerta -> zero token LLM, resposta natural variada
  if (
    params.score >= 5 &&
    !params.comment?.trim() &&
    !isNegativeOrCritical
  ) {
    return {
      text: buildDeterministicFallbackReply({
        ...params,
        attentionTags,
      }),
      tier: 'template_5star',
      isNegativeOrCritical: false,
      attentionTags,
    };
  }

  // Faixas 2 e 3: IA personalizada quando configurada na conta
  if (params.aiConfig) {
    try {
      const firstName = extractFirstName(params.customerName);
      const qSummary = (params.questions ?? [])
        .map(
          (q) =>
            `${q.title}: ${q.answers.map((a) => a.title).join(', ')}`
        )
        .filter(Boolean)
        .join(' | ');

      const systemPrompt =
        'Você é o responsável pelo relacionamento com clientes da La Empanadas Argentinas (empanadas artesanais assadas na hora, em Santo André). ' +
        'Sua tarefa é redigir UMA resposta pública oficial para uma avaliação de cliente no iFood.\n' +
        'REGRAS OBRIGATÓRIAS DA POLÍTICA DE AVALIAÇÕES DO IFOOD:\n' +
        '1. O texto final DEVE ter entre 80 e 260 caracteres (máximo absoluto 280 caracteres).\n' +
        '2. PROIBIDO incluir telefone, WhatsApp, links/sites, @instagram, e-mail, chave Pix ou pedir para o cliente chamar fora do iFood.\n' +
        '3. PROIBIDO prometer estorno, cupom financeiro ou brinde por fora da plataforma.\n' +
        '4. Se a nota for 4 ou 5 estrelas com elogio: agradeça com calor humano mencionando especificamente o que o cliente elogiou (ou os sabores pedidos, se informados).\n' +
        '5. Se a nota for 1 a 3 estrelas ou houver reclamação: peça desculpas com humildade e empatia pelo ponto relatado, sem culpar o cliente nem discutir, e informe que já alinhou com a equipe da cozinha/expedição para correção imediata.\n' +
        '6. Retorne APENAS o texto puro da resposta, sem aspas e sem explicações extras.';

      const userPrompt = [
        `Nota: ${params.score} de 5 estrelas`,
        firstName ? `Primeiro nome do cliente: ${firstName}` : null,
        params.orderItemsSummary
          ? `Itens do pedido: ${params.orderItemsSummary}`
          : null,
        params.comment?.trim()
          ? `Comentário do cliente: "${params.comment.trim()}"`
          : 'Cliente não deixou comentário em texto.',
        qSummary ? `Marcações rápidas no app iFood: ${qSummary}` : null,
        params.brandSignature?.trim()
          ? `Assinatura opcional curta se couber: ${params.brandSignature.trim()}`
          : null,
      ]
        .filter(Boolean)
        .join('\n');

      const generated = await generateReply({
        config: params.aiConfig,
        systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      });

      const validated = sanitizeAndValidateIfoodReply(generated.text);
      if (validated.valid) {
        return {
          text: validated.text,
          tier: isNegativeOrCritical ? 'ai_recovery' : 'ai_positive',
          isNegativeOrCritical,
          attentionTags,
        };
      }
    } catch (err) {
      console.warn(
        '[ifood-review-responder] IA indisponível no momento, usando template inteligente seguro:',
        err instanceof Error ? err.message : err
      );
    }
  }

  return {
    text: buildDeterministicFallbackReply({
      ...params,
      attentionTags,
    }),
    tier: 'fallback_template',
    isNegativeOrCritical,
    attentionTags,
  };
}
