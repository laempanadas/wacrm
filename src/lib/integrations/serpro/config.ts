// ============================================================
// Config & Env Validator — SERPRO Integra Contador (Server-Only)
// ============================================================

import { createSerproTlsContext } from './mtls-auth';
import {
  assertServerOnlySerpro,
  SerproError,
  type SerproConfigDiagnostic,
  type SerproEnvConfig,
} from './types';

export const SERPRO_DEFAULT_AUTH_URL =
  'https://autenticacao.sapi.serpro.gov.br/authenticate';
export const SERPRO_DEFAULT_GATEWAY_BASE_URL =
  'https://gateway.apiserpro.serpro.gov.br/integra-contador/v1';
export const SERPRO_DEFAULT_ROLE_TYPE = 'TERCEIROS';
export const SERPRO_DEFAULT_TIMEOUT_MS = 25_000;

export function onlyDigits(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.replace(/\D+/g, '');
}

/** Validação oficial Mod-11 de CNPJ (14 dígitos). */
export function isValidCnpj(raw: string | null | undefined): boolean {
  const cnpj = onlyDigits(raw);
  if (cnpj.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(cnpj)) return false;

  const calcDigit = (slice: string, weights: readonly number[]): number => {
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
      sum += Number(slice[i]) * weights[i];
    }
    const rem = sum % 11;
    return rem < 2 ? 0 : 11 - rem;
  };

  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const d1 = calcDigit(cnpj.slice(0, 12), w1);
  const d2 = calcDigit(cnpj.slice(0, 13), w2);

  return Number(cnpj[12]) === d1 && Number(cnpj[13]) === d2;
}

export function maskCnpj(raw: string | null | undefined): string | null {
  const d = onlyDigits(raw);
  if (d.length !== 14) return null;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.***/${d.slice(8, 12)}-${d.slice(12)}`;
}

function sanitizeEnvValue(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim();
}

/**
 * Remove quebras de linha, espaços acidentais e cabeçalhos PEM caso alguém tenha
 * usado `certutil -encode` em vez de `[Convert]::ToBase64String(...)`.
 */
export function sanitizeBase64Payload(raw: string | undefined): string {
  const cleaned = sanitizeEnvValue(raw)
    .replace(/-----BEGIN [^-]+-----/gi, '')
    .replace(/-----END [^-]+-----/gi, '')
    .replace(/\s+/g, '');
  return cleaned;
}

export function assertNoPublicSerproEnvLeaks(
  env: NodeJS.ProcessEnv = process.env
): void {
  assertServerOnlySerpro();
  const leakedKeys = Object.keys(env).filter(
    (k) =>
      /^NEXT_PUBLIC_SERPRO_/i.test(k) && Boolean(String(env[k] ?? '').trim())
  );
  if (leakedKeys.length > 0) {
    throw new SerproError(
      `Violação de segurança bloqueada: variáveis com prefixo NEXT_PUBLIC_ não são permitidas para credenciais SERPRO (${leakedKeys.join(', ')}). Remova o prefixo NEXT_PUBLIC_ imediatamente.`,
      'PUBLIC_ENV_LEAK_DETECTED',
      { httpStatus: 500 }
    );
  }
}

export function loadSerproConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): SerproEnvConfig {
  assertNoPublicSerproEnvLeaks(env);

  const contrato = sanitizeEnvValue(env.SERPRO_CONTRATO);
  const consumerKey = sanitizeEnvValue(env.SERPRO_CONSUMER_KEY);
  const consumerSecret = sanitizeEnvValue(env.SERPRO_CONSUMER_SECRET);
  const certPfxBase64 = sanitizeBase64Payload(env.SERPRO_CERT_PFX_BASE64);
  const certPassword = sanitizeEnvValue(env.SERPRO_CERT_PASSWORD);
  const certPemBase64 = sanitizeBase64Payload(env.SERPRO_CERT_PEM_BASE64);
  const keyPemBase64 = sanitizeBase64Payload(env.SERPRO_KEY_PEM_BASE64);

  const hasPemPair = Boolean(certPemBase64 && keyPemBase64);
  const hasPfx = Boolean(certPfxBase64 && certPassword);

  const missing: string[] = [];
  if (!contrato) missing.push('SERPRO_CONTRATO');
  if (!consumerKey) missing.push('SERPRO_CONSUMER_KEY');
  if (!consumerSecret) missing.push('SERPRO_CONSUMER_SECRET');
  if (!hasPfx && !hasPemPair) {
    if (!certPfxBase64) missing.push('SERPRO_CERT_PFX_BASE64');
    if (!certPassword) missing.push('SERPRO_CERT_PASSWORD');
  }

  if (missing.length > 0) {
    throw new SerproError(
      `Configuração SERPRO incompleta no servidor. Variáveis ausentes: ${missing.join(', ')}.`,
      'MISSING_CONFIG',
      { httpStatus: 503 }
    );
  }

  const rawContratante = onlyDigits(env.SERPRO_CNPJ_CONTRATANTE);
  const rawAutor = onlyDigits(env.SERPRO_CNPJ_AUTOR_PEDIDO);
  const rawContribuinte = onlyDigits(env.SERPRO_CNPJ_CONTRIBUINTE);

  if (rawContratante && !isValidCnpj(rawContratante)) {
    throw new SerproError(
      'SERPRO_CNPJ_CONTRATANTE inválido (informe um CNPJ válido de 14 dígitos).',
      'INVALID_CNPJ',
      { httpStatus: 400 }
    );
  }
  if (rawAutor && !isValidCnpj(rawAutor)) {
    throw new SerproError(
      'SERPRO_CNPJ_AUTOR_PEDIDO inválido (informe um CNPJ válido de 14 dígitos).',
      'INVALID_CNPJ',
      { httpStatus: 400 }
    );
  }
  if (rawContribuinte && !isValidCnpj(rawContribuinte)) {
    throw new SerproError(
      'SERPRO_CNPJ_CONTRIBUINTE inválido (informe um CNPJ válido de 14 dígitos).',
      'INVALID_CNPJ',
      { httpStatus: 400 }
    );
  }

  const cnpjContratante = rawContratante || rawContribuinte || undefined;
  const cnpjAutorPedido = rawAutor || cnpjContratante || undefined;
  const cnpjContribuinte = rawContribuinte || cnpjContratante || undefined;

  const roleType =
    sanitizeEnvValue(env.SERPRO_ROLE_TYPE) || SERPRO_DEFAULT_ROLE_TYPE;
  const authUrl = (
    sanitizeEnvValue(env.SERPRO_AUTH_URL) || SERPRO_DEFAULT_AUTH_URL
  ).replace(/\/+$/, '');
  const gatewayBaseUrl = (
    sanitizeEnvValue(env.SERPRO_GATEWAY_BASE_URL) ||
    SERPRO_DEFAULT_GATEWAY_BASE_URL
  ).replace(/\/+$/, '');

  const parsedTimeout = Number(env.SERPRO_REQUEST_TIMEOUT_MS);
  const requestTimeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout >= 3_000
      ? Math.min(60_000, Math.trunc(parsedTimeout))
      : SERPRO_DEFAULT_TIMEOUT_MS;

  return {
    contrato,
    consumerKey,
    consumerSecret,
    certPfxBase64,
    certPassword,
    certPemBase64: certPemBase64 || undefined,
    keyPemBase64: keyPemBase64 || undefined,
    cnpjContratante,
    cnpjAutorPedido,
    cnpjContribuinte,
    roleType,
    authUrl,
    gatewayBaseUrl,
    requestTimeoutMs,
  };
}

/**
 * Diagnóstico seguro (sem chamadas externas e sem vazar segredos) para validar
 * se as variáveis de ambiente e o certificado A1 em Base64 abrem no OpenSSL 3 da Vercel.
 */
export function getSerproConfigDiagnostic(
  env: NodeJS.ProcessEnv = process.env
): SerproConfigDiagnostic {
  assertNoPublicSerproEnvLeaks(env);

  const contrato = sanitizeEnvValue(env.SERPRO_CONTRATO) || null;
  const hasConsumerKey = Boolean(sanitizeEnvValue(env.SERPRO_CONSUMER_KEY));
  const hasConsumerSecret = Boolean(
    sanitizeEnvValue(env.SERPRO_CONSUMER_SECRET)
  );
  const pfxB64 = sanitizeBase64Payload(env.SERPRO_CERT_PFX_BASE64);
  const hasCertPfxBase64 = Boolean(pfxB64);
  const hasCertPassword = Boolean(sanitizeEnvValue(env.SERPRO_CERT_PASSWORD));
  const hasPemFallback = Boolean(
    sanitizeBase64Payload(env.SERPRO_CERT_PEM_BASE64) &&
      sanitizeBase64Payload(env.SERPRO_KEY_PEM_BASE64)
  );

  const missingVars: string[] = [];
  if (!contrato) missingVars.push('SERPRO_CONTRATO');
  if (!hasConsumerKey) missingVars.push('SERPRO_CONSUMER_KEY');
  if (!hasConsumerSecret) missingVars.push('SERPRO_CONSUMER_SECRET');
  if (!hasPemFallback) {
    if (!hasCertPfxBase64) missingVars.push('SERPRO_CERT_PFX_BASE64');
    if (!hasCertPassword) missingVars.push('SERPRO_CERT_PASSWORD');
  }

  const pfxDecodedBytes = hasCertPfxBase64
    ? Buffer.from(pfxB64, 'base64').byteLength
    : 0;

  let tlsContextReady = false;
  let tlsErrorCode: SerproConfigDiagnostic['tlsErrorCode'] = null;
  let tlsErrorMessage: string | null = null;

  if (missingVars.length === 0) {
    try {
      const cfg = loadSerproConfigFromEnv(env);
      createSerproTlsContext(cfg);
      tlsContextReady = true;
    } catch (err) {
      if (err instanceof SerproError) {
        tlsErrorCode = err.code;
        tlsErrorMessage = err.message;
      } else {
        tlsErrorCode = 'TLS_CONTEXT_ERROR';
        tlsErrorMessage =
          err instanceof Error
            ? err.message
            : 'Falha desconhecida ao abrir contexto TLS.';
      }
    }
  }

  const cnpjContratante =
    onlyDigits(env.SERPRO_CNPJ_CONTRATANTE) ||
    onlyDigits(env.SERPRO_CNPJ_CONTRIBUINTE) ||
    null;
  const cnpjContribuinte =
    onlyDigits(env.SERPRO_CNPJ_CONTRIBUINTE) || cnpjContratante;

  return {
    configured: missingVars.length === 0 && tlsContextReady,
    contrato,
    roleType: sanitizeEnvValue(env.SERPRO_ROLE_TYPE) || SERPRO_DEFAULT_ROLE_TYPE,
    hasConsumerKey,
    hasConsumerSecret,
    hasCertPfxBase64,
    hasCertPassword,
    hasPemFallback,
    pfxDecodedBytes,
    tlsContextReady,
    tlsErrorCode,
    tlsErrorMessage,
    cnpjContratanteMasked: maskCnpj(cnpjContratante),
    cnpjContribuinteMasked: maskCnpj(cnpjContribuinte),
    serverRegion: env.VERCEL_REGION ?? process.env.VERCEL_REGION ?? 'local',
    missingVars,
  };
}
