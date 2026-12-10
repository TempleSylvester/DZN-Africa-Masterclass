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
  const defaultTtl = payload.stage === 'passcode_pending' ? 1000 * 60 * 10 : 1000 * 60 * 60 * 12;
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

export function generateParticipantAccessToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function isValidHttpUrl(input: string): boolean {
  try {
    const u = new URL(input.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeText(input: unknown, maxLen = 300): string {
  if (typeof input !== 'string') return '';
  return input.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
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
