import crypto from 'crypto';
import { db, getEventByIdOrSlug } from './db.ts';
import { sendIncompletePaymentReminderEmail, sendScheduledReportEmail } from './email.ts';
import { redactSensitiveForLog } from './security.ts';
import { PAYSTACK_CURRENCY_CODES, formatCurrencyAmount } from '../shared/currencies.ts';
import type { ReportSchedule } from './types.ts';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildSalesReportSummary(eventId: string | null) {
  const whereClause = eventId ? 'WHERE is_test = 0 AND event_id = ?' : 'WHERE is_test = 0';
  const args = eventId ? [eventId] : [];

  const totals = db
    .prepare(`
      SELECT
        COUNT(*) as total_registrations,
        SUM(CASE WHEN status = 'Payment Successful' THEN 1 ELSE 0 END) as paid_count,
        SUM(CASE WHEN status IN ('Registration Started', 'Checkout Initiated', 'Payment Pending') THEN 1 ELSE 0 END) as pending_count,
        SUM(CASE WHEN status IN ('Payment Failed', 'Payment Cancelled', 'Payment Abandoned') THEN 1 ELSE 0 END) as failed_cancelled_abandoned_count,
        SUM(CASE WHEN status = 'Refunded' THEN 1 ELSE 0 END) as refunded_count
      FROM registrations
      ${whereClause}
    `)
    .get(...args) as Record<string, number>;

  const revenueRows = db
    .prepare(`
      SELECT currency, SUM(expected_amount) as total_amount, COUNT(*) as count
      FROM registrations
      ${whereClause} AND status = 'Payment Successful'
      GROUP BY currency
    `)
    .all(...args) as { currency: string; total_amount: number; count: number }[];

  const revenueByCurrency: Record<string, { total: number; count: number }> = {};
  for (const row of revenueRows) {
    revenueByCurrency[row.currency] = { total: row.total_amount || 0, count: row.count || 0 };
  }

  return {
    generated_at: new Date().toISOString(),
    event_id: eventId,
    event_title: eventId ? getEventByIdOrSlug(eventId)?.title || eventId : 'All Events (Aggregate)',
    total_registrations: totals.total_registrations || 0,
    paid_count: totals.paid_count || 0,
    pending_count: totals.pending_count || 0,
    failed_cancelled_abandoned_count: totals.failed_cancelled_abandoned_count || 0,
    refunded_count: totals.refunded_count || 0,
    revenue_by_currency: revenueByCurrency,
  };
}

export async function runScheduledReport(schedule: ReportSchedule) {
  const summary = buildSalesReportSummary(schedule.event_id);
  const recipients = schedule.recipient_emails
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);

  let status = 'recorded_no_recipients';
  if (recipients.length > 0) {
    const activeCurrencyCodes = Object.keys(summary.revenue_by_currency);
    const currencyList = activeCurrencyCodes.length > 0 ? activeCurrencyCodes : [...PAYSTACK_CURRENCY_CODES];
    const currencyRowsHtml = currencyList
      .map((code) => {
        const entry = summary.revenue_by_currency[code];
        const formatted = entry
          ? `${formatCurrencyAmount(entry.total, code)} (${entry.count} paid)`
          : `${formatCurrencyAmount(0, code)} (0 paid)`;
        return `<tr><td>${escapeHtml(code)} Revenue</td><td align="right"><strong>${escapeHtml(formatted)}</strong></td></tr>`;
      })
      .join('\n          ');

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;background:#FAF7F2;color:#100900;">
        <h2 style="margin:0 0 8px;">DZN Africa Sales &amp; Registration Report</h2>
        <p style="margin:0 0 18px;color:#845522;">${escapeHtml(summary.event_title)} · Frequency: ${escapeHtml(schedule.frequency)} · Timezone: ${escapeHtml(schedule.timezone)}</p>
        <table width="100%" cellspacing="0" cellpadding="8" style="background:#FFFFFF;border:1px solid #E5D9C5;border-radius:8px;">
          <tr><td>Total Live Registrations</td><td align="right"><strong>${summary.total_registrations}</strong></td></tr>
          <tr><td>Successful / Paid</td><td align="right"><strong>${summary.paid_count}</strong></td></tr>
          <tr><td>Pending / Initiated</td><td align="right"><strong>${summary.pending_count}</strong></td></tr>
          <tr><td>Failed / Cancelled / Abandoned</td><td align="right"><strong>${summary.failed_cancelled_abandoned_count}</strong></td></tr>
          <tr><td>Refunded</td><td align="right"><strong>${summary.refunded_count}</strong></td></tr>
          ${currencyRowsHtml}
        </table>
        <p style="margin-top:16px;font-size:12px;color:#845522;">Test-mode records are excluded from live revenue figures. Currencies are reported separately without unverified conversion.</p>
      </div>
    `;

    const res = await sendScheduledReportEmail({
      recipients,
      subject: `DZN Africa ${schedule.frequency.toUpperCase()} Report — ${summary.event_title}`,
      html,
    });
    status = res.status;

    db.prepare(`
      INSERT INTO email_logs (id, event_id, recipient_email, email_type, sent_at, provider_message_id, provider_status, failure_reason, is_test)
      VALUES (?, ?, ?, 'scheduled_report', datetime('now'), ?, ?, ?, 0)
    `).run(`eml_${crypto.randomUUID()}`, schedule.event_id, recipients.join(', '), res.messageId, res.status, res.error);
  }

  const runId = `reprun_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO report_runs (id, schedule_id, event_id, summary_json, delivered_to, status)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(runId, schedule.id, schedule.event_id, JSON.stringify(summary), recipients.join(', '), status);

  db.prepare(`UPDATE report_schedules SET last_run_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(
    schedule.id,
  );

  return { runId, summary, status };
}

function getTimeInZone(timezone: string): { dateKey: string; hhmm: string; dayOfWeek: number; dayOfMonth: number } {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const dateKey = `${parts.year}-${parts.month}-${parts.day}`;
  const hhmm = `${parts.hour}:${parts.minute}`;
  const zoned = new Date(now.toLocaleString('en-US', { timeZone: timezone || 'Africa/Lagos' }));
  return { dateKey, hhmm, dayOfWeek: zoned.getDay(), dayOfMonth: zoned.getDate() };
}

export async function processDueJobs() {
  // 1. Mark stale initiated checkouts (> 24h) as Payment Abandoned
  db.prepare(`
    UPDATE registrations
    SET status = 'Payment Abandoned', updated_at = datetime('now')
    WHERE status IN ('Registration Started', 'Checkout Initiated', 'Payment Pending')
      AND datetime(created_at) <= datetime('now', '-24 hours')
  `).run();

  // 2. Process due incomplete-payment reminder jobs
  const dueJobs = db
    .prepare(`
      SELECT id, registration_id
      FROM email_jobs
      WHERE status = 'pending'
        AND datetime(scheduled_for) <= datetime('now')
      LIMIT 20
    `)
    .all() as { id: string; registration_id: string }[];

  for (const job of dueJobs) {
    const res = await sendIncompletePaymentReminderEmail({
      registrationId: job.registration_id,
      jobId: job.id,
    });
    if (!res.sent && (res.status === 'cancelled' || res.status === 'skipped')) {
      db.prepare(`
        UPDATE email_jobs
        SET status = ?, last_error = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(res.status, res.reason || null, job.id);
    }
  }

  // 3. Process due scheduled sales reports
  const schedules = db.prepare('SELECT * FROM report_schedules WHERE enabled = 1').all() as ReportSchedule[];
  for (const sched of schedules) {
    try {
      const { dateKey, hhmm, dayOfWeek, dayOfMonth } = getTimeInZone(sched.timezone);
      if (hhmm < sched.delivery_time_hhmm) continue;
      if (sched.frequency === 'weekly' && dayOfWeek !== 1) continue;
      if (sched.frequency === 'monthly' && dayOfMonth !== 1) continue;

      if (sched.last_run_at) {
        const lastDate = sched.last_run_at.slice(0, 10);
        if (lastDate === dateKey) continue;
      }
      await runScheduledReport(sched);
    } catch {
      // Ignore individual schedule error so other jobs proceed
    }
  }
}

let schedulerHandle: NodeJS.Timeout | null = null;

export function startBackgroundScheduler() {
  if (schedulerHandle) return;
  schedulerHandle = setInterval(() => {
    processDueJobs().catch((err) => {
      console.error('Background job tick error:', redactSensitiveForLog(err));
    });
  }, 30_000);
}
