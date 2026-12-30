import { NextResponse, type NextRequest } from 'next/server';
import {
  checkRateLimit,
  rateLimitResponse,
  type RateLimitOptions,
} from '@/lib/rate-limit';

/**
 * Edge / Proxy Anti-Bot & WAF Request Shield.
 *
 * Designed to execute at the very front of `src/proxy.ts` BEFORE touching
 * Supabase Auth or Route Handlers so scanners, credential-stuffing bots,
 * exploit probes, oversized payloads and cross-origin CSRF attempts are
 * rejected immediately with minimal CPU and zero database load.
 *
 * Legitimate traffic preserved without friction:
 *   - Authenticated CRM browser sessions & Server Actions
 *   - Meta WhatsApp Cloud API webhooks (`/api/whatsapp/webhook`) & catalog crawler
 *   - Mercado Pago payment webhooks (`/api/payments/mercado-pago/webhook`)
 *   - Vercel / external scheduled crons (`/api/cron/[job]`, `/api/automations/cron`, `/api/flows/cron`)
 *   - Machine-to-machine Public REST API v1 (`/api/v1/[resource]`)
 *   - Public read-only menu & Meta CSV endpoints (`/api/public/[feed]`, `/api/invitations/[token]/peek`)
 */

const ALLOWED_HTTP_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

const STATE_MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const MAX_URL_LENGTH = 4096;

const PAYLOAD_LIMITS_BYTES = {
  mediaUpload: 16 * 1024 * 1024, // 16 MB (WhatsApp media / catalog / knowledge uploads)
  webhook: 2 * 1024 * 1024, // 2 MB (Meta / Mercado Pago webhook batches)
  standardApi: 1 * 1024 * 1024, // 1 MB (all standard JSON API endpoints)
} as const;

const SHIELD_RATE_LIMITS: Record<string, RateLimitOptions> = {
  auth_mutation: { limit: 20, windowMs: 60_000 },
  cron_probe: { limit: 30, windowMs: 60_000 },
  public_data: { limit: 90, windowMs: 60_000 },
  authenticated_api: { limit: 180, windowMs: 60_000 },
  public_api_v1: { limit: 240, windowMs: 60_000 },
  web_navigation: { limit: 300, windowMs: 60_000 },
  webhook_inbound: { limit: 600, windowMs: 60_000 },
};

/**
 * Known offensive vulnerability scanners, directory brute-forcers and exploit tools.
 * Intentionally excludes legitimate automation HTTP libraries (`python-httpx`,
 * `node-fetch`, `undici`, `curl`), Meta crawlers (`facebookexternalhit`,
 * `meta-externalagent`, `Facebot`), `MercadoPago`, and `vercel-cron`.
 */
const MALICIOUS_BOT_UA_RE =
  /\b(sqlmap|nikto|nuclei|acunetix|nessus|openvas|wpscan|dirbuster|gobuster|ffuf|feroxbuster|masscan|zgrab|zmeu|havij|arachni|commix|xsstrike|dalfox|morfeus|jaeles|httpx-toolkit|hydra|medusa)\b|\$\{jndi:/i;

/**
 * Secret-stealing dotfile probes, VCS metadata, cloud credentials, CMS backdoors,
 * and server-side script/dump extensions that never exist in this Next.js app.
 */
const DOTFILE_SECRET_PATH_RE =
  /^\/\.(?:env|git|svn|hg|bzr|aws|ssh|docker|npmrc|yarnrc|htaccess|htpasswd|ds_store|vscode|idea)(?:$|[/.])/i;

const EXPLOIT_ENDPOINT_PATH_RE =
  /^\/(?:wp-admin|wp-login|wp-content|wp-includes|wp-json|xmlrpc\.php|phpmyadmin|pma|myadmin|adminer|cgi-bin|vendor\/phpunit|actuator|solr|boaform|hnap1|_ignition|telescope|server-status|server-info|jmx-console|web-console|invoker|autodiscover|owa|ecp)(?:$|\/|\.)/i;

const DANGEROUS_EXTENSION_PATH_RE =
  /\.(?:php\d?|phtml|phar|asp|aspx|ashx|asmx|jsp|jspx|cgi|pl|sh|env|sql|sqlite|bak|old|orig|swp|pem|pfx|p12|key)$/i;

/**
 * WAF signatures evaluated strictly against URL pathname + query string
 * (never against JSON message bodies so legitimate customer chat messages are untouched).
 */
const PATH_TRAVERSAL_RE =
  /(?:^|[\\/])\.\.(?:[\\/]|$)|%2e%2e|(?:\/|\\)etc\/passwd|(?:\/|\\)proc\/self|win\.ini/i;

const LOG4SHELL_RE = /\$\{(?:jndi|lower|upper|env|sys|java):/i;

const SQLI_QUERY_RE =
  /\bunion\s+(?:all\s+)?select\b|\bselect\b.{1,60}\bfrom\b.{1,60}\b(?:information_schema|pg_catalog|pg_sleep|users|auth\.users)\b|\b(?:pg_sleep|waitfor\s+delay|benchmark)\s*\(|(?:'|%27)\s*(?:or|and)\s*(?:'1'='1'|1=1)\b/i;

const XSS_QUERY_RE = /<\s*script\b|javascript\s*:|onerror\s*=|onload\s*=/i;

interface IpPenaltyEntry {
  strikes: number;
  windowResetAt: number;
  quarantinedUntil: number;
}

const MAX_PENALTY_ENTRIES = 10_000;
const STRIKE_WINDOW_MS = 5 * 60_000; // 5 minutes
const MAX_STRIKES_BEFORE_QUARANTINE = 3;
const QUARANTINE_DURATION_MS = 10 * 60_000; // 10 minutes

const penaltyBox = new Map<string, IpPenaltyEntry>();

const IPV4_WITH_PORT_RE = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/;
const SAFE_IP_CHARS_RE = /^[0-9a-fA-F:.]{2,64}$/;

function sanitizeIpCandidate(raw: string | null): string | null {
  if (!raw) return null;
  let first = raw.split(',')[0]?.trim() ?? '';
  if (!first) return null;

  // Strip [IPv6]:port brackets if present
  if (first.startsWith('[')) {
    const closeIdx = first.indexOf(']');
    if (closeIdx > 1) {
      first = first.slice(1, closeIdx);
    }
  } else {
    const ipv4PortMatch = IPV4_WITH_PORT_RE.exec(first);
    if (ipv4PortMatch) {
      first = ipv4PortMatch[1];
    }
  }

  return SAFE_IP_CHARS_RE.test(first) ? first : null;
}

/**
 * Extracts the client IP giving priority to platform-verified headers
 * (`x-vercel-forwarded-for`, `cf-connecting-ip`, `x-real-ip`) over
 * raw `x-forwarded-for` so attackers cannot spoof fake IPs to bypass
 * rate limits or IP quarantine.
 */
export function extractTrustedClientIp(request: Request): string {
  const candidates = [
    request.headers.get('x-vercel-forwarded-for'),
    request.headers.get('cf-connecting-ip'),
    request.headers.get('x-real-ip'),
    request.headers.get('x-forwarded-for'),
  ];

  for (const header of candidates) {
    const clean = sanitizeIpCandidate(header);
    if (clean) return clean;
  }

  return 'unknown';
}

function sweepExpiredPenalties(now: number): void {
  for (const [ip, entry] of penaltyBox) {
    if (entry.quarantinedUntil <= now && entry.windowResetAt <= now) {
      penaltyBox.delete(ip);
    }
  }
}

function isIpQuarantined(ip: string, now: number): boolean {
  if (ip === 'unknown') return false;
  const entry = penaltyBox.get(ip);
  if (!entry) return false;
  if (entry.quarantinedUntil > now) return true;
  if (entry.windowResetAt <= now) {
    penaltyBox.delete(ip);
  }
  return false;
}

function recordWafStrike(ip: string, now: number): void {
  if (ip === 'unknown') return;

  const existing = penaltyBox.get(ip);
  if (
    !existing ||
    (existing.windowResetAt <= now && existing.quarantinedUntil <= now)
  ) {
    if (!existing && penaltyBox.size >= MAX_PENALTY_ENTRIES) {
      sweepExpiredPenalties(now);
      if (penaltyBox.size >= MAX_PENALTY_ENTRIES) {
        const oldestKey = penaltyBox.keys().next().value;
        if (oldestKey !== undefined) penaltyBox.delete(oldestKey);
      }
    }
    penaltyBox.set(ip, {
      strikes: 1,
      windowResetAt: now + STRIKE_WINDOW_MS,
      quarantinedUntil: 0,
    });
    return;
  }

  existing.strikes += 1;
  if (existing.strikes >= MAX_STRIKES_BEFORE_QUARANTINE) {
    existing.quarantinedUntil = now + QUARANTINE_DURATION_MS;
  }
}

function blockResponse(
  status: number,
  reason: string,
  message = 'Forbidden',
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Security-Block': reason,
        ...extraHeaders,
      },
    }
  );
}

function safeDecodeUrlTarget(raw: string): string {
  let current = raw.replace(/\+/g, ' ');
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

function isCsrfExemptMutationPath(pathname: string): boolean {
  return (
    pathname === '/api/whatsapp/webhook' ||
    pathname.startsWith('/api/whatsapp/webhook/') ||
    pathname === '/api/payments/mercado-pago/webhook' ||
    pathname.startsWith('/api/payments/mercado-pago/webhook/') ||
    pathname.startsWith('/api/v1/') ||
    pathname.startsWith('/api/cron/') ||
    pathname === '/api/automations/cron' ||
    pathname === '/api/flows/cron' ||
    pathname.startsWith('/api/public/')
  );
}

function resolveAllowedSameOriginHosts(request: NextRequest): Set<string> {
  const hosts = new Set<string>();

  const xfHost = request.headers
    .get('x-forwarded-host')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();
  if (xfHost) hosts.add(xfHost);

  const hostHeader = request.headers.get('host')?.trim().toLowerCase();
  if (hostHeader) hosts.add(hostHeader);

  if (request.nextUrl.host) {
    hosts.add(request.nextUrl.host.toLowerCase());
  }

  const configuredSiteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configuredSiteUrl) {
    try {
      hosts.add(new URL(configuredSiteUrl).host.toLowerCase());
    } catch {
      // Ignore malformed env var
    }
  }

  return hosts;
}

function maxPayloadBytesForPath(pathname: string): number {
  if (
    pathname === '/api/whatsapp/webhook' ||
    pathname.startsWith('/api/whatsapp/webhook/') ||
    pathname === '/api/payments/mercado-pago/webhook' ||
    pathname.startsWith('/api/payments/mercado-pago/webhook/')
  ) {
    return PAYLOAD_LIMITS_BYTES.webhook;
  }

  if (
    pathname.startsWith('/api/whatsapp/') ||
    pathname.startsWith('/api/menu/') ||
    pathname.startsWith('/api/ai/knowledge')
  ) {
    return PAYLOAD_LIMITS_BYTES.mediaUpload;
  }

  return PAYLOAD_LIMITS_BYTES.standardApi;
}

function selectRateLimitTier(
  method: string,
  pathname: string
): { tier: string; budget: RateLimitOptions } {
  if (
    (method === 'POST' &&
      (pathname === '/login' ||
        pathname === '/signup' ||
        pathname === '/forgot-password')) ||
    (pathname.startsWith('/api/invitations/') && pathname.endsWith('/redeem'))
  ) {
    return { tier: 'auth_mutation', budget: SHIELD_RATE_LIMITS.auth_mutation };
  }

  if (
    pathname.startsWith('/api/cron/') ||
    pathname === '/api/automations/cron' ||
    pathname === '/api/flows/cron'
  ) {
    return { tier: 'cron_probe', budget: SHIELD_RATE_LIMITS.cron_probe };
  }

  if (
    pathname.startsWith('/api/public/') ||
    (pathname.startsWith('/api/invitations/') && pathname.endsWith('/peek'))
  ) {
    return { tier: 'public_data', budget: SHIELD_RATE_LIMITS.public_data };
  }

  if (
    pathname === '/api/whatsapp/webhook' ||
    pathname.startsWith('/api/whatsapp/webhook/') ||
    pathname === '/api/payments/mercado-pago/webhook' ||
    pathname.startsWith('/api/payments/mercado-pago/webhook/')
  ) {
    return {
      tier: 'webhook_inbound',
      budget: SHIELD_RATE_LIMITS.webhook_inbound,
    };
  }

  if (pathname.startsWith('/api/v1/')) {
    return { tier: 'public_api_v1', budget: SHIELD_RATE_LIMITS.public_api_v1 };
  }

  if (pathname.startsWith('/api/')) {
    return {
      tier: 'authenticated_api',
      budget: SHIELD_RATE_LIMITS.authenticated_api,
    };
  }

  return { tier: 'web_navigation', budget: SHIELD_RATE_LIMITS.web_navigation };
}

/**
 * Evaluates an incoming Next.js request against IP quarantine, HTTP method
 * allowlist, bot scanner fingerprints, exploit/honeypot paths, URL WAF
 * signatures, payload size caps, CSRF origin checks, and per-IP rate limits.
 *
 * Returns a blocking `NextResponse` if the request is malicious/abusive, or
 * `null` if the request is clean and allowed to proceed.
 */
export function evaluateRequestShield(
  request: NextRequest
): NextResponse | null {
  const now = Date.now();
  const ip = extractTrustedClientIp(request);

  // 1. Immediate Penalty-Box drop for quarantined repeat-offender IPs
  if (isIpQuarantined(ip, now)) {
    return blockResponse(403, 'ip-quarantined', 'Forbidden');
  }

  // 2. HTTP Method allowlist (blocks TRACE, TRACK, CONNECT, PROPFIND, etc.)
  const method = request.method.toUpperCase();
  if (!ALLOWED_HTTP_METHODS.has(method)) {
    return blockResponse(405, 'method-not-allowed', 'Method Not Allowed', {
      Allow: 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    });
  }

  const { pathname, search } = request.nextUrl;
  const rawTarget = `${pathname}${search}`;

  // 3. Oversized URI & Null-byte injection checks
  if (rawTarget.length > MAX_URL_LENGTH) {
    recordWafStrike(ip, now);
    return blockResponse(414, 'uri-too-long', 'URI Too Long');
  }
  if (rawTarget.includes('\0') || /%00/i.test(rawTarget)) {
    recordWafStrike(ip, now);
    return blockResponse(400, 'null-byte', 'Bad Request');
  }

  // 4. Offensive Vulnerability Scanner User-Agent check
  const userAgent = request.headers.get('user-agent') ?? '';
  if (userAgent && MALICIOUS_BOT_UA_RE.test(userAgent)) {
    recordWafStrike(ip, now);
    return blockResponse(403, 'malicious-bot-ua', 'Forbidden');
  }

  // 5. Secret-stealing dotfile & CMS/backdoor exploit path checks
  if (
    DOTFILE_SECRET_PATH_RE.test(pathname) ||
    EXPLOIT_ENDPOINT_PATH_RE.test(pathname) ||
    DANGEROUS_EXTENSION_PATH_RE.test(pathname)
  ) {
    recordWafStrike(ip, now);
    return blockResponse(403, 'exploit-path', 'Forbidden');
  }

  // 6. URL & Query WAF signatures (Path Traversal, Log4Shell, SQLi, reflected XSS)
  const decodedTarget = safeDecodeUrlTarget(rawTarget);
  if (
    PATH_TRAVERSAL_RE.test(rawTarget) ||
    PATH_TRAVERSAL_RE.test(decodedTarget) ||
    LOG4SHELL_RE.test(rawTarget) ||
    LOG4SHELL_RE.test(decodedTarget) ||
    SQLI_QUERY_RE.test(decodedTarget) ||
    XSS_QUERY_RE.test(decodedTarget)
  ) {
    recordWafStrike(ip, now);
    return blockResponse(403, 'waf-signature', 'Forbidden');
  }

  // 7. Content-Length DoS guard on API endpoints
  if (pathname.startsWith('/api/')) {
    const contentLengthHeader = request.headers.get('content-length');
    if (contentLengthHeader !== null) {
      const contentLength = Number(contentLengthHeader);
      if (!Number.isFinite(contentLength) || contentLength < 0) {
        return blockResponse(400, 'invalid-content-length', 'Bad Request');
      }
      if (contentLength > maxPayloadBytesForPath(pathname)) {
        return blockResponse(413, 'payload-too-large', 'Payload Too Large');
      }
    }
  }

  // 8. CSRF Origin / Sec-Fetch-Site validation on cookie-authenticated mutations
  if (
    STATE_MUTATING_METHODS.has(method) &&
    !isCsrfExemptMutationPath(pathname)
  ) {
    const secFetchSite = request.headers
      .get('sec-fetch-site')
      ?.trim()
      .toLowerCase();
    if (secFetchSite === 'cross-site') {
      return blockResponse(
        403,
        'csrf-origin',
        'Cross-origin request blocked'
      );
    }

    const originHeader = request.headers.get('origin')?.trim();
    if (originHeader) {
      let originHost: string;
      try {
        originHost = new URL(originHeader).host.toLowerCase();
      } catch {
        return blockResponse(
          403,
          'csrf-origin',
          'Cross-origin request blocked'
        );
      }

      const allowedHosts = resolveAllowedSameOriginHosts(request);
      if (allowedHosts.size > 0 && !allowedHosts.has(originHost)) {
        return blockResponse(
          403,
          'csrf-origin',
          'Cross-origin request blocked'
        );
      }
    }
  }

  // 9. Tiered per-IP burst rate limiting
  const { tier, budget } = selectRateLimitTier(method, pathname);
  const limitResult = checkRateLimit(`shield:${tier}:${ip}`, budget);
  if (!limitResult.success) {
    const res = rateLimitResponse(limitResult);
    res.headers.set('X-Security-Block', 'rate-limit');
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }

  return null;
}

/** Test-only reset helper so unit tests never leak quarantine state. */
export function __resetRequestShieldForTests(): void {
  penaltyBox.clear();
}
