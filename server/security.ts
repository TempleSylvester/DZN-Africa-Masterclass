import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

const IN_MEMORY_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  return process.env.SESSION_SECRET?.trim() || IN_MEMORY_SESSION_SECRET;
}

export function hashPassword(password: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, storedHash: string, salt: string): boolean {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export type AdminTokenStage = 'passcode_pending' | 'authenticated';

export interface AdminTokenPayload {
  stage: AdminTokenStage;
  adminId: string;
  email: string;
  role: string;
  isMaster: boolean;
  exp: number;
}

export const ADMIN_SESSION_COOKIE = 'dzn_admin_session';
export const ADMIN_SESSION_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours

export function signAdminToken(
  payload: {
    stage: AdminTokenStage;
    adminId: string;
    email: string;
    role: string;
    isMaster: boolean;
  },
  ttlMs?: number,
): string {
  const defaultTtl = payload.stage === 'passcode_pending' ? 1000 * 60 * 10 : ADMIN_SESSION_TTL_MS;
  const exp = Date.now() + (ttlMs ?? defaultTtl);
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifyAdminToken(token: string, expectedStage?: AdminTokenStage): AdminTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(body)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<AdminTokenPayload>;
    if (
      !parsed ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now() ||
      (parsed.stage !== 'passcode_pending' && parsed.stage !== 'authenticated') ||
      typeof parsed.email !== 'string' ||
      !parsed.email
    ) {
      return null;
    }
    if (expectedStage && parsed.stage !== expectedStage) {
      return null;
    }
    return parsed as AdminTokenPayload;
  } catch {
    return null;
  }
}

export const PORTAL_SESSION_COOKIE = 'dzn_portal_session';
export const PORTAL_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days (masterclass + replay window)

export interface PortalSessionTokenPayload {
  kind: 'portal_session';
  accessId: string;
  registrationId: string;
  eventId: string;
  isTest: boolean;
  exp: number;
}

export function signPortalSessionToken(
  payload: {
    accessId: string;
    registrationId: string;
    eventId: string;
    isTest: boolean;
  },
  ttlMs = PORTAL_SESSION_TTL_MS,
): { token: string; expiresAt: number } {
  const exp = Date.now() + ttlMs;
  const body = Buffer.from(JSON.stringify({ kind: 'portal_session', ...payload, exp })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(body)
    .digest('base64url');
  return { token: `${body}.${sig}`, expiresAt: exp };
}

export function verifyPortalSessionToken(token: string): PortalSessionTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(body)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<PortalSessionTokenPayload>;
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
    return parsed as PortalSessionTokenPayload;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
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

export function buildPortalCookieHeader(token: string, isSecure: boolean): string {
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

export function buildClearPortalCookieHeader(isSecure: boolean): string {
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

export function buildAdminCookieHeader(token: string, isSecure: boolean): string {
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

export function buildClearAdminCookieHeader(isSecure: boolean): string {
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

export function hasValidCookieMutationCsrf(req: Request): boolean {
  const xrw = req.headers['x-requested-with'];
  if (typeof xrw === 'string' && xrw.trim().length > 0) {
    return true;
  }
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (!origin) return false;
  const fwdHost = typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'].split(',')[0].trim() : '';
  const host = fwdHost || req.get('host') || '';
  const fwdProto = typeof req.headers['x-forwarded-proto'] === 'string' ? req.headers['x-forwarded-proto'].split(',')[0].trim() : '';
  const proto = fwdProto || req.protocol || 'https';
  const requestOrigin = host ? `${proto}://${host}` : undefined;
  return isCorsOriginAllowed(origin, {
    appUrl: process.env.APP_URL,
    requestOrigin,
    isProduction: process.env.NODE_ENV === 'production',
  });
}

export function generateParticipantAccessToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSaltedSecret(rawToken);
  return { rawToken, tokenHash };
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

const PBKDF2_PREFIX = 'pbkdf2_sha256';
const PBKDF2_ITERATIONS = 100_000;

export function hashSaltedSecret(rawSecret: string): string {
  const saltHex = crypto.randomBytes(16).toString('hex');
  const derivedHex = crypto
    .pbkdf2Sync(rawSecret, saltHex, PBKDF2_ITERATIONS, 32, 'sha256')
    .toString('hex');
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${saltHex}$${derivedHex}`;
}

export function verifySaltedSecret(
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

export function isValidHttpUrl(input: string): boolean {
  try {
    const u = new URL(input.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSafePaystackCheckoutUrl(input: unknown): input is string {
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

export function sanitizeText(input: unknown, maxLen = 300): string {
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

export function sanitizeMultilineText(input: unknown, maxLen = 2000): string {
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

export function sanitizeEventAssetUrl(input: unknown, maxLen = 500): string {
  const cleaned = sanitizeText(input, maxLen);
  if (!cleaned) return '';
  if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
    return cleaned;
  }
  return isValidHttpUrl(cleaned) ? cleaned : '';
}

export function csvEscape(val: unknown): string {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function redactSensitiveForLog(input: unknown): string {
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

const PRODUCTION_ALLOWED_ORIGIN = 'https://dzn-africa-masterclass.dznafricamasterclass.workers.dev';

export function normalizeOriginUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isCorsOriginAllowed(
  originHeader: string | undefined,
  opts: { appUrl?: string; requestOrigin?: string; isProduction: boolean },
): boolean {
  if (!originHeader) return false;
  const normalized = normalizeOriginUrl(originHeader);
  if (!normalized) return false;

  if (normalized === PRODUCTION_ALLOWED_ORIGIN) return true;
  if (opts.requestOrigin && normalized === opts.requestOrigin) return true;
  const appOrigin = normalizeOriginUrl(opts.appUrl);
  if (appOrigin && normalized === appOrigin) return true;

  if (!opts.isProduction) {
    try {
      const u = new URL(normalized);
      if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '0.0.0.0') {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function buildContentSecurityPolicy(isProduction: boolean, extraScriptSrc?: string): string {
  const scriptSrc = extraScriptSrc
    ? `script-src 'self' https://accounts.google.com https://apis.google.com ${extraScriptSrc}`
    : "script-src 'self' https://accounts.google.com https://apis.google.com";
  const directives = [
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
  ];
  if (isProduction) {
    directives.push("frame-ancestors 'none'");
  }
  return directives.join('; ');
}

export function isValidEmail(email: string): boolean {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  return (
    /^[A-Za-z0-9.!#$%&'+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(trimmed) &&
    !/[%,*()\\;"'\s]/.test(trimmed)
  );
}

export function isValidEventLookupKey(input: unknown): input is string {
  return typeof input === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(input.trim());
}

export function isValidTicketSerial(input: unknown): input is string {
  return typeof input === 'string' && /^[A-Z0-9-]{3,40}$/i.test(input.trim());
}

export function isValidTxRef(input: unknown): input is string {
  return typeof input === 'string' && /^[A-Z0-9_-]{4,80}$/i.test(input.trim());
}

export function safeNonNegativeNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

export function safeClampedInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/[\s\-()+]/g, '');
  return /^\d{7,15}$/.test(digits);
}

export function verifyPaystackWebhookSignature(
  rawBody: Buffer | string | undefined,
  headerSignature: string | undefined,
  secretKey: string | undefined,
): boolean {
  if (!rawBody || !headerSignature || !secretKey) return false;
  const computed = crypto.createHmac('sha512', secretKey.trim()).update(rawBody).digest('hex');
  const a = Buffer.from(headerSignature.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(computed.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateBucket>();

function pruneExpiredBuckets(now: number) {
  if (buckets.size <= 5000) return;
  for (const [k, v] of buckets.entries()) {
    if (v.resetAt <= now) buckets.delete(k);
  }
  if (buckets.size > 10000) {
    buckets.clear();
  }
}

export function rateLimit(
  keyPrefix: string,
  maxRequests: number,
  windowMs: number,
  errorMessage = 'Too many requests. Please wait a moment before trying again.',
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    pruneExpiredBuckets(now);
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (bucket.count >= maxRequests) {
      return res.status(429).json({
        error: errorMessage,
      });
    }
    bucket.count += 1;
    return next();
  };
}
