import crypto from 'node:crypto';
import type {
  CommunityLink,
  EmailSettings,
  MasterclassEvent,
  RegistrationRecord,
  RegistrationStatus,
  ReportSchedule,
} from './server/types.ts';
import {
  PAYSTACK_CURRENCY_CODES,
  convertFromNgnBase,
  formatCurrencyAmount,
  normalizeAcceptedCurrencies,
  normalizeSupportedCurrency,
  toPaystackSubunitAmount,
} from './shared/currencies.ts';
import { getLiveExchangeRates, getPaystackMerchantCurrencies } from './server/fx.ts';
import {
  DEFAULT_ADMIN_PASSCODE_CREDENTIAL,
  PRIMARY_ADMIN_EMAIL,
  renderOAuthPopupCallbackHtml,
  verifyGoogleCredential,
} from './server/googleAuth.ts';

interface AssetsBinding {
  fetch(request: Request | string, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS?: AssetsBinding;
  APP_URL?: string;
  ADMIN_PASSCODE?: string;
  SESSION_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  PAYSTACK_PUBLIC_KEY?: string;
  PAYSTACK_SECRET_KEY?: string;
  BREVO_API_KEY?: string;
  BREVO_SENDER_EMAIL?: string;
  BREVO_SENDER_NAME?: string;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  SUPABASE_SECRET_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_JWKS_URL?: string;
}

const DEFAULT_EVENT: MasterclassEvent = {
  id: 'evt_ai_apps_jan_2027',
  slug: 'learn-how-to-build-apps-websites-using-ai',
  title: 'Learn How to Build Apps/Websites Using AI',
  subtitle: '7-Day Intensive Masterclass by DZN Africa',
  description:
    'A structured 7-day practical training focused on building professional websites, functional web applications, portfolios, and publishing finished projects live—accessible using either a smartphone or a PC.',
  duration: '7 days',
  date_range: '10–16 January 2027',
  time_label: '9 PM WAT',
  timezone: 'WAT (UTC+1)',
  ngn_price: 7000,
  usd_price: 6,
  accepted_currencies: [...PAYSTACK_CURRENCY_CODES],
  device_note:
    'Participants can follow the entire training using either a smartphone or a PC. A PC is not compulsory.',
  learning_outcomes: [
    'Build professional websites from clear prompts and practical layouts',
    'Build functional web applications with real user flows and working logic',
    'Create strong personal and client portfolios ready to showcase online',
    'Publish and launch completed projects live to the web',
  ],
  schedule_items: [],
  resources: [
    {
      id: 'res_prep_checklist',
      title: 'Pre-Class Preparation Checklist',
      description: 'Confirm your device setup (smartphone or PC) and browser readiness ahead of 9 PM WAT.',
      url: '',
      type: 'guide',
    },
  ],
  instructions:
    'Join the active community group below for daily session links at 9 PM WAT. Remember to generate and download your attendance ticket.',
  flyer_image_url: '/assets/aistudio/dzn_logo_3f0e2196.jpg',
  website_url: '',
  support_email: '',
  status: 'published',
  registration_open: true,
  is_featured: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const DEFAULT_EMAIL_SETTINGS: EmailSettings = {
  id: 1,
  sender_name: 'DZN Africa Masterclass',
  support_email: '',
  confirmation_subject: 'Your Masterclass Seat & Ticket Serial Are Confirmed',
  confirmation_intro:
    'Thank you for registering. Your payment has been independently verified and your participant portal is now active.',
  reminder_enabled: 1,
  reminder_delay_minutes: 60,
  reminder_max_count: 1,
  reminder_subject: 'Need Help Completing Your Masterclass Registration?',
  reminder_intro:
    'We noticed you started registering for the masterclass, and your payment has not been confirmed yet. No ticket or paid access has been issued yet.',
  updated_at: '2026-01-01T00:00:00.000Z',
};

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(extraHeaders || {}),
    },
  });
}

function sanitizeText(input: unknown, maxLen = 300): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeMultilineText(input: unknown, maxLen = 2000): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmail(email: string): boolean {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  return (
    /^[A-Za-z0-9.!#$%&'+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(trimmed) &&
    !/[%,*()\\;"'\s]/.test(trimmed)
  );
}

function isValidEventLookupKey(input: unknown): input is string {
  return typeof input === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(input.trim());
}

function isValidTicketSerial(input: unknown): input is string {
  return typeof input === 'string' && /^[A-Z0-9-]{3,40}$/i.test(input.trim());
}

function isValidTxRef(input: unknown): input is string {
  return typeof input === 'string' && /^[A-Z0-9_-]{4,80}$/i.test(input.trim());
}

function safeNonNegativeNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function safeClampedInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function isSafePaystackCheckoutUrl(input: unknown): input is string {
  if (typeof input !== 'string') return false;
  const trimmed = input.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return host === 'checkout.paystack.com' || host === 'paystack.com' || host.endsWith('.paystack.com');
  } catch {
    return false;
  }
}

function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/[\s\-()+]/g, '');
  return /^\d{7,15}$/.test(digits);
}

function isValidHttpUrl(input: string): boolean {
  try {
    const u = new URL(input.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitizeEventAssetUrl(input: unknown, maxLen = 500): string {
  const cleaned = sanitizeText(input, maxLen);
  if (!cleaned) return '';
  if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
    return cleaned;
  }
  return isValidHttpUrl(cleaned) ? cleaned : '';
}

function redactSensitiveForLog(input: unknown): string {
  const raw =
    input instanceof Error
      ? `${input.name}: ${input.message}`
      : typeof input === 'string'
        ? input
        : String(input ?? '');
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._\-~+/=]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]+/gi, '[REDACTED_PAYSTACK_KEY]')
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_\-]+/gi, '[REDACTED_SUPABASE_KEY]')
    .replace(/\bxkeysib-[A-Za-z0-9\-]+/gi, '[REDACTED_BREVO_KEY]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[REDACTED_JWT]')
    .replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, '$1***@$2')
    .slice(0, 260);
}

const WORKER_PRODUCTION_ORIGIN = 'https://dzn-africa-masterclass.dznafricamasterclass.workers.dev';

function normalizeOriginUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isWorkerCorsOriginAllowed(
  originHeader: string | null,
  requestUrl: URL,
  env: WorkerEnv,
): boolean {
  if (!originHeader) return false;
  const normalized = normalizeOriginUrl(originHeader);
  if (!normalized) return false;
  if (normalized === WORKER_PRODUCTION_ORIGIN) return true;
  if (normalized === requestUrl.origin) return true;
  const appOrigin = normalizeOriginUrl(env.APP_URL);
  if (appOrigin && normalized === appOrigin) return true;
  return false;
}

function buildWorkerContentSecurityPolicy(extraScriptSrc?: string): string {
  const scriptSrc = extraScriptSrc
    ? `script-src 'self' https://accounts.google.com https://apis.google.com ${extraScriptSrc}`
    : "script-src 'self' https://accounts.google.com https://apis.google.com";
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com",
    "frame-src https://accounts.google.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://checkout.paystack.com",
    "frame-ancestors 'none'",
  ].join('; ');
}

function withSecurityHeaders(
  response: Response,
  request: Request,
  corsOrigin?: string | null,
  extraScriptSrc?: string,
): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set('Content-Security-Policy', buildWorkerContentSecurityPolicy(extraScriptSrc));
  if (isHttpsRequest(request)) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (corsOrigin) {
    headers.set('Access-Control-Allow-Origin', corsOrigin);
    headers.set('Vary', 'Origin');
    headers.set('Access-Control-Allow-Credentials', 'true');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function getAppBaseUrl(request: Request, env: WorkerEnv): string {
  if (env.APP_URL?.trim()) {
    return env.APP_URL.trim().replace(/\/+$/, '');
  }
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}`;
}

function getPaystackConfig(env: WorkerEnv) {
  const secretKey = env.PAYSTACK_SECRET_KEY?.trim() || '';
  const publicKey = env.PAYSTACK_PUBLIC_KEY?.trim() || '';
  return {
    mode: 'live' as const,
    dbEnvironment: 'live' as const,
    secretKey,
    publicKey,
  } as const;
}

function getSupabaseServerKey(env: WorkerEnv): string {
  return env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
}

let ephemeralWorkerSessionSeed = '';

function getSessionSecret(env: WorkerEnv): string {
  if (env.SESSION_SECRET?.trim()) return env.SESSION_SECRET.trim();
  const seed =
    getSupabaseServerKey(env) ||
    env.ADMIN_PASSCODE?.trim() ||
    env.PAYSTACK_SECRET_KEY?.trim();
  if (seed) {
    return crypto.createHmac('sha256', seed).update('dzn-admin-session').digest('hex');
  }
  if (!ephemeralWorkerSessionSeed) {
    ephemeralWorkerSessionSeed = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralWorkerSessionSeed;
}

function hashPassword(password: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

function verifyPassword(password: string, storedHash: string, salt: string): boolean {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

type WorkerTokenStage = 'passcode_pending' | 'authenticated';

const ADMIN_SESSION_COOKIE = 'dzn_admin_session';
const ADMIN_SESSION_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours

function signAdminToken(
  payload: { stage: WorkerTokenStage; adminId: string; email: string; role: string; isMaster: boolean },
  env: WorkerEnv,
): string {
  const ttlMs = payload.stage === 'passcode_pending' ? 1000 * 60 * 10 : ADMIN_SESSION_TTL_MS;
  const exp = Date.now() + ttlMs;
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret(env)).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyAdminToken(
  token: string,
  env: WorkerEnv,
  expectedStage?: WorkerTokenStage,
): { stage: WorkerTokenStage; adminId: string; email: string; role: string; isMaster: boolean; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret(env)).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    if (parsed.stage !== 'passcode_pending' && parsed.stage !== 'authenticated') return null;
    if (expectedStage && parsed.stage !== expectedStage) return null;
    return parsed;
  } catch {
    return null;
  }
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

const PBKDF2_PREFIX = 'pbkdf2_sha256';
const PBKDF2_ITERATIONS = 100_000;

function hashSaltedSecret(rawSecret: string): string {
  const saltHex = crypto.randomBytes(16).toString('hex');
  const derivedHex = crypto
    .pbkdf2Sync(rawSecret, saltHex, PBKDF2_ITERATIONS, 32, 'sha256')
    .toString('hex');
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${saltHex}$${derivedHex}`;
}

function verifySaltedSecret(
  rawSecret: string,
  storedHash: string,
): { valid: boolean; needsUpgrade: boolean } {
  if (!rawSecret || !storedHash) return { valid: false, needsUpgrade: false };

  if (storedHash.startsWith(`${PBKDF2_PREFIX}$`)) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) return { valid: false, needsUpgrade: false };
    const iterations = Number(parts[1]);
    const saltHex = parts[2];
    const expectedHex = parts[3];
    if (!Number.isFinite(iterations) || iterations < 10_000 || !saltHex || !expectedHex) {
      return { valid: false, needsUpgrade: false };
    }
    const derived = crypto.pbkdf2Sync(rawSecret, saltHex, iterations, 32, 'sha256');
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return { valid: false, needsUpgrade: false };
    return { valid: crypto.timingSafeEqual(derived, expected), needsUpgrade: false };
  }

  // Legacy 64-char unsalted SHA-256 hex fallback with transparent upgrade flag
  if (/^[0-9a-f]{64}$/i.test(storedHash)) {
    const legacy = Buffer.from(hashToken(rawSecret), 'hex');
    const expected = Buffer.from(storedHash, 'hex');
    if (legacy.length !== expected.length) return { valid: false, needsUpgrade: false };
    const valid = crypto.timingSafeEqual(legacy, expected);
    return { valid, needsUpgrade: valid };
  }

  return { valid: false, needsUpgrade: false };
}

function generateParticipantAccessToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  return { rawToken, tokenHash: hashSaltedSecret(rawToken) };
}

const PORTAL_SESSION_COOKIE = 'dzn_portal_session';
const PORTAL_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

interface WorkerPortalSessionPayload {
  kind: 'portal_session';
  accessId: string;
  registrationId: string;
  eventId: string;
  isTest: boolean;
  exp: number;
}

function signPortalSessionToken(
  payload: { accessId: string; registrationId: string; eventId: string; isTest: boolean },
  env: WorkerEnv,
  ttlMs = PORTAL_SESSION_TTL_MS,
): { token: string; expiresAt: number } {
  const exp = Date.now() + ttlMs;
  const body = Buffer.from(JSON.stringify({ kind: 'portal_session', ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret(env)).update(body).digest('base64url');
  return { token: `${body}.${sig}`, expiresAt: exp };
}

function verifyPortalSessionToken(token: string, env: WorkerEnv): WorkerPortalSessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret(env)).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<WorkerPortalSessionPayload>;
    if (
      !parsed ||
      parsed.kind !== 'portal_session' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now() ||
      typeof parsed.accessId !== 'string' ||
      !parsed.accessId ||
      typeof parsed.registrationId !== 'string' ||
      !parsed.registrationId ||
      typeof parsed.eventId !== 'string' ||
      !parsed.eventId
    ) {
      return null;
    }
    return parsed as WorkerPortalSessionPayload;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(request: Request): boolean {
  try {
    const u = new URL(request.url);
    return u.protocol === 'https:' || (request.headers.get('x-forwarded-proto') || '').toLowerCase() === 'https';
  } catch {
    return true;
  }
}

function buildPortalCookieHeader(token: string, isSecure: boolean): string {
  const maxAgeSec = Math.floor(PORTAL_SESSION_TTL_MS / 1000);
  const parts = [
    `${PORTAL_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    isSecure ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecure) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

function buildClearPortalCookieHeader(isSecure: boolean): string {
  const parts = [
    `${PORTAL_SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    isSecure ? 'SameSite=None' : 'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecure) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

function buildAdminCookieHeader(token: string, isSecure: boolean): string {
  const maxAgeSec = Math.floor(ADMIN_SESSION_TTL_MS / 1000);
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    isSecure ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecure) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

function buildClearAdminCookieHeader(isSecure: boolean): string {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    isSecure ? 'SameSite=None' : 'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecure) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

function hasValidWorkerCookieMutationCsrf(request: Request, url: URL, env: WorkerEnv): boolean {
  const xrw = request.headers.get('x-requested-with');
  if (xrw && xrw.trim().length > 0) return true;
  const originHeader = request.headers.get('origin');
  if (originHeader && isWorkerCorsOriginAllowed(originHeader, url, env)) return true;
  const fwdHost = (request.headers.get('x-forwarded-host') || '').split(',')[0].trim();
  const fwdProto = (request.headers.get('x-forwarded-proto') || 'https').split(',')[0].trim();
  if (originHeader && fwdHost) {
    const normalizedOrigin = normalizeOriginUrl(originHeader);
    if (normalizedOrigin && normalizedOrigin === `${fwdProto}://${fwdHost}`) {
      return true;
    }
  }
  return false;
}

const workerRateBuckets = new Map<string, { count: number; resetAt: number }>();

function pruneWorkerRateBuckets(now: number) {
  if (workerRateBuckets.size <= 5000) return;
  for (const [k, v] of workerRateBuckets.entries()) {
    if (v.resetAt <= now) workerRateBuckets.delete(k);
  }
  if (workerRateBuckets.size > 10000) {
    workerRateBuckets.clear();
  }
}

function checkWorkerRateLimit(
  request: Request,
  keyPrefix: string,
  maxRequests: number,
  windowMs: number,
  errorMessage = 'Too many requests. Please wait a moment before trying again.',
): Response | null {
  const ip =
    request.headers.get('cf-connecting-ip') ||
    (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
    'unknown';
  const key = `${keyPrefix}:${ip}`;
  const now = Date.now();
  pruneWorkerRateBuckets(now);
  const bucket = workerRateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    workerRateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  if (bucket.count >= maxRequests) {
    return jsonResponse({ error: errorMessage }, 429);
  }
  bucket.count += 1;
  return null;
}

function extractTokenFromPortalUrl(portalUrl: string): string {
  try {
    const u = new URL(portalUrl);
    return (u.searchParams.get('token') || '').trim();
  } catch {
    return '';
  }
}

function verifyPaystackWebhookSignature(rawBody: ArrayBuffer, headerSignature: string | null, secretKey: string): boolean {
  if (!headerSignature || !secretKey) return false;
  const computed = crypto.createHmac('sha512', secretKey.trim()).update(Buffer.from(rawBody)).digest('hex');
  const a = Buffer.from(headerSignature.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(computed.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function csvEscape(val: unknown): string {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function hasSupabase(env: WorkerEnv): boolean {
  return Boolean(env.SUPABASE_URL?.trim() && getSupabaseServerKey(env));
}

async function sbFetch<T = unknown>(
  env: WorkerEnv,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    prefer?: string;
  } = {},
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const baseUrl = env.SUPABASE_URL!.trim().replace(/\/+$/, '');
  const serverKey = getSupabaseServerKey(env);
  const headers: Record<string, string> = {
    apikey: serverKey,
    'Content-Type': 'application/json',
  };
  // New sb_secret_ keys are opaque tokens and must be sent via `apikey` only; legacy JWT keys use Bearer too.
  if (!serverKey.startsWith('sb_')) {
    headers.Authorization = `Bearer ${serverKey}`;
  }
  if (options.prefer) {
    headers.Prefer = options.prefer;
  }
  const res = await fetch(`${baseUrl}/rest/v1/${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let parsed: T | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as T;
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const errMsg =
      (parsed && typeof parsed === 'object' && 'message' in parsed ? String((parsed as Record<string, unknown>).message) : '') ||
      text ||
      `Supabase HTTP ${res.status}`;
    return { ok: false, status: res.status, data: parsed, error: errMsg };
  }
  return { ok: true, status: res.status, data: parsed };
}

function normalizeEvent(row: Record<string, unknown>): MasterclassEvent {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    subtitle: String(row.subtitle || ''),
    description: String(row.description || ''),
    duration: String(row.duration),
    date_range: String(row.date_range),
    time_label: String(row.time_label),
    timezone: String(row.timezone || 'WAT (UTC+1)'),
    ngn_price: Number(row.ngn_price),
    usd_price: Number(row.usd_price),
    accepted_currencies: normalizeAcceptedCurrencies(row.accepted_currencies),
    device_note: String(row.device_note || ''),
    learning_outcomes: Array.isArray(row.learning_outcomes) ? (row.learning_outcomes as string[]) : [],
    schedule_items: Array.isArray(row.schedule_items)
      ? (row.schedule_items as MasterclassEvent['schedule_items'])
      : [],
    resources: Array.isArray(row.resources) ? (row.resources as MasterclassEvent['resources']) : [],
    instructions: String(row.instructions || ''),
    flyer_image_url: String(row.flyer_image_url || ''),
    website_url: String(row.website_url || ''),
    support_email: String(row.support_email || ''),
    status: row.status as MasterclassEvent['status'],
    registration_open: Boolean(row.registration_open),
    is_featured: Boolean(row.is_featured),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

async function getSupabaseEvents(env: WorkerEnv, includeNonPublished = false): Promise<MasterclassEvent[]> {
  const filter = includeNonPublished ? '' : 'status=eq.published&';
  const res = await sbFetch<Record<string, unknown>[]>(
    env,
    `events?${filter}order=is_featured.desc,created_at.desc`,
  );
  if (!res.ok || !Array.isArray(res.data)) {
    return includeNonPublished ? [] : [DEFAULT_EVENT];
  }
  if (res.data.length === 0 && !includeNonPublished) {
    // Check if events table has zero rows at all; if so, seed DEFAULT_EVENT
    const anyEvt = await sbFetch<Record<string, unknown>[]>(env, 'events?select=id&limit=1');
    if (anyEvt.ok && Array.isArray(anyEvt.data) && anyEvt.data.length === 0) {
      await sbFetch(env, 'events', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          id: DEFAULT_EVENT.id,
          slug: DEFAULT_EVENT.slug,
          title: DEFAULT_EVENT.title,
          subtitle: DEFAULT_EVENT.subtitle,
          description: DEFAULT_EVENT.description,
          duration: DEFAULT_EVENT.duration,
          date_range: DEFAULT_EVENT.date_range,
          time_label: DEFAULT_EVENT.time_label,
          timezone: DEFAULT_EVENT.timezone,
          ngn_price: DEFAULT_EVENT.ngn_price,
          usd_price: DEFAULT_EVENT.usd_price,
          accepted_currencies: DEFAULT_EVENT.accepted_currencies,
          device_note: DEFAULT_EVENT.device_note,
          learning_outcomes: DEFAULT_EVENT.learning_outcomes,
          schedule_items: DEFAULT_EVENT.schedule_items,
          resources: DEFAULT_EVENT.resources,
          instructions: DEFAULT_EVENT.instructions,
          flyer_image_url: DEFAULT_EVENT.flyer_image_url,
          website_url: DEFAULT_EVENT.website_url,
          support_email: DEFAULT_EVENT.support_email,
          status: DEFAULT_EVENT.status,
          registration_open: DEFAULT_EVENT.registration_open,
          is_featured: DEFAULT_EVENT.is_featured,
        },
      });
      return [DEFAULT_EVENT];
    }
  }
  return res.data.map(normalizeEvent);
}

async function getSupabaseEventByIdOrSlug(env: WorkerEnv, idOrSlug: string): Promise<MasterclassEvent | null> {
  const trimmed = String(idOrSlug || '').trim();
  if (!isValidEventLookupKey(trimmed)) return null;
  const encoded = encodeURIComponent(trimmed);
  const res = await sbFetch<Record<string, unknown>[]>(
    env,
    `events?or=(id.eq.${encoded},slug.eq.${encoded})&limit=1`,
  );
  if (!res.ok || !Array.isArray(res.data) || res.data.length === 0) return null;
  return normalizeEvent(res.data[0]);
}

async function getSupabaseEmailSettings(env: WorkerEnv): Promise<EmailSettings> {
  const res = await sbFetch<Record<string, unknown>[]>(env, 'email_settings?id=eq.1&limit=1');
  if (res.ok && Array.isArray(res.data) && res.data.length > 0) {
    const r = res.data[0];
    return {
      id: 1,
      sender_name: String(r.sender_name || DEFAULT_EMAIL_SETTINGS.sender_name),
      support_email: String(r.support_email || ''),
      confirmation_subject: String(r.confirmation_subject || DEFAULT_EMAIL_SETTINGS.confirmation_subject),
      confirmation_intro: String(r.confirmation_intro || DEFAULT_EMAIL_SETTINGS.confirmation_intro),
      reminder_enabled: r.reminder_enabled ? 1 : 0,
      reminder_delay_minutes: Number(r.reminder_delay_minutes || 60),
      reminder_max_count: Number(r.reminder_max_count || 1),
      reminder_subject: String(r.reminder_subject || DEFAULT_EMAIL_SETTINGS.reminder_subject),
      reminder_intro: String(r.reminder_intro || DEFAULT_EMAIL_SETTINGS.reminder_intro),
      updated_at: String(r.updated_at || new Date().toISOString()),
    };
  }
  await sbFetch(env, 'email_settings', {
    method: 'POST',
    prefer: 'return=minimal',
    body: {
      id: 1,
      sender_name: DEFAULT_EMAIL_SETTINGS.sender_name,
      support_email: DEFAULT_EMAIL_SETTINGS.support_email,
      confirmation_subject: DEFAULT_EMAIL_SETTINGS.confirmation_subject,
      confirmation_intro: DEFAULT_EMAIL_SETTINGS.confirmation_intro,
      reminder_enabled: true,
      reminder_delay_minutes: DEFAULT_EMAIL_SETTINGS.reminder_delay_minutes,
      reminder_max_count: DEFAULT_EMAIL_SETTINGS.reminder_max_count,
      reminder_subject: DEFAULT_EMAIL_SETTINGS.reminder_subject,
      reminder_intro: DEFAULT_EMAIL_SETTINGS.reminder_intro,
    },
  });
  return DEFAULT_EMAIL_SETTINGS;
}

function maskEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.indexOf('@');
  if (at <= 0) return trimmed;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const visible = local.length >= 3 ? local.slice(0, 2) : local.slice(0, 1);
  return `${visible}***@${domain}`;
}

async function getAppSetting(env: WorkerEnv, key: string): Promise<string | null> {
  if (!hasSupabase(env)) return null;
  const res = await sbFetch<{ value: string }[]>(
    env,
    `app_settings?key=eq.${encodeURIComponent(key)}&select=value&limit=1`,
  );
  if (res.ok && Array.isArray(res.data) && res.data.length > 0) {
    return res.data[0].value;
  }
  return null;
}

async function setAppSetting(env: WorkerEnv, key: string, value: string): Promise<void> {
  if (!hasSupabase(env)) return;
  await sbFetch(env, 'app_settings', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: { key, value, updated_at: new Date().toISOString() },
  });
}

async function deleteAppSetting(env: WorkerEnv, key: string): Promise<void> {
  if (!hasSupabase(env)) return;
  await sbFetch(env, `app_settings?key=eq.${encodeURIComponent(key)}`, {
    method: 'DELETE',
    prefer: 'return=minimal',
  });
}

interface WorkerRecoveryState {
  code_hash: string;
  expires_at: number;
  target_email: string;
  target_type: 'primary' | 'backup';
  attempts: number;
}

interface WorkerAdminRow {
  id: string;
  email: string;
  name: string;
  role: string;
  is_active?: boolean | number;
  added_by?: string | null;
  created_at?: string;
}

interface WorkerAdminResolution {
  authorized: boolean;
  isMaster: boolean;
  email: string;
  adminId?: string;
  name?: string;
  role?: 'master_admin' | 'admin';
  source?: 'master' | 'delegated_admin' | 'backup_admin';
  recoveryOnlyBackup?: boolean;
  revoked?: boolean;
}

async function getBackupAdminEmail(env: WorkerEnv): Promise<string> {
  const email = ((await getAppSetting(env, 'admin_backup_email')) || '').trim().toLowerCase();
  if (!email || email === PRIMARY_ADMIN_EMAIL) return '';
  return email;
}

async function isBackupAdminLoginEnabled(env: WorkerEnv): Promise<boolean> {
  return (await getAppSetting(env, 'admin_backup_can_login')) === 'true';
}

async function getStoredWorkerPasscodeCredential(env: WorkerEnv): Promise<{ hash: string; salt: string }> {
  const raw =
    (await getAppSetting(env, 'admin_passcode_hash')) ||
    (await getAppSetting(env, 'admin_recovered_password'));
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { hash?: string; salt?: string };
      if (parsed.hash && parsed.salt) return { hash: parsed.hash, salt: parsed.salt };
    } catch {
      // Fallback below
    }
  }
  return DEFAULT_ADMIN_PASSCODE_CREDENTIAL;
}

async function verifyWorkerAdminPasscode(env: WorkerEnv, inputPasscode: string): Promise<boolean> {
  if (!inputPasscode) return false;
  const overridden = (await getAppSetting(env, 'admin_passcode_overridden')) === 'true';
  const envPasscode = env.ADMIN_PASSCODE?.trim();

  if (!overridden && envPasscode) {
    const a = Buffer.from(inputPasscode);
    const b = Buffer.from(envPasscode);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
    return false;
  }

  const cred = await getStoredWorkerPasscodeCredential(env);
  return verifyPassword(inputPasscode, cred.hash, cred.salt);
}

async function resolveWorkerAdminAccess(env: WorkerEnv, rawEmail: string): Promise<WorkerAdminResolution> {
  const email = rawEmail.trim().toLowerCase();
  if (!email || !isValidEmail(email)) {
    return { authorized: false, isMaster: false, email: '' };
  }

  if (email === PRIMARY_ADMIN_EMAIL) {
    let masterRow: WorkerAdminRow | undefined;
    if (hasSupabase(env)) {
      const res = await sbFetch<WorkerAdminRow[]>(
        env,
        `admin_users?email=ilike.${encodeURIComponent(PRIMARY_ADMIN_EMAIL)}&limit=1`,
      );
      masterRow = res.data?.[0];
    }
    return {
      authorized: true,
      isMaster: true,
      email: PRIMARY_ADMIN_EMAIL,
      adminId: masterRow?.id || '00000000-0000-4000-8000-000000000001',
      name: masterRow?.name || 'DZN Africa Master Admin',
      role: 'master_admin',
      source: 'master',
    };
  }

  let delegatedRow: WorkerAdminRow | undefined;
  if (hasSupabase(env)) {
    const res = await sbFetch<WorkerAdminRow[]>(
      env,
      `admin_users?email=ilike.${encodeURIComponent(email)}&limit=1`,
    );
    delegatedRow = res.data?.[0];
  }

  const backupEmail = await getBackupAdminEmail(env);
  const backupCanLogin = await isBackupAdminLoginEnabled(env);

  if (delegatedRow) {
    const active = delegatedRow.is_active === undefined ? true : Boolean(delegatedRow.is_active);
    if (active) {
      return {
        authorized: true,
        isMaster: false,
        email,
        adminId: delegatedRow.id,
        name: delegatedRow.name || email.split('@')[0],
        role: 'admin',
        source: 'delegated_admin',
      };
    }
    if (backupEmail && email === backupEmail && backupCanLogin) {
      return {
        authorized: true,
        isMaster: false,
        email,
        adminId: 'backup_admin',
        name: 'Backup Administrator',
        role: 'admin',
        source: 'backup_admin',
      };
    }
    return { authorized: false, isMaster: false, email, revoked: true };
  }

  if (backupEmail && email === backupEmail) {
    if (backupCanLogin) {
      return {
        authorized: true,
        isMaster: false,
        email,
        adminId: 'backup_admin',
        name: 'Backup Administrator',
        role: 'admin',
        source: 'backup_admin',
      };
    }
    return { authorized: false, isMaster: false, email, recoveryOnlyBackup: true };
  }

  return { authorized: false, isMaster: false, email };
}

async function listSupabaseAdmins(env: WorkerEnv) {
  const res = await sbFetch<WorkerAdminRow[]>(env, 'admin_users?select=id,email,name,role,is_active,added_by,created_at&order=created_at.asc');
  const rows = res.data || [];
  const mapped = rows.map((r) => {
    const lowerEmail = String(r.email || '').toLowerCase();
    const isMaster = lowerEmail === PRIMARY_ADMIN_EMAIL;
    return {
      id: r.id,
      email: lowerEmail,
      name: r.name,
      role: isMaster ? 'master_admin' : 'admin',
      is_master: isMaster,
      is_active: isMaster ? true : r.is_active === undefined ? true : Boolean(r.is_active),
      added_by: r.added_by || null,
      created_at: r.created_at || new Date().toISOString(),
    };
  });
  if (!mapped.some((m) => m.is_master)) {
    mapped.unshift({
      id: '00000000-0000-4000-8000-000000000001',
      email: PRIMARY_ADMIN_EMAIL,
      name: 'DZN Africa Master Admin',
      role: 'master_admin',
      is_master: true,
      is_active: true,
      added_by: null,
      created_at: new Date().toISOString(),
    });
  } else {
    mapped.sort((a, b) => (a.is_master === b.is_master ? 0 : a.is_master ? -1 : 1));
  }
  return mapped;
}

async function getAdminRecoveryState(env: WorkerEnv): Promise<WorkerRecoveryState | null> {
  const raw = await getAppSetting(env, 'admin_recovery_state');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as WorkerRecoveryState;
    if (parsed && parsed.code_hash && typeof parsed.expires_at === 'number' && parsed.target_email) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

async function verifyPaystackTransaction(reference: string, secretKey: string) {
  const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
  });
  const raw = await res.text();
  let json: {
    status?: boolean;
    message?: string;
    data?: {
      id?: number;
      reference?: string;
      status?: string;
      gateway_response?: string;
      amount?: number;
      currency?: string;
    };
  } = {};
  if (raw) {
    try {
      json = JSON.parse(raw);
    } catch {
      json = {};
    }
  }
  return { ok: res.ok && json.status === true, json };
}

function getWorkerBrevoConfig(env: WorkerEnv, fallbackName?: string) {
  const apiKey = env.BREVO_API_KEY?.trim() || '';
  const senderEmail = env.BREVO_SENDER_EMAIL?.trim() || '';
  const senderName = env.BREVO_SENDER_NAME?.trim() || fallbackName?.trim() || 'DZN Africa';
  return {
    apiKey,
    senderEmail,
    senderName,
    configured: Boolean(apiKey && senderEmail),
  };
}

async function sendBrevoEmail(
  env: WorkerEnv,
  params: {
    toEmail: string;
    toName?: string;
    subject: string;
    htmlContent: string;
    textContent: string;
    senderNameOverride?: string;
  },
): Promise<{ ok: boolean; id?: string; status: string; error?: string }> {
  const brevo = getWorkerBrevoConfig(env, params.senderNameOverride);
  if (!brevo.apiKey || !brevo.senderEmail) {
    const missing = !brevo.apiKey ? 'BREVO_API_KEY' : 'BREVO_SENDER_EMAIL';
    console.warn(`[Brevo Worker Email] Skipping send: ${missing} not configured`);
    return { ok: false, status: 'skipped_no_api_key', error: `${missing} not configured` };
  }

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': brevo.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: brevo.senderName, email: brevo.senderEmail },
        to: [{ email: params.toEmail, name: params.toName || params.toEmail }],
        subject: params.subject,
        htmlContent: params.htmlContent,
        textContent: params.textContent,
      }),
    });

    const rawBody = await res.text();
    let json: { messageId?: string; message?: string } = {};
    try {
      json = rawBody ? (JSON.parse(rawBody) as { messageId?: string; message?: string }) : {};
    } catch {
      json = {};
    }

    if (!res.ok) {
      const errorMsg = json.message || rawBody.slice(0, 240) || `Brevo HTTP ${res.status}`;
      console.error(`[Brevo Worker Email Error] HTTP ${res.status}:`, redactSensitiveForLog(errorMsg));
      return {
        ok: false,
        status: res.status === 429 ? 'rate_limited' : 'failed',
        error:
          res.status === 429
            ? 'Email service rate limit reached. Please retry shortly.'
            : 'Email provider temporarily unavailable. Please retry shortly.',
      };
    }

    return { ok: true, id: json.messageId, status: 'accepted_by_provider' };
  } catch (err) {
    console.error('[Brevo Worker Email Exception]:', redactSensitiveForLog(err));
    return { ok: false, status: 'failed', error: 'Email delivery failed. Please retry shortly.' };
  }
}

async function sendConfirmationEmailIfNeeded(
  env: WorkerEnv,
  reg: RegistrationRecord,
  event: MasterclassEvent,
  ticketSerial: string,
  portalUrl: string,
  forceSend = false,
) {
  if (!forceSend) {
    const existing = await sbFetch<{ id: string }[]>(
      env,
      `email_logs?registration_id=eq.${encodeURIComponent(reg.id)}&email_type=eq.purchase_confirmation&provider_status=in.(sent,accepted_by_provider,delivered)&limit=1`,
    );
    if (existing.ok && Array.isArray(existing.data) && existing.data.length > 0) {
      return { sent: false, skipped: 'duplicate_prevented' };
    }
  }
  const settings = await getSupabaseEmailSettings(env);
  const priceLabel = formatCurrencyAmount(Number(reg.expected_amount), reg.currency);
  const accessCode = extractTokenFromPortalUrl(portalUrl);
  const htmlContent = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;background:#FAF7F2;color:#100900;">
      <h2 style="color:#100900;">${escapeHtml(settings.confirmation_subject)}</h2>
      <p>Hi ${escapeHtml(reg.full_name)},</p>
      <p>${escapeHtml(settings.confirmation_intro)}</p>
      <div style="background:#FFFFFF;border:1px solid #E5D9C5;border-radius:12px;padding:16px;margin:16px 0;">
        <p><strong>Event:</strong> ${escapeHtml(event.title)}</p>
        <p><strong>Schedule:</strong> ${escapeHtml(event.date_range)} · ${escapeHtml(event.time_label)}</p>
        <p><strong>Ticket ID:</strong> ${escapeHtml(ticketSerial)}</p>
        ${
          accessCode
            ? `<p><strong>Class Portal Access Code:</strong> <span style="font-family:monospace;font-size:12px;font-weight:bold;word-break:break-all;">${escapeHtml(accessCode)}</span></p>`
            : ''
        }
        <p><strong>Amount Verified:</strong> ${escapeHtml(priceLabel)}</p>
        <p><strong>Reference:</strong> ${escapeHtml(reg.tx_ref)}</p>
      </div>
      <p><a href="${escapeHtml(portalUrl)}" style="display:inline-block;background:#100900;color:#F5A623;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold;">Open Class Portal &amp; Download Ticket</a></p>
      ${
        accessCode
          ? `<p style="font-size:13px;color:#845522;margin-top:12px;">You can also visit the Class Portal anytime and paste your personal access code above. Keep it private.</p>`
          : ''
      }
    </div>
  `;
  const textContent = [
    `${settings.confirmation_subject} — ${event.title}`,
    ``,
    `Hi ${reg.full_name},`,
    settings.confirmation_intro,
    ``,
    `Ticket ID: ${ticketSerial}`,
    ...(accessCode ? [`Class Portal Access Code: ${accessCode}`] : []),
    `Amount Verified: ${priceLabel}`,
    `Reference: ${reg.tx_ref}`,
    `Schedule: ${event.date_range} | ${event.time_label}`,
    ``,
    `Open Class Portal: ${portalUrl}`,
  ].join('\n');

  const sendRes = await sendBrevoEmail(env, {
    toEmail: reg.email,
    toName: reg.full_name,
    subject: `${settings.confirmation_subject} — ${event.title}`,
    htmlContent,
    textContent,
    senderNameOverride: settings.sender_name,
  });
  await sbFetch(env, 'email_logs', {
    method: 'POST',
    prefer: 'return=minimal',
    body: {
      id: `elog_${crypto.randomUUID()}`,
      registration_id: reg.id,
      event_id: reg.event_id,
      recipient_email: reg.email,
      email_type: 'purchase_confirmation',
      tx_ref: reg.tx_ref,
      sent_at: sendRes.ok ? new Date().toISOString() : null,
      provider_message_id: sendRes.id || null,
      provider_status: sendRes.status,
      failure_reason: sendRes.error || null,
      is_test: Boolean(reg.is_test),
    },
  });
  return { sent: sendRes.ok, status: sendRes.status, error: sendRes.error };
}

async function promoteSupabaseRegistrationToPaid(
  env: WorkerEnv,
  params: {
    reg: RegistrationRecord;
    event: MasterclassEvent;
    providerTransactionId: string;
    verificationSource: string;
    environment: 'live';
    rawPayload: unknown;
  },
): Promise<{ alreadyConfirmed: boolean; ticketSerial: string; rawAccessToken: string | null; accessId: string | null }> {
  const { reg, event } = params;
  if (reg.status === 'Payment Successful' && reg.ticket_serial) {
    return { alreadyConfirmed: true, ticketSerial: reg.ticket_serial, rawAccessToken: null, accessId: null };
  }

  const yearMatch = String(event.date_range || '').match(/\b(20\d{2})\b/);
  const serialYear = yearMatch ? Number(yearMatch[1]) : new Date().getUTCFullYear();
  const rpcRes = await sbFetch<string>(env, 'rpc/allocate_ticket_serial', {
    method: 'POST',
    body: { p_year: serialYear, p_is_test: false },
  });
  const ticketSerial =
    rpcRes.ok && typeof rpcRes.data === 'string' && rpcRes.data
      ? rpcRes.data
      : `MC-${serialYear}-${crypto.randomInt(1000, 9999)}`;

  const nowIso = new Date().toISOString();

  const regPatchRes = await sbFetch(env, `registrations?id=eq.${encodeURIComponent(reg.id)}`, {
    method: 'PATCH',
    prefer: 'return=minimal',
    body: {
      status: 'Payment Successful',
      payment_gateway: 'paystack',
      provider_transaction_id: params.providerTransactionId,
      ticket_serial: ticketSerial,
      confirmed_at: nowIso,
      updated_at: nowIso,
    },
  });
  if (!regPatchRes.ok) {
    throw new Error(regPatchRes.error || 'Failed to update registration confirmation state.');
  }

  await sbFetch(env, `payment_transactions?registration_id=eq.${encodeURIComponent(reg.id)}`, {
    method: 'PATCH',
    prefer: 'return=minimal',
    body: {
      status: 'Payment Successful',
      payment_gateway: 'paystack',
      provider_transaction_id: params.providerTransactionId,
      environment: params.environment,
      verification_source: params.verificationSource,
      raw_payload: params.rawPayload ?? {},
      verified_at: nowIso,
      updated_at: nowIso,
    },
  });

  await sbFetch(env, 'ticket_serials', {
    method: 'POST',
    prefer: 'return=minimal,resolution=ignore-duplicates',
    body: {
      serial: ticketSerial,
      registration_id: reg.id,
      event_id: reg.event_id,
      tx_ref: reg.tx_ref,
      participant_name: reg.full_name,
      status: 'active',
      is_test: Boolean(reg.is_test),
      issued_at: nowIso,
    },
  });

  await sbFetch(env, `email_jobs?registration_id=eq.${encodeURIComponent(reg.id)}&status=eq.pending`, {
    method: 'PATCH',
    prefer: 'return=minimal',
    body: { status: 'cancelled', updated_at: nowIso },
  });

  const existingAccess = await sbFetch<{ id: string }[]>(
    env,
    `participant_access?registration_id=eq.${encodeURIComponent(reg.id)}&select=id&limit=1`,
  );
  let rawAccessToken: string | null = null;
  let accessId: string | null = existingAccess.data?.[0]?.id || null;
  if (!accessId) {
    const generated = generateParticipantAccessToken();
    rawAccessToken = generated.rawToken;
    accessId = `acc_${crypto.randomUUID()}`;
    const accessInsertRes = await sbFetch(env, 'participant_access', {
      method: 'POST',
      prefer: 'return=minimal',
      body: {
        id: accessId,
        registration_id: reg.id,
        event_id: reg.event_id,
        token_hash: generated.tokenHash,
        token_hint: generated.rawToken.slice(0, 6),
        is_active: true,
        is_test: Boolean(reg.is_test),
      },
    });
    if (!accessInsertRes.ok) {
      throw new Error(accessInsertRes.error || 'Failed to provision participant portal access.');
    }
  }

  return { alreadyConfirmed: false, ticketSerial, rawAccessToken, accessId };
}

async function updateSupabasePaymentState(
  env: WorkerEnv,
  params: {
    reg: RegistrationRecord;
    status: Exclude<RegistrationStatus, 'Payment Successful'>;
    providerTransactionId?: string | null;
    verificationSource?: string;
    rawPayload?: unknown;
  },
) {
  const { reg } = params;
  if (reg.status === 'Payment Successful' && params.status !== 'Refunded') return;
  const nowIso = new Date().toISOString();

  await sbFetch(env, `registrations?id=eq.${encodeURIComponent(reg.id)}`, {
    method: 'PATCH',
    prefer: 'return=minimal',
    body: {
      status: params.status,
      ...(params.providerTransactionId ? { provider_transaction_id: params.providerTransactionId } : {}),
      updated_at: nowIso,
    },
  });

  await sbFetch(env, `payment_transactions?registration_id=eq.${encodeURIComponent(reg.id)}`, {
    method: 'PATCH',
    prefer: 'return=minimal',
    body: {
      status: params.status,
      ...(params.providerTransactionId ? { provider_transaction_id: params.providerTransactionId } : {}),
      ...(params.verificationSource ? { verification_source: params.verificationSource } : {}),
      ...(params.rawPayload ? { raw_payload: params.rawPayload } : {}),
      updated_at: nowIso,
    },
  });

  if (params.status === 'Payment Cancelled' || params.status === 'Refunded') {
    await sbFetch(env, `email_jobs?registration_id=eq.${encodeURIComponent(reg.id)}&status=eq.pending`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: { status: 'cancelled', updated_at: nowIso },
    });
  }

  if (params.status === 'Refunded') {
    await sbFetch(env, `ticket_serials?registration_id=eq.${encodeURIComponent(reg.id)}`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: { status: 'revoked' },
    });
    await sbFetch(env, `participant_access?registration_id=eq.${encodeURIComponent(reg.id)}`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: { is_active: false },
    });
  }
}

async function recordAudit(
  env: WorkerEnv,
  actor: string,
  action: string,
  entityType: string,
  entityId: string | null = null,
  details: unknown = null,
) {
  if (!hasSupabase(env)) return;
  await sbFetch(env, 'audit_logs', {
    method: 'POST',
    prefer: 'return=minimal',
    body: {
      id: `aud_${crypto.randomUUID()}`,
      actor,
      action,
      entity_type: entityType,
      entity_id: entityId,
      details: details ?? null,
    },
  });
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function requireSupabaseError(): Response {
  return jsonResponse(
    {
      error: 'Service backend is temporarily unavailable. Please try again shortly.',
    },
    503,
  );
}

async function handleApiRequest(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '') || '/';
  const method = request.method.toUpperCase();
  const paystack = getPaystackConfig(env);
  const supabaseReady = hasSupabase(env);

  // =========================================================================
  // PUBLIC BOOTSTRAP & EVENTS
  // =========================================================================
  if (method === 'GET' && path === '/public/bootstrap') {
    const [exchangeRates, merchantSupport] = await Promise.all([
      getLiveExchangeRates(),
      getPaystackMerchantCurrencies(paystack.secretKey),
    ]);

    if (!supabaseReady) {
      return jsonResponse({
        testing_mode: false,
        paystack_mode: paystack.mode,
        paystack_configured: Boolean(paystack.secretKey),
        paystack_public_key: paystack.publicKey,
        paystack_supported_currencies: merchantSupport.currencies,
        exchange_rates: exchangeRates,
        email_configured: getWorkerBrevoConfig(env).configured,
        support_email: DEFAULT_EVENT.support_email,
        events: [DEFAULT_EVENT],
      });
    }

    const [events, emailSettings] = await Promise.all([
      getSupabaseEvents(env, false),
      getSupabaseEmailSettings(env),
    ]);

    return jsonResponse({
      testing_mode: false,
      paystack_mode: paystack.mode,
      paystack_configured: Boolean(paystack.secretKey),
      paystack_public_key: paystack.publicKey,
      paystack_supported_currencies: merchantSupport.currencies,
      exchange_rates: exchangeRates,
      email_configured: getWorkerBrevoConfig(env).configured,
      support_email: emailSettings.support_email || events[0]?.support_email || '',
      events,
    });
  }

  if (method === 'GET' && path === '/public/exchange-rates') {
    const refreshParam = url.searchParams.get('refresh');
    const forceRefresh = refreshParam === '1' || refreshParam === 'true';
    const exchangeRates = await getLiveExchangeRates(forceRefresh);
    return jsonResponse({ exchange_rates: exchangeRates });
  }

  if (method === 'GET' && path === '/events') {
    const events = supabaseReady ? await getSupabaseEvents(env, false) : [DEFAULT_EVENT];
    return jsonResponse({ events });
  }

  const eventMatch = path.match(/^\/events\/([^/]+)$/);
  if (method === 'GET' && eventMatch) {
    let idOrSlug = '';
    try {
      idOrSlug = decodeURIComponent(eventMatch[1]).trim();
    } catch {
      return jsonResponse({ error: 'Invalid event identifier.' }, 400);
    }
    if (!isValidEventLookupKey(idOrSlug)) {
      return jsonResponse({ error: 'Invalid event identifier.' }, 400);
    }
    const evt = supabaseReady
      ? await getSupabaseEventByIdOrSlug(env, idOrSlug)
      : idOrSlug === DEFAULT_EVENT.id || idOrSlug === DEFAULT_EVENT.slug
        ? DEFAULT_EVENT
        : null;
    if (!evt || evt.status !== 'published') {
      return jsonResponse({ error: 'Event not found or not currently published.' }, 404);
    }
    return jsonResponse({ event: evt });
  }

  // =========================================================================
  // REGISTRATION & PAYSTACK CHECKOUT
  // =========================================================================
  if (method === 'POST' && path === '/registrations') {
    const regLimited = checkWorkerRateLimit(
      request,
      'public_registration',
      8,
      60_000,
      'Too many registration attempts. Please wait a minute before trying again.',
    );
    if (regLimited) return regLimited;
    if (!supabaseReady) return requireSupabaseError();
    const body = await parseJsonBody(request);
    const eventId = sanitizeText(body.event_id, 100);
    const fullName = sanitizeText(body.full_name, 140);
    const email = sanitizeText(body.email, 254).toLowerCase();
    const phone = sanitizeText(body.phone, 40);
    const currency = normalizeSupportedCurrency(body.currency);

    if (!eventId || !fullName || fullName.length < 2) {
      return jsonResponse({ error: 'Please enter your full name.' }, 400);
    }
    if (!isValidEmail(email)) {
      return jsonResponse({ error: 'Please enter a valid email address.' }, 400);
    }
    if (!isValidPhone(phone)) {
      return jsonResponse({ error: 'Please enter a valid phone number.' }, 400);
    }
    if (!currency) {
      return jsonResponse(
        { error: `Please select a valid Paystack currency (${PAYSTACK_CURRENCY_CODES.join(', ')}).` },
        400,
      );
    }

    const event = await getSupabaseEventByIdOrSlug(env, eventId);
    if (!event || event.status !== 'published') {
      return jsonResponse({ error: 'Selected masterclass event is unavailable.' }, 404);
    }
    if (!event.registration_open) {
      return jsonResponse({ error: 'Registration for this event is currently closed.' }, 400);
    }
    if (!event.accepted_currencies.includes(currency)) {
      return jsonResponse({ error: `${currency} pricing is not enabled for this event.` }, 400);
    }

    const fx = await getLiveExchangeRates();
    const displayAmount = convertFromNgnBase(event.ngn_price, currency, fx.rates);
    if (displayAmount === null) {
      return jsonResponse(
        {
          error: `Live exchange rate service is temporarily unavailable for ${currency}. Please select NGN or try again shortly.`,
        },
        503,
      );
    }

    let chargeCurrency: (typeof PAYSTACK_CURRENCY_CODES)[number] = currency;
    let chargeAmount: number = displayAmount;

    if (paystack.secretKey) {
      const merchantSupport = await getPaystackMerchantCurrencies(paystack.secretKey);
      if (merchantSupport.checked && merchantSupport.currencies && !merchantSupport.currencies.includes(currency)) {
        chargeCurrency = merchantSupport.currencies.includes('NGN')
          ? 'NGN'
          : merchantSupport.currencies[0] || 'NGN';
        chargeAmount =
          chargeCurrency === 'NGN'
            ? Math.round(event.ngn_price)
            : (convertFromNgnBase(event.ngn_price, chargeCurrency, fx.rates) ?? Math.round(event.ngn_price));
      }
    }

    const regId = `reg_${crypto.randomUUID()}`;
    const txRef = `DZN-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    const regInsertRes = await sbFetch(env, 'registrations', {
      method: 'POST',
      prefer: 'return=minimal',
      body: {
        id: regId,
        event_id: event.id,
        full_name: fullName,
        email,
        phone,
        currency: chargeCurrency,
        expected_amount: chargeAmount,
        status: 'Registration Started',
        tx_ref: txRef,
        payment_gateway: 'paystack',
        is_test: false,
      },
    });
    if (!regInsertRes.ok) {
      return jsonResponse({ error: 'Failed to create registration. Please try again.' }, 502);
    }

    const payInsertRes = await sbFetch(env, 'payment_transactions', {
      method: 'POST',
      prefer: 'return=minimal',
      body: {
        id: `pay_${crypto.randomUUID()}`,
        registration_id: regId,
        event_id: event.id,
        tx_ref: txRef,
        payment_gateway: 'paystack',
        amount: chargeAmount,
        currency: chargeCurrency,
        status: 'Registration Started',
        environment: paystack.dbEnvironment,
        is_test: false,
      },
    });
    if (!payInsertRes.ok) {
      return jsonResponse({ error: 'Failed to create payment session. Please try again.' }, 502);
    }

    const emailSettings = await getSupabaseEmailSettings(env);
    if (emailSettings.reminder_enabled) {
      const delayMins = Math.max(5, Number(emailSettings.reminder_delay_minutes) || 60);
      const scheduledFor = new Date(Date.now() + delayMins * 60_000).toISOString();
      await sbFetch(env, 'email_jobs', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          id: `job_${crypto.randomUUID()}`,
          registration_id: regId,
          event_id: event.id,
          email_type: 'incomplete_payment_reminder',
          scheduled_for: scheduledFor,
          status: 'pending',
          is_test: false,
        },
      });
    }

    if (!paystack.secretKey) {
      await sbFetch(env, `registrations?id=eq.${encodeURIComponent(regId)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { status: 'Checkout Initiated', updated_at: new Date().toISOString() },
      });
      await sbFetch(env, `payment_transactions?registration_id=eq.${encodeURIComponent(regId)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { status: 'Checkout Initiated', updated_at: new Date().toISOString() },
      });

      return jsonResponse(
        {
          registration_id: regId,
          tx_ref: txRef,
          status: 'Checkout Initiated',
          expected_amount: chargeAmount,
          base_ngn_price: event.ngn_price,
          currency: chargeCurrency,
          display_currency: currency,
          display_amount: displayAmount,
          settled_via_ngn_fallback: chargeCurrency !== currency,
          gateway_configured: false,
          checkout_url: null,
          paystack_mode: paystack.mode,
          message:
            'Your registration details are saved. Live Paystack checkout is awaiting live PAYSTACK_SECRET_KEY configuration on the server.',
        },
        201,
      );
    }

    const appBase = getAppBaseUrl(request, env);
    const initPaystack = async (curr: (typeof PAYSTACK_CURRENCY_CODES)[number], amt: number) => {
      const pskRes = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${paystack.secretKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          amount: toPaystackSubunitAmount(amt, curr),
          currency: curr,
          reference: txRef,
          callback_url: `${appBase}/?view=payment-callback`,
          metadata: {
            registration_id: regId,
            event_id: event.id,
            full_name: fullName,
            phone,
            base_ngn_price: event.ngn_price,
            selected_currency: currency,
            selected_display_amount: displayAmount,
            charged_currency: curr,
            fx_rate: fx.rates[currency] ?? 1,
          },
        }),
      });
      const rawPsk = await pskRes.text();
      let pskJson: {
        status?: boolean;
        message?: string;
        data?: { authorization_url?: string; access_code?: string };
      } = {};
      if (rawPsk) {
        try {
          pskJson = JSON.parse(rawPsk);
        } catch {
          pskJson = {};
        }
      }
      return { pskRes, pskJson };
    };

    let { pskRes, pskJson } = await initPaystack(chargeCurrency, chargeAmount);

    if (
      (!pskRes.ok || pskJson.status !== true || !pskJson.data?.authorization_url) &&
      chargeCurrency !== 'NGN' &&
      /currency|not supported/i.test(pskJson.message || '')
    ) {
      chargeCurrency = 'NGN';
      chargeAmount = Math.round(event.ngn_price);
      await sbFetch(env, `registrations?id=eq.${encodeURIComponent(regId)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { currency: chargeCurrency, expected_amount: chargeAmount, updated_at: new Date().toISOString() },
      });
      await sbFetch(env, `payment_transactions?registration_id=eq.${encodeURIComponent(regId)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { currency: chargeCurrency, amount: chargeAmount, updated_at: new Date().toISOString() },
      });
      ({ pskRes, pskJson } = await initPaystack(chargeCurrency, chargeAmount));
    }

    if (!pskRes.ok || pskJson.status !== true || !pskJson.data?.authorization_url) {
      await updateSupabasePaymentState(env, {
        reg: {
          id: regId,
          event_id: event.id,
          full_name: fullName,
          email,
          phone,
          currency: chargeCurrency,
          expected_amount: chargeAmount,
          status: 'Registration Started',
          tx_ref: txRef,
          payment_gateway: 'paystack',
          provider_transaction_id: null,
          paystack_access_code: null,
          checkout_url: null,
          ticket_serial: null,
          is_test: 0,
          reminder_count: 0,
          last_reminder_at: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          confirmed_at: null,
        },
        status: 'Payment Failed',
        verificationSource: 'paystack_init_error',
        rawPayload: pskJson,
      });
      return jsonResponse(
        { error: 'Unable to initiate Paystack checkout session. Please try again.', tx_ref: txRef },
        502,
      );
    }

    await sbFetch(env, `registrations?id=eq.${encodeURIComponent(regId)}`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: {
        status: 'Checkout Initiated',
        paystack_access_code: pskJson.data.access_code || null,
        checkout_url: pskJson.data.authorization_url,
        updated_at: new Date().toISOString(),
      },
    });
    await sbFetch(env, `payment_transactions?registration_id=eq.${encodeURIComponent(regId)}`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: { status: 'Checkout Initiated', updated_at: new Date().toISOString() },
    });

    return jsonResponse(
      {
        registration_id: regId,
        tx_ref: txRef,
        status: 'Checkout Initiated',
        expected_amount: chargeAmount,
        base_ngn_price: event.ngn_price,
        currency: chargeCurrency,
        display_currency: currency,
        display_amount: displayAmount,
        settled_via_ngn_fallback: chargeCurrency !== currency,
        gateway_configured: true,
        paystack_mode: paystack.mode,
        access_code: pskJson.data.access_code || null,
        checkout_url: pskJson.data.authorization_url,
      },
      201,
    );
  }

  const resumeMatch = path.match(/^\/registrations\/resume\/([^/]+)$/);
  if (method === 'GET' && resumeMatch) {
    const resumeLimited = checkWorkerRateLimit(
      request,
      'resume_registration',
      15,
      60_000,
      'Too many resume lookup attempts. Please wait a minute before trying again.',
    );
    if (resumeLimited) return resumeLimited;
    if (!supabaseReady) return requireSupabaseError();
    let decodedTxRef = '';
    try {
      decodedTxRef = decodeURIComponent(resumeMatch[1]);
    } catch {
      return jsonResponse({ error: 'Invalid registration reference.' }, 400);
    }
    const txRef = sanitizeText(decodedTxRef, 80);
    if (!isValidTxRef(txRef)) {
      return jsonResponse({ error: 'Invalid registration reference.' }, 400);
    }
    const res = await sbFetch<Record<string, unknown>[]>(
      env,
      `registrations?tx_ref=eq.${encodeURIComponent(txRef)}&is_test=eq.false&select=id,event_id,full_name,email,currency,expected_amount,status,checkout_url&limit=1`,
    );
    const reg = res.data?.[0];
    if (
      !res.ok ||
      !reg ||
      !['Registration Started', 'Checkout Initiated', 'Payment Pending'].includes(String(reg.status || ''))
    ) {
      return jsonResponse({ error: 'Pending registration reference not found.' }, 404);
    }
    const event = await getSupabaseEventByIdOrSlug(env, String(reg.event_id));
    return jsonResponse({
      registration: {
        id: reg.id,
        event_id: reg.event_id,
        full_name: reg.full_name,
        email: maskEmail(String(reg.email || '')),
        currency: reg.currency,
        expected_amount: reg.expected_amount,
        status: reg.status,
        checkout_url: isSafePaystackCheckoutUrl(reg.checkout_url) ? reg.checkout_url : null,
      },
      event,
    });
  }

  if (method === 'POST' && path === '/payments/verify') {
    const verifyLimited = checkWorkerRateLimit(
      request,
      'payment_verify',
      20,
      60_000,
      'Too many verification requests. Please wait a moment before trying again.',
    );
    if (verifyLimited) return verifyLimited;
    if (!supabaseReady) return requireSupabaseError();
    const body = await parseJsonBody(request);
    const reference = sanitizeText(body.reference || body.trxref || body.tx_ref, 120);
    const redirectStatus = sanitizeText(body.status, 40).toLowerCase();

    if (!reference) {
      return jsonResponse({ error: 'Missing Paystack transaction reference.' }, 400);
    }

    const regRes = await sbFetch<RegistrationRecord[]>(
      env,
      `registrations?tx_ref=eq.${encodeURIComponent(reference)}&limit=1`,
    );
    const reg = regRes.data?.[0];
    if (!reg) {
      return jsonResponse({ error: 'Registration record not found.' }, 404);
    }
    if (Boolean(reg.is_test)) {
      return jsonResponse(
        { error: 'Test registrations cannot be promoted via public payment verification.' },
        403,
      );
    }
    if (reg.status === 'Payment Successful' && reg.ticket_serial) {
      const accRes = await sbFetch<{ id: string; registration_id: string; event_id: string; is_test: boolean }[]>(
        env,
        `participant_access?registration_id=eq.${encodeURIComponent(reg.id)}&is_active=eq.true&limit=1`,
      );
      const accessRow = accRes.data?.[0];
      let sessionToken: string | undefined;
      let sessionExpiresAt: number | undefined;
      const extraHeaders: Record<string, string> = {};
      if (accessRow) {
        const signed = signPortalSessionToken(
          {
            accessId: accessRow.id,
            registrationId: accessRow.registration_id,
            eventId: accessRow.event_id,
            isTest: Boolean(accessRow.is_test),
          },
          env,
        );
        sessionToken = signed.token;
        sessionExpiresAt = signed.expiresAt;
        extraHeaders['Set-Cookie'] = buildPortalCookieHeader(signed.token, isHttpsRequest(request));
      }
      const evt = await getSupabaseEventByIdOrSlug(env, reg.event_id);
      return jsonResponse(
        {
          verified: true,
          status: 'Payment Successful',
          ticket_serial: reg.ticket_serial,
          full_name: reg.full_name,
          event_title: evt?.title || DEFAULT_EVENT.title,
          portal_token: null,
          session_token: sessionToken,
          session_expires_at: sessionExpiresAt,
          already_confirmed: true,
        },
        200,
        extraHeaders,
      );
    }

    if (redirectStatus === 'cancelled') {
      await updateSupabasePaymentState(env, {
        reg,
        status: 'Payment Cancelled',
        verificationSource: 'checkout_redirect_cancelled',
      });
      return jsonResponse({ verified: false, status: 'Payment Cancelled' });
    }

    if (!paystack.secretKey) {
      return jsonResponse(
        { verified: false, error: 'Paystack server secret key is not configured. Payment cannot be verified.' },
        503,
      );
    }

    const verification = await verifyPaystackTransaction(reference, paystack.secretKey);
    const txData = verification.json.data;
    if (!verification.ok || !txData) {
      return jsonResponse(
        {
          verified: false,
          status: reg.status,
          error: 'Paystack verification failed.',
        },
        400,
      );
    }

    const txStatus = (txData.status || '').toLowerCase();
    const providerTxId = txData.id ? String(txData.id) : reference;

    if (txStatus === 'pending' || txStatus === 'ongoing' || txStatus === 'queued') {
      await updateSupabasePaymentState(env, {
        reg,
        status: 'Payment Pending',
        providerTransactionId: providerTxId,
        verificationSource: 'paystack_verify_api',
        rawPayload: verification.json,
      });
      return jsonResponse({ verified: false, status: 'Payment Pending' });
    }

    if (txStatus === 'abandoned') {
      await updateSupabasePaymentState(env, {
        reg,
        status: 'Payment Abandoned',
        providerTransactionId: providerTxId,
        verificationSource: 'paystack_verify_api',
        rawPayload: verification.json,
      });
      return jsonResponse(
        { verified: false, status: 'Payment Abandoned', error: 'Checkout was not completed.' },
        400,
      );
    }

    if (txStatus === 'reversed') {
      await updateSupabasePaymentState(env, {
        reg,
        status: 'Refunded',
        providerTransactionId: providerTxId,
        verificationSource: 'paystack_verify_api',
        rawPayload: verification.json,
      });
      return jsonResponse({ verified: false, status: 'Refunded', error: 'This transaction has been reversed/refunded.' }, 400);
    }

    const regCurrency = normalizeSupportedCurrency(reg.currency) || 'NGN';
    const expectedSubunitAmount = toPaystackSubunitAmount(Number(reg.expected_amount), regCurrency);
    if (
      txStatus !== 'success' ||
      txData.reference !== reg.tx_ref ||
      (txData.currency || '').toUpperCase() !== regCurrency ||
      Number(txData.amount) < expectedSubunitAmount
    ) {
      await updateSupabasePaymentState(env, {
        reg,
        status: 'Payment Failed',
        providerTransactionId: providerTxId,
        verificationSource: 'paystack_verify_mismatch',
        rawPayload: verification.json,
      });
      return jsonResponse(
        {
          verified: false,
          status: 'Payment Failed',
          error: 'Payment verification failed amount, currency, reference, or status checks.',
        },
        400,
      );
    }

    const event = (await getSupabaseEventByIdOrSlug(env, reg.event_id)) || DEFAULT_EVENT;
    const promoted = await promoteSupabaseRegistrationToPaid(env, {
      reg,
      event,
      providerTransactionId: providerTxId,
      verificationSource: 'paystack_verify_api',
      environment: paystack.dbEnvironment,
      rawPayload: verification.json,
    });

    const appBase = getAppBaseUrl(request, env);
    const portalUrl = promoted.rawAccessToken
      ? `${appBase}/?view=portal&token=${encodeURIComponent(promoted.rawAccessToken)}`
      : `${appBase}/?view=portal`;
    try {
      await sendConfirmationEmailIfNeeded(env, reg, event, promoted.ticketSerial, portalUrl);
    } catch (emailErr) {
      console.error('[Brevo Worker Confirmation Email Error]:', redactSensitiveForLog(emailErr));
    }

    let accessId = promoted.accessId;
    if (!accessId) {
      const accRes = await sbFetch<{ id: string }[]>(
        env,
        `participant_access?registration_id=eq.${encodeURIComponent(reg.id)}&is_active=eq.true&limit=1`,
      );
      accessId = accRes.data?.[0]?.id || null;
    }

    let sessionToken: string | undefined;
    let sessionExpiresAt: number | undefined;
    const extraHeaders: Record<string, string> = {};
    if (accessId) {
      const signed = signPortalSessionToken(
        {
          accessId,
          registrationId: reg.id,
          eventId: reg.event_id,
          isTest: Boolean(reg.is_test),
        },
        env,
      );
      sessionToken = signed.token;
      sessionExpiresAt = signed.expiresAt;
      extraHeaders['Set-Cookie'] = buildPortalCookieHeader(signed.token, isHttpsRequest(request));
    }

    return jsonResponse(
      {
        verified: true,
        status: 'Payment Successful',
        ticket_serial: promoted.ticketSerial,
        full_name: reg.full_name,
        event_title: event.title,
        portal_token: promoted.rawAccessToken,
        session_token: sessionToken,
        session_expires_at: sessionExpiresAt,
        already_confirmed: promoted.alreadyConfirmed,
      },
      200,
      extraHeaders,
    );
  }

  if (method === 'POST' && (path === '/webhooks/paystack' || path === '/paystack/webhook')) {
    const rawBuffer = await request.arrayBuffer();
    const signature = request.headers.get('x-paystack-signature');
    if (!verifyPaystackWebhookSignature(rawBuffer, signature, paystack.secretKey)) {
      return jsonResponse({ error: 'Invalid Paystack webhook signature.' }, 401);
    }
    if (!supabaseReady) return jsonResponse({ received: true, ignored: 'no_database' });

    let payload: {
      event?: string;
      data?: { id?: number; reference?: string; transaction_reference?: string; status?: string };
    };
    try {
      payload = JSON.parse(new TextDecoder().decode(rawBuffer));
    } catch {
      return jsonResponse({ error: 'Invalid webhook payload.' }, 400);
    }
    const reference = sanitizeText(payload?.data?.reference || payload?.data?.transaction_reference, 120);
    const providerTxId = payload?.data?.id ? String(payload.data.id) : '';
    if (!reference) return jsonResponse({ received: true, ignored: 'no_reference' });

    const regRes = await sbFetch<RegistrationRecord[]>(env, `registrations?tx_ref=eq.${encodeURIComponent(reference)}&limit=1`);
    const reg = regRes.data?.[0];
    if (!reg || Boolean(reg.is_test)) return jsonResponse({ received: true, ignored: 'unknown_or_test' });

    if (payload.event === 'refund.processed' || payload.data?.status === 'reversed') {
      await updateSupabasePaymentState(env, {
        reg,
        status: 'Refunded',
        providerTransactionId: providerTxId || null,
        verificationSource: 'paystack_webhook',
        rawPayload: payload,
      });
      return jsonResponse({ received: true, status: 'Refunded' });
    }

    if (payload.event === 'charge.failed') {
      await updateSupabasePaymentState(env, {
        reg,
        status: 'Payment Failed',
        providerTransactionId: providerTxId || null,
        verificationSource: 'paystack_webhook',
        rawPayload: payload,
      });
      return jsonResponse({ received: true, status: 'Payment Failed' });
    }

    if (payload.event !== 'charge.success' || !paystack.secretKey) {
      return jsonResponse({ received: true, ignored: payload.event || 'unhandled_event' });
    }

    const verification = await verifyPaystackTransaction(reference, paystack.secretKey);
    const txData = verification.json.data;
    if (!verification.ok || !txData) return jsonResponse({ received: true, status: 'verification_failed' });

    const txStatus = (txData.status || '').toLowerCase();
    const verifiedTxId = txData.id ? String(txData.id) : providerTxId || reference;
    const regCurrency = normalizeSupportedCurrency(reg.currency) || 'NGN';
    const expectedSubunitAmount = toPaystackSubunitAmount(Number(reg.expected_amount), regCurrency);
    if (
      txStatus === 'success' &&
      txData.reference === reg.tx_ref &&
      (txData.currency || '').toUpperCase() === regCurrency &&
      Number(txData.amount) >= expectedSubunitAmount
    ) {
      const event = (await getSupabaseEventByIdOrSlug(env, reg.event_id)) || DEFAULT_EVENT;
      const promoted = await promoteSupabaseRegistrationToPaid(env, {
        reg,
        event,
        providerTransactionId: verifiedTxId,
        verificationSource: 'paystack_webhook_verified',
        environment: paystack.dbEnvironment,
        rawPayload: verification.json,
      });
      const appBase = getAppBaseUrl(request, env);
      const portalUrl = promoted.rawAccessToken
        ? `${appBase}/?view=portal&token=${encodeURIComponent(promoted.rawAccessToken)}`
        : `${appBase}/?view=portal`;
      try {
        await sendConfirmationEmailIfNeeded(env, reg, event, promoted.ticketSerial, portalUrl);
      } catch (emailErr) {
        console.error('[Brevo Worker Webhook Confirmation Email Error]:', redactSensitiveForLog(emailErr));
      }
    } else if (txStatus === 'failed') {
      await updateSupabasePaymentState(env, {
        reg,
        status: 'Payment Failed',
        providerTransactionId: verifiedTxId,
        verificationSource: 'paystack_webhook_verified',
        rawPayload: verification.json,
      });
    } else if (txStatus === 'abandoned') {
      await updateSupabasePaymentState(env, {
        reg,
        status: 'Payment Abandoned',
        providerTransactionId: verifiedTxId,
        verificationSource: 'paystack_webhook_verified',
        rawPayload: verification.json,
      });
    }

    return jsonResponse({ received: true });
  }

  // =========================================================================
  // PARTICIPANT PORTAL & TICKET VERIFICATION
  // =========================================================================
  async function buildWorkerPortalPayload(
    access: { id: string; registration_id: string; event_id: string; is_test: boolean; token_hint?: string },
    reg: RegistrationRecord,
    event: MasterclassEvent,
  ) {
    const linksRes = await sbFetch<CommunityLink[]>(
      env,
      `community_links?event_id=eq.${encodeURIComponent(event.id)}&status=in.(Active,Nearly%20Full)&is_test=eq.false&order=display_order.asc,created_at.asc`,
    );
    const appBase = getAppBaseUrl(request, env);
    return {
      participant: {
        full_name: reg.full_name,
        email: reg.email,
        currency: reg.currency,
        amount_paid: reg.expected_amount,
        status: reg.status,
        ticket_serial: reg.ticket_serial,
        token_hint: access.token_hint || '',
        tx_ref: reg.tx_ref,
        confirmed_at: reg.confirmed_at,
        is_test: Boolean(reg.is_test),
      },
      event,
      community_links: linksRes.data || [],
      share_registration_url: event.website_url || `${appBase}/?event=${encodeURIComponent(event.slug)}`,
      verify_url: `${appBase}/?view=verify&serial=${encodeURIComponent(reg.ticket_serial || '')}`,
    };
  }

  function extractWorkerPortalSessionToken(): string {
    const auth = request.headers.get('authorization') || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (bearer && verifyPortalSessionToken(bearer, env)) {
      return bearer;
    }
    const cookies = parseCookies(request.headers.get('cookie'));
    const cookieToken = cookies[PORTAL_SESSION_COOKIE] || '';
    if (cookieToken && verifyPortalSessionToken(cookieToken, env)) {
      return cookieToken;
    }
    return '';
  }

  if (method === 'POST' && path === '/portal/login') {
    const limited = checkWorkerRateLimit(
      request,
      'portal_code_verify',
      8,
      60_000,
      'Too many access code attempts. Please wait a minute before trying again.',
    );
    if (limited) return limited;
    if (!supabaseReady) return requireSupabaseError();

    const body = await parseJsonBody(request);
    const rawCode = sanitizeText(body.access_code ?? body.token, 200);
    if (!rawCode || rawCode.length < 16) {
      return jsonResponse(
        { error: 'Please enter the full access code from your confirmation screen or email.' },
        401,
      );
    }

    const findAndVerifyWorkerParticipantAccess = async (rawCode: string) => {
      const hint = rawCode.slice(0, 6);
      type WorkerAccessRow = {
        id: string;
        registration_id: string;
        event_id: string;
        is_test: boolean;
        token_hash: string;
        token_hint?: string;
      };
      const candidates: WorkerAccessRow[] = [];
      if (hint) {
        const hinted = await sbFetch<WorkerAccessRow[]>(
          env,
          `participant_access?token_hint=eq.${encodeURIComponent(hint)}&is_active=eq.true&limit=25`,
        );
        if (hinted.ok && Array.isArray(hinted.data)) {
          candidates.push(...hinted.data);
        }
      }
      const legacyHex = hashToken(rawCode);
      const legacyRes = await sbFetch<WorkerAccessRow[]>(
        env,
        `participant_access?token_hash=eq.${encodeURIComponent(legacyHex)}&is_active=eq.true&limit=5`,
      );
      if (legacyRes.ok && Array.isArray(legacyRes.data)) {
        for (const row of legacyRes.data) {
          if (!candidates.some((c) => c.id === row.id)) {
            candidates.push(row);
          }
        }
      }
      for (const candidate of candidates) {
        const check = verifySaltedSecret(rawCode, candidate.token_hash);
        if (check.valid) {
          if (check.needsUpgrade) {
            const upgraded = hashSaltedSecret(rawCode);
            await sbFetch(env, `participant_access?id=eq.${encodeURIComponent(candidate.id)}`, {
              method: 'PATCH',
              prefer: 'return=minimal',
              body: { token_hash: upgraded },
            });
            candidate.token_hash = upgraded;
          }
          return candidate;
        }
      }
      return null;
    };

    const access = await findAndVerifyWorkerParticipantAccess(rawCode);
    if (!access) {
      return jsonResponse({ error: 'Access code is invalid or has been deactivated.' }, 403);
    }

    const regRes = await sbFetch<RegistrationRecord[]>(
      env,
      `registrations?id=eq.${encodeURIComponent(access.registration_id)}&limit=1`,
    );
    const reg = regRes.data?.[0];
    if (!reg || Boolean(reg.is_test) || reg.status !== 'Payment Successful' || !reg.ticket_serial) {
      return jsonResponse({ error: 'Paid registration could not be verified.' }, 403);
    }

    const event = await getSupabaseEventByIdOrSlug(env, access.event_id);
    if (!event) {
      return jsonResponse({ error: 'Associated event not found.' }, 404);
    }

    await sbFetch(env, `participant_access?id=eq.${encodeURIComponent(access.id)}`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: { last_accessed_at: new Date().toISOString() },
    });

    const signed = signPortalSessionToken(
      {
        accessId: access.id,
        registrationId: access.registration_id,
        eventId: access.event_id,
        isTest: Boolean(access.is_test),
      },
      env,
    );

    const payload = await buildWorkerPortalPayload(access, reg, event);
    return jsonResponse(
      {
        ...payload,
        session_token: signed.token,
        session_expires_at: signed.expiresAt,
      },
      200,
      { 'Set-Cookie': buildPortalCookieHeader(signed.token, isHttpsRequest(request)) },
    );
  }

  if (method === 'GET' && path === '/portal/session') {
    const hydrateLimited = checkWorkerRateLimit(request, 'portal_hydrate', 60, 60_000);
    if (hydrateLimited) return hydrateLimited;
    if (!supabaseReady) return requireSupabaseError();

    const auth = request.headers.get('authorization') || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const tokenFromQuery = (url.searchParams.get('token') || '').trim();
    const cookies = parseCookies(request.headers.get('cookie'));
    const cookieToken = cookies[PORTAL_SESSION_COOKIE] || '';

    const resolveFromSignedSession = async (
      signedPayload: WorkerPortalSessionPayload,
      rawSessionToken: string,
    ) => {
      const accessRes = await sbFetch<
        { id: string; registration_id: string; event_id: string; is_test: boolean; token_hint?: string }[]
      >(
        env,
        `participant_access?id=eq.${encodeURIComponent(signedPayload.accessId)}&registration_id=eq.${encodeURIComponent(signedPayload.registrationId)}&is_active=eq.true&limit=1`,
      );
      const access = accessRes.data?.[0];
      if (!access) {
        return jsonResponse(
          { error: 'Your portal access has expired or been deactivated. Please enter your access code.' },
          403,
          { 'Set-Cookie': buildClearPortalCookieHeader(isHttpsRequest(request)) },
        );
      }
      const regRes = await sbFetch<RegistrationRecord[]>(
        env,
        `registrations?id=eq.${encodeURIComponent(access.registration_id)}&limit=1`,
      );
      const reg = regRes.data?.[0];
      if (!reg || Boolean(reg.is_test) || reg.status !== 'Payment Successful' || !reg.ticket_serial) {
        return jsonResponse(
          { error: 'Paid registration could not be verified.' },
          403,
          { 'Set-Cookie': buildClearPortalCookieHeader(isHttpsRequest(request)) },
        );
      }
      const event = await getSupabaseEventByIdOrSlug(env, access.event_id);
      if (!event) {
        return jsonResponse({ error: 'Associated event not found.' }, 404);
      }
      await sbFetch(env, `participant_access?id=eq.${encodeURIComponent(access.id)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { last_accessed_at: new Date().toISOString() },
      });
      const payload = await buildWorkerPortalPayload(access, reg, event);
      return jsonResponse(
        {
          ...payload,
          session_token: rawSessionToken,
          session_expires_at: signedPayload.exp,
        },
        200,
        { 'Set-Cookie': buildPortalCookieHeader(rawSessionToken, isHttpsRequest(request)) },
      );
    };

    const bearerSession = bearer ? verifyPortalSessionToken(bearer, env) : null;
    if (bearerSession) {
      return await resolveFromSignedSession(bearerSession, bearer);
    }

    const cookieSession =
      !tokenFromQuery && !bearer && cookieToken ? verifyPortalSessionToken(cookieToken, env) : null;
    if (cookieSession) {
      return await resolveFromSignedSession(cookieSession, cookieToken);
    }

    const rawCode = sanitizeText(bearer || tokenFromQuery, 200);
    if (!rawCode) {
      return jsonResponse(
        { error: 'Please enter your access code or open the link from your confirmation email.' },
        401,
      );
    }

    const codeLimited = checkWorkerRateLimit(
      request,
      'portal_code_verify',
      8,
      60_000,
      'Too many access code attempts. Please wait a minute before trying again.',
    );
    if (codeLimited) return codeLimited;

    if (rawCode.length < 16) {
      return jsonResponse(
        { error: 'Please enter the full access code from your confirmation screen or email.' },
        401,
      );
    }

    const hint = rawCode.slice(0, 6);
    type WorkerAccessRow = {
      id: string;
      registration_id: string;
      event_id: string;
      is_test: boolean;
      token_hash: string;
      token_hint?: string;
    };
    const sessionCandidates: WorkerAccessRow[] = [];
    if (hint) {
      const hinted = await sbFetch<WorkerAccessRow[]>(
        env,
        `participant_access?token_hint=eq.${encodeURIComponent(hint)}&is_active=eq.true&limit=25`,
      );
      if (hinted.ok && Array.isArray(hinted.data)) {
        sessionCandidates.push(...hinted.data);
      }
    }
    const legacyHex = hashToken(rawCode);
    const legacyRes = await sbFetch<WorkerAccessRow[]>(
      env,
      `participant_access?token_hash=eq.${encodeURIComponent(legacyHex)}&is_active=eq.true&limit=5`,
    );
    if (legacyRes.ok && Array.isArray(legacyRes.data)) {
      for (const row of legacyRes.data) {
        if (!sessionCandidates.some((c) => c.id === row.id)) {
          sessionCandidates.push(row);
        }
      }
    }
    let access: WorkerAccessRow | undefined;
    for (const candidate of sessionCandidates) {
      const check = verifySaltedSecret(rawCode, candidate.token_hash);
      if (check.valid) {
        if (check.needsUpgrade) {
          const upgraded = hashSaltedSecret(rawCode);
          await sbFetch(env, `participant_access?id=eq.${encodeURIComponent(candidate.id)}`, {
            method: 'PATCH',
            prefer: 'return=minimal',
            body: { token_hash: upgraded },
          });
          candidate.token_hash = upgraded;
        }
        access = candidate;
        break;
      }
    }
    if (!access) {
      return jsonResponse({ error: 'Access code is invalid or has been deactivated.' }, 403);
    }

    const regRes = await sbFetch<RegistrationRecord[]>(
      env,
      `registrations?id=eq.${encodeURIComponent(access.registration_id)}&limit=1`,
    );
    const reg = regRes.data?.[0];
    if (!reg || Boolean(reg.is_test) || reg.status !== 'Payment Successful' || !reg.ticket_serial) {
      return jsonResponse({ error: 'Paid registration could not be verified.' }, 403);
    }

    const event = await getSupabaseEventByIdOrSlug(env, access.event_id);
    if (!event) {
      return jsonResponse({ error: 'Associated event not found.' }, 404);
    }

    await sbFetch(env, `participant_access?id=eq.${encodeURIComponent(access.id)}`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: { last_accessed_at: new Date().toISOString() },
    });

    const signed = signPortalSessionToken(
      {
        accessId: access.id,
        registrationId: access.registration_id,
        eventId: access.event_id,
        isTest: Boolean(access.is_test),
      },
      env,
    );
    const payload = await buildWorkerPortalPayload(access, reg, event);
    return jsonResponse(
      {
        ...payload,
        session_token: signed.token,
        session_expires_at: signed.expiresAt,
      },
      200,
      { 'Set-Cookie': buildPortalCookieHeader(signed.token, isHttpsRequest(request)) },
    );
  }

  if (method === 'POST' && path === '/portal/logout') {
    return jsonResponse(
      { ok: true },
      200,
      { 'Set-Cookie': buildClearPortalCookieHeader(isHttpsRequest(request)) },
    );
  }

  if (method === 'POST' && path === '/portal/rotate-code') {
    const rotateLimited = checkWorkerRateLimit(request, 'portal_rotate', 10, 60_000);
    if (rotateLimited) return rotateLimited;
    if (!supabaseReady) return requireSupabaseError();

    const sessionToken = extractWorkerPortalSessionToken();
    const sessionPayload = sessionToken ? verifyPortalSessionToken(sessionToken, env) : null;
    if (!sessionPayload) {
      return jsonResponse({ error: 'Please sign in to your Class Portal first.' }, 401);
    }

    const accessRes = await sbFetch<{ id: string; registration_id: string; event_id: string; is_test: boolean }[]>(
      env,
      `participant_access?id=eq.${encodeURIComponent(sessionPayload.accessId)}&registration_id=eq.${encodeURIComponent(sessionPayload.registrationId)}&is_active=eq.true&limit=1`,
    );
    const access = accessRes.data?.[0];
    const regRes = access
      ? await sbFetch<{ id: string; status: string; is_test?: boolean }[]>(
          env,
          `registrations?id=eq.${encodeURIComponent(access.registration_id)}&select=id,status,is_test&limit=1`,
        )
      : null;
    const reg = regRes?.data?.[0];

    if (!access || !reg || Boolean(reg.is_test) || reg.status !== 'Payment Successful') {
      return jsonResponse({ error: 'Your paid portal access could not be verified.' }, 403);
    }

    const { rawToken, tokenHash } = generateParticipantAccessToken();
    const tokenHint = rawToken.slice(0, 6);
    await sbFetch(env, `participant_access?id=eq.${encodeURIComponent(access.id)}`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: {
        token_hash: tokenHash,
        token_hint: tokenHint,
        last_accessed_at: new Date().toISOString(),
      },
    });

    const signed = signPortalSessionToken(
      {
        accessId: access.id,
        registrationId: access.registration_id,
        eventId: access.event_id,
        isTest: Boolean(access.is_test),
      },
      env,
    );

    return jsonResponse(
      {
        access_code: rawToken,
        token_hint: tokenHint,
        session_token: signed.token,
        session_expires_at: signed.expiresAt,
      },
      200,
      { 'Set-Cookie': buildPortalCookieHeader(signed.token, isHttpsRequest(request)) },
    );
  }

  function phonesMatch(regPhone: string | null | undefined, queryDigits: string): boolean {
    const regDigits = (regPhone || '').replace(/\D/g, '');
    if (regDigits.length < 7 || queryDigits.length < 7) return false;
    if (regDigits === queryDigits) return true;
    const compareLen = regDigits.length >= 10 && queryDigits.length >= 10 ? 10 : 7;
    return regDigits.slice(-compareLen) === queryDigits.slice(-compareLen);
  }

  function parseRecoveryPhoneOrRef(raw: string): { phoneDigits: string; txRefUpper: string } {
    const cleaned = raw.trim();
    if (!cleaned) return { phoneDigits: '', txRefUpper: '' };
    const looksLikeRef =
      /^DZN-/i.test(cleaned) ||
      (!/^\+?\d[\d\s\-()]+$/.test(cleaned) && cleaned.length >= 6 && /[A-Z]/i.test(cleaned));
    if (looksLikeRef) {
      return { phoneDigits: '', txRefUpper: cleaned.toUpperCase() };
    }
    return { phoneDigits: cleaned.replace(/\D/g, ''), txRefUpper: '' };
  }

  if (method === 'POST' && path === '/portal/recover-code') {
    const recoverLimited = checkWorkerRateLimit(
      request,
      'portal_recover',
      8,
      60_000,
      'Too many lookup attempts. Please wait a minute before trying again.',
    );
    if (recoverLimited) return recoverLimited;
    if (!supabaseReady) return requireSupabaseError();

    const body = await parseJsonBody(request);
    const email = sanitizeText(body.email, 254).toLowerCase();
    const rawPhoneOrRef = sanitizeText(body.phone ?? body.verifier ?? body.tx_ref, 120);
    const { phoneDigits, txRefUpper } = parseRecoveryPhoneOrRef(rawPhoneOrRef);

    if (email && !isValidEmail(email)) {
      return jsonResponse({ error: 'Please enter a valid email address.' }, 400);
    }
    if (txRefUpper && !isValidTxRef(txRefUpper)) {
      return jsonResponse({ error: 'Please enter a valid payment reference.' }, 400);
    }
    if (rawPhoneOrRef && !txRefUpper && phoneDigits.length < 7) {
      return jsonResponse(
        { error: 'Please enter a valid phone number (at least 7 digits), or leave it blank to search by email.' },
        400,
      );
    }
    if (!email && phoneDigits.length < 7 && !txRefUpper) {
      return jsonResponse(
        { error: 'Enter your registered email address and/or phone number to look up your ticket.' },
        400,
      );
    }

    const queryFilter = email
      ? `email=ilike.${encodeURIComponent(email)}`
      : txRefUpper
        ? `tx_ref=ilike.${encodeURIComponent(txRefUpper)}`
        : `phone=ilike.*${encodeURIComponent(phoneDigits.slice(-7))}*`;

    const regRes = await sbFetch<RegistrationRecord[]>(
      env,
      `registrations?${queryFilter}&is_test=eq.false&status=eq.Payment%20Successful&ticket_serial=not.is.null&order=confirmed_at.desc&limit=50`,
    );

    const pool = (regRes.data || []).filter((r) => {
      if (!r.ticket_serial || r.is_test) return false;
      if (email && (r.email || '').toLowerCase() !== email) return false;
      if (txRefUpper && (r.tx_ref || '').toUpperCase() !== txRefUpper) return false;
      if (phoneDigits.length >= 7 && !phonesMatch(r.phone, phoneDigits)) return false;
      return true;
    });

    const activeMatches: {
      reg: RegistrationRecord;
      access: { id: string; registration_id: string; event_id: string; is_test: boolean; token_hint?: string };
      event: MasterclassEvent;
    }[] = [];
    const eventCache = new Map<string, MasterclassEvent>();

    for (const r of pool) {
      const accRes = await sbFetch<
        { id: string; registration_id: string; event_id: string; is_test: boolean; token_hint?: string }[]
      >(env, `participant_access?registration_id=eq.${encodeURIComponent(r.id)}&is_active=eq.true&limit=1`);
      const acc = accRes.data?.[0];
      if (!acc) continue;
      let evt = eventCache.get(r.event_id);
      if (!evt) {
        evt = (await getSupabaseEventByIdOrSlug(env, r.event_id)) || DEFAULT_EVENT;
        eventCache.set(r.event_id, evt);
      }
      activeMatches.push({ reg: r, access: acc, event: evt });
    }

    if (activeMatches.length === 0) {
      return jsonResponse(
        { error: 'We could not find a paid ticket matching those details. Double-check your email or phone number.' },
        404,
      );
    }

    const hasTwoFactors = Boolean(email && (phoneDigits.length >= 7 || txRefUpper));

    if (activeMatches.length === 1 && hasTwoFactors) {
      const { reg: matched, access: matchedAccess, event } = activeMatches[0];
      const { rawToken, tokenHash } = generateParticipantAccessToken();
      const tokenHint = rawToken.slice(0, 6);
      await sbFetch(env, `participant_access?id=eq.${encodeURIComponent(matchedAccess.id)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: {
          token_hash: tokenHash,
          token_hint: tokenHint,
          last_accessed_at: new Date().toISOString(),
        },
      });

      const signed = signPortalSessionToken(
        {
          accessId: matchedAccess.id,
          registrationId: matched.id,
          eventId: matched.event_id,
          isTest: Boolean(matched.is_test),
        },
        env,
      );

      const portalPayload = await buildWorkerPortalPayload(
        { ...matchedAccess, token_hint: tokenHint },
        matched,
        event,
      );

      return jsonResponse(
        {
          found: true,
          multiple: false,
          verified: true,
          requires_confirmation: false,
          full_name: matched.full_name,
          event_title: event.title,
          ticket_serial: matched.ticket_serial,
          confirmed_at: matched.confirmed_at || matched.created_at,
          access_code: rawToken,
          token_hint: tokenHint,
          session_token: signed.token,
          session_expires_at: signed.expiresAt,
          ...portalPayload,
        },
        200,
        { 'Set-Cookie': buildPortalCookieHeader(signed.token, isHttpsRequest(request)) },
      );
    }

    return jsonResponse({
      found: true,
      multiple: activeMatches.length > 1,
      verified: false,
      requires_confirmation: true,
      searched_by_email: Boolean(email),
      searched_by_phone: Boolean(phoneDigits.length >= 7),
      matches: activeMatches.map((m) => ({
        ticket_serial: m.reg.ticket_serial!,
        full_name: m.reg.full_name,
        event_title: m.event.title,
        confirmed_at: m.reg.confirmed_at || m.reg.created_at,
        token_hint: m.access.token_hint || '',
      })),
    });
  }

  if (method === 'POST' && path === '/portal/recover-confirm') {
    const confirmLimited = checkWorkerRateLimit(
      request,
      'portal_recover_confirm',
      8,
      60_000,
      'Too many verification attempts. Please wait a minute before trying again.',
    );
    if (confirmLimited) return confirmLimited;
    if (!supabaseReady) return requireSupabaseError();

    const body = await parseJsonBody(request);
    const ticketSerial = sanitizeText(body.ticket_serial, 60).toUpperCase();
    const rawCode = sanitizeText(body.access_code, 200);
    const email = sanitizeText(body.email, 254).toLowerCase();
    const rawPhoneOrRef = sanitizeText(body.phone ?? body.verifier ?? body.tx_ref, 120);
    const { phoneDigits, txRefUpper } = parseRecoveryPhoneOrRef(rawPhoneOrRef);

    if (!isValidTicketSerial(ticketSerial)) {
      return jsonResponse({ error: 'Please select a valid ticket ID to verify.' }, 400);
    }
    if (txRefUpper && !isValidTxRef(txRefUpper)) {
      return jsonResponse({ error: 'Please enter a valid payment reference.' }, 400);
    }

    const regRes = await sbFetch<RegistrationRecord[]>(
      env,
      `registrations?ticket_serial=eq.${encodeURIComponent(ticketSerial)}&is_test=eq.false&status=eq.Payment%20Successful&limit=1`,
    );
    const row = regRes.data?.[0];
    if (!row || !row.ticket_serial || Boolean(row.is_test) || row.ticket_serial.toUpperCase() !== ticketSerial) {
      return jsonResponse({ error: 'Selected paid ticket was not found or is inactive.' }, 404);
    }

    const accRes = await sbFetch<
      { id: string; registration_id: string; event_id: string; is_test: boolean; token_hash: string; token_hint?: string }[]
    >(env, `participant_access?registration_id=eq.${encodeURIComponent(row.id)}&is_active=eq.true&limit=1`);
    const access = accRes.data?.[0];
    if (!access) {
      return jsonResponse({ error: 'Selected paid ticket was not found or is inactive.' }, 404);
    }

    const event = (await getSupabaseEventByIdOrSlug(env, row.event_id)) || DEFAULT_EVENT;

    if (rawCode) {
      if (rawCode.length < 16) {
        return jsonResponse({ error: `That access code does not match ticket ${row.ticket_serial}.` }, 403);
      }
      const codeCheck = verifySaltedSecret(rawCode, access.token_hash);
      if (!codeCheck.valid) {
        return jsonResponse({ error: `That access code does not match ticket ${row.ticket_serial}.` }, 403);
      }

      await sbFetch(env, `participant_access?id=eq.${encodeURIComponent(access.id)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: {
          ...(codeCheck.needsUpgrade ? { token_hash: hashSaltedSecret(rawCode) } : {}),
          last_accessed_at: new Date().toISOString(),
        },
      });

      const signed = signPortalSessionToken(
        {
          accessId: access.id,
          registrationId: row.id,
          eventId: row.event_id,
          isTest: Boolean(row.is_test),
        },
        env,
      );
      const portalPayload = await buildWorkerPortalPayload(access, row, event);
      return jsonResponse(
        {
          verified: true,
          rotated: false,
          access_code: rawCode,
          session_token: signed.token,
          session_expires_at: signed.expiresAt,
          ...portalPayload,
        },
        200,
        { 'Set-Cookie': buildPortalCookieHeader(signed.token, isHttpsRequest(request)) },
      );
    }

    const emailOk = Boolean(email && isValidEmail(email) && (row.email || '').toLowerCase() === email);
    const secondOk = Boolean(
      (txRefUpper && (row.tx_ref || '').toUpperCase() === txRefUpper) ||
        (phoneDigits.length >= 7 && phonesMatch(row.phone, phoneDigits)),
    );

    if (!emailOk || !secondOk) {
      return jsonResponse(
        {
          error: `Please confirm both the registered email and phone number for ticket ${row.ticket_serial}, or paste its access code.`,
        },
        403,
      );
    }

    const { rawToken, tokenHash } = generateParticipantAccessToken();
    const tokenHint = rawToken.slice(0, 6);
    await sbFetch(env, `participant_access?id=eq.${encodeURIComponent(access.id)}`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: {
        token_hash: tokenHash,
        token_hint: tokenHint,
        last_accessed_at: new Date().toISOString(),
      },
    });

    const signed = signPortalSessionToken(
      {
        accessId: access.id,
        registrationId: row.id,
        eventId: row.event_id,
        isTest: Boolean(row.is_test),
      },
      env,
    );
    const portalPayload = await buildWorkerPortalPayload({ ...access, token_hint: tokenHint }, row, event);

    return jsonResponse(
      {
        verified: true,
        rotated: true,
        access_code: rawToken,
        session_token: signed.token,
        session_expires_at: signed.expiresAt,
        ...portalPayload,
      },
      200,
      { 'Set-Cookie': buildPortalCookieHeader(signed.token, isHttpsRequest(request)) },
    );
  }

  const verifyTicketMatch = path.match(/^\/tickets\/verify\/([^/]+)$/);
  if (method === 'GET' && verifyTicketMatch) {
    const verifyTicketLimited = checkWorkerRateLimit(request, 'ticket_verify', 30, 60_000);
    if (verifyTicketLimited) return verifyTicketLimited;
    if (!supabaseReady) return requireSupabaseError();
    let decodedSerial = '';
    try {
      decodedSerial = decodeURIComponent(verifyTicketMatch[1]);
    } catch {
      return jsonResponse({ valid: false, error: 'Invalid ticket serial format.' }, 400);
    }
    const serial = sanitizeText(decodedSerial, 40).toUpperCase();
    if (!isValidTicketSerial(serial)) {
      return jsonResponse({ valid: false, error: 'Please enter a valid ticket serial (for example, MC-2027-0001).' }, 400);
    }
    const tRes = await sbFetch<
      {
        serial: string;
        participant_name: string;
        status: string;
        is_test: boolean;
        issued_at: string;
        event_id: string;
      }[]
    >(env, `ticket_serials?serial=eq.${encodeURIComponent(serial)}&is_test=eq.false&limit=1`);
    const row = tRes.data?.[0];
    if (!row || Boolean(row.is_test) || String(row.serial || '').toUpperCase() !== serial) {
      return jsonResponse({ valid: false, error: 'Ticket serial not found.' }, 404);
    }
    const event = await getSupabaseEventByIdOrSlug(env, row.event_id);
    const firstName = row.participant_name.split(/\s+/)[0] || 'Participant';
    return jsonResponse({
      valid: row.status === 'active',
      serial: row.serial,
      status: row.status,
      participant_display: firstName,
      event_title: event?.title || DEFAULT_EVENT.title,
      date_range: event?.date_range || DEFAULT_EVENT.date_range,
      issued_at: row.issued_at,
      is_test: false,
    });
  }

  // =========================================================================
  // TWO-LAYER ADMIN AUTHENTICATION, BACKUP ACCESS & PASSCODE RECOVERY
  // =========================================================================
  if (method === 'GET' && path === '/admin/auth/status') {
    const backupEmail = await getBackupAdminEmail(env);
    const googleClientId = env.GOOGLE_CLIENT_ID?.trim() || env.VITE_GOOGLE_CLIENT_ID?.trim() || '';

    const auth = request.headers.get('authorization') || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const cookies = parseCookies(request.headers.get('cookie'));
    const cookieToken = cookies[ADMIN_SESSION_COOKIE] || '';
    const verified = bearer
      ? verifyAdminToken(bearer, env)
      : cookieToken
        ? verifyAdminToken(cookieToken, env, 'authenticated')
        : null;
    const liveAccess = verified ? await resolveWorkerAdminAccess(env, verified.email) : null;
    const stillAuthorized = Boolean(verified && liveAccess?.authorized);

    const extraHeaders: Record<string, string> = {};
    if (!bearer && cookieToken && !stillAuthorized) {
      extraHeaders['Set-Cookie'] = buildClearAdminCookieHeader(isHttpsRequest(request));
    }

    const stage =
      stillAuthorized && verified?.stage === 'authenticated'
        ? 'authenticated'
        : stillAuthorized && verified?.stage === 'passcode_pending'
          ? 'passcode_pending'
          : 'unauthenticated';

    return jsonResponse(
      {
        authenticated: stage === 'authenticated',
        stage,
        admin:
          stage === 'authenticated' && liveAccess
            ? {
                email: liveAccess.email,
                name: liveAccess.name,
                role: liveAccess.role,
                is_master: Boolean(liveAccess.isMaster),
              }
            : null,
        pending_admin:
          stage === 'passcode_pending' && liveAccess
            ? {
                email: liveAccess.email,
                name: liveAccess.name,
                role: liveAccess.role,
                is_master: Boolean(liveAccess.isMaster),
              }
            : null,
        primary_email: stage === 'authenticated' ? PRIMARY_ADMIN_EMAIL : null,
        has_backup_email: Boolean(backupEmail),
        backup_email_masked: backupEmail ? maskEmail(backupEmail) : null,
        google_client_id: googleClientId,
        google_signin_configured: Boolean(googleClientId),
      },
      200,
      extraHeaders,
    );
  }

  if (method === 'POST' && path === '/admin/auth/google') {
    const googleAuthLimited = checkWorkerRateLimit(
      request,
      'admin_google_auth',
      10,
      60_000,
      'Too many sign-in attempts. Please wait a minute before trying again.',
    );
    if (googleAuthLimited) return googleAuthLimited;
    const body = await parseJsonBody(request);
    const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
    const idToken = typeof body.id_token === 'string' ? body.id_token : '';

    const googleClientId = env.GOOGLE_CLIENT_ID?.trim() || env.VITE_GOOGLE_CLIENT_ID?.trim() || '';

    const credentialResult = await verifyGoogleCredential({
      accessToken,
      idToken,
      googleClientId,
    });

    if (!credentialResult.ok) {
      return jsonResponse({ error: credentialResult.error }, credentialResult.status);
    }

    const access = await resolveWorkerAdminAccess(env, credentialResult.email);
    if (!access.authorized) {
      await recordAudit(env, credentialResult.email, 'admin_google_signin_denied', 'admin_session', null, {
        recovery_only_backup: Boolean(access.recoveryOnlyBackup),
        revoked: Boolean(access.revoked),
      });
      if (access.recoveryOnlyBackup) {
        return jsonResponse(
          {
            error:
              'This backup email is set up for account recovery only. The primary administrator can grant it admin access from Admin Access.',
          },
          403,
        );
      }
      if (access.revoked) {
        return jsonResponse({ error: 'Administrative access for this Google account has been revoked.' }, 403);
      }
      return jsonResponse(
        { error: 'This Google account is not authorized for administrative access.' },
        403,
      );
    }

    const challengeToken = signAdminToken(
      {
        stage: 'passcode_pending',
        adminId: access.adminId || 'admin',
        email: access.email,
        role: access.role || 'admin',
        isMaster: Boolean(access.isMaster),
      },
      env,
    );

    await recordAudit(env, access.email, 'admin_google_verified_pending_passcode', 'admin_session', access.adminId || null, {
      provider: credentialResult.provider,
    });

    return jsonResponse({
      requires_passcode: true,
      challenge_token: challengeToken,
      pending_admin: {
        email: access.email,
        name: credentialResult.name || access.name,
        role: access.role,
        is_master: Boolean(access.isMaster),
      },
    });
  }

  if (method === 'POST' && path === '/admin/auth/passcode') {
    const passcodeLimited = checkWorkerRateLimit(
      request,
      'admin_passcode',
      8,
      60_000,
      'Too many passcode attempts. Please wait a minute before trying again.',
    );
    if (passcodeLimited) return passcodeLimited;
    const authHeader = request.headers.get('authorization') || '';
    const headerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const body = await parseJsonBody(request);
    const bodyToken = typeof body.challenge_token === 'string' ? body.challenge_token.trim() : '';
    const challengeToken = headerToken || bodyToken;

    if (!challengeToken) {
      return jsonResponse({ error: 'Please complete Google Sign-In first.' }, 401);
    }

    const pending = verifyAdminToken(challengeToken, env, 'passcode_pending');
    if (!pending) {
      return jsonResponse({ error: 'Google verification expired or invalid. Please sign in with Google again.' }, 401);
    }

    const liveAccess = await resolveWorkerAdminAccess(env, pending.email);
    if (!liveAccess.authorized) {
      return jsonResponse({ error: 'Your administrative access is no longer active.' }, 403);
    }

    const passcode = typeof body.passcode === 'string' ? body.passcode : '';
    const validPasscode = await verifyWorkerAdminPasscode(env, passcode);
    if (!validPasscode) {
      await recordAudit(env, liveAccess.email, 'admin_passcode_failed', 'admin_session', liveAccess.adminId || null);
      return jsonResponse({ error: 'Incorrect Admin Passcode. Please try again.' }, 401);
    }

    const fullToken = signAdminToken(
      {
        stage: 'authenticated',
        adminId: liveAccess.adminId || pending.adminId,
        email: liveAccess.email,
        role: liveAccess.role || pending.role,
        isMaster: Boolean(liveAccess.isMaster),
      },
      env,
    );

    await recordAudit(env, liveAccess.email, 'admin_login_verified', 'admin_session', liveAccess.adminId || null, {
      is_master: Boolean(liveAccess.isMaster),
      source: liveAccess.source,
    });

    return jsonResponse(
      {
        token: fullToken,
        admin: {
          email: liveAccess.email,
          name: liveAccess.name || 'Administrator',
          role: liveAccess.role,
          is_master: Boolean(liveAccess.isMaster),
        },
      },
      200,
      { 'Set-Cookie': buildAdminCookieHeader(fullToken, isHttpsRequest(request)) },
    );
  }

  if (method === 'POST' && path === '/admin/auth/logout') {
    const auth = request.headers.get('authorization') || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!bearer && !hasValidWorkerCookieMutationCsrf(request, url, env)) {
      return jsonResponse({ error: 'Cross-site logout request blocked.' }, 403);
    }
    const cookies = parseCookies(request.headers.get('cookie'));
    const token = bearer || cookies[ADMIN_SESSION_COOKIE] || '';
    const verified = token ? verifyAdminToken(token, env, 'authenticated') : null;
    if (verified) {
      await recordAudit(env, verified.email, 'admin_logout', 'admin_session', verified.adminId || null);
    }
    return jsonResponse(
      { ok: true },
      200,
      { 'Set-Cookie': buildClearAdminCookieHeader(isHttpsRequest(request)) },
    );
  }

  if (method === 'POST' && path === '/admin/auth/recovery/request') {
    const recoveryReqLimited = checkWorkerRateLimit(
      request,
      'admin_recovery_req',
      5,
      60_000,
      'Too many recovery code requests. Please wait a minute before trying again.',
    );
    if (recoveryReqLimited) return recoveryReqLimited;
    if (!supabaseReady) return requireSupabaseError();
    const body = await parseJsonBody(request);
    const target: 'primary' | 'backup' = body.target === 'backup' ? 'backup' : 'primary';
    const backupEmail = await getBackupAdminEmail(env);

    if (target === 'backup' && !backupEmail) {
      return jsonResponse({ error: 'No backup email has been set by the master account.' }, 400);
    }

    if (!getWorkerBrevoConfig(env).configured) {
      return jsonResponse(
        {
          error: 'Email delivery is currently unavailable. Cannot send recovery code.',
        },
        503,
      );
    }

    const recipientEmail = target === 'backup' ? backupEmail : PRIMARY_ADMIN_EMAIL;
    const code = String(crypto.randomInt(100000, 1000000)).padStart(6, '0');
    const state: WorkerRecoveryState = {
      code_hash: hashSaltedSecret(code),
      expires_at: Date.now() + 15 * 60 * 1000,
      target_email: recipientEmail,
      target_type: target,
      attempts: 0,
    };
    await setAppSetting(env, 'admin_recovery_state', JSON.stringify(state));

    const htmlContent = `
      <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#FAF7F2;color:#100900;">
        <div style="background:#100900;color:#F1E5D2;padding:20px 24px;border-radius:12px 12px 0 0;">
          <p style="margin:0 0 4px;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#F5A623;font-weight:bold;">Administrator Passcode Recovery</p>
          <h2 style="margin:0;font-size:20px;">Your 6-Digit Verification Code</h2>
        </div>
        <div style="background:#FFFFFF;border:1px solid #E5D9C5;border-top:none;padding:24px;border-radius:0 0 12px 12px;">
          <p>A passcode recovery request was submitted for the DZN Africa Admin Console using your designated ${target === 'backup' ? 'backup' : 'primary'} email address.</p>
          <div style="background:#FAF7F2;border:1px solid #E5D9C5;border-radius:10px;padding:18px;text-align:center;margin:18px 0;">
            <p style="margin:0 0 4px;font-size:11px;text-transform:uppercase;color:#845522;font-weight:bold;">Recovery Code</p>
            <p style="margin:0;font-family:monospace;font-size:30px;letter-spacing:0.25em;font-weight:bold;color:#100900;">${code}</p>
          </div>
          <p style="font-size:13px;color:#291B0A;">This code expires in <strong>15 minutes</strong>. Enter it on the Admin Sign In screen to set a new passcode.</p>
        </div>
      </div>
    `;
    const textContent = [
      `DZN Africa Admin Passcode Recovery`,
      ``,
      `Your 6-Digit Verification Code: ${code}`,
      `This code expires in 15 minutes. Enter it on the Admin Sign In screen to set a new passcode.`,
    ].join('\n');
    const sendRes = await sendBrevoEmail(env, {
      toEmail: recipientEmail,
      toName: 'DZN Africa Administrator',
      subject: 'DZN Africa Admin Passcode Recovery Code',
      htmlContent,
      textContent,
    });

    await sbFetch(env, 'email_logs', {
      method: 'POST',
      prefer: 'return=minimal',
      body: {
        id: `elog_${crypto.randomUUID()}`,
        registration_id: null,
        event_id: null,
        recipient_email: recipientEmail,
        email_type: 'admin_passcode_recovery',
        tx_ref: null,
        sent_at: sendRes.ok ? new Date().toISOString() : null,
        provider_message_id: sendRes.id || null,
        provider_status: sendRes.status,
        failure_reason: sendRes.error || null,
        is_test: false,
      },
    });

    if (!sendRes.ok) {
      await deleteAppSetting(env, 'admin_recovery_state');
      return jsonResponse({ error: 'Failed to send recovery code email. Please retry shortly.' }, 502);
    }

    await recordAudit(env, recipientEmail, 'admin_recovery_code_requested', 'admin_session', null, {
      target_type: target,
      recipient_masked: maskEmail(recipientEmail),
    });

    return jsonResponse({
      sent: true,
      target,
      recipient_masked: maskEmail(recipientEmail),
      expires_in_minutes: 15,
    });
  }

  if (method === 'POST' && path === '/admin/auth/recovery/confirm') {
    const recoveryConfirmLimited = checkWorkerRateLimit(
      request,
      'admin_recovery_confirm',
      8,
      60_000,
      'Too many recovery verification attempts. Please wait a minute before trying again.',
    );
    if (recoveryConfirmLimited) return recoveryConfirmLimited;
    if (!supabaseReady) return requireSupabaseError();
    const body = await parseJsonBody(request);
    const code = sanitizeText(body.code, 16).replace(/\s+/g, '');
    const newPassword = typeof body.new_password === 'string' ? body.new_password : '';

    if (!/^\d{6}$/.test(code)) {
      return jsonResponse({ error: 'Please enter the 6-digit recovery code.' }, 400);
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return jsonResponse({ error: 'New passcode must be between 6 and 128 characters.' }, 400);
    }

    const state = await getAdminRecoveryState(env);
    if (!state) {
      return jsonResponse({ error: 'No active recovery request found. Request a new recovery code.' }, 400);
    }

    if (Date.now() > state.expires_at) {
      await deleteAppSetting(env, 'admin_recovery_state');
      return jsonResponse({ error: 'Recovery code has expired. Please request a new code.' }, 400);
    }

    if (state.attempts >= 5) {
      await deleteAppSetting(env, 'admin_recovery_state');
      return jsonResponse({ error: 'Too many invalid recovery attempts. Please request a new code.' }, 429);
    }

    const recoveryCheck = verifySaltedSecret(code, state.code_hash);
    const matches = recoveryCheck.valid;

    if (!matches) {
      const nextAttempts = state.attempts + 1;
      if (nextAttempts >= 5) {
        await deleteAppSetting(env, 'admin_recovery_state');
      } else {
        await setAppSetting(env, 'admin_recovery_state', JSON.stringify({ ...state, attempts: nextAttempts }));
      }
      return jsonResponse({ error: 'Invalid recovery code.' }, 401);
    }

    const { hash, salt } = hashPassword(newPassword);
    await setAppSetting(
      env,
      'admin_passcode_hash',
      JSON.stringify({ hash, salt, updated_at: new Date().toISOString() }),
    );
    await setAppSetting(env, 'admin_passcode_overridden', 'true');

    await sbFetch(env, `admin_users?email=ilike.${encodeURIComponent(PRIMARY_ADMIN_EMAIL)}`, {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: { password_hash: hash, password_salt: salt },
    });

    await deleteAppSetting(env, 'admin_recovery_state');
    await recordAudit(env, state.target_email, 'admin_passcode_recovered', 'admin_session', null, {
      target_type: state.target_type,
    });

    return jsonResponse({
      passcode_reset: true,
      message: 'Admin Passcode updated. Sign in with Google and enter your new passcode to open the dashboard.',
    });
  }

  // =========================================================================
  // PROTECTED ADMIN ROUTES (Requires BOTH Google Sign-In AND Admin Passcode)
  // =========================================================================
  if (path.startsWith('/admin')) {
    const auth = request.headers.get('authorization') || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const cookies = parseCookies(request.headers.get('cookie'));
    const cookieToken = cookies[ADMIN_SESSION_COOKIE] || '';
    const token = bearer || cookieToken;
    const usedCookieOnly = !bearer && Boolean(cookieToken);

    if (
      usedCookieOnly &&
      !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
      !hasValidWorkerCookieMutationCsrf(request, url, env)
    ) {
      return jsonResponse({ error: 'Cross-site administrative request blocked.' }, 403);
    }

    const tokenAdmin = token ? verifyAdminToken(token, env, 'authenticated') : null;
    if (!tokenAdmin) {
      return jsonResponse(
        { error: 'Administrator authentication required.' },
        401,
        usedCookieOnly ? { 'Set-Cookie': buildClearAdminCookieHeader(isHttpsRequest(request)) } : undefined,
      );
    }
    if (!supabaseReady) return requireSupabaseError();

    const liveAccess = await resolveWorkerAdminAccess(env, tokenAdmin.email);
    if (!liveAccess.authorized) {
      return jsonResponse(
        { error: 'Administrative access has been revoked or is no longer authorized.' },
        403,
        usedCookieOnly ? { 'Set-Cookie': buildClearAdminCookieHeader(isHttpsRequest(request)) } : undefined,
      );
    }
    const admin = {
      adminId: liveAccess.adminId || tokenAdmin.adminId,
      email: liveAccess.email,
      role: liveAccess.role || tokenAdmin.role,
      isMaster: Boolean(liveAccess.isMaster),
    };

    const requireMasterGuard = () => {
      if (!admin.isMaster || admin.email !== PRIMARY_ADMIN_EMAIL) {
        return jsonResponse(
          {
            error: 'Only the primary master account can manage administrator accounts and permissions.',
          },
          403,
        );
      }
      return null;
    };

    if (method === 'GET' && path === '/admin/security/settings') {
      const denied = requireMasterGuard();
      if (denied) return denied;
      const backupEmail = await getBackupAdminEmail(env);
      const backupCanLogin = Boolean(backupEmail) && (await isBackupAdminLoginEnabled(env));
      return jsonResponse({
        primary_email: PRIMARY_ADMIN_EMAIL,
        backup_email: backupEmail,
        backup_admin_enabled: backupCanLogin,
        has_backup_email: Boolean(backupEmail),
        backup_email_masked: backupEmail ? maskEmail(backupEmail) : null,
        admins: await listSupabaseAdmins(env),
      });
    }

    if (method === 'PUT' && path === '/admin/security/settings') {
      const denied = requireMasterGuard();
      if (denied) return denied;
      const body = await parseJsonBody(request);
      const hasBackupField = Object.prototype.hasOwnProperty.call(body, 'backup_email');
      const hasToggleField = Object.prototype.hasOwnProperty.call(body, 'backup_admin_enabled');

      let nextBackupEmail = await getBackupAdminEmail(env);
      if (hasBackupField) {
        const candidate = sanitizeText(body.backup_email, 254).toLowerCase();
        if (candidate) {
          if (!isValidEmail(candidate)) {
            return jsonResponse({ error: 'Please provide a valid backup email address.' }, 400);
          }
          if (candidate === PRIMARY_ADMIN_EMAIL) {
            return jsonResponse({ error: 'Backup email must be different from the primary master email.' }, 400);
          }
        }
        nextBackupEmail = candidate;
        await setAppSetting(env, 'admin_backup_email', nextBackupEmail);
        if (!nextBackupEmail) {
          await setAppSetting(env, 'admin_backup_can_login', 'false');
        }
      }

      let nextBackupCanLogin = Boolean(nextBackupEmail) && (await isBackupAdminLoginEnabled(env));
      if (hasToggleField) {
        const requestedEnable = Boolean(body.backup_admin_enabled);
        if (requestedEnable && !nextBackupEmail) {
          return jsonResponse({ error: 'Save a backup email address before granting it admin access.' }, 400);
        }
        nextBackupCanLogin = Boolean(nextBackupEmail) && requestedEnable;
        await setAppSetting(env, 'admin_backup_can_login', nextBackupCanLogin ? 'true' : 'false');
      }

      await recordAudit(env, admin.email, 'admin_security_settings_updated', 'app_settings', 'admin_backup_email', {
        has_backup_email: Boolean(nextBackupEmail),
        backup_email_masked: nextBackupEmail ? maskEmail(nextBackupEmail) : null,
        backup_admin_enabled: nextBackupCanLogin,
      });

      return jsonResponse({
        primary_email: PRIMARY_ADMIN_EMAIL,
        backup_email: nextBackupEmail,
        backup_admin_enabled: nextBackupCanLogin,
        has_backup_email: Boolean(nextBackupEmail),
        backup_email_masked: nextBackupEmail ? maskEmail(nextBackupEmail) : null,
        admins: await listSupabaseAdmins(env),
      });
    }

    if (method === 'POST' && path === '/admin/users') {
      const denied = requireMasterGuard();
      if (denied) return denied;
      const body = await parseJsonBody(request);
      const email = sanitizeText(body.email, 254).toLowerCase();
      const name = sanitizeText(body.name, 100) || (email ? email.split('@')[0] : 'Administrator');

      if (!isValidEmail(email)) {
        return jsonResponse({ error: 'Enter a valid Gmail or administrator email address.' }, 400);
      }
      if (email === PRIMARY_ADMIN_EMAIL) {
        return jsonResponse({ error: `${PRIMARY_ADMIN_EMAIL} is already the permanent master account.` }, 400);
      }

      const existingRes = await sbFetch<WorkerAdminRow[]>(
        env,
        `admin_users?email=ilike.${encodeURIComponent(email)}&limit=1`,
      );
      const existing = existingRes.data?.[0];

      if (existing) {
        const patchRes = await sbFetch(env, `admin_users?id=eq.${encodeURIComponent(existing.id)}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { name, is_active: true, role: 'admin', added_by: admin.email },
        });
        if (!patchRes.ok) {
          return jsonResponse({ error: patchRes.error || 'Failed to update administrator account.' }, 502);
        }
        await recordAudit(env, admin.email, 'admin_user_reactivated', 'admin_users', existing.id, { email });
        return jsonResponse({ admins: await listSupabaseAdmins(env) });
      }

      const id = crypto.randomUUID();
      const randomCred = hashPassword(crypto.randomBytes(24).toString('hex'));
      const insertAdminRes = await sbFetch(env, 'admin_users', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          id,
          email,
          name,
          role: 'admin',
          is_active: true,
          added_by: admin.email,
          password_hash: randomCred.hash,
          password_salt: randomCred.salt,
        },
      });
      if (!insertAdminRes.ok) {
        return jsonResponse({ error: insertAdminRes.error || 'Failed to add administrator account.' }, 502);
      }
      await recordAudit(env, admin.email, 'admin_user_added', 'admin_users', id, { email, name });
      return jsonResponse({ admins: await listSupabaseAdmins(env) }, 201);
    }

    const adminUserMatch = path.match(/^\/admin\/users\/([^/]+)$/);
    if (adminUserMatch) {
      const denied = requireMasterGuard();
      if (denied) return denied;
      const targetId = decodeURIComponent(adminUserMatch[1]);
      const targetRes = await sbFetch<WorkerAdminRow[]>(
        env,
        `admin_users?id=eq.${encodeURIComponent(targetId)}&limit=1`,
      );
      const target = targetRes.data?.[0];
      if (!target) {
        return jsonResponse({ error: 'Administrator account not found.' }, 404);
      }
      if (String(target.email || '').toLowerCase() === PRIMARY_ADMIN_EMAIL) {
        return jsonResponse({ error: 'Master administrator privileges cannot be modified or removed.' }, 403);
      }

      if (method === 'PATCH') {
        const body = await parseJsonBody(request);
        const currentActive = target.is_active === undefined ? true : Boolean(target.is_active);
        const nextActive = typeof body.is_active === 'boolean' ? body.is_active : !currentActive;
        const patchRes = await sbFetch(env, `admin_users?id=eq.${encodeURIComponent(target.id)}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { is_active: nextActive },
        });
        if (!patchRes.ok) {
          return jsonResponse({ error: patchRes.error || 'Failed to update administrator access.' }, 502);
        }
        await recordAudit(
          env,
          admin.email,
          nextActive ? 'admin_user_enabled' : 'admin_user_revoked',
          'admin_users',
          target.id,
          { email: target.email },
        );
        return jsonResponse({ admins: await listSupabaseAdmins(env) });
      }

      if (method === 'DELETE') {
        const delRes = await sbFetch(env, `admin_users?id=eq.${encodeURIComponent(target.id)}`, {
          method: 'DELETE',
          prefer: 'return=minimal',
        });
        if (!delRes.ok) {
          return jsonResponse({ error: delRes.error || 'Failed to delete administrator account.' }, 502);
        }
        await recordAudit(env, admin.email, 'admin_user_removed', 'admin_users', target.id, { email: target.email });
        return jsonResponse({ admins: await listSupabaseAdmins(env) });
      }
    }

    if (method === 'GET' && path === '/admin/overview') {
      const [events, regsRes, emailLogsRes] = await Promise.all([
        getSupabaseEvents(env, true),
        sbFetch<RegistrationRecord[]>(env, 'registrations?is_test=eq.false&order=created_at.desc&limit=1000'),
        sbFetch<{ email_type: string; provider_status: string; is_test: boolean }[]>(
          env,
          'email_logs?is_test=eq.false&select=email_type,provider_status,is_test&limit=1000',
        ),
      ]);
      const liveRegs = (regsRes.data || []).filter((r) => !r.is_test);
      const eventTitleMap = new Map(events.map((e) => [e.id, e.title]));

      const revenueMap = new Map<string, { total_amount: number; count: number }>();
      for (const r of liveRegs) {
        if (r.status === 'Payment Successful') {
          const cur = revenueMap.get(r.currency) || { total_amount: 0, count: 0 };
          cur.total_amount += Number(r.expected_amount || 0);
          cur.count += 1;
          revenueMap.set(r.currency, cur);
        }
      }

      const liveEmails = (emailLogsRes.data || []).filter((e) => !e.is_test);
      return jsonResponse({
        testing_mode: false,
        events: {
          total_events: events.length,
          published_events: events.filter((e) => e.status === 'published').length,
        },
        registrations: {
          total_registrations: liveRegs.length,
          paid_participants: liveRegs.filter((r) => r.status === 'Payment Successful').length,
          pending_payments: liveRegs.filter((r) =>
            ['Registration Started', 'Checkout Initiated', 'Payment Pending'].includes(r.status),
          ).length,
          failed_cancelled_abandoned: liveRegs.filter((r) =>
            ['Payment Failed', 'Payment Cancelled', 'Payment Abandoned'].includes(r.status),
          ).length,
          refunds: liveRegs.filter((r) => r.status === 'Refunded').length,
        },
        revenue_by_currency: Array.from(revenueMap.entries()).map(([currency, v]) => ({
          currency,
          total_amount: v.total_amount,
          count: v.count,
        })),
        recent_registrations: liveRegs.slice(0, 10).map((r) => ({
          ...r,
          event_title: eventTitleMap.get(r.event_id) || 'Masterclass',
        })),
        email_stats: {
          total_emails: liveEmails.length,
          confirmations_sent: liveEmails.filter((e) => e.email_type === 'purchase_confirmation').length,
          reminders_sent: liveEmails.filter((e) => e.email_type === 'incomplete_payment_reminder').length,
          failed_emails: liveEmails.filter((e) => ['failed', 'bounced'].includes(e.provider_status)).length,
        },
        test_counts: { test_registrations: 0 },
      });
    }

    if (method === 'GET' && path === '/admin/events') {
      return jsonResponse({ events: await getSupabaseEvents(env, true) });
    }

    if (method === 'POST' && path === '/admin/events') {
      const b = await parseJsonBody(request);
      const title = sanitizeText(b.title, 180);
      if (!title) return jsonResponse({ error: 'Event title is required.' }, 400);
      const rawSlug = sanitizeText(b.slug || title, 120)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const slug = `${rawSlug || 'masterclass'}-${crypto.randomBytes(2).toString('hex')}`;
      const id = `evt_${crypto.randomUUID().slice(0, 12)}`;
      const currencies =
        Array.isArray(b.accepted_currencies) && b.accepted_currencies.length > 0
          ? normalizeAcceptedCurrencies(b.accepted_currencies)
          : [...PAYSTACK_CURRENCY_CODES];

      const rawSupportEmail = sanitizeText(b.support_email, 254);
      if (rawSupportEmail && !isValidEmail(rawSupportEmail)) {
        return jsonResponse({ error: 'Enter a valid support email address.' }, 400);
      }
      const cleanOutcomes = Array.isArray(b.learning_outcomes)
        ? b.learning_outcomes
            .map((item) => sanitizeText(item, 240))
            .filter(Boolean)
            .slice(0, 20)
        : [];
      const cleanSchedule = Array.isArray(b.schedule_items)
        ? b.schedule_items
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
            .map((item) => ({
              day: sanitizeText(item.day, 60),
              title: sanitizeText(item.title, 180),
              summary: sanitizeMultilineText(item.summary, 600),
            }))
            .slice(0, 30)
        : [];
      const cleanResources = Array.isArray(b.resources)
        ? b.resources
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
            .map((item) => ({
              id: sanitizeText(item.id, 80) || `res_${crypto.randomUUID().slice(0, 8)}`,
              title: sanitizeText(item.title, 180),
              description: sanitizeMultilineText(item.description, 600),
              url: sanitizeEventAssetUrl(item.url, 500),
              type: ['link', 'guide', 'recording', 'file'].includes(String(item.type))
                ? String(item.type)
                : 'link',
            }))
            .slice(0, 40)
        : [];

      const insertEventRes = await sbFetch(env, 'events', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          id,
          slug,
          title,
          subtitle: sanitizeText(b.subtitle, 220),
          description: sanitizeMultilineText(b.description, 2000),
          duration: sanitizeText(b.duration, 80) || '7 days',
          date_range: sanitizeText(b.date_range, 120) || 'Dates TBA',
          time_label: sanitizeText(b.time_label, 80) || '9 PM WAT',
          timezone: sanitizeText(b.timezone, 60) || 'WAT (UTC+1)',
          ngn_price: safeNonNegativeNumber(b.ngn_price, 0),
          usd_price: safeNonNegativeNumber(b.usd_price, 0),
          accepted_currencies: currencies,
          device_note:
            sanitizeText(b.device_note, 400) ||
            'Participants can follow the training using either a smartphone or a PC. A PC is not compulsory.',
          learning_outcomes: cleanOutcomes,
          schedule_items: cleanSchedule,
          resources: cleanResources,
          instructions: sanitizeMultilineText(b.instructions, 2000),
          flyer_image_url:
            sanitizeEventAssetUrl(b.flyer_image_url, 500) || '/assets/aistudio/dzn_logo_3f0e2196.jpg',
          website_url: sanitizeEventAssetUrl(b.website_url, 500),
          support_email: rawSupportEmail,
          status: ['draft', 'published', 'archived'].includes(String(b.status)) ? b.status : 'draft',
          registration_open: b.registration_open !== false,
          is_featured: Boolean(b.is_featured),
        },
      });
      if (!insertEventRes.ok) {
        return jsonResponse({ error: insertEventRes.error || 'Failed to create event.' }, 502);
      }
      await recordAudit(env, admin.email, 'event_created', 'events', id, { title });
      return jsonResponse({ event: await getSupabaseEventByIdOrSlug(env, id) }, 201);
    }

    const adminEvtDupMatch = path.match(/^\/admin\/events\/([^/]+)\/duplicate$/);
    if (method === 'POST' && adminEvtDupMatch) {
      const existing = await getSupabaseEventByIdOrSlug(env, decodeURIComponent(adminEvtDupMatch[1]));
      if (!existing) return jsonResponse({ error: 'Event not found.' }, 404);
      const newId = `evt_${crypto.randomUUID().slice(0, 12)}`;
      const newSlug = `${existing.slug}-copy-${crypto.randomBytes(2).toString('hex')}`;
      const dupRes = await sbFetch(env, 'events', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          ...existing,
          id: newId,
          slug: newSlug,
          title: `${existing.title} (Copy)`,
          status: 'draft',
          is_featured: false,
        },
      });
      if (!dupRes.ok) {
        return jsonResponse({ error: dupRes.error || 'Failed to duplicate event.' }, 502);
      }
      await recordAudit(env, admin.email, 'event_duplicated', 'events', newId, { source_event_id: existing.id });
      return jsonResponse({ event: await getSupabaseEventByIdOrSlug(env, newId) }, 201);
    }

    const adminEvtMatch = path.match(/^\/admin\/events\/([^/]+)$/);
    if (method === 'PUT' && adminEvtMatch) {
      const existing = await getSupabaseEventByIdOrSlug(env, decodeURIComponent(adminEvtMatch[1]));
      if (!existing) return jsonResponse({ error: 'Event not found.' }, 404);
      const b = await parseJsonBody(request);
      if (b.is_featured) {
        await sbFetch(env, 'events?is_featured=eq.true', {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { is_featured: false },
        });
      }
      const rawSupportEmail =
        b.support_email !== undefined ? sanitizeText(b.support_email, 254) : existing.support_email;
      if (rawSupportEmail && !isValidEmail(rawSupportEmail)) {
        return jsonResponse({ error: 'Enter a valid support email address.' }, 400);
      }
      const cleanOutcomes = Array.isArray(b.learning_outcomes)
        ? b.learning_outcomes
            .map((item) => sanitizeText(item, 240))
            .filter(Boolean)
            .slice(0, 20)
        : existing.learning_outcomes;
      const cleanSchedule = Array.isArray(b.schedule_items)
        ? b.schedule_items
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
            .map((item) => ({
              day: sanitizeText(item.day, 60),
              title: sanitizeText(item.title, 180),
              summary: sanitizeMultilineText(item.summary, 600),
            }))
            .slice(0, 30)
        : existing.schedule_items;
      const cleanResources = Array.isArray(b.resources)
        ? b.resources
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
            .map((item) => ({
              id: sanitizeText(item.id, 80) || `res_${crypto.randomUUID().slice(0, 8)}`,
              title: sanitizeText(item.title, 180),
              description: sanitizeMultilineText(item.description, 600),
              url: sanitizeEventAssetUrl(item.url, 500),
              type: ['link', 'guide', 'recording', 'file'].includes(String(item.type))
                ? String(item.type)
                : 'link',
            }))
            .slice(0, 40)
        : existing.resources;

      const patchEvtRes = await sbFetch(env, `events?id=eq.${encodeURIComponent(existing.id)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: {
          title: sanitizeText(b.title ?? existing.title, 180) || existing.title,
          subtitle: sanitizeText(b.subtitle ?? existing.subtitle, 220),
          description: sanitizeMultilineText(b.description ?? existing.description, 2000),
          duration: sanitizeText(b.duration ?? existing.duration, 80),
          date_range: sanitizeText(b.date_range ?? existing.date_range, 120),
          time_label: sanitizeText(b.time_label ?? existing.time_label, 80),
          timezone: sanitizeText(b.timezone ?? existing.timezone, 60),
          ngn_price: safeNonNegativeNumber(b.ngn_price, existing.ngn_price),
          usd_price: safeNonNegativeNumber(b.usd_price, existing.usd_price),
          accepted_currencies:
            Array.isArray(b.accepted_currencies) && b.accepted_currencies.length > 0
              ? normalizeAcceptedCurrencies(b.accepted_currencies)
              : existing.accepted_currencies,
          device_note: sanitizeText(b.device_note ?? existing.device_note, 400),
          learning_outcomes: cleanOutcomes,
          schedule_items: cleanSchedule,
          resources: cleanResources,
          instructions: sanitizeMultilineText(b.instructions ?? existing.instructions, 2000),
          flyer_image_url:
            b.flyer_image_url !== undefined
              ? sanitizeEventAssetUrl(b.flyer_image_url, 500) || '/assets/aistudio/dzn_logo_3f0e2196.jpg'
              : existing.flyer_image_url,
          website_url:
            b.website_url !== undefined
              ? sanitizeEventAssetUrl(b.website_url, 500)
              : existing.website_url,
          support_email: rawSupportEmail,
          status:
            b.status && ['draft', 'published', 'archived'].includes(String(b.status))
              ? b.status
              : existing.status,
          registration_open:
            typeof b.registration_open === 'boolean' ? b.registration_open : existing.registration_open,
          is_featured: typeof b.is_featured === 'boolean' ? b.is_featured : existing.is_featured,
          updated_at: new Date().toISOString(),
        },
      });
      if (!patchEvtRes.ok) {
        return jsonResponse({ error: patchEvtRes.error || 'Failed to save event changes.' }, 502);
      }
      await recordAudit(env, admin.email, 'event_updated', 'events', existing.id);
      return jsonResponse({ event: await getSupabaseEventByIdOrSlug(env, existing.id) });
    }

    if (method === 'GET' && path === '/admin/participants') {
      const search = sanitizeText(url.searchParams.get('search'), 120).toLowerCase();
      const eventId = sanitizeText(url.searchParams.get('event_id'), 100);
      const status = sanitizeText(url.searchParams.get('status'), 60);

      const [events, regsRes, txRes] = await Promise.all([
        getSupabaseEvents(env, true),
        sbFetch<RegistrationRecord[]>(env, 'registrations?is_test=eq.false&order=created_at.desc&limit=500'),
        sbFetch<{ registration_id: string; verification_source: string; environment: string; verified_at: string }[]>(
          env,
          'payment_transactions?is_test=eq.false&select=registration_id,verification_source,environment,verified_at&limit=500',
        ),
      ]);
      const evtMap = new Map(events.map((e) => [e.id, e.title]));
      const txMap = new Map((txRes.data || []).map((t) => [t.registration_id, t]));

      const filtered = (regsRes.data || [])
        .filter((r) => !r.is_test)
        .filter((r) => (eventId ? r.event_id === eventId : true))
        .filter((r) => (status ? r.status === status : true))
        .filter((r) =>
          search
            ? [r.full_name, r.email, r.phone, r.ticket_serial || '', r.tx_ref].some((v) =>
                v.toLowerCase().includes(search),
              )
            : true,
        )
        .map((r) => {
          const tx = txMap.get(r.id);
          return {
            ...r,
            event_title: evtMap.get(r.event_id) || 'Masterclass',
            verification_source: tx?.verification_source || null,
            environment: tx?.environment || null,
            verified_at: tx?.verified_at || null,
          };
        });
      return jsonResponse({ participants: filtered });
    }

    const partActionMatch = path.match(/^\/admin\/participants\/([^/]+)\/status-action$/);
    if (method === 'POST' && partActionMatch) {
      const body = await parseJsonBody(request);
      const action = sanitizeText(body.action, 40);
      const regRes = await sbFetch<RegistrationRecord[]>(
        env,
        `registrations?id=eq.${encodeURIComponent(decodeURIComponent(partActionMatch[1]))}&limit=1`,
      );
      const reg = regRes.data?.[0];
      if (!reg) return jsonResponse({ error: 'Registration not found.' }, 404);
      if (action === 'mark_refunded' && reg.status === 'Payment Successful') {
        await updateSupabasePaymentState(env, {
          reg,
          status: 'Refunded',
          verificationSource: `admin_refund_by_${admin.email}`,
        });
        await recordAudit(env, admin.email, 'participant_marked_refunded', 'registrations', reg.id, { tx_ref: reg.tx_ref });
        return jsonResponse({ ok: true, status: 'Refunded' });
      }
      if (action === 'mark_cancelled' && reg.status !== 'Payment Successful') {
        await updateSupabasePaymentState(env, {
          reg,
          status: 'Payment Cancelled',
          verificationSource: `admin_cancel_by_${admin.email}`,
        });
        await recordAudit(env, admin.email, 'participant_marked_cancelled', 'registrations', reg.id, { tx_ref: reg.tx_ref });
        return jsonResponse({ ok: true, status: 'Payment Cancelled' });
      }
      return jsonResponse(
        { error: 'Action not permitted. Unverified registrations cannot be manually promoted to Payment Successful.' },
        400,
      );
    }

    if (method === 'GET' && path === '/admin/community-links') {
      const eventId = sanitizeText(url.searchParams.get('event_id'), 100);
      const [events, linksRes] = await Promise.all([
        getSupabaseEvents(env, true),
        sbFetch<CommunityLink[]>(
          env,
          `community_links?is_test=eq.false${eventId ? `&event_id=eq.${encodeURIComponent(eventId)}` : ''}&order=display_order.asc,created_at.asc`,
        ),
      ]);
      const evtMap = new Map(events.map((e) => [e.id, e.title]));
      return jsonResponse({
        links: (linksRes.data || []).map((l) => ({ ...l, event_title: evtMap.get(l.event_id) || '' })),
      });
    }

    if (method === 'POST' && path === '/admin/community-links') {
      const b = await parseJsonBody(request);
      const eventId = sanitizeText(b.event_id, 100);
      const name = sanitizeText(b.name, 120);
      const platform = sanitizeText(b.platform, 60) || 'WhatsApp';
      const inviteUrl = sanitizeText(b.invite_url, 600);
      const status = ['Active', 'Nearly Full', 'Full', 'Inactive'].includes(String(b.status)) ? String(b.status) : 'Active';
      const displayOrder = safeClampedInt(b.display_order, 1, 9999, 1);

      if (!eventId || !(await getSupabaseEventByIdOrSlug(env, eventId))) {
        return jsonResponse({ error: 'Valid event is required.' }, 400);
      }
      if (!name) return jsonResponse({ error: 'Community name is required.' }, 400);
      if (!isValidHttpUrl(inviteUrl)) {
        return jsonResponse({ error: 'Please provide a valid http:// or https:// invitation URL.' }, 400);
      }
      const id = `com_${crypto.randomUUID().slice(0, 12)}`;
      const row = {
        id,
        event_id: eventId,
        name,
        platform,
        invite_url: inviteUrl,
        status,
        display_order: displayOrder,
        is_test: false,
      };
      const insertLinkRes = await sbFetch(env, 'community_links', {
        method: 'POST',
        prefer: 'return=minimal',
        body: row,
      });
      if (!insertLinkRes.ok) {
        return jsonResponse({ error: insertLinkRes.error || 'Failed to add community link.' }, 502);
      }
      await recordAudit(env, admin.email, 'community_link_created', 'community_links', id, { name, platform, status });
      return jsonResponse({ link: row }, 201);
    }

    const commMatch = path.match(/^\/admin\/community-links\/([^/]+)$/);
    if (commMatch) {
      const linkId = decodeURIComponent(commMatch[1]);
      if (method === 'PUT') {
        const existingRes = await sbFetch<CommunityLink[]>(env, `community_links?id=eq.${encodeURIComponent(linkId)}&limit=1`);
        const existing = existingRes.data?.[0];
        if (!existing) return jsonResponse({ error: 'Community link not found.' }, 404);
        const b = await parseJsonBody(request);
        const inviteUrl = sanitizeText(b.invite_url ?? existing.invite_url, 600);
        if (!isValidHttpUrl(inviteUrl)) {
          return jsonResponse({ error: 'Invitation URL must start with http:// or https://.' }, 400);
        }
        const updated = {
          name: sanitizeText(b.name ?? existing.name, 120),
          platform: sanitizeText(b.platform ?? existing.platform, 60),
          invite_url: inviteUrl,
          status: ['Active', 'Nearly Full', 'Full', 'Inactive'].includes(String(b.status))
            ? String(b.status)
            : existing.status,
          display_order: safeClampedInt(b.display_order, 1, 9999, Number(existing.display_order) || 1),
          updated_at: new Date().toISOString(),
        };
        const patchLinkRes = await sbFetch(env, `community_links?id=eq.${encodeURIComponent(linkId)}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: updated,
        });
        if (!patchLinkRes.ok) {
          return jsonResponse({ error: patchLinkRes.error || 'Failed to update community link.' }, 502);
        }
        await recordAudit(env, admin.email, 'community_link_updated', 'community_links', linkId);
        return jsonResponse({ link: { ...existing, ...updated } });
      }
      if (method === 'DELETE') {
        const delLinkRes = await sbFetch(env, `community_links?id=eq.${encodeURIComponent(linkId)}`, {
          method: 'DELETE',
          prefer: 'return=minimal',
        });
        if (!delLinkRes.ok) {
          return jsonResponse({ error: delLinkRes.error || 'Failed to delete community link.' }, 502);
        }
        await recordAudit(env, admin.email, 'community_link_deleted', 'community_links', linkId);
        return jsonResponse({ deleted: true });
      }
    }

    if (method === 'GET' && path === '/admin/emails') {
      const [settings, logsRes, jobsRes, regsRes] = await Promise.all([
        getSupabaseEmailSettings(env),
        sbFetch<Record<string, unknown>[]>(
          env,
          'email_logs?is_test=eq.false&order=created_at.desc&limit=200',
        ),
        sbFetch<Record<string, unknown>[]>(env, 'email_jobs?is_test=eq.false&status=eq.pending&order=scheduled_for.asc&limit=100'),
        sbFetch<RegistrationRecord[]>(env, 'registrations?is_test=eq.false&select=id,full_name,email,status&limit=500'),
      ]);
      const regMap = new Map((regsRes.data || []).map((r) => [r.id, r]));
      const pendingJobs = (jobsRes.data || []).map((j) => {
        const r = regMap.get(String(j.registration_id));
        return {
          ...j,
          full_name: r?.full_name || '',
          email: r?.email || '',
          registration_status: r?.status || '',
        };
      });
      return jsonResponse({ settings, logs: logsRes.data || [], pending_jobs: pendingJobs });
    }

    if (method === 'PUT' && path === '/admin/email-settings') {
      const current = await getSupabaseEmailSettings(env);
      const b = await parseJsonBody(request);
      const supportEmail = sanitizeText(b.support_email ?? current.support_email, 254);
      if (supportEmail && !isValidEmail(supportEmail)) {
        return jsonResponse({ error: 'Enter a valid support email address.' }, 400);
      }
      const updated = {
        sender_name: sanitizeText(b.sender_name ?? current.sender_name, 100) || current.sender_name,
        support_email: supportEmail,
        confirmation_subject: sanitizeText(b.confirmation_subject ?? current.confirmation_subject, 200),
        confirmation_intro: sanitizeText(b.confirmation_intro ?? current.confirmation_intro, 600),
        reminder_enabled: Boolean(b.reminder_enabled),
        reminder_delay_minutes: safeClampedInt(b.reminder_delay_minutes, 5, 1440, current.reminder_delay_minutes || 60),
        reminder_max_count: safeClampedInt(b.reminder_max_count, 1, 3, current.reminder_max_count || 1),
        reminder_subject: sanitizeText(b.reminder_subject ?? current.reminder_subject, 200),
        reminder_intro: sanitizeText(b.reminder_intro ?? current.reminder_intro, 600),
        updated_at: new Date().toISOString(),
      };
      const patchEmailRes = await sbFetch(env, 'email_settings?id=eq.1', {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: updated,
      });
      if (!patchEmailRes.ok) {
        return jsonResponse({ error: patchEmailRes.error || 'Failed to save email settings.' }, 502);
      }
      await recordAudit(env, admin.email, 'email_settings_updated', 'email_settings', '1');
      return jsonResponse({ settings: await getSupabaseEmailSettings(env) });
    }

    const sendConfirmMatch = path.match(/^\/admin\/emails\/send-confirmation\/([^/]+)$/);
    if (method === 'POST' && sendConfirmMatch) {
      const emailLimited = checkWorkerRateLimit(request, 'admin_email_send', 10, 60_000);
      if (emailLimited) return emailLimited;
      const regRes = await sbFetch<RegistrationRecord[]>(
        env,
        `registrations?id=eq.${encodeURIComponent(decodeURIComponent(sendConfirmMatch[1]))}&limit=1`,
      );
      const reg = regRes.data?.[0];
      if (!reg) return jsonResponse({ error: 'Registration not found.' }, 404);
      if (reg.status !== 'Payment Successful') {
        return jsonResponse(
          { error: 'Only verified Payment Successful registrations can receive a purchase confirmation.' },
          400,
        );
      }
      const { rawToken, tokenHash } = generateParticipantAccessToken();
      await sbFetch(env, `participant_access?registration_id=eq.${encodeURIComponent(reg.id)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { token_hash: tokenHash, token_hint: rawToken.slice(0, 6), is_active: true },
      });
      const appBase = getAppBaseUrl(request, env);
      const portalUrl = `${appBase}/?view=portal&token=${encodeURIComponent(rawToken)}`;
      const event = (await getSupabaseEventByIdOrSlug(env, reg.event_id)) || DEFAULT_EVENT;
      const result = await sendConfirmationEmailIfNeeded(env, reg, event, reg.ticket_serial || '', portalUrl, true);
      await recordAudit(env, admin.email, 'confirmation_email_sent', 'registrations', reg.id, result);
      return jsonResponse(result);
    }

    if (method === 'POST' && path === '/admin/emails/test-template') {
      const emailLimited = checkWorkerRateLimit(request, 'admin_email_send', 10, 60_000);
      if (emailLimited) return emailLimited;
      const b = await parseJsonBody(request);
      const recipientEmail = sanitizeText(b.recipient_email, 254).toLowerCase();
      if (!isValidEmail(recipientEmail)) {
        return jsonResponse({ error: 'Enter a valid test recipient email.' }, 400);
      }
      const settings = await getSupabaseEmailSettings(env);
      const isReminder = b.template_type === 'incomplete_payment_reminder';
      const subject = isReminder ? `[TEST PREVIEW] ${settings.reminder_subject}` : `[TEST PREVIEW] ${settings.confirmation_subject}`;
      const bodyCopy = isReminder ? settings.reminder_intro : settings.confirmation_intro;
      const htmlContent = `<div style="font-family:Arial,sans-serif;padding:20px;"><h2>${escapeHtml(subject)}</h2><p>${escapeHtml(bodyCopy)}</p></div>`;
      const textContent = `${subject}\n\n${bodyCopy}`;
      const sendRes = await sendBrevoEmail(env, {
        toEmail: recipientEmail,
        toName: 'Test Recipient',
        subject,
        htmlContent,
        textContent,
        senderNameOverride: settings.sender_name,
      });
      const logId = `elog_${crypto.randomUUID()}`;
      await sbFetch(env, 'email_logs', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          id: logId,
          recipient_email: recipientEmail,
          email_type: 'test_template',
          sent_at: sendRes.ok ? new Date().toISOString() : null,
          provider_message_id: sendRes.id || null,
          provider_status: sendRes.status,
          failure_reason: sendRes.error || null,
          is_test: true,
        },
      });
      return jsonResponse({ logId, sent: sendRes.ok, status: sendRes.status, error: sendRes.error });
    }

    if (method === 'GET' && path === '/admin/reports') {
      const eventId = sanitizeText(url.searchParams.get('event_id'), 100);
      const [regsRes, schedRes, runsRes] = await Promise.all([
        sbFetch<RegistrationRecord[]>(
          env,
          `registrations?is_test=eq.false${eventId ? `&event_id=eq.${encodeURIComponent(eventId)}` : ''}&limit=1000`,
        ),
        sbFetch<ReportSchedule[]>(env, 'report_schedules?order=created_at.desc'),
        sbFetch<Record<string, unknown>[]>(env, 'report_runs?order=created_at.desc&limit=30'),
      ]);
      let schedules = schedRes.data || [];
      if (schedRes.ok && schedules.length === 0) {
        const defaultSchedule = {
          id: 'sched_daily_default',
          name: 'Daily Masterclass Sales Summary',
          enabled: false,
          frequency: 'daily' as const,
          recipient_emails: '',
          delivery_time_hhmm: '20:00',
          timezone: 'Africa/Lagos',
          event_id: null,
          last_run_at: null,
        };
        const seedRes = await sbFetch(env, 'report_schedules', {
          method: 'POST',
          prefer: 'return=minimal,resolution=ignore-duplicates',
          body: defaultSchedule,
        });
        if (seedRes.ok) {
          schedules = [
            {
              ...defaultSchedule,
              enabled: 0,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          ];
        }
      }
      const regs = regsRes.data || [];
      const paid = regs.filter((r) => r.status === 'Payment Successful');
      const revenueByCurrency: Record<string, { total: number; count: number }> = {};
      for (const r of paid) {
        const cur = revenueByCurrency[r.currency] || { total: 0, count: 0 };
        cur.total += Number(r.expected_amount || 0);
        cur.count += 1;
        revenueByCurrency[r.currency] = cur;
      }
      return jsonResponse({
        summary: {
          generated_at: new Date().toISOString(),
          event_id: eventId || 'all',
          total_registrations: regs.length,
          paid_participants: paid.length,
          pending_or_initiated: regs.filter((r) => ['Registration Started', 'Checkout Initiated', 'Payment Pending'].includes(r.status)).length,
          failed_cancelled_abandoned: regs.filter((r) => ['Payment Failed', 'Payment Cancelled', 'Payment Abandoned'].includes(r.status)).length,
          refunded: regs.filter((r) => r.status === 'Refunded').length,
          revenue_by_currency: revenueByCurrency,
          ngn_revenue: paid.filter((r) => r.currency === 'NGN').reduce((s, r) => s + Number(r.expected_amount || 0), 0),
          usd_revenue: paid.filter((r) => r.currency === 'USD').reduce((s, r) => s + Number(r.expected_amount || 0), 0),
        },
        schedules,
        runs: runsRes.data || [],
      });
    }

    const reportSchedMatch = path.match(/^\/admin\/reports\/schedules\/([^/]+)$/);
    if (method === 'PUT' && reportSchedMatch) {
      const schedId = decodeURIComponent(reportSchedMatch[1]);
      const existingRes = await sbFetch<ReportSchedule[]>(
        env,
        `report_schedules?id=eq.${encodeURIComponent(schedId)}&limit=1`,
      );
      const existing = existingRes.data?.[0];
      if (!existing) {
        return jsonResponse({ error: 'Report schedule not found.' }, 404);
      }
      const b = await parseJsonBody(request);
      const frequency = ['daily', 'weekly', 'monthly'].includes(String(b.frequency))
        ? String(b.frequency)
        : existing.frequency;
      const rawTime = sanitizeText(b.delivery_time_hhmm ?? existing.delivery_time_hhmm, 10);
      const deliveryTime = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : existing.delivery_time_hhmm || '20:00';
      const cleanRecipients = sanitizeText(b.recipient_emails ?? existing.recipient_emails, 500)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s && isValidEmail(s))
        .join(', ');
      const updated = {
        enabled: Boolean(b.enabled),
        frequency,
        recipient_emails: cleanRecipients,
        delivery_time_hhmm: deliveryTime,
        timezone: sanitizeText(b.timezone ?? existing.timezone, 60) || 'Africa/Lagos',
        event_id: b.event_id ? sanitizeText(b.event_id, 100) : null,
        updated_at: new Date().toISOString(),
      };
      const patchRes = await sbFetch(env, `report_schedules?id=eq.${encodeURIComponent(existing.id)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: updated,
      });
      if (!patchRes.ok) {
        return jsonResponse({ error: patchRes.error || 'Failed to update report schedule.' }, 502);
      }
      await recordAudit(env, admin.email, 'report_schedule_updated', 'report_schedules', existing.id);
      const refreshedRes = await sbFetch<ReportSchedule[]>(
        env,
        `report_schedules?id=eq.${encodeURIComponent(existing.id)}&limit=1`,
      );
      return jsonResponse({ schedule: refreshedRes.data?.[0] || { ...existing, ...updated } });
    }

    const reportRunMatch = path.match(/^\/admin\/reports\/run-now\/([^/]+)$/);
    if (method === 'POST' && reportRunMatch) {
      const reportLimited = checkWorkerRateLimit(request, 'admin_email_send', 10, 60_000);
      if (reportLimited) return reportLimited;
      const schedId = decodeURIComponent(reportRunMatch[1]);
      const schedRes = await sbFetch<ReportSchedule[]>(
        env,
        `report_schedules?id=eq.${encodeURIComponent(schedId)}&limit=1`,
      );
      const sched = schedRes.data?.[0];
      if (!sched) {
        return jsonResponse({ error: 'Schedule not found.' }, 404);
      }

      const [regsRes, evt] = await Promise.all([
        sbFetch<RegistrationRecord[]>(
          env,
          `registrations?is_test=eq.false${sched.event_id ? `&event_id=eq.${encodeURIComponent(sched.event_id)}` : ''}&limit=1000`,
        ),
        sched.event_id ? getSupabaseEventByIdOrSlug(env, sched.event_id) : Promise.resolve(null),
      ]);
      const regs = (regsRes.data || []).filter((r) => !r.is_test);
      const paid = regs.filter((r) => r.status === 'Payment Successful');
      const revenueByCurrency: Record<string, { total: number; count: number }> = {};
      for (const r of paid) {
        const cur = revenueByCurrency[r.currency] || { total: 0, count: 0 };
        cur.total += Number(r.expected_amount || 0);
        cur.count += 1;
        revenueByCurrency[r.currency] = cur;
      }

      const summary = {
        generated_at: new Date().toISOString(),
        event_id: sched.event_id || null,
        event_title: sched.event_id ? evt?.title || sched.event_id : 'All Events (Aggregate)',
        total_registrations: regs.length,
        paid_count: paid.length,
        pending_count: regs.filter((r) =>
          ['Registration Started', 'Checkout Initiated', 'Payment Pending'].includes(r.status),
        ).length,
        failed_cancelled_abandoned_count: regs.filter((r) =>
          ['Payment Failed', 'Payment Cancelled', 'Payment Abandoned'].includes(r.status),
        ).length,
        refunded_count: regs.filter((r) => r.status === 'Refunded').length,
        revenue_by_currency: revenueByCurrency,
      };

      const recipients = String(sched.recipient_emails || '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter((e) => isValidEmail(e));

      let status = 'recorded_no_recipients';
      if (recipients.length > 0) {
        const settings = await getSupabaseEmailSettings(env);
        const activeCurrencyCodes = Object.keys(revenueByCurrency);
        const currencyList = activeCurrencyCodes.length > 0 ? activeCurrencyCodes : [...PAYSTACK_CURRENCY_CODES];
        const currencyRowsHtml = currencyList
          .map((code) => {
            const entry = revenueByCurrency[code];
            const formatted = entry
              ? `${formatCurrencyAmount(entry.total, code)} (${entry.count} paid)`
              : `${formatCurrencyAmount(0, code)} (0 paid)`;
            return `<tr><td>${escapeHtml(code)} Revenue</td><td align="right"><strong>${escapeHtml(formatted)}</strong></td></tr>`;
          })
          .join('\n');

        const htmlContent = `
          <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;background:#FAF7F2;color:#100900;">
            <h2 style="margin:0 0 8px;">DZN Africa Sales &amp; Registration Report</h2>
            <p style="margin:0 0 18px;color:#845522;">${escapeHtml(summary.event_title)} · Frequency: ${escapeHtml(sched.frequency)} · Timezone: ${escapeHtml(sched.timezone)}</p>
            <table width="100%" cellspacing="0" cellpadding="8" style="background:#FFFFFF;border:1px solid #E5D9C5;border-radius:8px;">
              <tr><td>Total Live Registrations</td><td align="right"><strong>${summary.total_registrations}</strong></td></tr>
              <tr><td>Successful / Paid</td><td align="right"><strong>${summary.paid_count}</strong></td></tr>
              <tr><td>Pending / Initiated</td><td align="right"><strong>${summary.pending_count}</strong></td></tr>
              <tr><td>Failed / Cancelled / Abandoned</td><td align="right"><strong>${summary.failed_cancelled_abandoned_count}</strong></td></tr>
              <tr><td>Refunded</td><td align="right"><strong>${summary.refunded_count}</strong></td></tr>
              ${currencyRowsHtml}
            </table>
          </div>
        `;
        const textContent = [
          `DZN Africa Sales & Registration Report (${summary.event_title})`,
          `Total Registrations: ${summary.total_registrations}`,
          `Paid: ${summary.paid_count}`,
          `Pending: ${summary.pending_count}`,
          `Failed/Cancelled/Abandoned: ${summary.failed_cancelled_abandoned_count}`,
          `Refunded: ${summary.refunded_count}`,
        ].join('\n');

        let successCount = 0;
        let lastStatus = 'failed';
        let lastId: string | null = null;
        let lastErr: string | null = null;

        for (const toEmail of recipients) {
          const sendRes = await sendBrevoEmail(env, {
            toEmail,
            toName: toEmail,
            subject: `DZN Africa ${String(sched.frequency).toUpperCase()} Report — ${summary.event_title}`,
            htmlContent,
            textContent,
            senderNameOverride: settings.sender_name,
          });
          if (sendRes.ok) successCount += 1;
          lastStatus = sendRes.status;
          if (sendRes.id) lastId = sendRes.id;
          if (sendRes.error) lastErr = sendRes.error;
        }
        status = successCount > 0 ? 'accepted_by_provider' : lastStatus;

        await sbFetch(env, 'email_logs', {
          method: 'POST',
          prefer: 'return=minimal',
          body: {
            id: `elog_${crypto.randomUUID()}`,
            event_id: sched.event_id || null,
            recipient_email: recipients.join(', '),
            email_type: 'scheduled_report',
            sent_at: successCount > 0 ? new Date().toISOString() : null,
            provider_message_id: lastId,
            provider_status: status,
            failure_reason: successCount > 0 ? null : lastErr,
            is_test: false,
          },
        });
      }

      const runId = `reprun_${crypto.randomUUID()}`;
      const nowIso = new Date().toISOString();
      await sbFetch(env, 'report_runs', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          id: runId,
          schedule_id: sched.id,
          event_id: sched.event_id || null,
          summary_json: JSON.stringify(summary),
          delivered_to: recipients.join(', '),
          status,
        },
      });
      await sbFetch(env, `report_schedules?id=eq.${encodeURIComponent(sched.id)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { last_run_at: nowIso, updated_at: nowIso },
      });
      await recordAudit(env, admin.email, 'report_run_manual', 'report_runs', runId);
      return jsonResponse({ runId, summary, status });
    }

    if (method === 'GET' && path === '/admin/exports/participants.csv') {
      const eventId = sanitizeText(url.searchParams.get('event_id'), 100);
      const [events, regsRes] = await Promise.all([
        getSupabaseEvents(env, true),
        sbFetch<RegistrationRecord[]>(env, 'registrations?is_test=eq.false&order=created_at.desc&limit=2000'),
      ]);
      const evtMap = new Map(events.map((e) => [e.id, e.title]));
      const rows = (regsRes.data || [])
        .filter((r) => !r.is_test)
        .filter((r) => (eventId ? r.event_id === eventId : true));
      const headers = ['Event', 'Full Name', 'Email', 'Phone', 'Currency', 'Amount', 'Status', 'Ticket Serial', 'Transaction Ref', 'Registered At', 'Confirmed At', 'Environment'];
      const lines = [
        headers.join(','),
        ...rows.map((r) =>
          [
            csvEscape(evtMap.get(r.event_id) || ''),
            csvEscape(r.full_name),
            csvEscape(r.email),
            csvEscape(r.phone),
            csvEscape(r.currency),
            csvEscape(r.expected_amount),
            csvEscape(r.status),
            csvEscape(r.ticket_serial || ''),
            csvEscape(r.tx_ref),
            csvEscape(r.created_at),
            csvEscape(r.confirmed_at || ''),
            csvEscape(r.is_test ? 'TEST_MODE' : 'LIVE'),
          ].join(','),
        ),
      ];
      return new Response(lines.join('\n'), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="dzn-masterclass-participants.csv"',
        },
      });
    }

    if (method === 'GET' && path === '/admin/audit-logs') {
      const logsRes = await sbFetch<Record<string, unknown>[]>(env, 'audit_logs?order=created_at.desc&limit=100');
      if (!logsRes.ok) {
        return jsonResponse({ error: logsRes.error || 'Could not load audit logs.' }, 502);
      }
      return jsonResponse({ logs: Array.isArray(logsRes.data) ? logsRes.data : [] });
    }
  }

  return jsonResponse({ error: `API endpoint not found: ${path}` }, 404);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const originHeader = request.headers.get('origin');
    const corsAllowed = originHeader ? isWorkerCorsOriginAllowed(originHeader, url, env) : false;

    if (url.pathname === '/auth/callback' || url.pathname === '/auth/callback/') {
      return withSecurityHeaders(
        new Response(renderOAuthPopupCallbackHtml(), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }),
        request,
        null,
        "'sha256-Yk9unzrht0/xtuihuhkcW70HeatWg8PhqaesA/jIb+E='",
      );
    }

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      if (originHeader && !corsAllowed) {
        return withSecurityHeaders(jsonResponse({ error: 'Origin not allowed.' }, 403), request);
      }
      if (request.method.toUpperCase() === 'OPTIONS') {
        const preflight = new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
            'Access-Control-Max-Age': '86400',
          },
        });
        return withSecurityHeaders(preflight, request, corsAllowed ? originHeader : null);
      }

      try {
        const apiRes = await handleApiRequest(request, env);
        return withSecurityHeaders(apiRes, request, corsAllowed ? originHeader : null);
      } catch (err) {
        console.error('Worker API error:', redactSensitiveForLog(err));
        return withSecurityHeaders(
          jsonResponse({ error: 'Internal server error. Please try again shortly.' }, 500),
          request,
          corsAllowed ? originHeader : null,
        );
      }
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      return withSecurityHeaders(assetRes, request);
    }

    return withSecurityHeaders(
      new Response('Static assets binding (ASSETS) not configured.', { status: 404 }),
      request,
    );
  },
};
