import crypto from 'node:crypto';
import type {
  CommunityLink,
  EmailSettings,
  MasterclassEvent,
  RegistrationRecord,
  RegistrationStatus,
  ReportSchedule,
} from './server/types.ts';

interface AssetsBinding {
  fetch(request: Request | string, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS?: AssetsBinding;
  APP_URL?: string;
  ADMIN_PASSCODE?: string;
  SESSION_SECRET?: string;
  PAYSTACK_PUBLIC_KEY?: string;
  PAYSTACK_SECRET_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  GEMINI_API_KEY?: string;
  SUPABASE_URL?: string;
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
  accepted_currencies: ['NGN', 'USD'],
  device_note:
    'Participants can follow the entire training using either a smartphone or a PC. A PC is not compulsory.',
  learning_outcomes: [
    'Build professional websites from clear prompts and practical layouts',
    'Build functional web applications with real user flows and working logic',
    'Create strong personal and client portfolios ready to showcase online',
    'Publish and launch completed projects live to the web',
  ],
  schedule_items: [
    {
      day: 'Days 1–2',
      title: 'Foundations & Professional Websites',
      summary: 'Structuring prompts, layout hierarchy, and building responsive websites on smartphone or PC.',
    },
    {
      day: 'Days 3–4',
      title: 'Functional Web Applications',
      summary: 'Turning static pages into interactive web applications with real features and user workflows.',
    },
    {
      day: 'Days 5–6',
      title: 'Portfolio Craft & Refinement',
      summary: 'Assembling your live portfolio projects and polishing mobile and desktop experiences.',
    },
    {
      day: 'Day 7',
      title: 'Publishing & Project Launch',
      summary: 'Deploying your finished websites and apps live, plus practical next steps.',
    },
  ],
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
  return input.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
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
  const isLive = secretKey.startsWith('sk_live_') || publicKey.startsWith('pk_live_');
  const mode: 'test' | 'live' = isLive ? 'live' : 'test';
  const dbEnvironment: 'sandbox' | 'live' = isLive ? 'live' : 'sandbox';
  return { mode, dbEnvironment, secretKey, publicKey } as const;
}

function getSupabaseServerKey(env: WorkerEnv): string {
  return env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
}

function getSessionSecret(env: WorkerEnv): string {
  if (env.SESSION_SECRET?.trim()) return env.SESSION_SECRET.trim();
  const seed =
    getSupabaseServerKey(env) ||
    env.ADMIN_PASSCODE?.trim() ||
    env.PAYSTACK_SECRET_KEY?.trim() ||
    'dzn-worker-default-secret';
  return crypto.createHmac('sha256', seed).update('dzn-admin-session').digest('hex');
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

function signAdminToken(payload: { adminId: string; email: string; role: string }, env: WorkerEnv): string {
  const exp = Date.now() + 1000 * 60 * 60 * 12;
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret(env)).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyAdminToken(token: string, env: WorkerEnv): { adminId: string; email: string; role: string; exp: number } | null {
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
    return parsed;
  } catch {
    return null;
  }
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function generateParticipantAccessToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  return { rawToken, tokenHash: hashToken(rawToken) };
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
  const str = String(val ?? '');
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
    accepted_currencies: Array.isArray(row.accepted_currencies)
      ? (row.accepted_currencies as ('NGN' | 'USD')[])
      : ['NGN', 'USD'],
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
  const encoded = encodeURIComponent(idOrSlug);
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

async function getTestingMode(env: WorkerEnv): Promise<boolean> {
  const res = await sbFetch<{ value: string }[]>(env, 'app_settings?key=eq.testing_mode&select=value&limit=1');
  if (res.ok && Array.isArray(res.data) && res.data.length > 0) {
    return res.data[0].value === 'true';
  }
  return false;
}

async function verifyPaystackTransaction(reference: string, secretKey: string) {
  const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
  });
  const json = (await res.json()) as {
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
  };
  return { ok: res.ok && json.status === true, json };
}

async function sendResendEmail(
  env: WorkerEnv,
  params: { to: string; subject: string; html: string },
): Promise<{ ok: boolean; id?: string; status: string; error?: string }> {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, status: 'skipped_no_api_key', error: 'RESEND_API_KEY not configured' };
  }
  const from = env.RESEND_FROM_EMAIL?.trim() || 'DZN Africa <noreply@dznafrica.example>';
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [params.to], subject: params.subject, html: params.html }),
    });
    const json = (await res.json()) as { id?: string; message?: string };
    if (!res.ok) {
      return { ok: false, status: 'failed', error: json.message || `Resend HTTP ${res.status}` };
    }
    return { ok: true, id: json.id, status: 'sent' };
  } catch (err) {
    return { ok: false, status: 'failed', error: err instanceof Error ? err.message : 'Email send error' };
  }
}

async function sendConfirmationEmailIfNeeded(
  env: WorkerEnv,
  reg: RegistrationRecord,
  event: MasterclassEvent,
  ticketSerial: string,
  portalUrl: string,
  forceResend = false,
) {
  if (!forceResend) {
    const existing = await sbFetch<{ id: string }[]>(
      env,
      `email_logs?registration_id=eq.${encodeURIComponent(reg.id)}&email_type=eq.purchase_confirmation&provider_status=in.(sent,delivered)&limit=1`,
    );
    if (existing.ok && Array.isArray(existing.data) && existing.data.length > 0) {
      return { sent: false, skipped: 'duplicate_prevented' };
    }
  }
  const settings = await getSupabaseEmailSettings(env);
  const priceLabel = reg.currency === 'NGN' ? `₦${Number(reg.expected_amount).toLocaleString('en-NG')}` : `$${Number(reg.expected_amount).toLocaleString('en-US')}`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;background:#FAF7F2;color:#100900;">
      <h2 style="color:#100900;">${settings.confirmation_subject}</h2>
      <p>Hi ${reg.full_name},</p>
      <p>${settings.confirmation_intro}</p>
      <div style="background:#FFFFFF;border:1px solid #E5D9C5;border-radius:12px;padding:16px;margin:16px 0;">
        <p><strong>Event:</strong> ${event.title}</p>
        <p><strong>Schedule:</strong> ${event.date_range} · ${event.time_label}</p>
        <p><strong>Ticket Serial:</strong> ${ticketSerial}</p>
        <p><strong>Amount Verified:</strong> ${priceLabel}</p>
        <p><strong>Reference:</strong> ${reg.tx_ref}</p>
      </div>
      <p><a href="${portalUrl}" style="display:inline-block;background:#100900;color:#F5A623;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold;">Open Participant Portal &amp; Download Ticket</a></p>
    </div>
  `;
  const sendRes = await sendResendEmail(env, {
    to: reg.email,
    subject: `${settings.confirmation_subject} — ${event.title}`,
    html,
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
    environment: 'sandbox' | 'live' | 'test_mode';
    rawPayload: unknown;
  },
): Promise<{ alreadyConfirmed: boolean; ticketSerial: string; rawAccessToken: string | null }> {
  const { reg, event } = params;
  if (reg.status === 'Payment Successful' && reg.ticket_serial) {
    return { alreadyConfirmed: true, ticketSerial: reg.ticket_serial, rawAccessToken: null };
  }

  const yearMatch = String(event.date_range || '').match(/\b(20\d{2})\b/);
  const serialYear = yearMatch ? Number(yearMatch[1]) : new Date().getUTCFullYear();
  const rpcRes = await sbFetch<string>(env, 'rpc/allocate_ticket_serial', {
    method: 'POST',
    body: { p_year: serialYear, p_is_test: Boolean(reg.is_test) },
  });
  const ticketSerial =
    rpcRes.ok && typeof rpcRes.data === 'string' && rpcRes.data
      ? rpcRes.data
      : `${reg.is_test ? 'TEST-MC' : 'MC'}-${serialYear}-${crypto.randomInt(1000, 9999)}`;

  const nowIso = new Date().toISOString();

  await sbFetch(env, `registrations?id=eq.${encodeURIComponent(reg.id)}`, {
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
  if (!existingAccess.data || existingAccess.data.length === 0) {
    const generated = generateParticipantAccessToken();
    rawAccessToken = generated.rawToken;
    await sbFetch(env, 'participant_access', {
      method: 'POST',
      prefer: 'return=minimal',
      body: {
        id: `acc_${crypto.randomUUID()}`,
        registration_id: reg.id,
        event_id: reg.event_id,
        token_hash: generated.tokenHash,
        token_hint: generated.rawToken.slice(0, 6),
        is_active: true,
        is_test: Boolean(reg.is_test),
      },
    });
  }

  return { alreadyConfirmed: false, ticketSerial, rawAccessToken };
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
      error:
        'Database backend (SUPABASE_URL and SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY) is not configured in Cloudflare Workers secrets yet.',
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
    if (!supabaseReady) {
      return jsonResponse({
        testing_mode: false,
        paystack_mode: paystack.mode,
        paystack_configured: Boolean(paystack.secretKey),
        paystack_public_key: paystack.publicKey,
        resend_configured: Boolean(env.RESEND_API_KEY?.trim()),
        gemini_live_configured: Boolean(env.GEMINI_API_KEY?.trim()),
        support_email: DEFAULT_EVENT.support_email,
        events: [DEFAULT_EVENT],
      });
    }

    const [events, emailSettings, testingMode] = await Promise.all([
      getSupabaseEvents(env, false),
      getSupabaseEmailSettings(env),
      getTestingMode(env),
    ]);

    return jsonResponse({
      testing_mode: testingMode,
      paystack_mode: paystack.mode,
      paystack_configured: Boolean(paystack.secretKey),
      paystack_public_key: paystack.publicKey,
      resend_configured: Boolean(env.RESEND_API_KEY?.trim()),
      gemini_live_configured: Boolean(env.GEMINI_API_KEY?.trim()),
      support_email: emailSettings.support_email || events[0]?.support_email || '',
      events,
    });
  }

  if (method === 'GET' && path === '/events') {
    const events = supabaseReady ? await getSupabaseEvents(env, false) : [DEFAULT_EVENT];
    return jsonResponse({ events });
  }

  const eventMatch = path.match(/^\/events\/([^/]+)$/);
  if (method === 'GET' && eventMatch) {
    const idOrSlug = decodeURIComponent(eventMatch[1]);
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
    if (!supabaseReady) return requireSupabaseError();
    const body = await parseJsonBody(request);
    const eventId = sanitizeText(body.event_id, 100);
    const fullName = sanitizeText(body.full_name, 140);
    const email = sanitizeText(body.email, 254).toLowerCase();
    const phone = sanitizeText(body.phone, 40);
    const currency = body.currency === 'USD' ? 'USD' : body.currency === 'NGN' ? 'NGN' : null;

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
      return jsonResponse({ error: 'Please select a valid currency (NGN or USD).' }, 400);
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

    const expectedAmount = currency === 'NGN' ? event.ngn_price : event.usd_price;
    const regId = `reg_${crypto.randomUUID()}`;
    const txRef = `DZN-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    await sbFetch(env, 'registrations', {
      method: 'POST',
      prefer: 'return=minimal',
      body: {
        id: regId,
        event_id: event.id,
        full_name: fullName,
        email,
        phone,
        currency,
        expected_amount: expectedAmount,
        status: 'Registration Started',
        tx_ref: txRef,
        payment_gateway: 'paystack',
        is_test: false,
      },
    });

    await sbFetch(env, 'payment_transactions', {
      method: 'POST',
      prefer: 'return=minimal',
      body: {
        id: `pay_${crypto.randomUUID()}`,
        registration_id: regId,
        event_id: event.id,
        tx_ref: txRef,
        payment_gateway: 'paystack',
        amount: expectedAmount,
        currency,
        status: 'Registration Started',
        environment: paystack.dbEnvironment,
        is_test: false,
      },
    });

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
          expected_amount: expectedAmount,
          currency,
          gateway_configured: false,
          checkout_url: null,
          paystack_mode: paystack.mode,
          message:
            'Your registration details are saved. Test/Live Paystack checkout is awaiting merchant PAYSTACK_SECRET_KEY configuration on the server.',
        },
        201,
      );
    }

    const appBase = getAppBaseUrl(request, env);
    const pskRes = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${paystack.secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email,
        amount: Math.round(expectedAmount * 100),
        currency,
        reference: txRef,
        callback_url: `${appBase}/?view=payment-callback`,
        metadata: {
          registration_id: regId,
          event_id: event.id,
          full_name: fullName,
          phone,
        },
      }),
    });
    const pskJson = (await pskRes.json()) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; access_code?: string };
    };

    if (!pskRes.ok || pskJson.status !== true || !pskJson.data?.authorization_url) {
      return jsonResponse(
        { error: pskJson.message || 'Unable to initiate Paystack checkout session.', tx_ref: txRef },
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
        expected_amount: expectedAmount,
        currency,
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
    if (!supabaseReady) return requireSupabaseError();
    const txRef = sanitizeText(decodeURIComponent(resumeMatch[1]), 120);
    const res = await sbFetch<Record<string, unknown>[]>(
      env,
      `registrations?tx_ref=eq.${encodeURIComponent(txRef)}&is_test=eq.false&select=id,event_id,full_name,email,currency,expected_amount,status,checkout_url&limit=1`,
    );
    if (!res.ok || !res.data || res.data.length === 0) {
      return jsonResponse({ error: 'Registration reference not found.' }, 404);
    }
    const reg = res.data[0];
    const event = await getSupabaseEventByIdOrSlug(env, String(reg.event_id));
    return jsonResponse({ registration: reg, event });
  }

  if (method === 'POST' && path === '/payments/verify') {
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
      return jsonResponse({
        verified: true,
        status: 'Payment Successful',
        ticket_serial: reg.ticket_serial,
        portal_token: null,
        already_confirmed: true,
      });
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
          error: verification.json.message || 'Paystack verification failed.',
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
        { verified: false, status: 'Payment Abandoned', error: txData.gateway_response || 'Checkout was not completed.' },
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

    const expectedSubunitAmount = Math.round(Number(reg.expected_amount) * 100);
    if (
      txStatus !== 'success' ||
      txData.reference !== reg.tx_ref ||
      (txData.currency || '').toUpperCase() !== reg.currency ||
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
          error: txData.gateway_response || 'Payment verification failed amount, currency, reference, or status checks.',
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
    await sendConfirmationEmailIfNeeded(env, reg, event, promoted.ticketSerial, portalUrl);

    return jsonResponse({
      verified: true,
      status: 'Payment Successful',
      ticket_serial: promoted.ticketSerial,
      portal_token: promoted.rawAccessToken,
      already_confirmed: promoted.alreadyConfirmed,
    });
  }

  if (method === 'POST' && path === '/webhooks/paystack') {
    const rawBuffer = await request.arrayBuffer();
    const signature = request.headers.get('x-paystack-signature');
    if (!verifyPaystackWebhookSignature(rawBuffer, signature, paystack.secretKey)) {
      return jsonResponse({ error: 'Invalid Paystack webhook signature.' }, 401);
    }
    if (!supabaseReady) return jsonResponse({ received: true, ignored: 'no_database' });

    const payload = JSON.parse(new TextDecoder().decode(rawBuffer)) as {
      event?: string;
      data?: { id?: number; reference?: string; transaction_reference?: string; status?: string };
    };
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
    const expectedSubunitAmount = Math.round(Number(reg.expected_amount) * 100);
    if (
      txStatus === 'success' &&
      txData.reference === reg.tx_ref &&
      (txData.currency || '').toUpperCase() === reg.currency &&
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
      await sendConfirmationEmailIfNeeded(env, reg, event, promoted.ticketSerial, portalUrl);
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

  if (method === 'POST' && path === '/webhooks/resend') {
    if (supabaseReady) {
      const event = await parseJsonBody(request);
      const emailId = sanitizeText((event?.data as Record<string, unknown> | undefined)?.email_id, 120);
      const evtType = sanitizeText(event?.type, 60);
      const statusMap: Record<string, string> = {
        'email.delivered': 'delivered',
        'email.bounced': 'bounced',
        'email.complained': 'complained',
        'email.delivery_delayed': 'delayed',
      };
      if (emailId && statusMap[evtType]) {
        await sbFetch(env, `email_logs?provider_message_id=eq.${encodeURIComponent(emailId)}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: { provider_status: statusMap[evtType] },
        });
      }
    }
    return jsonResponse({ received: true });
  }

  // =========================================================================
  // PARTICIPANT PORTAL & TICKET VERIFICATION
  // =========================================================================
  if (method === 'GET' && path === '/portal/session') {
    if (!supabaseReady) return requireSupabaseError();
    const auth = request.headers.get('authorization') || '';
    const tokenFromHeader = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const tokenFromQuery = (url.searchParams.get('token') || '').trim();
    const rawToken = tokenFromHeader || tokenFromQuery;

    if (!rawToken || rawToken.length < 24) {
      return jsonResponse({ error: 'A valid participant access token is required.' }, 401);
    }

    const tokenHash = hashToken(rawToken);
    const accessRes = await sbFetch<{ id: string; registration_id: string; event_id: string; is_test: boolean }[]>(
      env,
      `participant_access?token_hash=eq.${encodeURIComponent(tokenHash)}&is_active=eq.true&limit=1`,
    );
    const access = accessRes.data?.[0];
    if (!access) {
      return jsonResponse({ error: 'Access token is invalid or has been deactivated.' }, 403);
    }

    const regRes = await sbFetch<RegistrationRecord[]>(
      env,
      `registrations?id=eq.${encodeURIComponent(access.registration_id)}&limit=1`,
    );
    const reg = regRes.data?.[0];
    if (!reg || reg.status !== 'Payment Successful' || !reg.ticket_serial) {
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

    const testFilter = access.is_test ? '' : '&is_test=eq.false';
    const linksRes = await sbFetch<CommunityLink[]>(
      env,
      `community_links?event_id=eq.${encodeURIComponent(event.id)}&status=in.(Active,Nearly%20Full)${testFilter}&order=display_order.asc,created_at.asc`,
    );

    const appBase = getAppBaseUrl(request, env);
    return jsonResponse({
      participant: {
        full_name: reg.full_name,
        email: reg.email,
        currency: reg.currency,
        amount_paid: reg.expected_amount,
        status: reg.status,
        ticket_serial: reg.ticket_serial,
        tx_ref: reg.tx_ref,
        confirmed_at: reg.confirmed_at,
        is_test: Boolean(reg.is_test),
      },
      event,
      community_links: linksRes.data || [],
      share_registration_url: event.website_url || `${appBase}/?event=${encodeURIComponent(event.slug)}`,
      verify_url: `${appBase}/?view=verify&serial=${encodeURIComponent(reg.ticket_serial)}`,
    });
  }

  const verifyTicketMatch = path.match(/^\/tickets\/verify\/([^/]+)$/);
  if (method === 'GET' && verifyTicketMatch) {
    if (!supabaseReady) return requireSupabaseError();
    const serial = sanitizeText(decodeURIComponent(verifyTicketMatch[1]), 40).toUpperCase();
    const tRes = await sbFetch<
      {
        serial: string;
        participant_name: string;
        status: string;
        is_test: boolean;
        issued_at: string;
        event_id: string;
      }[]
    >(env, `ticket_serials?serial=ilike.${encodeURIComponent(serial)}&limit=1`);
    const row = tRes.data?.[0];
    if (!row) {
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
      is_test: Boolean(row.is_test),
    });
  }

  // =========================================================================
  // ADMIN AUTHENTICATION
  // =========================================================================
  if (method === 'GET' && path === '/admin/auth/status') {
    const envPasscodeActive = Boolean(env.ADMIN_PASSCODE?.trim());
    let adminCount = 0;
    if (supabaseReady) {
      const admins = await sbFetch<{ id: string }[]>(env, 'admin_users?select=id&limit=1');
      adminCount = Array.isArray(admins.data) ? admins.data.length : 0;
    }
    const auth = request.headers.get('authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const verified = token ? verifyAdminToken(token, env) : null;

    return jsonResponse({
      initialized: adminCount > 0 || envPasscodeActive,
      env_passcode_active: envPasscodeActive,
      authenticated: Boolean(verified),
      admin: verified ? { email: verified.email, role: verified.role } : null,
    });
  }

  if (method === 'POST' && path === '/admin/auth/setup') {
    if (env.ADMIN_PASSCODE?.trim()) {
      return jsonResponse({ error: 'Admin access is governed by the configured server passcode.' }, 403);
    }
    if (!supabaseReady) return requireSupabaseError();
    const existing = await sbFetch<{ id: string }[]>(env, 'admin_users?select=id&limit=1');
    if (existing.data && existing.data.length > 0) {
      return jsonResponse({ error: 'Administrator account has already been claimed.' }, 409);
    }

    const body = await parseJsonBody(request);
    const name = sanitizeText(body.name, 100) || 'DZN Africa Admin';
    const email = sanitizeText(body.email, 254).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!isValidEmail(email)) return jsonResponse({ error: 'Please provide a valid admin email address.' }, 400);
    if (password.length < 8) return jsonResponse({ error: 'Password must be at least 8 characters long.' }, 400);

    const { hash, salt } = hashPassword(password);
    const adminId = crypto.randomUUID();
    await sbFetch(env, 'admin_users', {
      method: 'POST',
      prefer: 'return=minimal',
      body: { id: adminId, email, name, role: 'super_admin', password_hash: hash, password_salt: salt },
    });
    await recordAudit(env, email, 'admin_account_claimed', 'admin_users', adminId);
    const token = signAdminToken({ adminId, email, role: 'super_admin' }, env);
    return jsonResponse({ token, admin: { email, name, role: 'super_admin' } }, 201);
  }

  if (method === 'POST' && path === '/admin/auth/login') {
    const body = await parseJsonBody(request);
    const email = sanitizeText(body.email, 254).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';

    const envPasscode = env.ADMIN_PASSCODE?.trim();
    if (envPasscode) {
      const a = Buffer.from(password);
      const b = Buffer.from(envPasscode);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        const actor = email || 'env-admin@dznafrica';
        const token = signAdminToken({ adminId: 'env_admin', email: actor, role: 'super_admin' }, env);
        await recordAudit(env, actor, 'admin_login_passcode', 'admin_session', null);
        return jsonResponse({ token, admin: { email: actor, role: 'super_admin' } });
      }
    }

    if (!supabaseReady) {
      return jsonResponse({ error: 'Invalid administrator credentials.' }, 401);
    }

    const userRes = await sbFetch<
      { id: string; email: string; name: string; role: string; password_hash: string; password_salt: string }[]
    >(env, `admin_users?email=eq.${encodeURIComponent(email)}&limit=1`);
    const user = userRes.data?.[0];
    if (!user || !verifyPassword(password, user.password_hash, user.password_salt)) {
      return jsonResponse({ error: 'Invalid administrator credentials.' }, 401);
    }

    const token = signAdminToken({ adminId: user.id, email: user.email, role: user.role }, env);
    await recordAudit(env, user.email, 'admin_login', 'admin_session', user.id);
    return jsonResponse({ token, admin: { email: user.email, name: user.name, role: user.role } });
  }

  // =========================================================================
  // PROTECTED ADMIN ROUTES
  // =========================================================================
  if (path.startsWith('/admin')) {
    const auth = request.headers.get('authorization') || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const admin = bearer ? verifyAdminToken(bearer, env) : null;
    if (!admin) {
      return jsonResponse({ error: 'Administrator authentication required.' }, 401);
    }
    if (!supabaseReady) return requireSupabaseError();

    if (method === 'GET' && path === '/admin/overview') {
      const [events, regsRes, emailLogsRes, testingMode] = await Promise.all([
        getSupabaseEvents(env, true),
        sbFetch<RegistrationRecord[]>(env, 'registrations?order=created_at.desc&limit=1000'),
        sbFetch<{ email_type: string; provider_status: string; is_test: boolean }[]>(
          env,
          'email_logs?select=email_type,provider_status,is_test&limit=1000',
        ),
        getTestingMode(env),
      ]);
      const allRegs = regsRes.data || [];
      const liveRegs = allRegs.filter((r) => !r.is_test);
      const testRegs = allRegs.filter((r) => Boolean(r.is_test));
      const eventTitleMap = new Map(events.map((e) => [e.id, e.title]));

      const revenueMap = new Map<'NGN' | 'USD', { total_amount: number; count: number }>();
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
        testing_mode: testingMode,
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
        test_counts: { test_registrations: testRegs.length },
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
          ? b.accepted_currencies.filter((c) => c === 'NGN' || c === 'USD')
          : ['NGN', 'USD'];

      await sbFetch(env, 'events', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          id,
          slug,
          title,
          subtitle: sanitizeText(b.subtitle, 220),
          description: sanitizeText(b.description, 2000),
          duration: sanitizeText(b.duration, 80) || '7 days',
          date_range: sanitizeText(b.date_range, 120) || 'Dates TBA',
          time_label: sanitizeText(b.time_label, 80) || '9 PM WAT',
          timezone: sanitizeText(b.timezone, 60) || 'WAT (UTC+1)',
          ngn_price: Math.max(0, Number(b.ngn_price) || 0),
          usd_price: Math.max(0, Number(b.usd_price) || 0),
          accepted_currencies: currencies,
          device_note:
            sanitizeText(b.device_note, 400) ||
            'Participants can follow the training using either a smartphone or a PC. A PC is not compulsory.',
          learning_outcomes: Array.isArray(b.learning_outcomes) ? b.learning_outcomes : [],
          schedule_items: Array.isArray(b.schedule_items) ? b.schedule_items : [],
          resources: Array.isArray(b.resources) ? b.resources : [],
          instructions: sanitizeText(b.instructions, 2000),
          flyer_image_url: sanitizeText(b.flyer_image_url, 500) || '/assets/aistudio/dzn_logo_3f0e2196.jpg',
          website_url: sanitizeText(b.website_url, 500),
          support_email: sanitizeText(b.support_email, 254),
          status: ['draft', 'published', 'archived'].includes(String(b.status)) ? b.status : 'draft',
          registration_open: b.registration_open !== false,
          is_featured: Boolean(b.is_featured),
        },
      });
      await recordAudit(env, admin.email, 'event_created', 'events', id, { title });
      return jsonResponse({ event: await getSupabaseEventByIdOrSlug(env, id) }, 201);
    }

    const adminEvtDupMatch = path.match(/^\/admin\/events\/([^/]+)\/duplicate$/);
    if (method === 'POST' && adminEvtDupMatch) {
      const existing = await getSupabaseEventByIdOrSlug(env, decodeURIComponent(adminEvtDupMatch[1]));
      if (!existing) return jsonResponse({ error: 'Event not found.' }, 404);
      const newId = `evt_${crypto.randomUUID().slice(0, 12)}`;
      const newSlug = `${existing.slug}-copy-${crypto.randomBytes(2).toString('hex')}`;
      await sbFetch(env, 'events', {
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
      await sbFetch(env, `events?id=eq.${encodeURIComponent(existing.id)}`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: {
          title: sanitizeText(b.title ?? existing.title, 180) || existing.title,
          subtitle: sanitizeText(b.subtitle ?? existing.subtitle, 220),
          description: sanitizeText(b.description ?? existing.description, 2000),
          duration: sanitizeText(b.duration ?? existing.duration, 80),
          date_range: sanitizeText(b.date_range ?? existing.date_range, 120),
          time_label: sanitizeText(b.time_label ?? existing.time_label, 80),
          timezone: sanitizeText(b.timezone ?? existing.timezone, 60),
          ngn_price: Math.max(0, Number(b.ngn_price ?? existing.ngn_price)),
          usd_price: Math.max(0, Number(b.usd_price ?? existing.usd_price)),
          accepted_currencies:
            Array.isArray(b.accepted_currencies) && b.accepted_currencies.length > 0
              ? b.accepted_currencies.filter((c) => c === 'NGN' || c === 'USD')
              : existing.accepted_currencies,
          device_note: sanitizeText(b.device_note ?? existing.device_note, 400),
          learning_outcomes: Array.isArray(b.learning_outcomes) ? b.learning_outcomes : existing.learning_outcomes,
          schedule_items: Array.isArray(b.schedule_items) ? b.schedule_items : existing.schedule_items,
          resources: Array.isArray(b.resources) ? b.resources : existing.resources,
          instructions: sanitizeText(b.instructions ?? existing.instructions, 2000),
          flyer_image_url: sanitizeText(b.flyer_image_url ?? existing.flyer_image_url, 500),
          website_url: sanitizeText(b.website_url ?? existing.website_url, 500),
          support_email: sanitizeText(b.support_email ?? existing.support_email, 254),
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
      await recordAudit(env, admin.email, 'event_updated', 'events', existing.id);
      return jsonResponse({ event: await getSupabaseEventByIdOrSlug(env, existing.id) });
    }

    if (method === 'GET' && path === '/admin/participants') {
      const search = sanitizeText(url.searchParams.get('search'), 120).toLowerCase();
      const eventId = sanitizeText(url.searchParams.get('event_id'), 100);
      const status = sanitizeText(url.searchParams.get('status'), 60);
      const includeTest = url.searchParams.get('include_test') === '1';

      const [events, regsRes, txRes] = await Promise.all([
        getSupabaseEvents(env, true),
        sbFetch<RegistrationRecord[]>(env, 'registrations?order=created_at.desc&limit=500'),
        sbFetch<{ registration_id: string; verification_source: string; environment: string; verified_at: string }[]>(
          env,
          'payment_transactions?select=registration_id,verification_source,environment,verified_at&limit=500',
        ),
      ]);
      const evtMap = new Map(events.map((e) => [e.id, e.title]));
      const txMap = new Map((txRes.data || []).map((t) => [t.registration_id, t]));

      const filtered = (regsRes.data || [])
        .filter((r) => (includeTest ? true : !r.is_test))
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
          `community_links?${eventId ? `event_id=eq.${encodeURIComponent(eventId)}&` : ''}order=display_order.asc,created_at.asc`,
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
      const displayOrder = Math.max(1, Number(b.display_order) || 1);
      const isTest = Boolean(b.is_test);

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
        is_test: isTest,
      };
      await sbFetch(env, 'community_links', { method: 'POST', prefer: 'return=minimal', body: row });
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
          display_order: Math.max(1, Number(b.display_order ?? existing.display_order)),
          updated_at: new Date().toISOString(),
        };
        await sbFetch(env, `community_links?id=eq.${encodeURIComponent(linkId)}`, {
          method: 'PATCH',
          prefer: 'return=minimal',
          body: updated,
        });
        await recordAudit(env, admin.email, 'community_link_updated', 'community_links', linkId);
        return jsonResponse({ link: { ...existing, ...updated } });
      }
      if (method === 'DELETE') {
        await sbFetch(env, `community_links?id=eq.${encodeURIComponent(linkId)}`, {
          method: 'DELETE',
          prefer: 'return=minimal',
        });
        await recordAudit(env, admin.email, 'community_link_deleted', 'community_links', linkId);
        return jsonResponse({ deleted: true });
      }
    }

    if (method === 'GET' && path === '/admin/emails') {
      const includeTest = url.searchParams.get('include_test') === '1';
      const [settings, logsRes, jobsRes, regsRes] = await Promise.all([
        getSupabaseEmailSettings(env),
        sbFetch<Record<string, unknown>[]>(
          env,
          `email_logs?${includeTest ? '' : 'is_test=eq.false&'}order=created_at.desc&limit=200`,
        ),
        sbFetch<Record<string, unknown>[]>(env, 'email_jobs?status=eq.pending&order=scheduled_for.asc&limit=100'),
        sbFetch<RegistrationRecord[]>(env, 'registrations?select=id,full_name,email,status&limit=500'),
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
      const updated = {
        sender_name: sanitizeText(b.sender_name ?? current.sender_name, 100) || current.sender_name,
        support_email: sanitizeText(b.support_email ?? current.support_email, 254),
        confirmation_subject: sanitizeText(b.confirmation_subject ?? current.confirmation_subject, 200),
        confirmation_intro: sanitizeText(b.confirmation_intro ?? current.confirmation_intro, 600),
        reminder_enabled: Boolean(b.reminder_enabled),
        reminder_delay_minutes: Math.max(5, Math.min(1440, Number(b.reminder_delay_minutes ?? current.reminder_delay_minutes) || 60)),
        reminder_max_count: Math.min(3, Math.max(1, Number(b.reminder_max_count ?? current.reminder_max_count) || 1)),
        reminder_subject: sanitizeText(b.reminder_subject ?? current.reminder_subject, 200),
        reminder_intro: sanitizeText(b.reminder_intro ?? current.reminder_intro, 600),
        updated_at: new Date().toISOString(),
      };
      await sbFetch(env, 'email_settings?id=eq.1', { method: 'PATCH', prefer: 'return=minimal', body: updated });
      await recordAudit(env, admin.email, 'email_settings_updated', 'email_settings', '1');
      return jsonResponse({ settings: await getSupabaseEmailSettings(env) });
    }

    const resendConfirmMatch = path.match(/^\/admin\/emails\/resend-confirmation\/([^/]+)$/);
    if (method === 'POST' && resendConfirmMatch) {
      const regRes = await sbFetch<RegistrationRecord[]>(
        env,
        `registrations?id=eq.${encodeURIComponent(decodeURIComponent(resendConfirmMatch[1]))}&limit=1`,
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
      await recordAudit(env, admin.email, 'confirmation_email_resent', 'registrations', reg.id, result);
      return jsonResponse(result);
    }

    if (method === 'POST' && path === '/admin/emails/test-template') {
      const b = await parseJsonBody(request);
      const recipientEmail = sanitizeText(b.recipient_email, 254).toLowerCase();
      if (!isValidEmail(recipientEmail)) {
        return jsonResponse({ error: 'Enter a valid test recipient email.' }, 400);
      }
      const settings = await getSupabaseEmailSettings(env);
      const isReminder = b.template_type === 'incomplete_payment_reminder';
      const subject = isReminder ? `[TEST PREVIEW] ${settings.reminder_subject}` : `[TEST PREVIEW] ${settings.confirmation_subject}`;
      const html = `<div style="font-family:Arial,sans-serif;padding:20px;"><h2>${subject}</h2><p>${isReminder ? settings.reminder_intro : settings.confirmation_intro}</p></div>`;
      const sendRes = await sendResendEmail(env, { to: recipientEmail, subject, html });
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
      const regs = regsRes.data || [];
      const paid = regs.filter((r) => r.status === 'Payment Successful');
      return jsonResponse({
        summary: {
          generated_at: new Date().toISOString(),
          event_id: eventId || 'all',
          total_registrations: regs.length,
          paid_participants: paid.length,
          pending_or_initiated: regs.filter((r) => ['Registration Started', 'Checkout Initiated', 'Payment Pending'].includes(r.status)).length,
          failed_cancelled_abandoned: regs.filter((r) => ['Payment Failed', 'Payment Cancelled', 'Payment Abandoned'].includes(r.status)).length,
          refunded: regs.filter((r) => r.status === 'Refunded').length,
          ngn_revenue: paid.filter((r) => r.currency === 'NGN').reduce((s, r) => s + Number(r.expected_amount || 0), 0),
          usd_revenue: paid.filter((r) => r.currency === 'USD').reduce((s, r) => s + Number(r.expected_amount || 0), 0),
        },
        schedules: schedRes.data || [],
        runs: runsRes.data || [],
      });
    }

    if (method === 'GET' && path === '/admin/exports/participants.csv') {
      const eventId = sanitizeText(url.searchParams.get('event_id'), 100);
      const includeTest = url.searchParams.get('include_test') === '1';
      const [events, regsRes] = await Promise.all([
        getSupabaseEvents(env, true),
        sbFetch<RegistrationRecord[]>(env, 'registrations?order=created_at.desc&limit=2000'),
      ]);
      const evtMap = new Map(events.map((e) => [e.id, e.title]));
      const rows = (regsRes.data || [])
        .filter((r) => (includeTest ? true : !r.is_test))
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
      return jsonResponse({ logs: logsRes.data || [] });
    }

    if (method === 'POST' && path === '/admin/testing/toggle') {
      const b = await parseJsonBody(request);
      const enabled = Boolean(b.enabled);
      await sbFetch(env, 'app_settings', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: { key: 'testing_mode', value: enabled ? 'true' : 'false', updated_at: new Date().toISOString() },
      });
      await recordAudit(env, admin.email, 'testing_mode_toggled', 'app_settings', 'testing_mode', { enabled });
      return jsonResponse({ testing_mode: enabled });
    }

    if (method === 'GET' && path === '/admin/testing/records') {
      const [events, regsRes, emailLogsRes, testingMode] = await Promise.all([
        getSupabaseEvents(env, true),
        sbFetch<RegistrationRecord[]>(env, 'registrations?is_test=eq.true&order=created_at.desc&limit=200'),
        sbFetch<Record<string, unknown>[]>(env, 'email_logs?is_test=eq.true&order=created_at.desc&limit=50'),
        getTestingMode(env),
      ]);
      const evtMap = new Map(events.map((e) => [e.id, e.title]));
      return jsonResponse({
        testing_mode: testingMode,
        registrations: (regsRes.data || []).map((r) => ({ ...r, event_title: evtMap.get(r.event_id) || '' })),
        email_logs: emailLogsRes.data || [],
      });
    }

    if (method === 'POST' && path === '/admin/testing/simulate') {
      const b = await parseJsonBody(request);
      const events = await getSupabaseEvents(env, true);
      const event = (b.event_id ? await getSupabaseEventByIdOrSlug(env, String(b.event_id)) : events[0]) || DEFAULT_EVENT;
      const fullName = sanitizeText(b.full_name, 140) || 'Adaeze Okafor (Test)';
      const email = sanitizeText(b.email, 254).toLowerCase() || `test.${Date.now()}@example.com`;
      const phone = sanitizeText(b.phone, 40) || '+2348012345678';
      const currency = b.currency === 'USD' ? 'USD' : 'NGN';
      const outcome = sanitizeText(b.outcome, 50) || 'Payment Successful';
      const expectedAmount = currency === 'NGN' ? event.ngn_price : event.usd_price;
      const regId = `reg_test_${crypto.randomUUID().slice(0, 10)}`;
      const txRef = `TEST-PSK-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      const regRow: RegistrationRecord = {
        id: regId,
        event_id: event.id,
        full_name: fullName,
        email,
        phone,
        currency,
        expected_amount: expectedAmount,
        status: 'Checkout Initiated',
        tx_ref: txRef,
        payment_gateway: 'paystack',
        provider_transaction_id: null,
        paystack_access_code: null,
        checkout_url: null,
        ticket_serial: null,
        is_test: 1,
        reminder_count: 0,
        last_reminder_at: null,
        confirmed_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      await sbFetch(env, 'registrations', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          id: regId,
          event_id: event.id,
          full_name: fullName,
          email,
          phone,
          currency,
          expected_amount: expectedAmount,
          status: 'Checkout Initiated',
          tx_ref: txRef,
          payment_gateway: 'paystack',
          is_test: true,
        },
      });
      await sbFetch(env, 'payment_transactions', {
        method: 'POST',
        prefer: 'return=minimal',
        body: {
          id: `pay_test_${crypto.randomUUID().slice(0, 10)}`,
          registration_id: regId,
          event_id: event.id,
          tx_ref: txRef,
          payment_gateway: 'paystack',
          amount: expectedAmount,
          currency,
          status: 'Checkout Initiated',
          environment: 'test_mode',
          is_test: true,
        },
      });

      let portalToken: string | null = null;
      let ticketSerial: string | null = null;
      let emailResult: unknown = null;
      if (outcome === 'Payment Successful') {
        const promoted = await promoteSupabaseRegistrationToPaid(env, {
          reg: regRow,
          event,
          providerTransactionId: `TEST-TX-${Date.now()}`,
          verificationSource: 'admin_website_testing_mode',
          environment: 'test_mode',
          rawPayload: { simulated: true, actor: admin.email },
        });
        portalToken = promoted.rawAccessToken;
        ticketSerial = promoted.ticketSerial;
        const appBase = getAppBaseUrl(request, env);
        const portalUrl = portalToken
          ? `${appBase}/?view=portal&token=${encodeURIComponent(portalToken)}`
          : `${appBase}/?view=portal`;
        emailResult = await sendConfirmationEmailIfNeeded(env, regRow, event, ticketSerial, portalUrl);
      } else if (
        ['Payment Pending', 'Payment Failed', 'Payment Cancelled', 'Payment Abandoned', 'Checkout Initiated'].includes(outcome)
      ) {
        await updateSupabasePaymentState(env, {
          reg: regRow,
          status: outcome as Exclude<RegistrationStatus, 'Payment Successful'>,
          verificationSource: 'admin_website_testing_mode',
          rawPayload: { simulated: true },
        });
      }
      const saved = await sbFetch<RegistrationRecord[]>(env, `registrations?id=eq.${encodeURIComponent(regId)}&limit=1`);
      return jsonResponse(
        {
          registration: saved.data?.[0] || regRow,
          ticket_serial: ticketSerial,
          portal_token: portalToken,
          email_result: emailResult,
        },
        201,
      );
    }

    if (method === 'POST' && path === '/admin/testing/reset') {
      for (const table of [
        'email_jobs',
        'email_logs',
        'community_links',
        'participant_access',
        'ticket_serials',
        'payment_transactions',
        'registrations',
      ]) {
        await sbFetch(env, `${table}?is_test=eq.true`, { method: 'DELETE', prefer: 'return=minimal' });
      }
      await recordAudit(env, admin.email, 'testing_data_reset', 'system', null);
      return jsonResponse({ reset: true });
    }
  }

  return jsonResponse({ error: `API endpoint not found: ${path}` }, 404);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      try {
        return await handleApiRequest(request, env);
      } catch (err) {
        console.error('Worker API error:', err);
        return jsonResponse(
          { error: err instanceof Error ? err.message : 'Internal Worker API error.' },
          500,
        );
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Static assets binding (ASSETS) not configured.', { status: 404 });
  },
};
