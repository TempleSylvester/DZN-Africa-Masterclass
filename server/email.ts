import crypto from 'crypto';
import { db, getActiveCommunityLinksForEvent, getEmailSettings, getEventByIdOrSlug } from './db.ts';
import { formatCurrencyAmount } from '../shared/currencies.ts';
import type { EmailSettings, MasterclassEvent, RegistrationRecord } from './types.ts';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getAppBaseUrl(): string {
  return (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

function formatAmount(amount: number, currency: string): string {
  return formatCurrencyAmount(amount, currency);
}

function extractTokenFromPortalUrl(portalUrl: string): string {
  try {
    const u = new URL(portalUrl);
    return (u.searchParams.get('token') || '').trim();
  } catch {
    return '';
  }
}

export function getBrevoConfig(fallbackSenderName?: string): {
  apiKey: string;
  senderEmail: string;
  senderName: string;
  configured: boolean;
} {
  const apiKey = process.env.BREVO_API_KEY?.trim() || '';
  const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim() || '';
  const senderName = process.env.BREVO_SENDER_NAME?.trim() || fallbackSenderName?.trim() || 'DZN Africa';
  return {
    apiKey,
    senderEmail,
    senderName,
    configured: Boolean(apiKey && senderEmail),
  };
}

export function buildConfirmationEmailHtml(params: {
  reg: RegistrationRecord;
  event: MasterclassEvent;
  settings: EmailSettings;
  portalUrl: string;
  accessCode?: string;
}): string {
  const { reg, event, settings, portalUrl } = params;
  const appUrl = getAppBaseUrl();
  const logoUrl = `${appUrl}/assets/aistudio/dzn_logo_3f0e2196.jpg`;
  const supportEmail = settings.support_email || event.support_email;
  const accessCode = params.accessCode?.trim() || extractTokenFromPortalUrl(portalUrl);
  const activeLinks = getActiveCommunityLinksForEvent(event.id, Boolean(reg.is_test));

  const communityHtml = activeLinks.length
    ? activeLinks
        .map(
          (l) =>
            `<li style="margin:6px 0;"><strong style="color:#100900;">${escapeHtml(l.name)}</strong> (${escapeHtml(l.platform)}) — <a href="${escapeHtml(l.invite_url)}" style="color:#845522;font-weight:600;">Join Community</a></li>`
        )
        .join('')
    : '<li style="margin:6px 0;color:#291B0A;">Open your Participant Portal to view community invitation links as soon as published by the organizer.</li>';

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#FAF7F2;font-family:'DM Sans',Arial,sans-serif;color:#100900;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#FFFFFF;border:1px solid #E5D9C5;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background:#100900;padding:28px 32px;">
              <img src="${escapeHtml(logoUrl)}" alt="DZN Africa" width="140" style="display:block;height:auto;border-radius:8px;" />
              <p style="margin:18px 0 4px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#F5A623;font-weight:700;">Payment Verified &amp; Confirmed</p>
              <h1 style="margin:0;font-size:24px;line-height:1.3;color:#F1E5D2;">${escapeHtml(event.title)}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Hello <strong>${escapeHtml(reg.full_name)}</strong>,</p>
              <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#291B0A;">${escapeHtml(settings.confirmation_intro)}</p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F1E5D2;border-radius:12px;padding:20px;margin-bottom:24px;">
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#845522;">Attendance Ticket ID</td>
                  <td align="right" style="padding:6px 0;font-family:monospace;font-size:15px;font-weight:700;color:#100900;">${escapeHtml(reg.ticket_serial || '')}</td>
                </tr>
                ${
                  accessCode
                    ? `<tr>
                  <td style="padding:6px 0;font-size:13px;color:#845522;">Class Portal Access Code</td>
                  <td align="right" style="padding:6px 0;font-family:monospace;font-size:12px;font-weight:700;color:#100900;word-break:break-all;">${escapeHtml(accessCode)}</td>
                </tr>`
                    : ''
                }
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#845522;">Amount Paid</td>
                  <td align="right" style="padding:6px 0;font-size:14px;font-weight:700;color:#100900;">${escapeHtml(formatAmount(reg.expected_amount, reg.currency))}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#845522;">Transaction Reference</td>
                  <td align="right" style="padding:6px 0;font-family:monospace;font-size:13px;color:#291B0A;">${escapeHtml(reg.tx_ref)}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#845522;">Dates &amp; Schedule</td>
                  <td align="right" style="padding:6px 0;font-size:14px;color:#100900;">${escapeHtml(event.date_range)} · ${escapeHtml(event.duration)} · ${escapeHtml(event.time_label)}</td>
                </tr>
              </table>

              <div style="text-align:center;margin:28px 0 14px;">
                <a href="${escapeHtml(portalUrl)}" style="display:inline-block;background:#F5A623;color:#100900;text-decoration:none;font-weight:700;font-size:15px;padding:14px 28px;border-radius:10px;">Open Your Class Portal</a>
              </div>
              ${
                accessCode
                  ? `<p style="margin:0 0 24px;text-align:center;font-size:12px;color:#845522;">
                Or copy your personal access code above and paste it on the Class Portal page anytime. Keep this code private.
              </p>`
                  : ''
              }

              <h2 style="margin:24px 0 10px;font-size:16px;color:#100900;">Next Steps &amp; Community Access</h2>
              <ul style="margin:0 0 20px;padding-left:18px;font-size:14px;line-height:1.6;color:#291B0A;">
                <li style="margin:6px 0;">Generate and download your personalized Attendance Ticket inside your portal.</li>
                ${communityHtml}
              </ul>

              ${supportEmail ? `<p style="margin:20px 0 0;font-size:13px;color:#845522;">Need help? Contact support at <a href="mailto:${escapeHtml(supportEmail)}" style="color:#100900;font-weight:600;">${escapeHtml(supportEmail)}</a>.</p>` : ''}
            </td>
          </tr>
          <tr>
            <td style="background:#FAF7F2;padding:18px 32px;border-top:1px solid #E5D9C5;font-size:12px;color:#845522;">
              DZN Africa Masterclass Platform · Transactional Purchase Receipt
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildConfirmationEmailText(params: {
  reg: RegistrationRecord;
  event: MasterclassEvent;
  settings: EmailSettings;
  portalUrl: string;
  accessCode?: string;
}): string {
  const { reg, event, settings, portalUrl } = params;
  const accessCode = params.accessCode?.trim() || extractTokenFromPortalUrl(portalUrl);
  const supportEmail = settings.support_email || event.support_email;
  const lines = [
    `DZN Africa — Payment Verified & Confirmed`,
    `${event.title}`,
    ``,
    `Hello ${reg.full_name},`,
    settings.confirmation_intro,
    ``,
    `Ticket ID: ${reg.ticket_serial || ''}`,
    ...(accessCode ? [`Class Portal Access Code: ${accessCode}`] : []),
    `Amount Paid: ${formatAmount(reg.expected_amount, reg.currency)}`,
    `Transaction Reference: ${reg.tx_ref}`,
    `Schedule: ${event.date_range} | ${event.duration} | ${event.time_label}`,
    ``,
    `Open Your Class Portal: ${portalUrl}`,
    ...(accessCode ? [`Keep your access code private. You can paste it on the Class Portal page anytime.`] : []),
    ...(supportEmail ? [`Need help? Contact ${supportEmail}`] : []),
  ];
  return lines.join('\n');
}

export function buildIncompleteReminderEmailHtml(params: {
  reg: RegistrationRecord;
  event: MasterclassEvent;
  settings: EmailSettings;
  resumeUrl: string;
}): string {
  const { reg, event, settings, resumeUrl } = params;
  const appUrl = getAppBaseUrl();
  const logoUrl = `${appUrl}/assets/aistudio/dzn_logo_3f0e2196.jpg`;
  const supportEmail = settings.support_email || event.support_email;

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#FAF7F2;font-family:'DM Sans',Arial,sans-serif;color:#100900;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#FFFFFF;border:1px solid #E5D9C5;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background:#100900;padding:28px 32px;">
              <img src="${escapeHtml(logoUrl)}" alt="DZN Africa" width="140" style="display:block;height:auto;border-radius:8px;" />
              <p style="margin:18px 0 4px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#F5A623;font-weight:700;">Registration Incomplete</p>
              <h1 style="margin:0;font-size:22px;line-height:1.3;color:#F1E5D2;">${escapeHtml(event.title)}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Hello <strong>${escapeHtml(reg.full_name)}</strong>,</p>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#291B0A;">${escapeHtml(settings.reminder_intro)}</p>
              <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#845522;"><strong>Important:</strong> Payment has not been confirmed yet, and no ticket serial or paid seat has been issued.</p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#FAF7F2;border:1px solid #E5D9C5;border-radius:12px;padding:18px;margin-bottom:24px;">
                <tr>
                  <td style="padding:4px 0;font-size:13px;color:#845522;">Event</td>
                  <td align="right" style="padding:4px 0;font-size:14px;font-weight:600;color:#100900;">${escapeHtml(event.title)}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;font-size:13px;color:#845522;">Schedule</td>
                  <td align="right" style="padding:4px 0;font-size:14px;color:#100900;">${escapeHtml(event.date_range)} · ${escapeHtml(event.time_label)}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;font-size:13px;color:#845522;">Selected Fee</td>
                  <td align="right" style="padding:4px 0;font-size:14px;font-weight:700;color:#100900;">${escapeHtml(formatAmount(reg.expected_amount, reg.currency))}</td>
                </tr>
              </table>

              <div style="text-align:center;margin:28px 0;">
                <a href="${escapeHtml(resumeUrl)}" style="display:inline-block;background:#100900;color:#F5A623;text-decoration:none;font-weight:700;font-size:15px;padding:14px 28px;border-radius:10px;">Resume Checkout</a>
              </div>

              ${supportEmail ? `<p style="margin:20px 0 0;font-size:13px;color:#845522;">Having trouble with payment? Reply or contact <a href="mailto:${escapeHtml(supportEmail)}" style="color:#100900;font-weight:600;">${escapeHtml(supportEmail)}</a>.</p>` : ''}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildIncompleteReminderEmailText(params: {
  reg: RegistrationRecord;
  event: MasterclassEvent;
  settings: EmailSettings;
  resumeUrl: string;
}): string {
  const { reg, event, settings, resumeUrl } = params;
  return [
    `DZN Africa — Registration Incomplete`,
    `${event.title}`,
    ``,
    `Hello ${reg.full_name},`,
    settings.reminder_intro,
    ``,
    `Note: Payment has not been confirmed yet and no ticket has been issued.`,
    `Schedule: ${event.date_range} | ${event.time_label}`,
    `Selected Fee: ${formatAmount(reg.expected_amount, reg.currency)}`,
    ``,
    `Resume Checkout: ${resumeUrl}`,
  ].join('\n');
}

export async function sendViaBrevo(params: {
  to: Array<{ email: string; name?: string }>;
  subject: string;
  htmlContent: string;
  textContent: string;
  senderNameOverride?: string;
  isTest: boolean;
}): Promise<{ ok: boolean; messageId: string | null; status: string; error: string | null }> {
  // In Testing Mode, record safely without dispatching live customer mail
  if (params.isTest) {
    return {
      ok: true,
      messageId: `test_msg_${crypto.randomUUID().slice(0, 12)}`,
      status: 'simulated_test',
      error: null,
    };
  }

  const brevo = getBrevoConfig(params.senderNameOverride);
  if (!brevo.apiKey || !brevo.senderEmail) {
    const missing = !brevo.apiKey ? 'BREVO_API_KEY' : 'BREVO_SENDER_EMAIL';
    console.warn(`[Brevo Email] Skipping send: ${missing} is not configured in server environment variables.`);
    return {
      ok: false,
      messageId: null,
      status: 'provider_not_configured',
      error: `${missing} is not configured in server environment variables.`,
    };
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
        sender: {
          name: brevo.senderName,
          email: brevo.senderEmail,
        },
        to: params.to.map((r) => ({
          email: r.email,
          name: r.name || r.email,
        })),
        subject: params.subject,
        htmlContent: params.htmlContent,
        textContent: params.textContent,
      }),
    });

    const rawBody = await res.text();
    let json: { messageId?: string; message?: string; code?: string } = {};
    try {
      json = rawBody ? (JSON.parse(rawBody) as { messageId?: string; message?: string; code?: string }) : {};
    } catch {
      json = {};
    }

    if (!res.ok) {
      const errorMsg = json.message || rawBody.slice(0, 240) || `Brevo returned HTTP ${res.status}`;
      console.error(`[Brevo Email Error] HTTP ${res.status}:`, errorMsg);
      return {
        ok: false,
        messageId: null,
        status: res.status === 429 ? 'rate_limited' : 'failed',
        error: errorMsg,
      };
    }

    return {
      ok: true,
      messageId: json.messageId || null,
      status: 'accepted_by_provider',
      error: null,
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Network error sending via Brevo';
    console.error('[Brevo Email Exception]:', errorMsg);
    return {
      ok: false,
      messageId: null,
      status: 'failed',
      error: errorMsg,
    };
  }
}

export async function sendPurchaseConfirmationEmail(params: {
  registrationId: string;
  portalUrl?: string;
  forceSend?: boolean;
}): Promise<{ sent: boolean; status: string; logId: string; error?: string | null }> {
  const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(params.registrationId) as RegistrationRecord | undefined;
  if (!reg) {
    throw new Error('Registration not found');
  }
  if (reg.status !== 'Payment Successful' || !reg.ticket_serial) {
    throw new Error('Purchase confirmation email can only be sent after verified Payment Successful.');
  }

  if (!params.forceSend) {
    const existing = db
      .prepare(`
        SELECT id, provider_status FROM email_logs
        WHERE registration_id = ? AND email_type = 'purchase_confirmation'
          AND provider_status IN ('accepted_by_provider', 'delivered', 'simulated_test')
        LIMIT 1
      `)
      .get(reg.id) as { id: string; provider_status: string } | undefined;

    if (existing) {
      return { sent: false, status: 'already_sent_idempotent', logId: existing.id };
    }
  }

  const event = getEventByIdOrSlug(reg.event_id);
  if (!event) throw new Error('Event not found');
  const settings = getEmailSettings();

  const portalUrl = params.portalUrl || `${getAppBaseUrl()}/?view=portal`;
  const htmlContent = buildConfirmationEmailHtml({ reg, event, settings, portalUrl });
  const textContent = buildConfirmationEmailText({ reg, event, settings, portalUrl });

  const delivery = await sendViaBrevo({
    to: [{ email: reg.email, name: reg.full_name }],
    subject: `${settings.confirmation_subject} — ${event.title}`,
    htmlContent,
    textContent,
    senderNameOverride: settings.sender_name,
    isTest: Boolean(reg.is_test),
  });

  const logId = `eml_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO email_logs (
      id, registration_id, event_id, recipient_email, email_type, tx_ref,
      sent_at, provider_message_id, provider_status, failure_reason, is_test
    ) VALUES (?, ?, ?, ?, 'purchase_confirmation', ?, datetime('now'), ?, ?, ?, ?)
  `).run(
    logId,
    reg.id,
    reg.event_id,
    reg.email,
    reg.tx_ref,
    delivery.messageId,
    delivery.status,
    delivery.error,
    reg.is_test,
  );

  return { sent: delivery.ok, status: delivery.status, logId, error: delivery.error };
}

export async function sendIncompletePaymentReminderEmail(params: {
  registrationId: string;
  jobId?: string;
}): Promise<{ sent: boolean; status: string; reason?: string }> {
  // Re-fetch latest registration state directly from DB (critical safety logic)
  const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(params.registrationId) as RegistrationRecord | undefined;
  if (!reg) {
    return { sent: false, status: 'skipped', reason: 'Registration not found' };
  }

  const settings = getEmailSettings();
  if (!settings.reminder_enabled) {
    return { sent: false, status: 'skipped', reason: 'Incomplete payment reminders are disabled' };
  }

  if (reg.status === 'Payment Successful' || reg.confirmed_at || reg.ticket_serial) {
    return { sent: false, status: 'cancelled', reason: 'Payment already confirmed' };
  }

  if (reg.status === 'Payment Cancelled' || reg.status === 'Refunded') {
    return { sent: false, status: 'cancelled', reason: `Registration status is ${reg.status}` };
  }

  const confirmedEmail = db
    .prepare(`SELECT id FROM email_logs WHERE registration_id = ? AND email_type = 'purchase_confirmation' AND provider_status IN ('accepted_by_provider','delivered','simulated_test') LIMIT 1`)
    .get(reg.id);
  if (confirmedEmail) {
    return { sent: false, status: 'cancelled', reason: 'Confirmation email already sent' };
  }

  if (reg.reminder_count >= settings.reminder_max_count) {
    return { sent: false, status: 'skipped', reason: 'Maximum reminder count already reached' };
  }

  const event = getEventByIdOrSlug(reg.event_id);
  if (!event) {
    return { sent: false, status: 'skipped', reason: 'Event not found' };
  }

  const resumeUrl = `${getAppBaseUrl()}/?event=${encodeURIComponent(event.slug)}&resume=${encodeURIComponent(reg.tx_ref)}#register`;
  const htmlContent = buildIncompleteReminderEmailHtml({ reg, event, settings, resumeUrl });
  const textContent = buildIncompleteReminderEmailText({ reg, event, settings, resumeUrl });

  const delivery = await sendViaBrevo({
    to: [{ email: reg.email, name: reg.full_name }],
    subject: settings.reminder_subject || 'Need Help Completing Your Masterclass Registration?',
    htmlContent,
    textContent,
    senderNameOverride: settings.sender_name,
    isTest: Boolean(reg.is_test),
  });

  const logId = `eml_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO email_logs (
      id, registration_id, event_id, recipient_email, email_type, tx_ref,
      sent_at, provider_message_id, provider_status, failure_reason, is_test
    ) VALUES (?, ?, ?, ?, 'incomplete_payment_reminder', ?, datetime('now'), ?, ?, ?, ?)
  `).run(
    logId,
    reg.id,
    reg.event_id,
    reg.email,
    reg.tx_ref,
    delivery.messageId,
    delivery.status,
    delivery.error,
    reg.is_test,
  );

  if (delivery.ok) {
    db.prepare(`
      UPDATE registrations
      SET reminder_count = reminder_count + 1,
          last_reminder_at = datetime('now'),
          updated_at = datetime('now')
      WHERE id = ?
    `).run(reg.id);
  }

  if (params.jobId) {
    db.prepare(`
      UPDATE email_jobs
      SET status = ?, attempts = attempts + 1, last_error = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(delivery.ok ? 'sent' : 'failed', delivery.error, params.jobId);
  }

  return { sent: delivery.ok, status: delivery.status, reason: delivery.error || undefined };
}

export async function sendScheduledReportEmail(params: {
  recipients: string[];
  subject: string;
  html: string;
}): Promise<{ ok: boolean; messageId: string | null; status: string; error: string | null }> {
  const settings = getEmailSettings();
  const textContent = params.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return sendViaBrevo({
    to: params.recipients.map((email) => ({ email })),
    subject: params.subject,
    htmlContent: params.html,
    textContent,
    senderNameOverride: settings.sender_name,
    isTest: false,
  });
}

export async function sendTestTemplatePreview(params: {
  recipientEmail: string;
  templateType: 'purchase_confirmation' | 'incomplete_payment_reminder';
  eventId: string;
}): Promise<{ ok: boolean; status: string; error: string | null; logId: string }> {
  const event = getEventByIdOrSlug(params.eventId);
  if (!event) throw new Error('Event not found');
  const settings = getEmailSettings();
  const dummyReg: RegistrationRecord = {
    id: 'test_template_preview',
    event_id: event.id,
    full_name: 'Sample Participant',
    email: params.recipientEmail,
    phone: '+2348000000000',
    currency: 'NGN',
    expected_amount: event.ngn_price,
    status: params.templateType === 'purchase_confirmation' ? 'Payment Successful' : 'Checkout Initiated',
    tx_ref: 'TEST-REF-PREVIEW',
    payment_gateway: 'paystack',
    provider_transaction_id: 'TEST-PSK-0001',
    paystack_access_code: null,
    checkout_url: null,
    ticket_serial: params.templateType === 'purchase_confirmation' ? 'TEST-MC-2027-0001' : null,
    is_test: 1,
    reminder_count: 0,
    last_reminder_at: null,
    confirmed_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const appUrl = getAppBaseUrl();
  const htmlContent =
    params.templateType === 'purchase_confirmation'
      ? buildConfirmationEmailHtml({
          reg: dummyReg,
          event,
          settings,
          portalUrl: `${appUrl}/?view=portal`,
          accessCode: 'TEST-SAMPLE-ACCESS-CODE',
        })
      : buildIncompleteReminderEmailHtml({ reg: dummyReg, event, settings, resumeUrl: `${appUrl}/#register` });

  const textContent =
    params.templateType === 'purchase_confirmation'
      ? buildConfirmationEmailText({
          reg: dummyReg,
          event,
          settings,
          portalUrl: `${appUrl}/?view=portal`,
          accessCode: 'TEST-SAMPLE-ACCESS-CODE',
        })
      : buildIncompleteReminderEmailText({ reg: dummyReg, event, settings, resumeUrl: `${appUrl}/#register` });

  const subject =
    params.templateType === 'purchase_confirmation'
      ? `[TEST] ${settings.confirmation_subject}`
      : `[TEST] ${settings.reminder_subject}`;

  const brevo = getBrevoConfig(settings.sender_name);
  const delivery = await sendViaBrevo({
    to: [{ email: params.recipientEmail, name: 'Sample Participant' }],
    subject,
    htmlContent,
    textContent,
    senderNameOverride: settings.sender_name,
    isTest: !brevo.configured,
  });

  const logId = `eml_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO email_logs (
      id, registration_id, event_id, recipient_email, email_type, tx_ref,
      sent_at, provider_message_id, provider_status, failure_reason, is_test
    ) VALUES (?, NULL, ?, ?, 'test_template', 'TEST-REF-PREVIEW', datetime('now'), ?, ?, ?, 1)
  `).run(logId, event.id, params.recipientEmail, delivery.messageId, delivery.status, delivery.error);

  return { ok: delivery.ok, status: delivery.status, error: delivery.error, logId };
}

export async function sendAdminRecoveryCodeEmail(params: {
  recipientEmail: string;
  code: string;
  targetType: 'primary' | 'backup';
}): Promise<{ ok: boolean; status: string; error: string | null; logId: string }> {
  const settings = getEmailSettings();
  const appUrl = getAppBaseUrl();
  const logoUrl = `${appUrl}/assets/aistudio/dzn_logo_3f0e2196.jpg`;

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#FAF7F2;font-family:'DM Sans',Arial,sans-serif;color:#100900;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;width:100%;background:#FFFFFF;border:1px solid #E5D9C5;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background:#100900;padding:24px 32px;">
              <img src="${escapeHtml(logoUrl)}" alt="DZN Africa" width="130" style="display:block;height:auto;border-radius:8px;" />
              <p style="margin:16px 0 4px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#F5A623;font-weight:700;">Administrator Passcode Recovery</p>
              <h1 style="margin:0;font-size:21px;line-height:1.3;color:#F1E5D2;">Your 6-Digit Verification Code</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#291B0A;">
                A passcode recovery request was submitted for the DZN Africa Admin Console using your designated ${params.targetType === 'backup' ? 'backup' : 'primary'} administrator email address.
              </p>
              <div style="background:#FAF7F2;border:1px solid #E5D9C5;border-radius:12px;padding:20px;text-align:center;margin:20px 0;">
                <p style="margin:0 0 6px;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#845522;font-weight:700;">Recovery Code</p>
                <p style="margin:0;font-family:monospace;font-size:32px;letter-spacing:0.25em;font-weight:800;color:#100900;">${escapeHtml(params.code)}</p>
              </div>
              <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#291B0A;">
                This code expires in <strong>15 minutes</strong>. Enter it on the Admin Sign In screen to set a new passcode.
              </p>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#845522;">
                If you did not request this recovery code, you can safely ignore this message—your existing credentials remain unchanged.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textContent = [
    `DZN Africa Admin Passcode Recovery`,
    ``,
    `Your 6-Digit Verification Code: ${params.code}`,
    `This code expires in 15 minutes. Enter it on the Admin Sign In screen to set a new passcode.`,
    `If you did not request this recovery code, you can safely ignore this message.`,
  ].join('\n');

  const delivery = await sendViaBrevo({
    to: [{ email: params.recipientEmail, name: 'DZN Africa Administrator' }],
    subject: 'DZN Africa Admin Passcode Recovery Code',
    htmlContent,
    textContent,
    senderNameOverride: settings.sender_name,
    isTest: false,
  });

  const logId = `eml_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO email_logs (
      id, registration_id, event_id, recipient_email, email_type, tx_ref,
      sent_at, provider_message_id, provider_status, failure_reason, is_test
    ) VALUES (?, NULL, NULL, ?, 'admin_passcode_recovery', NULL, datetime('now'), ?, ?, ?, 0)
  `).run(logId, params.recipientEmail, delivery.messageId, delivery.status, delivery.error);

  return { ok: delivery.ok, status: delivery.status, error: delivery.error, logId };
}
