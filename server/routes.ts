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
  rowToEvent,
  setSetting,
  updateRegistrationPaymentState,
} from './db.ts';
import {
  sendIncompletePaymentReminderEmail,
  sendPurchaseConfirmationEmail,
  sendTestTemplatePreview,
} from './email.ts';
import { buildSalesReportSummary, processDueJobs, runScheduledReport } from './scheduler.ts';
import {
  generateParticipantAccessToken,
  hashPassword,
  hashToken,
  isValidEmail,
  isValidHttpUrl,
  isValidPhone,
  rateLimit,
  sanitizeText,
  signAdminToken,
  verifyAdminToken,
  verifyPaystackWebhookSignature,
  verifyPassword,
} from './security.ts';
import type { MasterclassEvent, RegistrationRecord, ReportSchedule } from './types.ts';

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
  const isLive = secretKey.startsWith('sk_live_') || publicKey.startsWith('pk_live_');
  const mode: 'test' | 'live' = isLive ? 'live' : 'test';
  const dbEnvironment: 'sandbox' | 'live' = isLive ? 'live' : 'sandbox';
  return { mode, dbEnvironment, secretKey, publicKey } as const;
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
      amount?: number; // Subunit (kobo/cents)
      currency?: string;
      customer?: { email?: string; first_name?: string; last_name?: string };
    };
  };
  return { ok: res.ok && json.status === true, json };
}

interface AuthenticatedRequest extends Request {
  admin?: { adminId: string; email: string; role: string };
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ error: 'Administrator authentication required.' });
  }
  const verified = verifyAdminToken(token);
  if (!verified) {
    return res.status(401).json({ error: 'Invalid or expired administrator session.' });
  }
  req.admin = { adminId: verified.adminId, email: verified.email, role: verified.role };
  return next();
}

function csvEscape(val: unknown): string {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function createApiRouter() {
  const router = express.Router();

  // ===========================================================================
  // PUBLIC CONFIG & EVENTS
  // ===========================================================================

  router.get('/public/bootstrap', (_req, res) => {
    const events = getEvents(false);
    const testingMode = getSetting('testing_mode') === 'true';
    const emailSettings = getEmailSettings();
    const paystack = getPaystackConfig();
    res.json({
      testing_mode: testingMode,
      paystack_mode: paystack.mode,
      paystack_configured: Boolean(paystack.secretKey),
      paystack_public_key: paystack.publicKey || '',
      resend_configured: Boolean(process.env.RESEND_API_KEY?.trim()),
      gemini_live_configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      support_email: emailSettings.support_email || events[0]?.support_email || '',
      events,
    });
  });

  router.get('/events', (_req, res) => {
    res.json({ events: getEvents(false) });
  });

  router.get('/events/:idOrSlug', (req, res) => {
    const event = getEventByIdOrSlug(req.params.idOrSlug);
    if (!event || event.status !== 'published') {
      return res.status(404).json({ error: 'Event not found or not currently published.' });
    }
    res.json({ event });
  });

  // ===========================================================================
  // REGISTRATION & PAYSTACK CHECKOUT
  // ===========================================================================

  router.post('/registrations', rateLimit('register', 20, 60_000), async (req, res) => {
    try {
      const eventId = sanitizeText(req.body.event_id, 100);
      const fullName = sanitizeText(req.body.full_name, 140);
      const email = sanitizeText(req.body.email, 254).toLowerCase();
      const phone = sanitizeText(req.body.phone, 40);
      const currency = req.body.currency === 'USD' ? 'USD' : req.body.currency === 'NGN' ? 'NGN' : null;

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
        return res.status(400).json({ error: 'Please select a valid currency (NGN or USD).' });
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

      const expectedAmount = currency === 'NGN' ? event.ngn_price : event.usd_price;
      const regId = `reg_${crypto.randomUUID()}`;
      const txRef = `DZN-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

      // Save registration and payment session before redirecting to Paystack
      db.prepare(`
        INSERT INTO registrations (
          id, event_id, full_name, email, phone, currency, expected_amount,
          status, tx_ref, payment_gateway, is_test
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Registration Started', ?, 'paystack', 0)
      `).run(regId, event.id, fullName, email, phone, currency, expectedAmount, txRef);

      const paystack = getPaystackConfig();
      db.prepare(`
        INSERT INTO payment_transactions (
          id, registration_id, event_id, tx_ref, payment_gateway, amount, currency,
          status, environment, is_test
        ) VALUES (?, ?, ?, ?, 'paystack', ?, ?, 'Registration Started', ?, 0)
      `).run(`pay_${crypto.randomUUID()}`, regId, event.id, txRef, expectedAmount, currency, paystack.dbEnvironment);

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
          expected_amount: expectedAmount,
          currency,
          gateway_configured: false,
          checkout_url: null,
          paystack_mode: paystack.mode,
          message:
            'Your registration details are saved. Test/Live Paystack checkout is awaiting merchant PAYSTACK_SECRET_KEY configuration on the server.',
        });
      }

      const appBase = getAppBaseUrl(req);
      const callbackUrl = `${appBase}/?view=payment-callback`;

      const pskRes = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${paystack.secretKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          amount: Math.round(expectedAmount * 100), // Paystack requires subunits (kobo/cents)
          currency,
          reference: txRef,
          callback_url: callbackUrl,
          metadata: {
            registration_id: regId,
            event_id: event.id,
            full_name: fullName,
            phone,
            custom_fields: [
              { display_name: 'Participant Name', variable_name: 'full_name', value: fullName },
              { display_name: 'Masterclass Event', variable_name: 'event_title', value: event.title },
            ],
          },
        }),
      });

      const pskJson = (await pskRes.json()) as {
        status?: boolean;
        message?: string;
        data?: { authorization_url?: string; access_code?: string; reference?: string };
      };

      if (!pskRes.ok || pskJson.status !== true || !pskJson.data?.authorization_url) {
        updateRegistrationPaymentState({
          registrationId: regId,
          status: 'Payment Failed',
          verificationSource: 'paystack_init_error',
          rawPayload: pskJson,
        });
        return res.status(502).json({
          error: pskJson.message || 'Unable to initiate Paystack checkout session.',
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
        expected_amount: expectedAmount,
        currency,
        gateway_configured: true,
        paystack_mode: paystack.mode,
        access_code: pskJson.data.access_code || null,
        checkout_url: pskJson.data.authorization_url,
      });
    } catch (err) {
      console.error('Registration error:', err);
      return res.status(500).json({ error: 'Failed to create registration. Please try again.' });
    }
  });

  // Resume an incomplete registration
  router.get('/registrations/resume/:txRef', (req, res) => {
    const txRef = sanitizeText(req.params.txRef, 120);
    const reg = db
      .prepare('SELECT id, event_id, full_name, email, currency, expected_amount, status, checkout_url FROM registrations WHERE tx_ref = ? AND is_test = 0')
      .get(txRef) as
      | Pick<RegistrationRecord, 'id' | 'event_id' | 'full_name' | 'email' | 'currency' | 'expected_amount' | 'status' | 'checkout_url'>
      | undefined;
    if (!reg) {
      return res.status(404).json({ error: 'Registration reference not found.' });
    }
    const event = getEventByIdOrSlug(reg.event_id);
    return res.json({ registration: reg, event });
  });

  // Backend independent Paystack payment verification (never trusts redirect params alone!)
  router.post('/payments/verify', rateLimit('verify_payment', 30, 60_000), async (req, res) => {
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

      // If already confirmed (e.g. webhook arrived first), return verified state safely
      if (reg.status === 'Payment Successful' && reg.ticket_serial) {
        const handoff = recentPortalHandoff.get(reference);
        const token = handoff && handoff.expiresAt > Date.now() ? handoff.token : null;
        return res.json({
          verified: true,
          status: 'Payment Successful',
          ticket_serial: reg.ticket_serial,
          portal_token: token,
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
          error: verification.json.message || 'Paystack verification failed.',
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
          error: txData.gateway_response || 'Checkout was not completed.',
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

      const expectedSubunitAmount = Math.round(Number(reg.expected_amount) * 100);
      if (
        txStatus !== 'success' ||
        txData.reference !== reg.tx_ref ||
        (txData.currency || '').toUpperCase() !== reg.currency ||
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
          error: txData.gateway_response || 'Payment verification failed amount, currency, reference, or status checks.',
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

      await sendPurchaseConfirmationEmail({
        registrationId: reg.id,
        portalUrl,
      });

      return res.json({
        verified: true,
        status: 'Payment Successful',
        ticket_serial: promoted.ticketSerial,
        portal_token: portalToken,
        already_confirmed: promoted.alreadyConfirmed,
      });
    } catch (err) {
      console.error('Verify payment error:', err);
      return res.status(500).json({ error: 'Unable to verify payment right now.' });
    }
  });

  // Paystack Official Webhook Handler (HMAC-SHA512 x-paystack-signature)
  router.post('/webhooks/paystack', async (req, res) => {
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
      const expectedSubunitAmount = Math.round(Number(reg.expected_amount) * 100);

      if (
        txStatus === 'success' &&
        txData.reference === reg.tx_ref &&
        (txData.currency || '').toUpperCase() === reg.currency &&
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

        await sendPurchaseConfirmationEmail({
          registrationId: reg.id,
          portalUrl,
        });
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
      console.error('Paystack webhook error:', err);
      return res.status(500).json({ error: 'Webhook processing error' });
    }
  });

  // Resend Delivery Webhook (updates delivery status beyond acceptance)
  router.post('/webhooks/resend', (req, res) => {
    try {
      const event = req.body as { type?: string; data?: { email_id?: string } };
      const emailId = sanitizeText(event?.data?.email_id, 120);
      const evtType = sanitizeText(event?.type, 60);
      if (emailId && evtType) {
        const statusMap: Record<string, string> = {
          'email.delivered': 'delivered',
          'email.bounced': 'bounced',
          'email.complained': 'complained',
          'email.delivery_delayed': 'delayed',
        };
        const mapped = statusMap[evtType];
        if (mapped) {
          db.prepare('UPDATE email_logs SET provider_status = ? WHERE provider_message_id = ?').run(mapped, emailId);
        }
      }
      return res.status(200).json({ received: true });
    } catch {
      return res.status(200).json({ received: true });
    }
  });

  // ===========================================================================
  // PARTICIPANT PORTAL & TICKET VERIFICATION
  // ===========================================================================

  router.get('/portal/session', rateLimit('portal_session', 40, 60_000), (req, res) => {
    const auth = req.headers.authorization || '';
    const tokenFromHeader = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const tokenFromQuery = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const rawToken = tokenFromHeader || tokenFromQuery;

    if (!rawToken || rawToken.length < 24) {
      return res.status(401).json({ error: 'A valid participant access token is required.' });
    }

    const tokenHash = hashToken(rawToken);
    const access = db
      .prepare('SELECT * FROM participant_access WHERE token_hash = ? AND is_active = 1')
      .get(tokenHash) as
      | { id: string; registration_id: string; event_id: string; is_test: number }
      | undefined;

    if (!access) {
      return res.status(403).json({ error: 'Access token is invalid or has been deactivated.' });
    }

    const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(access.registration_id) as RegistrationRecord | undefined;
    if (!reg || reg.status !== 'Payment Successful' || !reg.ticket_serial) {
      return res.status(403).json({ error: 'Paid registration could not be verified.' });
    }

    const event = getEventByIdOrSlug(access.event_id);
    if (!event) {
      return res.status(404).json({ error: 'Associated event not found.' });
    }

    db.prepare(`UPDATE participant_access SET last_accessed_at = datetime('now') WHERE id = ?`).run(access.id);

    const communityLinks = getActiveCommunityLinksForEvent(event.id, Boolean(access.is_test));
    const appBase = getAppBaseUrl(req);

    return res.json({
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
      community_links: communityLinks,
      share_registration_url: event.website_url || `${appBase}/?event=${encodeURIComponent(event.slug)}`,
      verify_url: `${appBase}/?view=verify&serial=${encodeURIComponent(reg.ticket_serial)}`,
    });
  });

  // Minimal public ticket verification (never exposes email, phone, payment ref, or access tokens)
  router.get('/tickets/verify/:serial', rateLimit('ticket_verify', 40, 60_000), (req, res) => {
    const serial = sanitizeText(req.params.serial, 40).toUpperCase();
    const row = db
      .prepare(`
        SELECT t.serial, t.participant_name, t.status, t.is_test, t.issued_at, e.title as event_title, e.date_range
        FROM ticket_serials t
        JOIN events e ON e.id = t.event_id
        WHERE UPPER(t.serial) = ?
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
      is_test: Boolean(row.is_test),
    });
  });

  // ===========================================================================
  // ADMIN AUTHENTICATION & FIRST-RUN CLAIM
  // ===========================================================================

  router.get('/admin/auth/status', (req, res) => {
    const adminCount = (db.prepare('SELECT COUNT(*) as c FROM admin_users').get() as { c: number }).c;
    const envPasscodeActive = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const verified = token ? verifyAdminToken(token) : null;

    res.json({
      initialized: adminCount > 0 || envPasscodeActive,
      env_passcode_active: envPasscodeActive,
      authenticated: Boolean(verified),
      admin: verified ? { email: verified.email, role: verified.role } : null,
    });
  });

  router.post('/admin/auth/setup', rateLimit('admin_auth', 10, 60_000), (req, res) => {
    if (process.env.ADMIN_PASSCODE?.trim()) {
      return res.status(403).json({ error: 'Admin access is governed by the configured server passcode.' });
    }
    const adminCount = (db.prepare('SELECT COUNT(*) as c FROM admin_users').get() as { c: number }).c;
    if (adminCount > 0) {
      return res.status(409).json({ error: 'Administrator account has already been claimed.' });
    }

    const name = sanitizeText(req.body.name, 100) || 'DZN Africa Admin';
    const email = sanitizeText(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Please provide a valid admin email address.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    }

    const { hash, salt } = hashPassword(password);
    const adminId = `adm_${crypto.randomUUID()}`;
    db.prepare(`
      INSERT INTO admin_users (id, email, name, role, password_hash, password_salt)
      VALUES (?, ?, ?, 'super_admin', ?, ?)
    `).run(adminId, email, name, hash, salt);

    recordAudit(email, 'admin_account_claimed', 'admin_users', adminId);

    const token = signAdminToken({ adminId, email, role: 'super_admin' });
    return res.status(201).json({ token, admin: { email, name, role: 'super_admin' } });
  });

  router.post('/admin/auth/login', rateLimit('admin_auth', 15, 60_000), (req, res) => {
    const email = sanitizeText(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode) {
      const a = Buffer.from(password);
      const b = Buffer.from(envPasscode);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        const actor = email || 'env-admin@dznafrica';
        const token = signAdminToken({ adminId: 'env_admin', email: actor, role: 'super_admin' });
        recordAudit(actor, 'admin_login_passcode', 'admin_session', null);
        return res.json({ token, admin: { email: actor, role: 'super_admin' } });
      }
    }

    const user = db.prepare('SELECT * FROM admin_users WHERE email = ?').get(email) as
      | { id: string; email: string; name: string; role: string; password_hash: string; password_salt: string }
      | undefined;

    if (!user || !verifyPassword(password, user.password_hash, user.password_salt)) {
      return res.status(401).json({ error: 'Invalid administrator credentials.' });
    }

    const token = signAdminToken({ adminId: user.id, email: user.email, role: user.role });
    recordAudit(user.email, 'admin_login', 'admin_session', user.id);
    return res.json({ token, admin: { email: user.email, name: user.name, role: user.role } });
  });

  // ===========================================================================
  // PROTECTED ADMIN ROUTES
  // ===========================================================================

  router.use('/admin', requireAdmin);

  // Overview Stats (Strictly excludes test-mode records from live totals!)
  router.get('/admin/overview', (_req, res) => {
    const testingMode = getSetting('testing_mode') === 'true';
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
      .all() as { currency: 'NGN' | 'USD'; total_amount: number; count: number }[];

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

    const testCounts = db
      .prepare('SELECT COUNT(*) as test_registrations FROM registrations WHERE is_test = 1')
      .get() as { test_registrations: number };

    res.json({
      testing_mode: testingMode,
      events: eventStats,
      registrations: regStats,
      revenue_by_currency: revenueRows,
      recent_registrations: recentRegistrations,
      email_stats: emailStats,
      test_counts: testCounts,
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
        ? req.body.accepted_currencies.filter((c: string) => c === 'NGN' || c === 'USD')
        : ['NGN', 'USD'];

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
        sanitizeText(req.body.description, 2000),
        sanitizeText(req.body.duration, 80) || '7 days',
        sanitizeText(req.body.date_range, 120) || 'Dates TBA',
        sanitizeText(req.body.time_label, 80) || '9 PM WAT',
        sanitizeText(req.body.timezone, 60) || 'WAT (UTC+1)',
        Math.max(0, Number(req.body.ngn_price) || 0),
        Math.max(0, Number(req.body.usd_price) || 0),
        JSON.stringify(currencies),
        sanitizeText(req.body.device_note, 400) || 'Participants can follow the training using either a smartphone or a PC. A PC is not compulsory.',
        JSON.stringify(Array.isArray(req.body.learning_outcomes) ? req.body.learning_outcomes : []),
        JSON.stringify(Array.isArray(req.body.schedule_items) ? req.body.schedule_items : []),
        JSON.stringify(Array.isArray(req.body.resources) ? req.body.resources : []),
        sanitizeText(req.body.instructions, 2000),
        sanitizeText(req.body.flyer_image_url, 500) || '/assets/aistudio/dzn_logo_3f0e2196.jpg',
        sanitizeText(req.body.website_url, 500),
        sanitizeText(req.body.support_email, 254),
        ['draft', 'published', 'archived'].includes(req.body.status) ? req.body.status : 'draft',
        req.body.registration_open === false ? 0 : 1,
        req.body.is_featured ? 1 : 0,
      );

      recordAudit(req.admin!.email, 'event_created', 'events', id, { title });
      const created = getEventByIdOrSlug(id);
      return res.status(201).json({ event: created });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create event.' });
    }
  });

  router.put('/admin/events/:id', (req: AuthenticatedRequest, res) => {
    const existing = getEventByIdOrSlug(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Event not found.' });

    const b = req.body as Partial<MasterclassEvent>;
    const currencies = Array.isArray(b.accepted_currencies) && b.accepted_currencies.length > 0
      ? b.accepted_currencies.filter((c) => c === 'NGN' || c === 'USD')
      : existing.accepted_currencies;

    if (b.is_featured) {
      db.prepare('UPDATE events SET is_featured = 0').run();
    }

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
      sanitizeText(b.description ?? existing.description, 2000),
      sanitizeText(b.duration ?? existing.duration, 80),
      sanitizeText(b.date_range ?? existing.date_range, 120),
      sanitizeText(b.time_label ?? existing.time_label, 80),
      sanitizeText(b.timezone ?? existing.timezone, 60),
      Math.max(0, Number(b.ngn_price ?? existing.ngn_price)),
      Math.max(0, Number(b.usd_price ?? existing.usd_price)),
      JSON.stringify(currencies),
      sanitizeText(b.device_note ?? existing.device_note, 400),
      JSON.stringify(Array.isArray(b.learning_outcomes) ? b.learning_outcomes : existing.learning_outcomes),
      JSON.stringify(Array.isArray(b.schedule_items) ? b.schedule_items : existing.schedule_items),
      JSON.stringify(Array.isArray(b.resources) ? b.resources : existing.resources),
      sanitizeText(b.instructions ?? existing.instructions, 2000),
      sanitizeText(b.flyer_image_url ?? existing.flyer_image_url, 500),
      sanitizeText(b.website_url ?? existing.website_url, 500),
      sanitizeText(b.support_email ?? existing.support_email, 254),
      b.status && ['draft', 'published', 'archived'].includes(b.status) ? b.status : existing.status,
      typeof b.registration_open === 'boolean' ? (b.registration_open ? 1 : 0) : existing.registration_open ? 1 : 0,
      typeof b.is_featured === 'boolean' ? (b.is_featured ? 1 : 0) : existing.is_featured ? 1 : 0,
      existing.id,
    );

    recordAudit(req.admin!.email, 'event_updated', 'events', existing.id, { title: b.title || existing.title });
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
    const includeTest = req.query.include_test === '1';

    let sql = `
      SELECT r.*, e.title as event_title, p.verification_source, p.environment, p.verified_at
      FROM registrations r
      JOIN events e ON e.id = r.event_id
      LEFT JOIN payment_transactions p ON p.registration_id = r.id
      WHERE 1=1
    `;
    const params: unknown[] = [];
    if (!includeTest) {
      sql += ' AND r.is_test = 0';
    }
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
      ? db.prepare('SELECT * FROM community_links WHERE event_id = ? ORDER BY display_order ASC, created_at ASC').all(eventId)
      : db.prepare('SELECT c.*, e.title as event_title FROM community_links c JOIN events e ON e.id = c.event_id ORDER BY c.display_order ASC, c.created_at ASC').all();
    res.json({ links: rows });
  });

  router.post('/admin/community-links', (req: AuthenticatedRequest, res) => {
    const eventId = sanitizeText(req.body.event_id, 100);
    const name = sanitizeText(req.body.name, 120);
    const platform = sanitizeText(req.body.platform, 60) || 'WhatsApp';
    const inviteUrl = sanitizeText(req.body.invite_url, 600);
    const status = ['Active', 'Nearly Full', 'Full', 'Inactive'].includes(req.body.status) ? req.body.status : 'Active';
    const displayOrder = Math.max(1, Number(req.body.display_order) || 1);
    const isTest = req.body.is_test ? 1 : 0;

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
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, eventId, name, platform, inviteUrl, status, displayOrder, isTest);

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
    const displayOrder = Math.max(1, Number(req.body.display_order ?? existing.display_order));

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

  // Email Settings, Logs, Resend, and Template Test
  router.get('/admin/emails', (req, res) => {
    const includeTest = req.query.include_test === '1';
    const settings = getEmailSettings();
    const logs = includeTest
      ? db.prepare('SELECT * FROM email_logs ORDER BY created_at DESC LIMIT 200').all()
      : db.prepare('SELECT * FROM email_logs WHERE is_test = 0 ORDER BY created_at DESC LIMIT 200').all();
    const pendingJobs = db
      .prepare(`
        SELECT j.*, r.full_name, r.email, r.status as registration_status
        FROM email_jobs j
        JOIN registrations r ON r.id = j.registration_id
        WHERE j.status = 'pending'
        ORDER BY j.scheduled_for ASC
        LIMIT 100
      `)
      .all();

    res.json({ settings, logs, pending_jobs: pendingJobs });
  });

  router.put('/admin/email-settings', (req: AuthenticatedRequest, res) => {
    const current = getEmailSettings();
    const delayMins = Number(req.body.reminder_delay_minutes ?? current.reminder_delay_minutes);
    const maxCount = Math.min(3, Math.max(1, Number(req.body.reminder_max_count ?? current.reminder_max_count)));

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
      sanitizeText(req.body.support_email ?? current.support_email, 254),
      sanitizeText(req.body.confirmation_subject ?? current.confirmation_subject, 200),
      sanitizeText(req.body.confirmation_intro ?? current.confirmation_intro, 600),
      req.body.reminder_enabled ? 1 : 0,
      Math.max(5, Math.min(1440, delayMins || 60)),
      maxCount,
      sanitizeText(req.body.reminder_subject ?? current.reminder_subject, 200),
      sanitizeText(req.body.reminder_intro ?? current.reminder_intro, 600),
    );

    recordAudit(req.admin!.email, 'email_settings_updated', 'email_settings', '1');
    return res.json({ settings: getEmailSettings() });
  });

  router.post('/admin/emails/resend-confirmation/:registrationId', async (req: AuthenticatedRequest, res) => {
    try {
      const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(req.params.registrationId) as RegistrationRecord | undefined;
      if (!reg) return res.status(404).json({ error: 'Registration not found.' });
      if (reg.status !== 'Payment Successful') {
        return res.status(400).json({ error: 'Only verified Payment Successful registrations can receive a purchase confirmation.' });
      }

      // Rotate a fresh portal access link if needed or reuse existing flow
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
        forceResend: true,
      });

      recordAudit(req.admin!.email, 'confirmation_email_resent', 'registrations', reg.id, result);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resend confirmation email.' });
    }
  });

  router.post('/admin/emails/test-template', async (req: AuthenticatedRequest, res) => {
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
      sanitizeText(req.body.recipient_emails ?? existing.recipient_emails, 500),
      sanitizeText(req.body.delivery_time_hhmm ?? existing.delivery_time_hhmm, 10) || '20:00',
      sanitizeText(req.body.timezone ?? existing.timezone, 60) || 'Africa/Lagos',
      req.body.event_id ? sanitizeText(req.body.event_id, 100) : null,
      existing.id,
    );

    recordAudit(req.admin!.email, 'report_schedule_updated', 'report_schedules', existing.id);
    return res.json({ schedule: db.prepare('SELECT * FROM report_schedules WHERE id = ?').get(existing.id) });
  });

  router.post('/admin/reports/run-now/:id', async (req: AuthenticatedRequest, res) => {
    const sched = db.prepare('SELECT * FROM report_schedules WHERE id = ?').get(req.params.id) as ReportSchedule | undefined;
    if (!sched) return res.status(404).json({ error: 'Schedule not found.' });
    const result = await runScheduledReport(sched);
    recordAudit(req.admin!.email, 'report_run_manual', 'report_runs', result.runId);
    return res.json(result);
  });

  router.get('/admin/exports/participants.csv', (req, res) => {
    const eventId = sanitizeText(req.query.event_id, 100);
    const includeTest = req.query.include_test === '1';

    let sql = `
      SELECT r.tx_ref, r.full_name, r.email, r.phone, r.currency, r.expected_amount,
             r.status, r.ticket_serial, r.created_at, r.confirmed_at, e.title as event_title, r.is_test
      FROM registrations r
      JOIN events e ON e.id = r.event_id
      WHERE 1=1
    `;
    const params: unknown[] = [];
    if (!includeTest) sql += ' AND r.is_test = 0';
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

  // ===========================================================================
  // WEBSITE TESTING MODE (Protected Admin Controls Only)
  // ===========================================================================

  router.post('/admin/testing/toggle', (req: AuthenticatedRequest, res) => {
    const enabled = Boolean(req.body.enabled);
    setSetting('testing_mode', enabled ? 'true' : 'false');
    recordAudit(req.admin!.email, 'testing_mode_toggled', 'app_settings', 'testing_mode', { enabled });
    res.json({ testing_mode: enabled });
  });

  router.get('/admin/testing/records', (_req, res) => {
    const registrations = db
      .prepare(`
        SELECT r.*, e.title as event_title
        FROM registrations r
        JOIN events e ON e.id = r.event_id
        WHERE r.is_test = 1
        ORDER BY r.created_at DESC
      `)
      .all();
    const emailLogs = db.prepare('SELECT * FROM email_logs WHERE is_test = 1 ORDER BY created_at DESC LIMIT 50').all();
    res.json({
      testing_mode: getSetting('testing_mode') === 'true',
      registrations,
      email_logs: emailLogs,
    });
  });

  router.post('/admin/testing/simulate', async (req: AuthenticatedRequest, res) => {
    try {
      const eventId = sanitizeText(req.body.event_id, 100) || getEvents(true)[0]?.id;
      const event = eventId ? getEventByIdOrSlug(eventId) : null;
      if (!event) return res.status(400).json({ error: 'No event available for test simulation.' });

      const fullName = sanitizeText(req.body.full_name, 140) || 'Adaeze Okafor (Test)';
      const email = sanitizeText(req.body.email, 254).toLowerCase() || `test.${Date.now()}@example.com`;
      const phone = sanitizeText(req.body.phone, 40) || '+2348012345678';
      const currency = req.body.currency === 'USD' ? 'USD' : 'NGN';
      const outcome = sanitizeText(req.body.outcome, 50) || 'Payment Successful';
      const expectedAmount = currency === 'NGN' ? event.ngn_price : event.usd_price;

      const regId = `reg_test_${crypto.randomUUID().slice(0, 10)}`;
      const txRef = `TEST-PSK-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      db.prepare(`
        INSERT INTO registrations (
          id, event_id, full_name, email, phone, currency, expected_amount,
          status, tx_ref, payment_gateway, is_test
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Checkout Initiated', ?, 'paystack', 1)
      `).run(regId, event.id, fullName, email, phone, currency, expectedAmount, txRef);

      db.prepare(`
        INSERT INTO payment_transactions (
          id, registration_id, event_id, tx_ref, payment_gateway, amount, currency,
          status, environment, is_test
        ) VALUES (?, ?, ?, ?, 'paystack', ?, ?, 'Checkout Initiated', 'test_mode', 1)
      `).run(`pay_test_${crypto.randomUUID().slice(0, 10)}`, regId, event.id, txRef, expectedAmount, currency);

      let portalToken: string | null = null;
      let ticketSerial: string | null = null;
      let emailResult: unknown = null;

      if (outcome === 'Payment Successful') {
        const promoted = promoteRegistrationToPaid({
          registrationId: regId,
          providerTransactionId: `TEST-TX-${Date.now()}`,
          paymentGateway: 'paystack',
          verificationSource: 'admin_website_testing_mode',
          environment: 'test_mode',
          rawPayload: { simulated: true, actor: req.admin!.email },
        });
        portalToken = promoted.rawAccessToken;
        ticketSerial = promoted.ticketSerial;

        const appBase = getAppBaseUrl(req);
        const portalUrl = portalToken
          ? `${appBase}/?view=portal&token=${encodeURIComponent(portalToken)}`
          : `${appBase}/?view=portal`;

        emailResult = await sendPurchaseConfirmationEmail({
          registrationId: regId,
          portalUrl,
        });
      } else if (
        outcome === 'Payment Pending' ||
        outcome === 'Payment Failed' ||
        outcome === 'Payment Cancelled' ||
        outcome === 'Payment Abandoned' ||
        outcome === 'Checkout Initiated'
      ) {
        updateRegistrationPaymentState({
          registrationId: regId,
          status: outcome,
          verificationSource: 'admin_website_testing_mode',
          rawPayload: { simulated: true },
        });
        // Also schedule an incomplete payment reminder job for testing
        const scheduledFor = new Date().toISOString().replace('T', ' ').slice(0, 19);
        db.prepare(`
          INSERT INTO email_jobs (id, registration_id, event_id, email_type, scheduled_for, status, is_test)
          VALUES (?, ?, ?, 'incomplete_payment_reminder', ?, 'pending', 1)
        `).run(`job_test_${crypto.randomUUID().slice(0, 10)}`, regId, event.id, scheduledFor);
      }

      recordAudit(req.admin!.email, 'testing_simulation_created', 'registrations', regId, { outcome, txRef });

      return res.status(201).json({
        registration: db.prepare('SELECT * FROM registrations WHERE id = ?').get(regId),
        ticket_serial: ticketSerial,
        portal_token: portalToken,
        email_result: emailResult,
      });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Simulation failed.' });
    }
  });

  // Transition an existing test registration (e.g. incomplete -> paid or trigger reminder)
  router.post('/admin/testing/transition/:id', async (req: AuthenticatedRequest, res) => {
    const reg = db.prepare('SELECT * FROM registrations WHERE id = ? AND is_test = 1').get(req.params.id) as RegistrationRecord | undefined;
    if (!reg) return res.status(404).json({ error: 'Test registration not found.' });

    const action = sanitizeText(req.body.action, 50);
    if (action === 'promote_paid') {
      const promoted = promoteRegistrationToPaid({
        registrationId: reg.id,
        providerTransactionId: `TEST-TX-${Date.now()}`,
        paymentGateway: 'paystack',
        verificationSource: 'admin_testing_transition',
        environment: 'test_mode',
        rawPayload: { simulated: true },
      });
      const appBase = getAppBaseUrl(req);
      const portalUrl = promoted.rawAccessToken
        ? `${appBase}/?view=portal&token=${encodeURIComponent(promoted.rawAccessToken)}`
        : `${appBase}/?view=portal`;
      const emailRes = await sendPurchaseConfirmationEmail({ registrationId: reg.id, portalUrl });
      return res.json({
        status: 'Payment Successful',
        ticket_serial: promoted.ticketSerial,
        portal_token: promoted.rawAccessToken,
        email_result: emailRes,
      });
    }

    if (action === 'trigger_reminder') {
      const out = await sendIncompletePaymentReminderEmail({ registrationId: reg.id });
      return res.json(out);
    }

    if (action === 'run_scheduler_now') {
      await processDueJobs();
      return res.json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown test transition action.' });
  });

  router.post('/admin/testing/reset', (req: AuthenticatedRequest, res) => {
    const resetTx = db.transaction(() => {
      db.prepare('DELETE FROM email_jobs WHERE is_test = 1').run();
      db.prepare('DELETE FROM email_logs WHERE is_test = 1').run();
      db.prepare('DELETE FROM community_links WHERE is_test = 1').run();
      db.prepare('DELETE FROM participant_access WHERE is_test = 1').run();
      db.prepare('DELETE FROM ticket_serials WHERE is_test = 1').run();
      db.prepare('DELETE FROM payment_transactions WHERE is_test = 1').run();
      db.prepare('DELETE FROM registrations WHERE is_test = 1').run();
    });
    resetTx();
    recordAudit(req.admin!.email, 'testing_data_reset', 'system', null);
    return res.json({ reset: true });
  });

  return router;
}
