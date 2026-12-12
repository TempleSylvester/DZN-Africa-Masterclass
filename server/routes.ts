import crypto from 'crypto';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  db,
  getActiveCommunityLinksForEvent,
  getEmailSettings,
  getEventByIdOrSlug,
  getEvents,
  getSetting,
  promoteRegistrationToPaid,
  recordAudit,
  resolveAuthorizedAdminAccess,
  setSetting,
  updateRegistrationPaymentState,
} from './db.ts';
import {
  getBrevoConfig,
  sendAdminRecoveryCodeEmail,
  sendPurchaseConfirmationEmail,
  sendTestTemplatePreview,
} from './email.ts';
import { buildSalesReportSummary, runScheduledReport } from './scheduler.ts';
import {
  ADMIN_SESSION_COOKIE,
  PORTAL_SESSION_COOKIE,
  buildAdminCookieHeader,
  buildClearAdminCookieHeader,
  buildClearPortalCookieHeader,
  buildPortalCookieHeader,
  csvEscape,
  generateParticipantAccessToken,
  hasValidCookieMutationCsrf,
  hashPassword,
  hashSaltedSecret,
  hashToken,
  isSafePaystackCheckoutUrl,
  isValidEmail,
  isValidEventLookupKey,
  isValidHttpUrl,
  isValidPhone,
  isValidTicketSerial,
  isValidTxRef,
  parseCookies,
  rateLimit,
  redactSensitiveForLog,
  safeClampedInt,
  safeNonNegativeNumber,
  sanitizeEventAssetUrl,
  sanitizeMultilineText,
  sanitizeText,
  signAdminToken,
  signPortalSessionToken,
  verifyAdminToken,
  verifyPaystackWebhookSignature,
  verifyPassword,
  verifyPortalSessionToken,
  verifySaltedSecret,
} from './security.ts';
import {
  DEFAULT_ADMIN_PASSCODE_CREDENTIAL,
  PRIMARY_ADMIN_EMAIL,
  verifyGoogleCredential,
} from './googleAuth.ts';
import type { MasterclassEvent, RegistrationRecord, ReportSchedule } from './types.ts';
import {
  PAYSTACK_CURRENCY_CODES,
  convertFromNgnBase,
  normalizeAcceptedCurrencies,
  normalizeSupportedCurrency,
  toPaystackSubunitAmount,
} from '../shared/currencies.ts';
import { getLiveExchangeRates, getPaystackMerchantCurrencies } from './fx.ts';

function isHttpsRequest(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || fwdProto === 'https';
}

const portalCodeLimiter = rateLimit(
  'portal_code_verify',
  8,
  60_000,
  'Too many access code attempts. Please wait a minute before trying again.',
);

// Short-lived in-memory handoff for returning browser after webhook already confirmed payment (15 min TTL)
const recentPortalHandoff = new Map<string, { token: string; email: string; expiresAt: number }>();

function storeHandoffToken(txRef: string, email: string, token: string) {
  recentPortalHandoff.set(txRef, {
    token,
    email: email.toLowerCase(),
    expiresAt: Date.now() + 15 * 60 * 1000,
  });
}

function getAppBaseUrl(req: Request): string {
  if (process.env.APP_URL?.trim()) {
    return process.env.APP_URL.trim().replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function getPaystackConfig() {
  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim() || '';
  const publicKey = process.env.PAYSTACK_PUBLIC_KEY?.trim() || '';
  return {
    mode: 'live' as const,
    dbEnvironment: 'live' as const,
    secretKey,
    publicKey,
  } as const;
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
      amount?: number; // Subunit (kobo/cents)
      currency?: string;
      customer?: { email?: string; first_name?: string; last_name?: string };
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

interface AuthenticatedRequest extends Request {
  admin?: { adminId: string; email: string; role: string; isMaster: boolean };
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  res.setHeader('Cache-Control', 'no-store');
  const auth = req.headers.authorization || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[ADMIN_SESSION_COOKIE] || '';
  const token = bearer || cookieToken;
  if (!token) {
    return res.status(401).json({ error: 'Administrator sign-in is required.' });
  }
  const usedCookieOnly = !bearer && Boolean(cookieToken);
  if (
    usedCookieOnly &&
    !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase()) &&
    !hasValidCookieMutationCsrf(req)
  ) {
    return res.status(403).json({ error: 'Cross-site administrative request blocked.' });
  }
  const verified = verifyAdminToken(token, 'authenticated');
  if (!verified) {
    if (usedCookieOnly) {
      res.setHeader('Set-Cookie', buildClearAdminCookieHeader(isHttpsRequest(req)));
    }
    return res.status(401).json({ error: 'Your admin session is missing, incomplete, or expired. Sign in again.' });
  }
  const liveAccess = resolveAuthorizedAdminAccess(verified.email);
  if (!liveAccess.authorized) {
    if (usedCookieOnly) {
      res.setHeader('Set-Cookie', buildClearAdminCookieHeader(isHttpsRequest(req)));
    }
    return res.status(403).json({ error: 'Administrative access has been revoked or is no longer authorized.' });
  }
  req.admin = {
    adminId: liveAccess.adminId || verified.adminId,
    email: liveAccess.email,
    role: liveAccess.role || verified.role,
    isMaster: Boolean(liveAccess.isMaster),
  };
  return next();
}

function requireMasterAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.admin?.isMaster || req.admin.email !== PRIMARY_ADMIN_EMAIL) {
    return res.status(403).json({
      error: 'Only the primary master administrator can manage administrator accounts and permissions.',
    });
  }
  return next();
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

function getBackupAdminEmail(): string {
  return (getSetting('admin_backup_email') || '').trim().toLowerCase();
}

function isBackupAdminLoginEnabled(): boolean {
  return getSetting('admin_backup_can_login') === 'true';
}

function getStoredPasscodeCredential(): { hash: string; salt: string } {
  const raw = getSetting('admin_passcode_hash') || getSetting('admin_recovered_password');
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

function verifyServerAdminPasscode(inputPasscode: string): boolean {
  if (!inputPasscode) return false;
  const overridden = getSetting('admin_passcode_overridden') === 'true';
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();

  if (!overridden && envPasscode) {
    const a = Buffer.from(inputPasscode);
    const b = Buffer.from(envPasscode);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
    return false;
  }

  const cred = getStoredPasscodeCredential();
  return verifyPassword(inputPasscode, cred.hash, cred.salt);
}

interface RecoveryState {
  code_hash: string;
  expires_at: number;
  target_email: string;
  target_type: 'primary' | 'backup';
  attempts: number;
}

function getAdminRecoveryState(): RecoveryState | null {
  const raw = getSetting('admin_recovery_state');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as RecoveryState;
    if (parsed && parsed.code_hash && typeof parsed.expires_at === 'number' && parsed.target_email) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function clearAdminRecoveryState(): void {
  db.prepare("DELETE FROM app_settings WHERE key = 'admin_recovery_state'").run();
}

function listAdminUsersForMaster() {
  const rows = db
    .prepare(`
      SELECT id, email, name, role, is_active, added_by, created_at
      FROM admin_users
      ORDER BY CASE WHEN LOWER(email) = ? THEN 0 ELSE 1 END, created_at ASC
    `)
    .all(PRIMARY_ADMIN_EMAIL) as {
      id: string;
      email: string;
      name: string;
      role: string;
      is_active: number;
      added_by: string | null;
      created_at: string;
    }[];

  return rows.map((r) => ({
    id: r.id,
    email: r.email.toLowerCase(),
    name: r.name,
    role: r.email.toLowerCase() === PRIMARY_ADMIN_EMAIL ? 'master_admin' : 'admin',
    is_master: r.email.toLowerCase() === PRIMARY_ADMIN_EMAIL,
    is_active: Boolean(r.is_active),
    added_by: r.added_by,
    created_at: r.created_at,
  }));
}

export function createApiRouter() {
  const router = express.Router();

  // ===========================================================================
  // PUBLIC CONFIG & EVENTS
  // ===========================================================================

  router.get('/public/bootstrap', async (_req, res) => {
    const events = getEvents(false);
    const emailSettings = getEmailSettings();
    const paystack = getPaystackConfig();
    const [exchangeRates, merchantSupport] = await Promise.all([
      getLiveExchangeRates(),
      getPaystackMerchantCurrencies(paystack.secretKey),
    ]);
    res.json({
      testing_mode: false,
      paystack_mode: paystack.mode,
      paystack_configured: Boolean(paystack.secretKey),
      paystack_public_key: paystack.publicKey || '',
      paystack_supported_currencies: merchantSupport.currencies,
      exchange_rates: exchangeRates,
      email_configured: getBrevoConfig().configured,
      support_email: emailSettings.support_email || events[0]?.support_email || '',
      events,
    });
  });

  router.get('/public/exchange-rates', async (req, res) => {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const exchangeRates = await getLiveExchangeRates(forceRefresh);
    res.json({ exchange_rates: exchangeRates });
  });

  router.get('/events', (_req, res) => {
    res.json({ events: getEvents(false) });
  });

  router.get('/events/:idOrSlug', (req, res) => {
    const idOrSlug = sanitizeText(req.params.idOrSlug, 120);
    if (!isValidEventLookupKey(idOrSlug)) {
      return res.status(400).json({ error: 'Invalid event identifier.' });
    }
    const event = getEventByIdOrSlug(idOrSlug);
    if (!event || event.status !== 'published') {
      return res.status(404).json({ error: 'Event not found or not currently published.' });
    }
    res.json({ event });
  });

  // ===========================================================================
  // REGISTRATION & PAYSTACK CHECKOUT
  // ===========================================================================

  router.post('/registrations', rateLimit('register', 8, 60_000), async (req, res) => {
    try {
      const eventId = sanitizeText(req.body.event_id, 100);
      const fullName = sanitizeText(req.body.full_name, 140);
      const email = sanitizeText(req.body.email, 254).toLowerCase();
      const phone = sanitizeText(req.body.phone, 40);
      const currency = normalizeSupportedCurrency(req.body.currency);

      if (!eventId || !fullName || fullName.length < 2) {
        return res.status(400).json({ error: 'Please enter your full name.' });
      }
      if (!isValidEmail(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      if (!isValidPhone(phone)) {
        return res.status(400).json({ error: 'Please enter a valid phone number.' });
      }
      if (!currency) {
        return res.status(400).json({
          error: `Please select a valid Paystack currency (${PAYSTACK_CURRENCY_CODES.join(', ')}).`,
        });
      }

      const event = getEventByIdOrSlug(eventId);
      if (!event || event.status !== 'published') {
        return res.status(404).json({ error: 'Selected masterclass event is unavailable.' });
      }
      if (!event.registration_open) {
        return res.status(400).json({ error: 'Registration for this event is currently closed.' });
      }
      if (!event.accepted_currencies.includes(currency)) {
        return res.status(400).json({ error: `${currency} pricing is not enabled for this event.` });
      }

      const fx = await getLiveExchangeRates();
      const displayAmount = convertFromNgnBase(event.ngn_price, currency, fx.rates);
      if (displayAmount === null) {
        return res.status(503).json({
          error: `Live exchange rate service is temporarily unavailable for ${currency}. Please select NGN or try again shortly.`,
        });
      }

      const paystack = getPaystackConfig();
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

      // Save registration and payment session before redirecting to Paystack
      db.prepare(`
        INSERT INTO registrations (
          id, event_id, full_name, email, phone, currency, expected_amount,
          status, tx_ref, payment_gateway, is_test
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Registration Started', ?, 'paystack', 0)
      `).run(regId, event.id, fullName, email, phone, chargeCurrency, chargeAmount, txRef);

      db.prepare(`
        INSERT INTO payment_transactions (
          id, registration_id, event_id, tx_ref, payment_gateway, amount, currency,
          status, environment, is_test
        ) VALUES (?, ?, ?, ?, 'paystack', ?, ?, 'Registration Started', ?, 0)
      `).run(`pay_${crypto.randomUUID()}`, regId, event.id, txRef, chargeAmount, chargeCurrency, paystack.dbEnvironment);

      // Schedule incomplete-payment follow-up reminder job if enabled
      const emailSettings = getEmailSettings();
      if (emailSettings.reminder_enabled) {
        const delayMins = Math.max(5, Number(emailSettings.reminder_delay_minutes) || 60);
        const scheduledFor = new Date(Date.now() + delayMins * 60_000).toISOString().replace('T', ' ').slice(0, 19);
        db.prepare(`
          INSERT INTO email_jobs (id, registration_id, event_id, email_type, scheduled_for, status, is_test)
          VALUES (?, ?, ?, 'incomplete_payment_reminder', ?, 'pending', 0)
        `).run(`job_${crypto.randomUUID()}`, regId, event.id, scheduledFor);
      }

      if (!paystack.secretKey) {
        db.prepare(`UPDATE registrations SET status = 'Checkout Initiated', updated_at = datetime('now') WHERE id = ?`).run(regId);
        db.prepare(`UPDATE payment_transactions SET status = 'Checkout Initiated', updated_at = datetime('now') WHERE registration_id = ?`).run(regId);

        return res.status(201).json({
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
        });
      }

      const appBase = getAppBaseUrl(req);
      const callbackUrl = `${appBase}/?view=payment-callback`;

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
            callback_url: callbackUrl,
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
              custom_fields: [
                { display_name: 'Participant Name', variable_name: 'full_name', value: fullName },
                { display_name: 'Masterclass Event', variable_name: 'event_title', value: event.title },
              ],
            },
          }),
        });
        const rawPsk = await pskRes.text();
        let pskJson: {
          status?: boolean;
          message?: string;
          data?: { authorization_url?: string; access_code?: string; reference?: string };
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

      // Safety fallback: if Paystack still rejects non-NGN currency during initialize, retry in NGN
      if (
        (!pskRes.ok || pskJson.status !== true || !pskJson.data?.authorization_url) &&
        chargeCurrency !== 'NGN' &&
        /currency|not supported/i.test(pskJson.message || '')
      ) {
        chargeCurrency = 'NGN';
        chargeAmount = Math.round(event.ngn_price);
        db.prepare(`UPDATE registrations SET currency = ?, expected_amount = ?, updated_at = datetime('now') WHERE id = ?`).run(
          chargeCurrency,
          chargeAmount,
          regId,
        );
        db.prepare(
          `UPDATE payment_transactions SET currency = ?, amount = ?, updated_at = datetime('now') WHERE registration_id = ?`,
        ).run(chargeCurrency, chargeAmount, regId);
        ({ pskRes, pskJson } = await initPaystack(chargeCurrency, chargeAmount));
      }

      if (!pskRes.ok || pskJson.status !== true || !pskJson.data?.authorization_url) {
        updateRegistrationPaymentState({
          registrationId: regId,
          status: 'Payment Failed',
          verificationSource: 'paystack_init_error',
          rawPayload: pskJson,
        });
        return res.status(502).json({
          error: 'Unable to initiate Paystack checkout session right now. Please try again.',
          tx_ref: txRef,
        });
      }

      db.prepare(`
        UPDATE registrations
        SET status = 'Checkout Initiated',
            paystack_access_code = ?,
            checkout_url = ?,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(pskJson.data.access_code || null, pskJson.data.authorization_url, regId);

      db.prepare(`
        UPDATE payment_transactions
        SET status = 'Checkout Initiated', updated_at = datetime('now')
        WHERE registration_id = ?
      `).run(regId);

      return res.status(201).json({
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
      });
    } catch (err) {
      console.error('Registration error:', redactSensitiveForLog(err));
      return res.status(500).json({ error: 'Failed to create registration. Please try again.' });
    }
  });

  // Resume an incomplete registration
  router.get('/registrations/resume/:txRef', rateLimit('resume_registration', 15, 60_000), (req, res) => {
    const txRef = sanitizeText(req.params.txRef, 80);
    if (!isValidTxRef(txRef)) {
      return res.status(400).json({ error: 'Invalid registration reference.' });
    }
    const reg = db
      .prepare('SELECT id, event_id, full_name, email, currency, expected_amount, status, checkout_url FROM registrations WHERE tx_ref = ? AND is_test = 0')
      .get(txRef) as
      | Pick<RegistrationRecord, 'id' | 'event_id' | 'full_name' | 'email' | 'currency' | 'expected_amount' | 'status' | 'checkout_url'>
      | undefined;
    if (
      !reg ||
      !['Registration Started', 'Checkout Initiated', 'Payment Pending'].includes(reg.status)
    ) {
      return res.status(404).json({ error: 'Pending registration reference not found.' });
    }
    const event = getEventByIdOrSlug(reg.event_id);
    return res.json({
      registration: {
        id: reg.id,
        event_id: reg.event_id,
        full_name: reg.full_name,
        email: maskEmail(reg.email),
        currency: reg.currency,
        expected_amount: reg.expected_amount,
        status: reg.status,
        checkout_url: isSafePaystackCheckoutUrl(reg.checkout_url) ? reg.checkout_url : null,
      },
      event,
    });
  });

  // Backend independent Paystack payment verification (never trusts redirect params alone!)
  router.post('/payments/verify', rateLimit('verify_payment', 20, 60_000), async (req, res) => {
    try {
      const reference = sanitizeText(req.body.reference || req.body.trxref || req.body.tx_ref, 120);
      const redirectStatus = sanitizeText(req.body.status, 40).toLowerCase();

      if (!reference) {
        return res.status(400).json({ error: 'Missing Paystack transaction reference.' });
      }

      const reg = db.prepare('SELECT * FROM registrations WHERE tx_ref = ?').get(reference) as RegistrationRecord | undefined;
      if (!reg) {
        return res.status(404).json({ error: 'Registration record not found.' });
      }

      if (reg.is_test === 1) {
        return res.status(403).json({ error: 'Test registrations cannot be promoted via public payment verification.' });
      }

      // If already confirmed (e.g. webhook arrived first), return verified state safely with a signed portal session
      if (reg.status === 'Payment Successful' && reg.ticket_serial) {
        const handoff = recentPortalHandoff.get(reference);
        const token = handoff && handoff.expiresAt > Date.now() ? handoff.token : null;
        const accessRow = db
          .prepare('SELECT id, registration_id, event_id, is_test FROM participant_access WHERE registration_id = ? AND is_active = 1 LIMIT 1')
          .get(reg.id) as { id: string; registration_id: string; event_id: string; is_test: number } | undefined;
        let sessionToken: string | undefined;
        let sessionExpiresAt: number | undefined;
        if (accessRow) {
          const signed = signPortalSessionToken({
            accessId: accessRow.id,
            registrationId: accessRow.registration_id,
            eventId: accessRow.event_id,
            isTest: Boolean(accessRow.is_test),
          });
          sessionToken = signed.token;
          sessionExpiresAt = signed.expiresAt;
          res.setHeader('Set-Cookie', buildPortalCookieHeader(signed.token, isHttpsRequest(req)));
        }
        const evt = getEventByIdOrSlug(reg.event_id);
        return res.json({
          verified: true,
          status: 'Payment Successful',
          ticket_serial: reg.ticket_serial,
          full_name: reg.full_name,
          event_title: evt?.title || 'DZN Africa Masterclass',
          portal_token: token,
          session_token: sessionToken,
          session_expires_at: sessionExpiresAt,
          already_confirmed: true,
        });
      }

      if (redirectStatus === 'cancelled') {
        updateRegistrationPaymentState({
          registrationId: reg.id,
          status: 'Payment Cancelled',
          verificationSource: 'checkout_redirect_cancelled',
        });
        return res.json({ verified: false, status: 'Payment Cancelled' });
      }

      const paystack = getPaystackConfig();
      if (!paystack.secretKey) {
        return res.status(503).json({
          verified: false,
          error: 'Paystack server secret key is not configured. Payment cannot be verified.',
        });
      }

      const verification = await verifyPaystackTransaction(reference, paystack.secretKey);
      const txData = verification.json.data;

      if (!verification.ok || !txData) {
        return res.status(400).json({
          verified: false,
          status: reg.status,
          error: 'Paystack verification could not be confirmed. Please try again.',
        });
      }

      const txStatus = (txData.status || '').toLowerCase();
      const providerTxId = txData.id ? String(txData.id) : reference;

      if (txStatus === 'pending' || txStatus === 'ongoing' || txStatus === 'queued') {
        updateRegistrationPaymentState({
          registrationId: reg.id,
          status: 'Payment Pending',
          providerTransactionId: providerTxId,
          verificationSource: 'paystack_verify_api',
          rawPayload: verification.json,
        });
        return res.json({ verified: false, status: 'Payment Pending' });
      }

      if (txStatus === 'abandoned') {
        updateRegistrationPaymentState({
          registrationId: reg.id,
          status: 'Payment Abandoned',
          providerTransactionId: providerTxId,
          verificationSource: 'paystack_verify_api',
          rawPayload: verification.json,
        });
        return res.status(400).json({
          verified: false,
          status: 'Payment Abandoned',
          error: 'Checkout was not completed.',
        });
      }

      if (txStatus === 'reversed') {
        updateRegistrationPaymentState({
          registrationId: reg.id,
          status: 'Refunded',
          providerTransactionId: providerTxId,
          verificationSource: 'paystack_verify_api',
          rawPayload: verification.json,
        });
        return res.status(400).json({
          verified: false,
          status: 'Refunded',
          error: 'This transaction has been reversed/refunded.',
        });
      }

      const regCurrency = normalizeSupportedCurrency(reg.currency) || 'NGN';
      const expectedSubunitAmount = toPaystackSubunitAmount(Number(reg.expected_amount), regCurrency);
      if (
        txStatus !== 'success' ||
        txData.reference !== reg.tx_ref ||
        (txData.currency || '').toUpperCase() !== regCurrency ||
        Number(txData.amount) < expectedSubunitAmount
      ) {
        updateRegistrationPaymentState({
          registrationId: reg.id,
          status: 'Payment Failed',
          providerTransactionId: providerTxId,
          verificationSource: 'paystack_verify_mismatch',
          rawPayload: verification.json,
        });
        return res.status(400).json({
          verified: false,
          status: 'Payment Failed',
          error: 'Payment verification failed amount, currency, reference, or status checks.',
        });
      }

      const promoted = promoteRegistrationToPaid({
        registrationId: reg.id,
        providerTransactionId: providerTxId,
        paymentGateway: 'paystack',
        verificationSource: 'paystack_verify_api',
        environment: paystack.dbEnvironment,
        rawPayload: verification.json,
      });

      const appBase = getAppBaseUrl(req);
      let portalToken = promoted.rawAccessToken;
      if (portalToken) {
        storeHandoffToken(reg.tx_ref, reg.email, portalToken);
      } else {
        portalToken = recentPortalHandoff.get(reg.tx_ref)?.token || null;
      }

      const portalUrl = portalToken
        ? `${appBase}/?view=portal&token=${encodeURIComponent(portalToken)}`
        : `${appBase}/?view=portal`;

      try {
        await sendPurchaseConfirmationEmail({
          registrationId: reg.id,
          portalUrl,
        });
      } catch (emailErr) {
        console.error('[Brevo Confirmation Email Error]:', redactSensitiveForLog(emailErr));
      }

      const accessRow = db
        .prepare('SELECT id, registration_id, event_id, is_test FROM participant_access WHERE registration_id = ? AND is_active = 1 LIMIT 1')
        .get(reg.id) as { id: string; registration_id: string; event_id: string; is_test: number } | undefined;
      let sessionToken: string | undefined;
      let sessionExpiresAt: number | undefined;
      if (accessRow) {
        const signed = signPortalSessionToken({
          accessId: accessRow.id,
          registrationId: accessRow.registration_id,
          eventId: accessRow.event_id,
          isTest: Boolean(accessRow.is_test),
        });
        sessionToken = signed.token;
        sessionExpiresAt = signed.expiresAt;
        res.setHeader('Set-Cookie', buildPortalCookieHeader(signed.token, isHttpsRequest(req)));
      }

      const evt = getEventByIdOrSlug(reg.event_id);
      return res.json({
        verified: true,
        status: 'Payment Successful',
        ticket_serial: promoted.ticketSerial,
        full_name: reg.full_name,
        event_title: evt?.title || 'DZN Africa Masterclass',
        portal_token: portalToken,
        session_token: sessionToken,
        session_expires_at: sessionExpiresAt,
        already_confirmed: promoted.alreadyConfirmed,
      });
    } catch (err) {
      console.error('Verify payment error:', redactSensitiveForLog(err));
      return res.status(500).json({ error: 'Unable to verify payment right now.' });
    }
  });

  // Paystack Official Webhook Handler (HMAC-SHA512 x-paystack-signature)
  const handlePaystackWebhook = async (req: Request, res: Response) => {
    try {
      const paystack = getPaystackConfig();
      const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
      const signature = req.headers['x-paystack-signature'] as string | undefined;

      if (!verifyPaystackWebhookSignature(rawBody, signature, paystack.secretKey)) {
        return res.status(401).json({ error: 'Invalid Paystack webhook signature.' });
      }

      const payload = req.body as {
        event?: string;
        data?: {
          id?: number;
          reference?: string;
          transaction_reference?: string;
          status?: string;
          amount?: number;
          currency?: string;
        };
      };

      const reference = sanitizeText(payload?.data?.reference || payload?.data?.transaction_reference, 120);
      const providerTxId = payload?.data?.id ? String(payload.data.id) : '';
      if (!reference) {
        return res.status(200).json({ received: true, ignored: 'no_reference' });
      }

      const reg = db.prepare('SELECT * FROM registrations WHERE tx_ref = ?').get(reference) as RegistrationRecord | undefined;
      if (!reg || reg.is_test === 1) {
        return res.status(200).json({ received: true, ignored: 'unknown_or_test' });
      }

      if (payload.event === 'refund.processed' || payload.data?.status === 'reversed') {
        updateRegistrationPaymentState({
          registrationId: reg.id,
          status: 'Refunded',
          providerTransactionId: providerTxId || null,
          verificationSource: 'paystack_webhook',
          rawPayload: payload,
        });
        return res.status(200).json({ received: true, status: 'Refunded' });
      }

      if (payload.event === 'charge.failed') {
        updateRegistrationPaymentState({
          registrationId: reg.id,
          status: 'Payment Failed',
          providerTransactionId: providerTxId || null,
          verificationSource: 'paystack_webhook',
          rawPayload: payload,
        });
        return res.status(200).json({ received: true, status: 'Payment Failed' });
      }

      if (payload.event !== 'charge.success' || !paystack.secretKey) {
        return res.status(200).json({ received: true, ignored: payload.event || 'unhandled_event' });
      }

      // Independently verify transaction via Paystack Verify API
      const verification = await verifyPaystackTransaction(reference, paystack.secretKey);
      const txData = verification.json.data;
      if (!verification.ok || !txData) {
        return res.status(200).json({ received: true, status: 'verification_failed' });
      }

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
        const promoted = promoteRegistrationToPaid({
          registrationId: reg.id,
          providerTransactionId: verifiedTxId,
          paymentGateway: 'paystack',
          verificationSource: 'paystack_webhook_verified',
          environment: paystack.dbEnvironment,
          rawPayload: verification.json,
        });

        const appBase = getAppBaseUrl(req);
        if (promoted.rawAccessToken) {
          storeHandoffToken(reg.tx_ref, reg.email, promoted.rawAccessToken);
        }
        const portalToken = promoted.rawAccessToken || recentPortalHandoff.get(reg.tx_ref)?.token || null;
        const portalUrl = portalToken
          ? `${appBase}/?view=portal&token=${encodeURIComponent(portalToken)}`
          : `${appBase}/?view=portal`;

        try {
          await sendPurchaseConfirmationEmail({
            registrationId: reg.id,
            portalUrl,
          });
        } catch (emailErr) {
          console.error('[Brevo Webhook Confirmation Email Error]:', redactSensitiveForLog(emailErr));
        }
      } else if (txStatus === 'failed') {
        updateRegistrationPaymentState({
          registrationId: reg.id,
          status: 'Payment Failed',
          providerTransactionId: verifiedTxId,
          verificationSource: 'paystack_webhook_verified',
          rawPayload: verification.json,
        });
      } else if (txStatus === 'abandoned') {
        updateRegistrationPaymentState({
          registrationId: reg.id,
          status: 'Payment Abandoned',
          providerTransactionId: verifiedTxId,
          verificationSource: 'paystack_webhook_verified',
          rawPayload: verification.json,
        });
      }

      return res.status(200).json({ received: true });
    } catch (err) {
      console.error('Paystack webhook error:', redactSensitiveForLog(err));
      return res.status(500).json({ error: 'Webhook processing error' });
    }
  };

  router.post('/webhooks/paystack', handlePaystackWebhook);
  router.post('/paystack/webhook', handlePaystackWebhook);

  // ===========================================================================
  // PARTICIPANT PORTAL & TICKET VERIFICATION
  // ===========================================================================

  function buildPortalPayload(
    req: Request,
    access: { id: string; registration_id: string; event_id: string; is_test: number; token_hint?: string },
    reg: RegistrationRecord,
    event: MasterclassEvent,
  ) {
    const communityLinks = getActiveCommunityLinksForEvent(event.id, false);
    const appBase = getAppBaseUrl(req);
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
      community_links: communityLinks,
      share_registration_url: event.website_url || `${appBase}/?event=${encodeURIComponent(event.slug)}`,
      verify_url: `${appBase}/?view=verify&serial=${encodeURIComponent(reg.ticket_serial || '')}`,
    };
  }

  function extractPortalSessionCandidate(req: Request): string {
    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (bearer && verifyPortalSessionToken(bearer)) {
      return bearer;
    }
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[PORTAL_SESSION_COOKIE] || '';
    if (cookieToken && verifyPortalSessionToken(cookieToken)) {
      return cookieToken;
    }
    return '';
  }

  type ActiveParticipantAccessRow = {
    id: string;
    registration_id: string;
    event_id: string;
    is_test: number;
    token_hash: string;
    token_hint: string;
  };

  function findAndVerifyParticipantAccess(rawCode: string): ActiveParticipantAccessRow | null {
    const hint = rawCode.slice(0, 6);
    const byHint = db
      .prepare('SELECT id, registration_id, event_id, is_test, token_hash, token_hint FROM participant_access WHERE token_hint = ? AND is_active = 1')
      .all(hint) as ActiveParticipantAccessRow[];

    for (const row of byHint) {
      const check = verifySaltedSecret(rawCode, row.token_hash);
      if (check.valid) {
        if (check.needsUpgrade) {
          db.prepare('UPDATE participant_access SET token_hash = ?, token_hint = ? WHERE id = ?').run(
            hashSaltedSecret(rawCode),
            hint,
            row.id,
          );
        }
        return row;
      }
    }

    // Fallback for any legacy row lacking matching token_hint
    const legacyHash = hashToken(rawCode);
    const legacyRow = db
      .prepare('SELECT id, registration_id, event_id, is_test, token_hash, token_hint FROM participant_access WHERE token_hash = ? AND is_active = 1')
      .get(legacyHash) as ActiveParticipantAccessRow | undefined;

    if (legacyRow && verifySaltedSecret(rawCode, legacyRow.token_hash).valid) {
      db.prepare('UPDATE participant_access SET token_hash = ?, token_hint = ? WHERE id = ?').run(
        hashSaltedSecret(rawCode),
        hint,
        legacyRow.id,
      );
      return legacyRow;
    }
    return null;
  }

  // Server-side verification of participant access code with brute-force rate limiting (8 attempts/min per IP)
  router.post('/portal/login', portalCodeLimiter, (req, res) => {
    const rawCode = sanitizeText(req.body?.access_code ?? req.body?.token, 200);
    if (!rawCode || rawCode.length < 16) {
      return res.status(401).json({
        error: 'Please enter the full access code from your confirmation screen or email.',
      });
    }

    const access = findAndVerifyParticipantAccess(rawCode);
    if (!access) {
      return res.status(403).json({ error: 'Access code is invalid or has been deactivated.' });
    }

    const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(access.registration_id) as RegistrationRecord | undefined;
    if (!reg || reg.is_test === 1 || reg.status !== 'Payment Successful' || !reg.ticket_serial) {
      return res.status(403).json({ error: 'Paid registration could not be verified.' });
    }

    const event = getEventByIdOrSlug(access.event_id);
    if (!event) {
      return res.status(404).json({ error: 'Associated event not found.' });
    }

    db.prepare(`UPDATE participant_access SET last_accessed_at = datetime('now') WHERE id = ?`).run(access.id);

    const signed = signPortalSessionToken({
      accessId: access.id,
      registrationId: access.registration_id,
      eventId: access.event_id,
      isTest: Boolean(access.is_test),
    });
    res.setHeader('Set-Cookie', buildPortalCookieHeader(signed.token, isHttpsRequest(req)));

    return res.json({
      ...buildPortalPayload(req, access, reg, event),
      session_token: signed.token,
      session_expires_at: signed.expiresAt,
    });
  });

  // Hydrate persistent Class Portal session from HttpOnly cookie or signed Bearer session_token,
  // or fall back to rate-limited raw access code verification when ?token= / raw Bearer is supplied.
  router.get('/portal/session', rateLimit('portal_hydrate', 60, 60_000), (req, res) => {
    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const tokenFromQuery = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[PORTAL_SESSION_COOKIE] || '';

    const resolveFromSignedSession = (signedPayload: NonNullable<ReturnType<typeof verifyPortalSessionToken>>, rawSessionToken: string) => {
      const access = db
        .prepare('SELECT * FROM participant_access WHERE id = ? AND registration_id = ? AND is_active = 1')
        .get(signedPayload.accessId, signedPayload.registrationId) as
        | { id: string; registration_id: string; event_id: string; is_test: number; token_hint: string }
        | undefined;
      if (!access) {
        res.setHeader('Set-Cookie', buildClearPortalCookieHeader(isHttpsRequest(req)));
        return res.status(403).json({ error: 'Your portal access has expired or been deactivated. Please enter your access code.' });
      }
      const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(access.registration_id) as RegistrationRecord | undefined;
      if (!reg || reg.is_test === 1 || reg.status !== 'Payment Successful' || !reg.ticket_serial) {
        res.setHeader('Set-Cookie', buildClearPortalCookieHeader(isHttpsRequest(req)));
        return res.status(403).json({ error: 'Paid registration could not be verified.' });
      }
      const event = getEventByIdOrSlug(access.event_id);
      if (!event) {
        return res.status(404).json({ error: 'Associated event not found.' });
      }
      db.prepare(`UPDATE participant_access SET last_accessed_at = datetime('now') WHERE id = ?`).run(access.id);
      res.setHeader('Set-Cookie', buildPortalCookieHeader(rawSessionToken, isHttpsRequest(req)));
      return res.json({
        ...buildPortalPayload(req, access, reg, event),
        session_token: rawSessionToken,
        session_expires_at: signedPayload.exp,
      });
    };

    const bearerSession = bearer ? verifyPortalSessionToken(bearer) : null;
    if (bearerSession) {
      return resolveFromSignedSession(bearerSession, bearer);
    }

    const cookieSession = !tokenFromQuery && !bearer && cookieToken ? verifyPortalSessionToken(cookieToken) : null;
    if (cookieSession) {
      return resolveFromSignedSession(cookieSession, cookieToken);
    }

    const rawCode = sanitizeText(bearer || tokenFromQuery, 200);
    if (!rawCode) {
      return res.status(401).json({
        error: 'Please enter your access code or open the link from your confirmation email.',
      });
    }

    // Apply strict brute-force rate limit when verifying a raw access code
    return portalCodeLimiter(req, res, () => {
      if (rawCode.length < 16) {
        return res.status(401).json({
          error: 'Please enter the full access code from your confirmation screen or email.',
        });
      }
      const access = findAndVerifyParticipantAccess(rawCode);
      if (!access) {
        return res.status(403).json({ error: 'Access code is invalid or has been deactivated.' });
      }
      const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(access.registration_id) as RegistrationRecord | undefined;
      if (!reg || reg.is_test === 1 || reg.status !== 'Payment Successful' || !reg.ticket_serial) {
        return res.status(403).json({ error: 'Paid registration could not be verified.' });
      }
      const event = getEventByIdOrSlug(access.event_id);
      if (!event) {
        return res.status(404).json({ error: 'Associated event not found.' });
      }

      db.prepare(`UPDATE participant_access SET last_accessed_at = datetime('now') WHERE id = ?`).run(access.id);
      const signed = signPortalSessionToken({
        accessId: access.id,
        registrationId: access.registration_id,
        eventId: access.event_id,
        isTest: Boolean(access.is_test),
      });
      res.setHeader('Set-Cookie', buildPortalCookieHeader(signed.token, isHttpsRequest(req)));

      return res.json({
        ...buildPortalPayload(req, access, reg, event),
        session_token: signed.token,
        session_expires_at: signed.expiresAt,
      });
    });
  });

  router.post('/portal/logout', (req, res) => {
    res.setHeader('Set-Cookie', buildClearPortalCookieHeader(isHttpsRequest(req)));
    return res.json({ ok: true });
  });

  // Allow an authenticated student to generate & view a fresh high-entropy access code right inside their Class Portal
  router.post('/portal/rotate-code', rateLimit('portal_rotate', 10, 60_000), (req, res) => {
    const sessionToken = extractPortalSessionCandidate(req);
    const payload = sessionToken ? verifyPortalSessionToken(sessionToken) : null;
    if (!payload) {
      return res.status(401).json({ error: 'Please sign in to your Class Portal first.' });
    }

    const access = db
      .prepare('SELECT id, registration_id, event_id, is_test FROM participant_access WHERE id = ? AND registration_id = ? AND is_active = 1')
      .get(payload.accessId, payload.registrationId) as
      | { id: string; registration_id: string; event_id: string; is_test: number }
      | undefined;
    const reg = access
      ? (db.prepare('SELECT id, status, is_test FROM registrations WHERE id = ?').get(access.registration_id) as
          | Pick<RegistrationRecord, 'id' | 'status' | 'is_test'>
          | undefined)
      : undefined;

    if (!access || !reg || reg.is_test === 1 || reg.status !== 'Payment Successful') {
      return res.status(403).json({ error: 'Your paid portal access could not be verified.' });
    }

    const { rawToken, tokenHash } = generateParticipantAccessToken();
    const tokenHint = rawToken.slice(0, 6);
    db.prepare(`UPDATE participant_access SET token_hash = ?, token_hint = ?, last_accessed_at = datetime('now') WHERE id = ?`).run(
      tokenHash,
      tokenHint,
      access.id,
    );

    const signed = signPortalSessionToken({
      accessId: access.id,
      registrationId: access.registration_id,
      eventId: access.event_id,
      isTest: Boolean(access.is_test),
    });
    res.setHeader('Set-Cookie', buildPortalCookieHeader(signed.token, isHttpsRequest(req)));

    return res.json({
      access_code: rawToken,
      token_hint: tokenHint,
      session_token: signed.token,
      session_expires_at: signed.expiresAt,
    });
  });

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

  // Multi-ticket lookup & recovery by email and/or phone number (no timestamp required)
  router.post(
    '/portal/recover-code',
    rateLimit(
      'portal_recover',
      8,
      60_000,
      'Too many lookup attempts. Please wait a minute before trying again.',
    ),
    (req, res) => {
      const email = sanitizeText(req.body?.email, 254).toLowerCase();
      const rawPhoneOrRef = sanitizeText(req.body?.phone ?? req.body?.verifier ?? req.body?.tx_ref, 120);
      const { phoneDigits, txRefUpper } = parseRecoveryPhoneOrRef(rawPhoneOrRef);

      if (email && !isValidEmail(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      if (txRefUpper && !isValidTxRef(txRefUpper)) {
        return res.status(400).json({ error: 'Please enter a valid payment reference.' });
      }
      if (rawPhoneOrRef && !txRefUpper && phoneDigits.length < 7) {
        return res.status(400).json({
          error: 'Please enter a valid phone number (at least 7 digits), or leave it blank to search by email.',
        });
      }
      if (!email && phoneDigits.length < 7 && !txRefUpper) {
        return res.status(400).json({
          error: 'Enter your registered email address and/or phone number to look up your ticket.',
        });
      }

      type JoinedRecoveryRow = RegistrationRecord & {
        access_id: string;
        token_hint: string;
        event_title?: string;
      };

      const rows = (
        email
          ? db
              .prepare(`
                SELECT r.*, pa.id AS access_id, pa.token_hint, e.title AS event_title
                FROM registrations r
                JOIN participant_access pa ON pa.registration_id = r.id
                LEFT JOIN events e ON e.id = r.event_id
                WHERE LOWER(r.email) = ?
                  AND r.is_test = 0
                  AND r.status = 'Payment Successful'
                  AND r.ticket_serial IS NOT NULL
                  AND pa.is_active = 1
                ORDER BY r.confirmed_at DESC, r.created_at DESC
              `)
              .all(email)
          : db
              .prepare(`
                SELECT r.*, pa.id AS access_id, pa.token_hint, e.title AS event_title
                FROM registrations r
                JOIN participant_access pa ON pa.registration_id = r.id
                LEFT JOIN events e ON e.id = r.event_id
                WHERE r.is_test = 0
                  AND r.status = 'Payment Successful'
                  AND r.ticket_serial IS NOT NULL
                  AND pa.is_active = 1
                ORDER BY r.confirmed_at DESC, r.created_at DESC
              `)
              .all()
      ) as JoinedRecoveryRow[];

      const matches = rows.filter((r) => {
        if (r.is_test !== 0) return false;
        if (email && (r.email || '').toLowerCase() !== email) return false;
        if (txRefUpper && (r.tx_ref || '').toUpperCase() !== txRefUpper) return false;
        if (phoneDigits.length >= 7 && !phonesMatch(r.phone, phoneDigits)) return false;
        return true;
      });

      if (matches.length === 0) {
        return res.status(404).json({
          error: 'We could not find a paid ticket matching those details. Double-check your email or phone number.',
        });
      }

      const hasTwoFactors = Boolean(email && (phoneDigits.length >= 7 || txRefUpper));

      // Single match AND caller provided both verified factors -> proceed directly
      if (matches.length === 1 && hasTwoFactors) {
        const matched = matches[0];
        const event = getEventByIdOrSlug(matched.event_id);
        const { rawToken, tokenHash } = generateParticipantAccessToken();
        const tokenHint = rawToken.slice(0, 6);

        db.prepare(
          `UPDATE participant_access SET token_hash = ?, token_hint = ?, last_accessed_at = datetime('now') WHERE id = ?`,
        ).run(tokenHash, tokenHint, matched.access_id);

        const signed = signPortalSessionToken({
          accessId: matched.access_id,
          registrationId: matched.id,
          eventId: matched.event_id,
          isTest: Boolean(matched.is_test),
        });
        res.setHeader('Set-Cookie', buildPortalCookieHeader(signed.token, isHttpsRequest(req)));

        return res.json({
          found: true,
          multiple: false,
          verified: true,
          requires_confirmation: false,
          full_name: matched.full_name,
          event_title: matched.event_title || event?.title || 'DZN Africa Masterclass',
          ticket_serial: matched.ticket_serial,
          confirmed_at: matched.confirmed_at || matched.created_at,
          access_code: rawToken,
          token_hint: tokenHint,
          session_token: signed.token,
          session_expires_at: signed.expiresAt,
          ...(event
            ? buildPortalPayload(
                req,
                {
                  id: matched.access_id,
                  registration_id: matched.id,
                  event_id: matched.event_id,
                  is_test: matched.is_test,
                  token_hint: tokenHint,
                },
                matched,
                event,
              )
            : {}),
        });
      }

      // Single-factor lookup or multiple matching registrations:
      // Return safe identifiers ONLY (Ticket ID, Attendee Name, Date Paid) with zero raw access codes.
      return res.json({
        found: true,
        multiple: matches.length > 1,
        verified: false,
        requires_confirmation: true,
        searched_by_email: Boolean(email),
        searched_by_phone: Boolean(phoneDigits.length >= 7),
        matches: matches.map((m) => ({
          ticket_serial: m.ticket_serial!,
          full_name: m.full_name,
          event_title: m.event_title || 'DZN Africa Masterclass',
          confirmed_at: m.confirmed_at || m.created_at,
          token_hint: m.token_hint || '',
        })),
      });
    },
  );

  // Confirm selected ticket from recovery list using either its access code OR registered email + phone/ref
  router.post(
    '/portal/recover-confirm',
    rateLimit(
      'portal_recover_confirm',
      8,
      60_000,
      'Too many verification attempts. Please wait a minute before trying again.',
    ),
    (req, res) => {
      const ticketSerial = sanitizeText(req.body?.ticket_serial, 60).toUpperCase();
      const rawCode = sanitizeText(req.body?.access_code, 200);
      const email = sanitizeText(req.body?.email, 254).toLowerCase();
      const rawPhoneOrRef = sanitizeText(req.body?.phone ?? req.body?.verifier ?? req.body?.tx_ref, 120);
      const { phoneDigits, txRefUpper } = parseRecoveryPhoneOrRef(rawPhoneOrRef);

      if (!isValidTicketSerial(ticketSerial)) {
        return res.status(400).json({ error: 'Please select a valid ticket ID to verify.' });
      }
      if (txRefUpper && !isValidTxRef(txRefUpper)) {
        return res.status(400).json({ error: 'Please enter a valid payment reference.' });
      }

      const row = db
        .prepare(`
          SELECT r.*, pa.id AS access_id, pa.token_hash, pa.token_hint, e.title AS event_title
          FROM registrations r
          JOIN participant_access pa ON pa.registration_id = r.id
          LEFT JOIN events e ON e.id = r.event_id
          WHERE UPPER(r.ticket_serial) = ?
            AND r.is_test = 0
            AND r.status = 'Payment Successful'
            AND pa.is_active = 1
          LIMIT 1
        `)
        .get(ticketSerial) as
        | (RegistrationRecord & { access_id: string; token_hash: string; token_hint: string; event_title?: string })
        | undefined;

      if (!row || !row.ticket_serial) {
        return res.status(404).json({ error: 'Selected paid ticket was not found or is inactive.' });
      }

      const event = getEventByIdOrSlug(row.event_id);
      if (!event) {
        return res.status(404).json({ error: 'Associated event not found.' });
      }

      // Path A: User confirms using their existing access code for that specific Ticket ID
      if (rawCode) {
        if (rawCode.length < 16) {
          return res.status(403).json({
            error: `That access code does not match ticket ${row.ticket_serial}.`,
          });
        }
        const check = verifySaltedSecret(rawCode, row.token_hash);
        if (!check.valid) {
          return res.status(403).json({
            error: `That access code does not match ticket ${row.ticket_serial}.`,
          });
        }
        if (check.needsUpgrade) {
          db.prepare('UPDATE participant_access SET token_hash = ?, token_hint = ? WHERE id = ?').run(
            hashSaltedSecret(rawCode),
            rawCode.slice(0, 6),
            row.access_id,
          );
        }

        db.prepare(`UPDATE participant_access SET last_accessed_at = datetime('now') WHERE id = ?`).run(row.access_id);
        const signed = signPortalSessionToken({
          accessId: row.access_id,
          registrationId: row.id,
          eventId: row.event_id,
          isTest: Boolean(row.is_test),
        });
        res.setHeader('Set-Cookie', buildPortalCookieHeader(signed.token, isHttpsRequest(req)));

        return res.json({
          verified: true,
          rotated: false,
          access_code: rawCode,
          session_token: signed.token,
          session_expires_at: signed.expiresAt,
          ...buildPortalPayload(
            req,
            {
              id: row.access_id,
              registration_id: row.id,
              event_id: row.event_id,
              is_test: row.is_test,
              token_hint: row.token_hint,
            },
            row,
            event,
          ),
        });
      }

      // Path B: User confirms both registered Email AND registered Phone Number (or Payment Ref) to issue a fresh access code
      const emailOk = Boolean(email && isValidEmail(email) && (row.email || '').toLowerCase() === email);
      const secondOk = Boolean(
        (txRefUpper && (row.tx_ref || '').toUpperCase() === txRefUpper) ||
          (phoneDigits.length >= 7 && phonesMatch(row.phone, phoneDigits)),
      );

      if (!emailOk || !secondOk) {
        return res.status(403).json({
          error: `Please confirm both the registered email and phone number for ticket ${row.ticket_serial}, or paste its access code.`,
        });
      }

      const { rawToken, tokenHash } = generateParticipantAccessToken();
      const tokenHint = rawToken.slice(0, 6);
      db.prepare(
        `UPDATE participant_access SET token_hash = ?, token_hint = ?, last_accessed_at = datetime('now') WHERE id = ?`,
      ).run(tokenHash, tokenHint, row.access_id);

      const signed = signPortalSessionToken({
        accessId: row.access_id,
        registrationId: row.id,
        eventId: row.event_id,
        isTest: Boolean(row.is_test),
      });
      res.setHeader('Set-Cookie', buildPortalCookieHeader(signed.token, isHttpsRequest(req)));

      return res.json({
        verified: true,
        rotated: true,
        access_code: rawToken,
        session_token: signed.token,
        session_expires_at: signed.expiresAt,
        ...buildPortalPayload(
          req,
          {
            id: row.access_id,
            registration_id: row.id,
            event_id: row.event_id,
            is_test: row.is_test,
            token_hint: tokenHint,
          },
          row,
          event,
        ),
      });
    },
  );

  // Minimal public ticket verification (never exposes email, phone, payment ref, or access tokens)
  router.get('/tickets/verify/:serial', rateLimit('ticket_verify', 30, 60_000), (req, res) => {
    const serial = sanitizeText(req.params.serial, 40).toUpperCase();
    if (!isValidTicketSerial(serial)) {
      return res.status(400).json({ valid: false, error: 'Please enter a valid ticket serial (for example, MC-2027-0001).' });
    }
    const row = db
      .prepare(`
        SELECT t.serial, t.participant_name, t.status, t.is_test, t.issued_at, e.title as event_title, e.date_range
        FROM ticket_serials t
        JOIN events e ON e.id = t.event_id
        WHERE UPPER(t.serial) = ?
          AND t.is_test = 0
      `)
      .get(serial) as
      | {
          serial: string;
          participant_name: string;
          status: string;
          is_test: number;
          issued_at: string;
          event_title: string;
          date_range: string;
        }
      | undefined;

    if (!row) {
      return res.status(404).json({ valid: false, error: 'Ticket serial not found.' });
    }

    const firstName = row.participant_name.split(/\s+/)[0] || 'Participant';
    return res.json({
      valid: row.status === 'active',
      serial: row.serial,
      status: row.status,
      participant_display: firstName,
      event_title: row.event_title,
      date_range: row.date_range,
      issued_at: row.issued_at,
      is_test: false,
    });
  });

  // ===========================================================================
  // TWO-LAYER ADMIN AUTHENTICATION, RECOVERY & MASTER RBAC
  // ===========================================================================

  router.get('/admin/auth/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const backupEmail = getBackupAdminEmail();
    const googleClientId =
      process.env.GOOGLE_CLIENT_ID?.trim() || process.env.VITE_GOOGLE_CLIENT_ID?.trim() || '';

    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[ADMIN_SESSION_COOKIE] || '';
    const verified = bearer
      ? verifyAdminToken(bearer)
      : cookieToken
        ? verifyAdminToken(cookieToken, 'authenticated')
        : null;
    const liveAccess = verified ? resolveAuthorizedAdminAccess(verified.email) : null;
    const stillAuthorized = Boolean(verified && liveAccess?.authorized);

    if (!bearer && cookieToken && !stillAuthorized) {
      res.setHeader('Set-Cookie', buildClearAdminCookieHeader(isHttpsRequest(req)));
    }

    const stage =
      stillAuthorized && verified?.stage === 'authenticated'
        ? 'authenticated'
        : stillAuthorized && verified?.stage === 'passcode_pending'
          ? 'passcode_pending'
          : 'unauthenticated';

    res.json({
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
    });
  });

  // Layer 1: Google Sign-In Verification (never issues full dashboard access directly)
  router.post('/admin/auth/google', rateLimit('admin_auth_google', 10, 60_000), async (req, res) => {
    const accessToken = typeof req.body?.access_token === 'string' ? req.body.access_token : '';
    const idToken = typeof req.body?.id_token === 'string' ? req.body.id_token : '';

    const googleClientId =
      process.env.GOOGLE_CLIENT_ID?.trim() || process.env.VITE_GOOGLE_CLIENT_ID?.trim() || '';

    const credentialResult = await verifyGoogleCredential({
      accessToken,
      idToken,
      googleClientId,
    });

    if (!credentialResult.ok) {
      return res.status(credentialResult.status).json({ error: credentialResult.error });
    }

    const access = resolveAuthorizedAdminAccess(credentialResult.email);
    if (!access.authorized) {
      recordAudit(credentialResult.email, 'admin_google_signin_denied', 'admin_session', null, {
        recovery_only_backup: Boolean(access.recoveryOnlyBackup),
        revoked: Boolean(access.revoked),
      });
      if (access.recoveryOnlyBackup) {
        return res.status(403).json({
          error:
            'This Google account is currently configured for passcode recovery only and does not have admin sign-in permission.',
        });
      }
      if (access.revoked) {
        return res.status(403).json({
          error: 'Administrative access for this Google account has been revoked.',
        });
      }
      return res.status(403).json({
        error: 'This Google account is not authorized for administrative access.',
      });
    }

    const challengeToken = signAdminToken({
      stage: 'passcode_pending',
      adminId: access.adminId || 'admin',
      email: access.email,
      role: access.role || 'admin',
      isMaster: Boolean(access.isMaster),
    });

    recordAudit(access.email, 'admin_google_verified_pending_passcode', 'admin_session', access.adminId || null, {
      provider: credentialResult.provider,
    });

    return res.json({
      requires_passcode: true,
      challenge_token: challengeToken,
      pending_admin: {
        email: access.email,
        name: credentialResult.name || access.name,
        role: access.role,
        is_master: Boolean(access.isMaster),
      },
    });
  });

  // Layer 2: Admin Passcode Verification (requires valid Layer-1 challenge token)
  router.post('/admin/auth/passcode', rateLimit('admin_passcode', 8, 60_000), (req, res) => {
    const authHeader = req.headers.authorization || '';
    const headerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const bodyToken = typeof req.body?.challenge_token === 'string' ? req.body.challenge_token.trim() : '';
    const challengeToken = headerToken || bodyToken;

    if (!challengeToken) {
      return res.status(401).json({ error: 'Please complete Google Sign-In first.' });
    }

    const pending = verifyAdminToken(challengeToken, 'passcode_pending');
    if (!pending) {
      return res.status(401).json({ error: 'Google verification expired or invalid. Please sign in with Google again.' });
    }

    const liveAccess = resolveAuthorizedAdminAccess(pending.email);
    if (!liveAccess.authorized) {
      return res.status(403).json({ error: 'Your administrative access is no longer active.' });
    }

    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (!verifyServerAdminPasscode(passcode)) {
      recordAudit(liveAccess.email, 'admin_passcode_failed', 'admin_session', liveAccess.adminId || null);
      return res.status(401).json({ error: 'Incorrect Admin Passcode. Please try again.' });
    }

    const fullToken = signAdminToken({
      stage: 'authenticated',
      adminId: liveAccess.adminId || pending.adminId,
      email: liveAccess.email,
      role: liveAccess.role || pending.role,
      isMaster: Boolean(liveAccess.isMaster),
    });

    recordAudit(liveAccess.email, 'admin_login_verified', 'admin_session', liveAccess.adminId || null, {
      is_master: Boolean(liveAccess.isMaster),
      source: liveAccess.source,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Set-Cookie', buildAdminCookieHeader(fullToken, isHttpsRequest(req)));

    return res.json({
      token: fullToken,
      admin: {
        email: liveAccess.email,
        name: liveAccess.name || 'Administrator',
        role: liveAccess.role,
        is_master: Boolean(liveAccess.isMaster),
      },
    });
  });

  router.post('/admin/auth/logout', (req, res) => {
    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!bearer && !hasValidCookieMutationCsrf(req)) {
      return res.status(403).json({ error: 'Cross-site logout request blocked.' });
    }
    const cookies = parseCookies(req.headers.cookie);
    const token = bearer || cookies[ADMIN_SESSION_COOKIE] || '';
    const verified = token ? verifyAdminToken(token, 'authenticated') : null;
    if (verified) {
      recordAudit(verified.email, 'admin_logout', 'admin_session', verified.adminId || null);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Set-Cookie', buildClearAdminCookieHeader(isHttpsRequest(req)));
    return res.json({ ok: true });
  });

  router.post('/admin/auth/recovery/request', rateLimit('admin_recovery_req', 5, 60_000), async (req, res) => {
    const target: 'primary' | 'backup' = req.body?.target === 'backup' ? 'backup' : 'primary';
    const backupEmail = getBackupAdminEmail();

    if (target === 'backup' && !backupEmail) {
      return res.status(400).json({ error: 'No backup email has been set by the master account.' });
    }

    if (!getBrevoConfig().configured) {
      return res.status(503).json({
        error: 'Email delivery is not configured (BREVO_API_KEY or BREVO_SENDER_EMAIL missing). Cannot send recovery code.',
      });
    }

    const recipientEmail = target === 'backup' ? backupEmail : PRIMARY_ADMIN_EMAIL;
    const code = String(crypto.randomInt(100000, 1000000)).padStart(6, '0');
    const state: RecoveryState = {
      code_hash: hashSaltedSecret(code),
      expires_at: Date.now() + 15 * 60 * 1000,
      target_email: recipientEmail,
      target_type: target,
      attempts: 0,
    };
    setSetting('admin_recovery_state', JSON.stringify(state));

    const delivery = await sendAdminRecoveryCodeEmail({
      recipientEmail,
      code,
      targetType: target,
    });

    if (!delivery.ok) {
      clearAdminRecoveryState();
      return res.status(502).json({ error: 'Failed to send recovery code email. Please verify email service settings.' });
    }

    recordAudit(recipientEmail, 'admin_recovery_code_requested', 'admin_session', null, {
      target_type: target,
      recipient_masked: maskEmail(recipientEmail),
    });

    return res.json({
      sent: true,
      target,
      recipient_masked: maskEmail(recipientEmail),
      expires_in_minutes: 15,
    });
  });

  router.post('/admin/auth/recovery/confirm', rateLimit('admin_recovery_confirm', 8, 60_000), (req, res) => {
    const code = sanitizeText(req.body?.code, 16).replace(/\s+/g, '');
    const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

    if (!/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Please enter the 6-digit recovery code.' });
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({ error: 'New passcode must be between 6 and 128 characters.' });
    }

    const state = getAdminRecoveryState();
    if (!state) {
      return res.status(400).json({ error: 'No active recovery request found. Request a new code first.' });
    }

    if (Date.now() > state.expires_at) {
      clearAdminRecoveryState();
      return res.status(400).json({ error: 'Recovery code has expired. Please request a new code.' });
    }

    if (state.attempts >= 5) {
      clearAdminRecoveryState();
      return res.status(429).json({ error: 'Too many invalid attempts. Please request a new recovery code.' });
    }

    const matches = verifySaltedSecret(code, state.code_hash).valid;

    if (!matches) {
      const nextAttempts = state.attempts + 1;
      if (nextAttempts >= 5) {
        clearAdminRecoveryState();
      } else {
        setSetting('admin_recovery_state', JSON.stringify({ ...state, attempts: nextAttempts }));
      }
      return res.status(401).json({ error: 'Invalid recovery code.' });
    }

    const { hash, salt } = hashPassword(newPassword);
    setSetting(
      'admin_passcode_hash',
      JSON.stringify({ hash, salt, updated_at: new Date().toISOString() }),
    );
    setSetting('admin_passcode_overridden', 'true');

    db.prepare('UPDATE admin_users SET password_hash = ?, password_salt = ? WHERE LOWER(email) = ?').run(
      hash,
      salt,
      PRIMARY_ADMIN_EMAIL,
    );

    clearAdminRecoveryState();
    recordAudit(state.target_email, 'admin_passcode_recovered', 'admin_session', null, {
      target_type: state.target_type,
    });

    // Recovery only resets the Admin Passcode — never bypasses Google Sign-In + Passcode verification!
    return res.json({
      passcode_reset: true,
      message: 'Admin Passcode updated. Sign in with Google and enter your new passcode to open the dashboard.',
    });
  });

  // ===========================================================================
  // PROTECTED ADMIN ROUTES (Requires BOTH Google Sign-In AND Admin Passcode)
  // ===========================================================================

  router.use('/admin', requireAdmin);

  // Master-Only Security, Backup Gmail Permissions, and Admin Role Management
  router.get('/admin/security/settings', requireMasterAdmin, (_req, res) => {
    const backupEmail = getBackupAdminEmail();
    const backupCanLogin = Boolean(backupEmail) && isBackupAdminLoginEnabled();
    res.json({
      primary_email: PRIMARY_ADMIN_EMAIL,
      backup_email: backupEmail,
      backup_admin_enabled: backupCanLogin,
      has_backup_email: Boolean(backupEmail),
      backup_email_masked: backupEmail ? maskEmail(backupEmail) : null,
      admins: listAdminUsersForMaster(),
    });
  });

  router.put('/admin/security/settings', requireMasterAdmin, (req: AuthenticatedRequest, res) => {
    const hasBackupField = Object.prototype.hasOwnProperty.call(req.body || {}, 'backup_email');
    const hasToggleField = Object.prototype.hasOwnProperty.call(req.body || {}, 'backup_admin_enabled');

    let nextBackupEmail = getBackupAdminEmail();
    if (hasBackupField) {
      const candidate = sanitizeText(req.body?.backup_email, 254).toLowerCase();
      if (candidate) {
        if (!isValidEmail(candidate)) {
          return res.status(400).json({ error: 'Please provide a valid backup email address.' });
        }
        if (candidate === PRIMARY_ADMIN_EMAIL) {
          return res.status(400).json({ error: 'Backup email must be different from dznafrica@gmail.com.' });
        }
      }
      nextBackupEmail = candidate;
      setSetting('admin_backup_email', nextBackupEmail);
      if (!nextBackupEmail) {
        setSetting('admin_backup_can_login', 'false');
      }
    }

    let nextBackupCanLogin = Boolean(nextBackupEmail) && isBackupAdminLoginEnabled();
    if (hasToggleField) {
      const requestedEnable = Boolean(req.body?.backup_admin_enabled);
      if (requestedEnable && !nextBackupEmail) {
        return res.status(400).json({ error: 'Save a backup email address before granting it admin access.' });
      }
      nextBackupCanLogin = Boolean(nextBackupEmail) && requestedEnable;
      setSetting('admin_backup_can_login', nextBackupCanLogin ? 'true' : 'false');
    }

    recordAudit(req.admin!.email, 'admin_security_settings_updated', 'app_settings', 'admin_backup_email', {
      has_backup_email: Boolean(nextBackupEmail),
      backup_email_masked: nextBackupEmail ? maskEmail(nextBackupEmail) : null,
      backup_admin_enabled: nextBackupCanLogin,
    });

    return res.json({
      primary_email: PRIMARY_ADMIN_EMAIL,
      backup_email: nextBackupEmail,
      backup_admin_enabled: nextBackupCanLogin,
      has_backup_email: Boolean(nextBackupEmail),
      backup_email_masked: nextBackupEmail ? maskEmail(nextBackupEmail) : null,
      admins: listAdminUsersForMaster(),
    });
  });

  router.post('/admin/users', requireMasterAdmin, (req: AuthenticatedRequest, res) => {
    const email = sanitizeText(req.body?.email, 254).toLowerCase();
    const name = sanitizeText(req.body?.name, 100) || (email ? email.split('@')[0] : 'Administrator');

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Enter a valid Gmail or administrator email address.' });
    }
    if (email === PRIMARY_ADMIN_EMAIL) {
      return res.status(400).json({ error: `${PRIMARY_ADMIN_EMAIL} is already the permanent master account.` });
    }

    const existing = db.prepare('SELECT id FROM admin_users WHERE LOWER(email) = ?').get(email) as
      | { id: string }
      | undefined;

    if (existing) {
      db.prepare('UPDATE admin_users SET name = ?, is_active = 1, role = ?, added_by = ? WHERE id = ?').run(
        name,
        'admin',
        req.admin!.email,
        existing.id,
      );
      recordAudit(req.admin!.email, 'admin_user_reactivated', 'admin_users', existing.id, { email });
      return res.json({ admins: listAdminUsersForMaster() });
    }

    const id = `adm_${crypto.randomUUID().slice(0, 12)}`;
    const randomCred = hashPassword(crypto.randomBytes(24).toString('hex'));
    db.prepare(`
      INSERT INTO admin_users (id, email, name, role, is_active, added_by, password_hash, password_salt)
      VALUES (?, ?, ?, 'admin', 1, ?, ?, ?)
    `).run(id, email, name, req.admin!.email, randomCred.hash, randomCred.salt);

    recordAudit(req.admin!.email, 'admin_user_added', 'admin_users', id, { email, name });
    return res.status(201).json({ admins: listAdminUsersForMaster() });
  });

  router.patch('/admin/users/:id', requireMasterAdmin, (req: AuthenticatedRequest, res) => {
    const target = db.prepare('SELECT id, email, is_active FROM admin_users WHERE id = ?').get(req.params.id) as
      | { id: string; email: string; is_active: number }
      | undefined;
    if (!target) {
      return res.status(404).json({ error: 'Administrator account not found.' });
    }
    if (target.email.toLowerCase() === PRIMARY_ADMIN_EMAIL) {
      return res.status(403).json({ error: 'Master administrator privileges cannot be modified or revoked.' });
    }

    const nextActive = typeof req.body?.is_active === 'boolean' ? req.body.is_active : !Boolean(target.is_active);
    db.prepare('UPDATE admin_users SET is_active = ? WHERE id = ?').run(nextActive ? 1 : 0, target.id);

    recordAudit(
      req.admin!.email,
      nextActive ? 'admin_user_enabled' : 'admin_user_revoked',
      'admin_users',
      target.id,
      { email: target.email },
    );

    return res.json({ admins: listAdminUsersForMaster() });
  });

  router.delete('/admin/users/:id', requireMasterAdmin, (req: AuthenticatedRequest, res) => {
    const target = db.prepare('SELECT id, email FROM admin_users WHERE id = ?').get(req.params.id) as
      | { id: string; email: string }
      | undefined;
    if (!target) {
      return res.status(404).json({ error: 'Administrator account not found.' });
    }
    if (target.email.toLowerCase() === PRIMARY_ADMIN_EMAIL) {
      return res.status(403).json({ error: 'The master administrator account cannot be removed.' });
    }

    db.prepare('DELETE FROM admin_users WHERE id = ?').run(target.id);
    recordAudit(req.admin!.email, 'admin_user_removed', 'admin_users', target.id, { email: target.email });

    return res.json({ admins: listAdminUsersForMaster() });
  });

  // Overview Stats (Strictly excludes test-mode records from live totals!)
  router.get('/admin/overview', (_req, res) => {
    const eventStats = db
      .prepare(`
        SELECT
          COUNT(*) as total_events,
          SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) as published_events
        FROM events
      `)
      .get() as { total_events: number; published_events: number };

    const regStats = db
      .prepare(`
        SELECT
          COUNT(*) as total_registrations,
          SUM(CASE WHEN status = 'Payment Successful' THEN 1 ELSE 0 END) as paid_participants,
          SUM(CASE WHEN status IN ('Registration Started', 'Checkout Initiated', 'Payment Pending') THEN 1 ELSE 0 END) as pending_payments,
          SUM(CASE WHEN status IN ('Payment Failed', 'Payment Cancelled', 'Payment Abandoned') THEN 1 ELSE 0 END) as failed_cancelled_abandoned,
          SUM(CASE WHEN status = 'Refunded' THEN 1 ELSE 0 END) as refunds
        FROM registrations
        WHERE is_test = 0
      `)
      .get() as Record<string, number>;

    const revenueRows = db
      .prepare(`
        SELECT currency, SUM(expected_amount) as total_amount, COUNT(*) as count
        FROM registrations
        WHERE is_test = 0 AND status = 'Payment Successful'
        GROUP BY currency
      `)
      .all() as { currency: string; total_amount: number; count: number }[];

    const recentRegistrations = db
      .prepare(`
        SELECT r.*, e.title as event_title
        FROM registrations r
        JOIN events e ON e.id = r.event_id
        WHERE r.is_test = 0
        ORDER BY r.created_at DESC
        LIMIT 10
      `)
      .all();

    const emailStats = db
      .prepare(`
        SELECT
          COUNT(*) as total_emails,
          SUM(CASE WHEN email_type = 'purchase_confirmation' THEN 1 ELSE 0 END) as confirmations_sent,
          SUM(CASE WHEN email_type = 'incomplete_payment_reminder' THEN 1 ELSE 0 END) as reminders_sent,
          SUM(CASE WHEN provider_status IN ('failed','bounced') THEN 1 ELSE 0 END) as failed_emails
        FROM email_logs
        WHERE is_test = 0
      `)
      .get() as Record<string, number>;

    res.json({
      testing_mode: false,
      events: eventStats,
      registrations: regStats,
      revenue_by_currency: revenueRows,
      recent_registrations: recentRegistrations,
      email_stats: emailStats,
      test_counts: { test_registrations: 0 },
    });
  });

  // Event Management CRUD
  router.get('/admin/events', (_req, res) => {
    res.json({ events: getEvents(true) });
  });

  router.post('/admin/events', (req: AuthenticatedRequest, res) => {
    try {
      const title = sanitizeText(req.body.title, 180);
      if (!title) return res.status(400).json({ error: 'Event title is required.' });
      const rawSlug = sanitizeText(req.body.slug || title, 120)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const slug = `${rawSlug || 'masterclass'}-${crypto.randomBytes(2).toString('hex')}`;
      const id = `evt_${crypto.randomUUID().slice(0, 12)}`;

      const currencies = Array.isArray(req.body.accepted_currencies) && req.body.accepted_currencies.length > 0
        ? normalizeAcceptedCurrencies(req.body.accepted_currencies)
        : [...PAYSTACK_CURRENCY_CODES];

      const supportEmailRaw = sanitizeText(req.body.support_email, 254);
      if (supportEmailRaw && !isValidEmail(supportEmailRaw)) {
        return res.status(400).json({ error: 'Enter a valid support email address.' });
      }
      const supportEmail = supportEmailRaw;
      const cleanOutcomes = Array.isArray(req.body.learning_outcomes)
        ? req.body.learning_outcomes.slice(0, 12).map((item: unknown) => sanitizeText(item, 240)).filter(Boolean)
        : [];
      const cleanSchedule = Array.isArray(req.body.schedule_items)
        ? req.body.schedule_items.slice(0, 30).map((item: any) => ({
            day: sanitizeText(item?.day, 60),
            title: sanitizeText(item?.title ?? item?.topic, 180),
            summary: sanitizeMultilineText(item?.summary ?? item?.time, 600),
          }))
        : [];
      const cleanResources = Array.isArray(req.body.resources)
        ? req.body.resources.slice(0, 20).map((item: any) => ({
            id: sanitizeText(item?.id, 80) || `res_${crypto.randomUUID().slice(0, 8)}`,
            title: sanitizeText(item?.title, 160),
            description: sanitizeText(item?.description, 400),
            url: sanitizeEventAssetUrl(item?.url, 500),
            type: sanitizeText(item?.type, 40) || 'guide',
          }))
        : [];

      db.prepare(`
        INSERT INTO events (
          id, slug, title, subtitle, description, duration, date_range, time_label, timezone,
          ngn_price, usd_price, accepted_currencies, device_note,
          learning_outcomes, schedule_items, resources, instructions,
          flyer_image_url, website_url, support_email, status, registration_open, is_featured
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        slug,
        title,
        sanitizeText(req.body.subtitle, 220),
        sanitizeMultilineText(req.body.description, 2000),
        sanitizeText(req.body.duration, 80) || '7 days',
        sanitizeText(req.body.date_range, 120) || 'Dates TBA',
        sanitizeText(req.body.time_label, 80) || '9 PM WAT',
        sanitizeText(req.body.timezone, 60) || 'WAT (UTC+1)',
        safeNonNegativeNumber(req.body.ngn_price, 0),
        safeNonNegativeNumber(req.body.usd_price, 0),
        JSON.stringify(currencies),
        sanitizeText(req.body.device_note, 400) || 'Participants can follow the training using either a smartphone or a PC. A PC is not compulsory.',
        JSON.stringify(cleanOutcomes),
        JSON.stringify(cleanSchedule),
        JSON.stringify(cleanResources),
        sanitizeMultilineText(req.body.instructions, 2000),
        sanitizeEventAssetUrl(req.body.flyer_image_url, 500) || '/assets/aistudio/dzn_logo_3f0e2196.jpg',
        sanitizeEventAssetUrl(req.body.website_url, 500),
        supportEmail,
        ['draft', 'published', 'archived'].includes(req.body.status) ? req.body.status : 'draft',
        req.body.registration_open === false ? 0 : 1,
        req.body.is_featured ? 1 : 0,
      );

      recordAudit(req.admin!.email, 'event_created', 'events', id, { title });
      const created = getEventByIdOrSlug(id);
      return res.status(201).json({ event: created });
    } catch (err) {
      console.error('Create event error:', redactSensitiveForLog(err));
      return res.status(500).json({ error: 'Failed to create event.' });
    }
  });

  router.put('/admin/events/:id', (req: AuthenticatedRequest, res) => {
    const existing = getEventByIdOrSlug(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Event not found.' });

    const b = req.body as Partial<MasterclassEvent>;
    const currencies = Array.isArray(b.accepted_currencies) && b.accepted_currencies.length > 0
      ? normalizeAcceptedCurrencies(b.accepted_currencies)
      : existing.accepted_currencies;

    if (b.is_featured) {
      db.prepare('UPDATE events SET is_featured = 0').run();
    }

    const supportEmailCandidate = sanitizeText(b.support_email ?? existing.support_email, 254);
    if (supportEmailCandidate && !isValidEmail(supportEmailCandidate)) {
      return res.status(400).json({ error: 'Enter a valid support email address.' });
    }
    const nextSupportEmail = supportEmailCandidate;
    const nextOutcomes = Array.isArray(b.learning_outcomes)
      ? b.learning_outcomes.slice(0, 12).map((item) => sanitizeText(item, 240)).filter(Boolean)
      : existing.learning_outcomes;
    const nextSchedule = Array.isArray(b.schedule_items)
      ? b.schedule_items.slice(0, 30).map((item: any) => ({
          day: sanitizeText(item?.day, 60),
          title: sanitizeText(item?.title ?? item?.topic, 180),
          summary: sanitizeMultilineText(item?.summary ?? item?.time, 600),
        }))
      : existing.schedule_items;
    const nextResources = Array.isArray(b.resources)
      ? b.resources.slice(0, 20).map((item: any) => ({
          id: sanitizeText(item?.id, 80) || `res_${crypto.randomUUID().slice(0, 8)}`,
          title: sanitizeText(item?.title, 160),
          description: sanitizeText(item?.description, 400),
          url: sanitizeEventAssetUrl(item?.url, 500),
          type: sanitizeText(item?.type, 40) || 'guide',
        }))
      : existing.resources;

    db.prepare(`
      UPDATE events
      SET title = ?,
          subtitle = ?,
          description = ?,
          duration = ?,
          date_range = ?,
          time_label = ?,
          timezone = ?,
          ngn_price = ?,
          usd_price = ?,
          accepted_currencies = ?,
          device_note = ?,
          learning_outcomes = ?,
          schedule_items = ?,
          resources = ?,
          instructions = ?,
          flyer_image_url = ?,
          website_url = ?,
          support_email = ?,
          status = ?,
          registration_open = ?,
          is_featured = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(
      sanitizeText(b.title ?? existing.title, 180) || existing.title,
      sanitizeText(b.subtitle ?? existing.subtitle, 220),
      sanitizeMultilineText(b.description ?? existing.description, 2000),
      sanitizeText(b.duration ?? existing.duration, 80),
      sanitizeText(b.date_range ?? existing.date_range, 120),
      sanitizeText(b.time_label ?? existing.time_label, 80),
      sanitizeText(b.timezone ?? existing.timezone, 60),
      safeNonNegativeNumber(b.ngn_price, existing.ngn_price),
      safeNonNegativeNumber(b.usd_price, existing.usd_price),
      JSON.stringify(currencies),
      sanitizeText(b.device_note ?? existing.device_note, 400),
      JSON.stringify(nextOutcomes),
      JSON.stringify(nextSchedule),
      JSON.stringify(nextResources),
      sanitizeMultilineText(b.instructions ?? existing.instructions, 2000),
      sanitizeEventAssetUrl(b.flyer_image_url ?? existing.flyer_image_url, 500),
      sanitizeEventAssetUrl(b.website_url ?? existing.website_url, 500),
      nextSupportEmail,
      b.status && ['draft', 'published', 'archived'].includes(b.status) ? b.status : existing.status,
      typeof b.registration_open === 'boolean' ? (b.registration_open ? 1 : 0) : existing.registration_open ? 1 : 0,
      typeof b.is_featured === 'boolean' ? (b.is_featured ? 1 : 0) : existing.is_featured ? 1 : 0,
      existing.id,
    );

    recordAudit(req.admin!.email, 'event_updated', 'events', existing.id, { title: sanitizeText(b.title ?? existing.title, 180) });
    return res.json({ event: getEventByIdOrSlug(existing.id) });
  });

  router.post('/admin/events/:id/duplicate', (req: AuthenticatedRequest, res) => {
    const existing = getEventByIdOrSlug(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Event not found.' });

    const newId = `evt_${crypto.randomUUID().slice(0, 12)}`;
    const newSlug = `${existing.slug}-copy-${crypto.randomBytes(2).toString('hex')}`;
    const newTitle = `${existing.title} (Copy)`;

    db.prepare(`
      INSERT INTO events (
        id, slug, title, subtitle, description, duration, date_range, time_label, timezone,
        ngn_price, usd_price, accepted_currencies, device_note,
        learning_outcomes, schedule_items, resources, instructions,
        flyer_image_url, website_url, support_email, status, registration_open, is_featured
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, 0)
    `).run(
      newId,
      newSlug,
      newTitle,
      existing.subtitle,
      existing.description,
      existing.duration,
      existing.date_range,
      existing.time_label,
      existing.timezone,
      existing.ngn_price,
      existing.usd_price,
      JSON.stringify(existing.accepted_currencies),
      existing.device_note,
      JSON.stringify(existing.learning_outcomes),
      JSON.stringify(existing.schedule_items),
      JSON.stringify(existing.resources),
      existing.instructions,
      existing.flyer_image_url,
      existing.website_url,
      existing.support_email,
      existing.registration_open ? 1 : 0,
    );

    recordAudit(req.admin!.email, 'event_duplicated', 'events', newId, { source_event_id: existing.id });
    return res.status(201).json({ event: getEventByIdOrSlug(newId) });
  });

  // Participants & Payments
  router.get('/admin/participants', (req, res) => {
    const search = sanitizeText(req.query.search, 120).toLowerCase();
    const eventId = sanitizeText(req.query.event_id, 100);
    const status = sanitizeText(req.query.status, 60);

    let sql = `
      SELECT r.*, e.title as event_title, p.verification_source, p.environment, p.verified_at
      FROM registrations r
      JOIN events e ON e.id = r.event_id
      LEFT JOIN payment_transactions p ON p.registration_id = r.id
      WHERE r.is_test = 0
    `;
    const params: unknown[] = [];
    if (eventId) {
      sql += ' AND r.event_id = ?';
      params.push(eventId);
    }
    if (status) {
      sql += ' AND r.status = ?';
      params.push(status);
    }
    if (search) {
      sql += ' AND (LOWER(r.full_name) LIKE ? OR LOWER(r.email) LIKE ? OR LOWER(r.phone) LIKE ? OR LOWER(COALESCE(r.ticket_serial, \'\')) LIKE ? OR LOWER(r.tx_ref) LIKE ?)';
      const like = `%${search}%`;
      params.push(like, like, like, like, like);
    }
    sql += ' ORDER BY r.created_at DESC LIMIT 500';

    const rows = db.prepare(sql).all(...params);
    res.json({ participants: rows });
  });

  // Audited refund or cancellation (never manually promotes unverified transactions to Payment Successful!)
  router.post('/admin/participants/:id/status-action', (req: AuthenticatedRequest, res) => {
    const action = sanitizeText(req.body.action, 40);
    const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(req.params.id) as RegistrationRecord | undefined;
    if (!reg) return res.status(404).json({ error: 'Registration not found.' });

    if (action === 'mark_refunded' && reg.status === 'Payment Successful') {
      updateRegistrationPaymentState({
        registrationId: reg.id,
        status: 'Refunded',
        verificationSource: `admin_refund_by_${req.admin!.email}`,
      });
      recordAudit(req.admin!.email, 'participant_marked_refunded', 'registrations', reg.id, { tx_ref: reg.tx_ref });
      return res.json({ ok: true, status: 'Refunded' });
    }

    if (action === 'mark_cancelled' && reg.status !== 'Payment Successful') {
      updateRegistrationPaymentState({
        registrationId: reg.id,
        status: 'Payment Cancelled',
        verificationSource: `admin_cancel_by_${req.admin!.email}`,
      });
      recordAudit(req.admin!.email, 'participant_marked_cancelled', 'registrations', reg.id, { tx_ref: reg.tx_ref });
      return res.json({ ok: true, status: 'Payment Cancelled' });
    }

    return res.status(400).json({
      error: 'Action not permitted. Unverified registrations cannot be manually promoted to Payment Successful.',
    });
  });

  // Community Access Manager
  router.get('/admin/community-links', (req, res) => {
    const eventId = sanitizeText(req.query.event_id, 100);
    const rows = eventId
      ? db.prepare('SELECT * FROM community_links WHERE is_test = 0 AND event_id = ? ORDER BY display_order ASC, created_at ASC').all(eventId)
      : db.prepare('SELECT c.*, e.title as event_title FROM community_links c JOIN events e ON e.id = c.event_id WHERE c.is_test = 0 ORDER BY c.display_order ASC, c.created_at ASC').all();
    res.json({ links: rows });
  });

  router.post('/admin/community-links', (req: AuthenticatedRequest, res) => {
    const eventId = sanitizeText(req.body.event_id, 100);
    const name = sanitizeText(req.body.name, 120);
    const platform = sanitizeText(req.body.platform, 60) || 'WhatsApp';
    const inviteUrl = sanitizeText(req.body.invite_url, 600);
    const status = ['Active', 'Nearly Full', 'Full', 'Inactive'].includes(req.body.status) ? req.body.status : 'Active';
    const displayOrder = safeClampedInt(req.body.display_order, 1, 9999, 1);

    if (!eventId || !getEventByIdOrSlug(eventId)) {
      return res.status(400).json({ error: 'Valid event is required.' });
    }
    if (!name) return res.status(400).json({ error: 'Community name is required.' });
    if (!isValidHttpUrl(inviteUrl)) {
      return res.status(400).json({ error: 'Please provide a valid http:// or https:// invitation URL.' });
    }

    const id = `com_${crypto.randomUUID().slice(0, 12)}`;
    db.prepare(`
      INSERT INTO community_links (id, event_id, name, platform, invite_url, status, display_order, is_test)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0)
    `).run(id, eventId, name, platform, inviteUrl, status, displayOrder);

    recordAudit(req.admin!.email, 'community_link_created', 'community_links', id, { name, platform, status });
    const created = db.prepare('SELECT * FROM community_links WHERE id = ?').get(id);
    return res.status(201).json({ link: created });
  });

  router.put('/admin/community-links/:id', (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT * FROM community_links WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!existing) return res.status(404).json({ error: 'Community link not found.' });

    const name = sanitizeText(req.body.name ?? existing.name, 120);
    const platform = sanitizeText(req.body.platform ?? existing.platform, 60);
    const inviteUrl = sanitizeText(req.body.invite_url ?? existing.invite_url, 600);
    const status = ['Active', 'Nearly Full', 'Full', 'Inactive'].includes(req.body.status)
      ? req.body.status
      : String(existing.status);
    const displayOrder = safeClampedInt(req.body.display_order, 1, 9999, Number(existing.display_order) || 1);

    if (!isValidHttpUrl(inviteUrl)) {
      return res.status(400).json({ error: 'Invitation URL must start with http:// or https://.' });
    }

    db.prepare(`
      UPDATE community_links
      SET name = ?, platform = ?, invite_url = ?, status = ?, display_order = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(name, platform, inviteUrl, status, displayOrder, req.params.id);

    recordAudit(req.admin!.email, 'community_link_updated', 'community_links', req.params.id, { name, status });
    return res.json({ link: db.prepare('SELECT * FROM community_links WHERE id = ?').get(req.params.id) });
  });

  router.delete('/admin/community-links/:id', (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM community_links WHERE id = ?').run(req.params.id);
    recordAudit(req.admin!.email, 'community_link_deleted', 'community_links', req.params.id);
    return res.json({ deleted: true });
  });

  // Email Settings, Logs, Confirmation Dispatch, and Template Test
  router.get('/admin/emails', (_req, res) => {
    const settings = getEmailSettings();
    const logs = db.prepare('SELECT * FROM email_logs WHERE is_test = 0 ORDER BY created_at DESC LIMIT 200').all();
    const pendingJobs = db
      .prepare(`
        SELECT j.*, r.full_name, r.email, r.status as registration_status
        FROM email_jobs j
        JOIN registrations r ON r.id = j.registration_id
        WHERE j.is_test = 0 AND j.status = 'pending'
        ORDER BY j.scheduled_for ASC
        LIMIT 100
      `)
      .all();

    res.json({ settings, logs, pending_jobs: pendingJobs });
  });

  router.put('/admin/email-settings', (req: AuthenticatedRequest, res) => {
    const current = getEmailSettings();
    const supportEmail = sanitizeText(req.body.support_email ?? current.support_email, 254);
    if (supportEmail && !isValidEmail(supportEmail)) {
      return res.status(400).json({ error: 'Enter a valid support email address.' });
    }
    const delayMins = safeClampedInt(req.body.reminder_delay_minutes, 5, 1440, current.reminder_delay_minutes || 60);
    const maxCount = safeClampedInt(req.body.reminder_max_count, 1, 3, current.reminder_max_count || 1);

    db.prepare(`
      UPDATE email_settings
      SET sender_name = ?,
          support_email = ?,
          confirmation_subject = ?,
          confirmation_intro = ?,
          reminder_enabled = ?,
          reminder_delay_minutes = ?,
          reminder_max_count = ?,
          reminder_subject = ?,
          reminder_intro = ?,
          updated_at = datetime('now')
      WHERE id = 1
    `).run(
      sanitizeText(req.body.sender_name ?? current.sender_name, 100) || current.sender_name,
      supportEmail,
      sanitizeText(req.body.confirmation_subject ?? current.confirmation_subject, 200),
      sanitizeText(req.body.confirmation_intro ?? current.confirmation_intro, 600),
      req.body.reminder_enabled ? 1 : 0,
      delayMins,
      maxCount,
      sanitizeText(req.body.reminder_subject ?? current.reminder_subject, 200),
      sanitizeText(req.body.reminder_intro ?? current.reminder_intro, 600),
    );

    recordAudit(req.admin!.email, 'email_settings_updated', 'email_settings', '1');
    return res.json({ settings: getEmailSettings() });
  });

  router.post('/admin/emails/send-confirmation/:registrationId', rateLimit('admin_email_send', 10, 60_000), async (req: AuthenticatedRequest, res) => {
    try {
      const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(req.params.registrationId) as RegistrationRecord | undefined;
      if (!reg) return res.status(404).json({ error: 'Registration not found.' });
      if (reg.status !== 'Payment Successful') {
        return res.status(400).json({ error: 'Only verified Payment Successful registrations can receive a purchase confirmation.' });
      }

      const { rawToken, tokenHash } = generateParticipantAccessToken();
      db.prepare(`
        UPDATE participant_access
        SET token_hash = ?, token_hint = ?, is_active = 1
        WHERE registration_id = ?
      `).run(tokenHash, rawToken.slice(0, 6), reg.id);

      const appBase = getAppBaseUrl(req);
      const portalUrl = `${appBase}/?view=portal&token=${encodeURIComponent(rawToken)}`;
      const result = await sendPurchaseConfirmationEmail({
        registrationId: reg.id,
        portalUrl,
        forceSend: true,
      });

      recordAudit(req.admin!.email, 'confirmation_email_sent', 'registrations', reg.id, result);
      return res.json(result);
    } catch (err) {
      console.error('Send confirmation email error:', redactSensitiveForLog(err));
      return res.status(500).json({ error: 'Failed to send confirmation email.' });
    }
  });

  router.post('/admin/emails/test-template', rateLimit('admin_email_send', 10, 60_000), async (req: AuthenticatedRequest, res) => {
    const recipientEmail = sanitizeText(req.body.recipient_email, 254).toLowerCase();
    const templateType =
      req.body.template_type === 'incomplete_payment_reminder' ? 'incomplete_payment_reminder' : 'purchase_confirmation';
    const eventId = sanitizeText(req.body.event_id, 100);

    if (!isValidEmail(recipientEmail)) {
      return res.status(400).json({ error: 'Enter a valid test recipient email.' });
    }
    const events = getEvents(true);
    const targetEventId = eventId || events[0]?.id;
    if (!targetEventId) return res.status(400).json({ error: 'No event available for template preview.' });

    const out = await sendTestTemplatePreview({
      recipientEmail,
      templateType,
      eventId: targetEventId,
    });
    recordAudit(req.admin!.email, 'email_template_tested', 'email_logs', out.logId, { templateType, recipientEmail });
    return res.json(out);
  });

  // Sales Reports & CSV Export
  router.get('/admin/reports', (req, res) => {
    const eventId = sanitizeText(req.query.event_id, 100) || null;
    const summary = buildSalesReportSummary(eventId);
    const schedules = db.prepare('SELECT * FROM report_schedules ORDER BY created_at DESC').all();
    const runs = db.prepare('SELECT * FROM report_runs ORDER BY created_at DESC LIMIT 30').all();
    res.json({ summary, schedules, runs });
  });

  router.put('/admin/reports/schedules/:id', (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT * FROM report_schedules WHERE id = ?').get(req.params.id) as ReportSchedule | undefined;
    if (!existing) return res.status(404).json({ error: 'Report schedule not found.' });

    const frequency = ['daily', 'weekly', 'monthly'].includes(req.body.frequency) ? req.body.frequency : existing.frequency;
    const rawTime = sanitizeText(req.body.delivery_time_hhmm ?? existing.delivery_time_hhmm, 10);
    const deliveryTime = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : existing.delivery_time_hhmm || '20:00';
    const rawRecipients = sanitizeText(req.body.recipient_emails ?? existing.recipient_emails, 500)
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s && isValidEmail(s))
      .join(', ');
    db.prepare(`
      UPDATE report_schedules
      SET enabled = ?,
          frequency = ?,
          recipient_emails = ?,
          delivery_time_hhmm = ?,
          timezone = ?,
          event_id = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(
      req.body.enabled ? 1 : 0,
      frequency,
      rawRecipients,
      deliveryTime,
      sanitizeText(req.body.timezone ?? existing.timezone, 60) || 'Africa/Lagos',
      req.body.event_id ? sanitizeText(req.body.event_id, 100) : null,
      existing.id,
    );

    recordAudit(req.admin!.email, 'report_schedule_updated', 'report_schedules', existing.id);
    return res.json({ schedule: db.prepare('SELECT * FROM report_schedules WHERE id = ?').get(existing.id) });
  });

  router.post('/admin/reports/run-now/:id', rateLimit('admin_email_send', 10, 60_000), async (req: AuthenticatedRequest, res) => {
    const sched = db.prepare('SELECT * FROM report_schedules WHERE id = ?').get(req.params.id) as ReportSchedule | undefined;
    if (!sched) return res.status(404).json({ error: 'Schedule not found.' });
    const result = await runScheduledReport(sched);
    recordAudit(req.admin!.email, 'report_run_manual', 'report_runs', result.runId);
    return res.json(result);
  });

  router.get('/admin/exports/participants.csv', (req, res) => {
    const eventId = sanitizeText(req.query.event_id, 100);

    let sql = `
      SELECT r.tx_ref, r.full_name, r.email, r.phone, r.currency, r.expected_amount,
             r.status, r.ticket_serial, r.created_at, r.confirmed_at, e.title as event_title, r.is_test
      FROM registrations r
      JOIN events e ON e.id = r.event_id
      WHERE r.is_test = 0
    `;
    const params: unknown[] = [];
    if (eventId) {
      sql += ' AND r.event_id = ?';
      params.push(eventId);
    }
    sql += ' ORDER BY r.created_at DESC';

    const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
    const headers = [
      'Event',
      'Full Name',
      'Email',
      'Phone',
      'Currency',
      'Amount',
      'Status',
      'Ticket Serial',
      'Transaction Ref',
      'Registered At',
      'Confirmed At',
      'Environment',
    ];
    const lines = [
      headers.join(','),
      ...rows.map((r) =>
        [
          csvEscape(r.event_title),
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

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="dzn-masterclass-participants.csv"');
    res.send(lines.join('\n'));
  });

  // Audit Logs
  router.get('/admin/audit-logs', (_req, res) => {
    const logs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100').all();
    res.json({ logs });
  });

  return router;
}
