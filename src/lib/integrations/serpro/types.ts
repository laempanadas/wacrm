// ============================================================
// Types & Contracts — Receita Integra (PGDAS-D 2027 sem .pfx) & SERPRO Integra Contador
// Documentação Oficial:
//   - https://docs-integrarfb.estaleiro.serpro.gov.br/gerando_credenciais/
//   - https://docs-integrarfb.estaleiro.serpro.gov.br/servicos/simples-nacional/pgdasd2027/
// SERVER-ONLY: Nunca importe este módulo em Client Components ('use client').
// ============================================================

export type SerproProviderMode = 'receita_integra_2027' | 'loja_serpro_mtls';

export type SerproErrorCode =
  | 'CLIENT_BUNDLE_FORBIDDEN'
  | 'PUBLIC_ENV_LEAK_DETECTED'
  | 'MISSING_CONFIG'
  | 'INVALID_CNPJ'
  | 'INVALID_DOCUMENTO_AUTOR'
  | 'INVALID_CERT_BASE64'
  | 'INVALID_CERT_PASSWORD'
  | 'LEGACY_PFX_CIPHER'
  | 'TLS_CONTEXT_ERROR'
  | 'AUTH_FAILED'
  | 'UPSTREAM_ERROR'
  | 'VALIDATION_ERROR'
  | 'CONFIRMATION_REQUIRED'
  | 'NETWORK_TIMEOUT';

export interface SerproMensagemDto {
  codigo: string;
  texto: string;
}

export class SerproError extends Error {
  readonly code: SerproErrorCode;
  readonly httpStatus: number;
  readonly serproMessages: SerproMensagemDto[];
  readonly responseId: string | null;

  constructor(
    message: string,
    code: SerproErrorCode,
    options?: {
      httpStatus?: number;
      serproMessages?: SerproMensagemDto[];
      responseId?: string | null;
    }
  ) {
    super(message);
    this.name = 'SerproError';
    this.code = code;
    this.httpStatus = options?.httpStatus ?? 500;
    this.serproMessages = options?.serproMessages ?? [];
    this.responseId = options?.responseId ?? null;
  }
}

export function assertServerOnlySerpro(): void {
  if (typeof window !== 'undefined') {
    throw new SerproError(
      'O módulo Receita Integra / SERPRO é estritamente server-only e nunca pode executar no navegador.',
      'CLIENT_BUNDLE_FORBIDDEN',
      { httpStatus: 500 }
    );
  }
}

/** Códigos oficiais de tributos no PGDAS-D 2027 (Dados de Domínio — Receita Integra). */
export const PGDAS2027_TRIBUTOS = {
  IRPJ: 1001,
  CSLL: 1002,
  INSS_CPP: 1006,
  ICMS: 1007,
  IPI: 1008,
  ISS: 1010,
  CBS: 333333,
  IBS: 2756,
} as const;

/** IDs oficiais das 14 atividades condensadas do PGDAS-D 2027. */
export const PGDAS2027_ATIVIDADES = {
  /** Revenda de mercadorias e venda de mercadorias industrializadas pelo contribuinte - Anexo I */
  ANEXO_I_COMERCIO_OU_PRODUCAO_PROPRIA: 1,
  /** Operações com demais bens materiais sem incidência de ICMS - Anexo I */
  ANEXO_I_SEM_ICMS: 2,
  /** Prestação de serviços com incidência de ISS - Anexo III */
  ANEXO_III_SERVICOS_ISS: 7,
  /** Prestação de serviços sujeitos ao Fator R - Anexo III ou V */
  ANEXO_III_OU_V_FATOR_R: 9,
} as const;

/** Códigos oficiais de Qualificação Tributária no PGDAS-D 2027. */
export const PGDAS2027_QUALIFICACOES = {
  DECISAO_JUDICIAL: 1,
  LANCAMENTO_OFICIO: 3,
  IMUNIDADE: 4,
  ISENCAO: 5,
  ISENCAO_CESTA_BASICA: 7,
  SUBSTITUICAO_TRIBUTARIA: 9,
  NAO_INCIDENCIA: 10,
  TRIBUTACAO_MONOFASICA: 11,
  ANTECIPACAO_ENCERRAMENTO_ICMS: 12,
  RETENCAO_ISS: 13,
} as const;

export interface SerproEnvConfig {
  mode: SerproProviderMode;
  contrato?: string;
  /** Client ID (Receita Integra) ou Consumer Key (Loja SERPRO). */
  consumerKey: string;
  /** Client Secret (Receita Integra) ou Consumer Secret (Loja SERPRO). */
  consumerSecret: string;
  /** Usado apenas no modo legado loja_serpro_mtls. Vazio no Receita Integra 2027! */
  certPfxBase64: string;
  certPassword: string;
  certPemBase64?: string;
  keyPemBase64?: string;
  /** CNPJ de 14 dígitos titular (usado em loja_serpro_mtls ou fallback). */
  cnpjContratante?: string;
  /** CPF (11 dígitos) ou CNPJ (14 dígitos) titular das credenciais (autorPedidoDados). */
  autorPedidoDocumento?: string;
  /** CNPJ de 14 dígitos do contribuinte optante pelo Simples Nacional (tipo 2 PJ). */
  cnpjContribuinte?: string;
  roleType: string;
  authUrl: string;
  gatewayBaseUrl: string;
  pgdas2027BaseUrl: string;
  requestTimeoutMs: number;
}

export interface SerproConfigDiagnostic {
  configured: boolean;
  mode: SerproProviderMode;
  requiresCertificate: boolean;
  contrato: string | null;
  roleType: string;
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasCnpjContribuinte: boolean;
  hasCertPfxBase64: boolean;
  hasCertPassword: boolean;
  hasPemFallback: boolean;
  pfxDecodedBytes: number;
  tlsContextReady: boolean;
  tlsErrorCode: SerproErrorCode | null;
  tlsErrorMessage: string | null;
  autorDocumentoMasked: string | null;
  cnpjContribuinteMasked: string | null;
  authUrl: string;
  apiBaseUrl: string;
  serverRegion: string;
  missingVars: string[];
}

export interface SerproAuthTokenBundle {
  accessToken: string;
  /** Presente na Loja SERPRO legada; igual ao accessToken no Receita Integra 2027. */
  jwtToken: string;
  tokenType: string;
  expiresInSeconds: number;
  expiresAtMs: number;
  expiresAtIso: string;
  fromCache: boolean;
}

export type SerproOperationVerb =
  | 'Consultar'
  | 'Declarar'
  | 'Emitir'
  | 'Apoiar';

export interface SerproActorDocumento {
  /** 11 dígitos (CPF) ou 14 dígitos (CNPJ), sem pontuação. */
  numero: string;
  /** 1 = CPF, 2 = CNPJ. */
  tipo: 1 | 2;
}

export type SerproSistemaId =
  | 'PGDASD2027'
  | 'PGDASD'
  | 'SITFIS'
  | 'CAIXAPOSTAL'
  | 'DCTFWEB'
  | 'MIT'
  | 'PAGTOWEB'
  | (string & {});

export interface SerproPedidoDadosInput {
  idSistema: SerproSistemaId;
  idServico: string;
  versaoSistema?: string;
  dados: Record<string, unknown> | string;
}

/** Envelope oficial Receita Integra PGDAS-D 2027 (não possui bloco `contratante` separado). */
export interface ReceitaIntegraRequestEnvelope {
  autorPedidoDados: SerproActorDocumento;
  contribuinte: SerproActorDocumento;
  pedidoDados: {
    idSistema: string;
    idServico: string;
    versaoSistema: string;
    dados: string;
  };
}

/** Envelope legado Loja SERPRO Integra Contador v1. */
export interface SerproIntegraRequestEnvelope
  extends ReceitaIntegraRequestEnvelope {
  contratante: SerproActorDocumento;
}

export interface SerproIntegraResponseResult<TDados = unknown> {
  httpStatus: number;
  envelopeStatus: number;
  mensagens: SerproMensagemDto[];
  rawDadosText: string | null;
  parsedDados: TDados | null;
  responseId: string | null;
  etag: string | null;
}

export type PgdasRegimeApuracao = 'COMPETENCIA' | 'CAIXA';

export interface Pgdas2027QualificacaoTributaria {
  codigoTributo: number;
  id: number;
}

export interface Pgdas2027ReducaoTributaria {
  codTributo: number;
  percentualReducao: number;
}

export interface PgdasAtividadeReceitaInput {
  /** ID numérico da atividade no PGDAS-D 2027 (ex: 1 = Anexo I Comércio/Industrialização própria). */
  codigoAtividade: string | number;
  /** Receita bruta da parcela em centavos (inteiro >= 0). */
  receitaBrutaCents: number;
  /** Atalho conveniente: adiciona qualificação 11 (Tributação Monofásica) p/ CBS/bebidas. */
  pisCofinsMonofasico?: boolean;
  /** Atalho conveniente: adiciona qualificação 9 (Substituição Tributária) p/ ICMS (1007). */
  icmsSubstituicaoTributaria?: boolean;
  /** Qualificações explícitas no formato oficial `{ codigoTributo, id }`. */
  qualificacoesTributarias?: Pgdas2027QualificacaoTributaria[];
  /** Reduções explícitas no formato oficial `{ codTributo, percentualReducao }`. */
  reducoes?: Pgdas2027ReducaoTributaria[];
  mercadoExterno?: boolean;
  uf?: string | null;
  codigoMunicipio?: string | null;
}

export interface PgdasFolhaSalarioMesInput {
  /** Competência no formato AAAAMM (ex: '202701'). */
  periodo: string;
  valorFolhaCents: number;
}

export interface PgdasReceitaAnteriorInput {
  /** Competência no formato AAAAMM (apenas 1º PA como optante). */
  periodo: string;
  valorInternoCents: number;
  valorExternoCents?: number;
}

export interface PgdasValorDevidoItem {
  codigoTributo: number;
  valor: number;
}

export interface PgdasTransmitirDeclaracaoInput {
  /** CNPJ de 14 dígitos do contribuinte (tipo 2 PJ). */
  cnpjContribuinte?: string;
  /** CPF/CNPJ titular das credenciais (opcional; padrão = autor configurado ou próprio contribuinte). */
  autorPedidoDocumento?: string;
  /** Período de Apuração no formato AAAAMM (ex: '202701'). */
  periodoApuracao: string;
  /** Em 2027 o Regime de Competência é obrigatório. */
  regimeApuracao?: PgdasRegimeApuracao;
  /** Receita bruta do mercado interno em centavos no regime de competência. */
  receitaPaCompetenciaCents: number;
  /** Receita bruta do mercado externo em centavos (padrão 0). */
  receitaMercadoExternoCents?: number;
  /** Original (false -> tipoDeclaracao 1) ou Retificadora (true -> tipoDeclaracao 2). */
  retificadora?: boolean;
  valorFixoIcmsCents?: number | null;
  valorFixoIssCents?: number | null;
  atividades: PgdasAtividadeReceitaInput[];
  folhaSalarios12Meses?: PgdasFolhaSalarioMesInput[];
  receitasBrutasAnteriores?: PgdasReceitaAnteriorInput[];
  /**
   * Quando `false`, chama `/entregar-declaracao` com `indicadorTransmissao: false`
   * para a Receita Federal calcular e devolver os `valoresDevidos` SEM transmitir!
   * Quando `true`, exige `confirmarTransmissaoOficial: true`.
   */
  indicadorTransmissao?: boolean;
  indicadorComparacao?: boolean;
  valoresParaComparacao?: PgdasValorDevidoItem[];
  confirmarTransmissaoOficial: boolean;
  idServicoOverride?: string;
}

export interface PgdasConsultarDeclaracaoReciboInput {
  cnpjContribuinte?: string;
  autorPedidoDocumento?: string;
  /** Número identificador único da declaração no PGDAS-D 2027 (17 caracteres, ex: '00000000202701001'). */
  numeroDeclaracao: string;
  idServicoOverride?: string;
}

export interface PgdasConsultarDeclaracoesInput {
  cnpjContribuinte?: string;
  autorPedidoDocumento?: string;
  numeroDeclaracao?: string;
  anoCalendario?: string;
  periodoApuracao?: string;
  idSistemaOverride?: 'PGDASD' | 'PGDASD2027';
  idServicoOverride?: string;
}

export interface PgdasGerarDasInput {
  cnpjContribuinte?: string;
  autorPedidoDocumento?: string;
  /** Período de Apuração no formato AAAAMM (ex: '202701'). */
  periodoApuracao: string;
  /** Data futura opcional de consolidação/pagamento no formato AAAAMMDD. */
  dataConsolidacao?: string;
  confirmarEmissaoOficial: boolean;
  idServicoOverride?: string;
}
