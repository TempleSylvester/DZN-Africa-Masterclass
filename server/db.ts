import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AuditLog,
  CommunityLink,
  EmailLog,
  EmailSettings,
  MasterclassEvent,
  PaymentTransaction,
  RegistrationRecord,
  RegistrationStatus,
  ReportSchedule,
} from './types.ts';
import { generateParticipantAccessToken } from './security.ts';
import { DEFAULT_ADMIN_PASSCODE_CREDENTIAL, PRIMARY_ADMIN_EMAIL } from './googleAuth.ts';
import { PAYSTACK_CURRENCY_CODES, normalizeAcceptedCurrencies } from '../shared/currencies.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'dzn_masterclass.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'master_admin',
      is_active INTEGER NOT NULL DEFAULT 1,
      added_by TEXT,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      duration TEXT NOT NULL,
      date_range TEXT NOT NULL,
      time_label TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'WAT (UTC+1)',
      ngn_price INTEGER NOT NULL DEFAULT 7000,
      usd_price INTEGER NOT NULL DEFAULT 6,
      accepted_currencies TEXT NOT NULL DEFAULT '["NGN","USD","GHS","KES","ZAR","XOF"]',
      device_note TEXT NOT NULL,
      learning_outcomes TEXT NOT NULL DEFAULT '[]',
      schedule_items TEXT NOT NULL DEFAULT '[]',
      resources TEXT NOT NULL DEFAULT '[]',
      instructions TEXT NOT NULL DEFAULT '',
      flyer_image_url TEXT NOT NULL DEFAULT '',
      website_url TEXT NOT NULL DEFAULT '',
      support_email TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
      registration_open INTEGER NOT NULL DEFAULT 1,
      is_featured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS registrations (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('NGN','USD','GHS','KES','ZAR','XOF')),
      expected_amount REAL NOT NULL,
      status TEXT NOT NULL CHECK (status IN (
        'Registration Started',
        'Checkout Initiated',
        'Payment Pending',
        'Payment Successful',
        'Payment Failed',
        'Payment Cancelled',
        'Payment Abandoned',
        'Refunded'
      )),
      tx_ref TEXT NOT NULL UNIQUE,
      payment_gateway TEXT DEFAULT 'paystack',
      provider_transaction_id TEXT,
      paystack_access_code TEXT,
      checkout_url TEXT,
      ticket_serial TEXT UNIQUE,
      is_test INTEGER NOT NULL DEFAULT 0,
      reminder_count INTEGER NOT NULL DEFAULT 0,
      last_reminder_at TEXT,
      confirmed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_registrations_event ON registrations(event_id);
    CREATE INDEX IF NOT EXISTS idx_registrations_email ON registrations(email);
    CREATE INDEX IF NOT EXISTS idx_registrations_status ON registrations(status);
    CREATE INDEX IF NOT EXISTS idx_registrations_test ON registrations(is_test);

    CREATE TABLE IF NOT EXISTS payment_transactions (
      id TEXT PRIMARY KEY,
      registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      tx_ref TEXT NOT NULL UNIQUE,
      payment_gateway TEXT DEFAULT 'paystack',
      provider_transaction_id TEXT,
      amount REAL NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('NGN','USD','GHS','KES','ZAR','XOF')),
      status TEXT NOT NULL,
      environment TEXT NOT NULL CHECK (environment IN ('sandbox','live','test_mode')),
      verification_source TEXT,
      raw_payload TEXT,
      is_test INTEGER NOT NULL DEFAULT 0,
      verified_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_payments_reg ON payment_transactions(registration_id);
    CREATE INDEX IF NOT EXISTS idx_payments_event ON payment_transactions(event_id);

    CREATE TABLE IF NOT EXISTS ticket_serial_counters (
      year INTEGER PRIMARY KEY,
      last_seq INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS ticket_serials (
      serial TEXT PRIMARY KEY,
      registration_id TEXT NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      tx_ref TEXT NOT NULL,
      participant_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
      is_test INTEGER NOT NULL DEFAULT 0,
      issued_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_tickets_event ON ticket_serials(event_id);

    CREATE TABLE IF NOT EXISTS participant_access (
      id TEXT PRIMARY KEY,
      registration_id TEXT NOT NULL UNIQUE REFERENCES registrations(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      token_hint TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_test INTEGER NOT NULL DEFAULT 0,
      last_accessed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS community_links (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      invite_url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Nearly Full','Full','Inactive')),
      display_order INTEGER NOT NULL DEFAULT 1,
      is_test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_community_event ON community_links(event_id);

    CREATE TABLE IF NOT EXISTS email_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      sender_name TEXT NOT NULL,
      support_email TEXT NOT NULL DEFAULT '',
      confirmation_subject TEXT NOT NULL,
      confirmation_intro TEXT NOT NULL,
      reminder_enabled INTEGER NOT NULL DEFAULT 1,
      reminder_delay_minutes INTEGER NOT NULL DEFAULT 60,
      reminder_max_count INTEGER NOT NULL DEFAULT 1,
      reminder_subject TEXT NOT NULL,
      reminder_intro TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS email_jobs (
      id TEXT PRIMARY KEY,
      registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      email_type TEXT NOT NULL CHECK (email_type IN ('incomplete_payment_reminder')),
      scheduled_for TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','cancelled','skipped','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      is_test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_email_jobs_due ON email_jobs(status, scheduled_for);

    CREATE TABLE IF NOT EXISTS email_logs (
      id TEXT PRIMARY KEY,
      registration_id TEXT REFERENCES registrations(id) ON DELETE SET NULL,
      event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
      recipient_email TEXT NOT NULL,
      email_type TEXT NOT NULL,
      tx_ref TEXT,
      scheduled_for TEXT,
      sent_at TEXT,
      provider_message_id TEXT,
      provider_status TEXT NOT NULL,
      failure_reason TEXT,
      is_test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_email_logs_reg ON email_logs(registration_id);
    CREATE INDEX IF NOT EXISTS idx_email_logs_type ON email_logs(email_type);

    CREATE TABLE IF NOT EXISTS report_schedules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      frequency TEXT NOT NULL DEFAULT 'daily' CHECK (frequency IN ('daily','weekly','monthly')),
      recipient_emails TEXT NOT NULL DEFAULT '',
      delivery_time_hhmm TEXT NOT NULL DEFAULT '20:00',
      timezone TEXT NOT NULL DEFAULT 'Africa/Lagos',
      event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
      last_run_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS report_runs (
      id TEXT PRIMARY KEY,
      schedule_id TEXT REFERENCES report_schedules(id) ON DELETE SET NULL,
      event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
      summary_json TEXT NOT NULL,
      delivered_to TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  migrateExistingTables();
  seedDefaults();
}

function migrateExistingTables() {
  const regCols = (db.prepare('PRAGMA table_info(registrations)').all() as { name: string }[]).map((c) => c.name);
  if (!regCols.includes('payment_gateway')) {
    db.exec(`ALTER TABLE registrations ADD COLUMN payment_gateway TEXT DEFAULT 'paystack'`);
  }
  if (!regCols.includes('provider_transaction_id')) {
    db.exec(`ALTER TABLE registrations ADD COLUMN provider_transaction_id TEXT`);
  }
  if (!regCols.includes('paystack_access_code')) {
    db.exec(`ALTER TABLE registrations ADD COLUMN paystack_access_code TEXT`);
  }
  if (!regCols.includes('checkout_url')) {
    db.exec(`ALTER TABLE registrations ADD COLUMN checkout_url TEXT`);
  }

  // Non-destructively copy any legacy transaction IDs / checkout URLs into unified columns
  if (regCols.includes('flw_transaction_id')) {
    db.exec(`
      UPDATE registrations
      SET provider_transaction_id = COALESCE(provider_transaction_id, flw_transaction_id),
          payment_gateway = CASE WHEN flw_transaction_id IS NOT NULL THEN 'legacy' ELSE COALESCE(payment_gateway, 'paystack') END
      WHERE flw_transaction_id IS NOT NULL AND provider_transaction_id IS NULL
    `);
  }
  if (regCols.includes('flw_checkout_url')) {
    db.exec(`
      UPDATE registrations
      SET checkout_url = COALESCE(checkout_url, flw_checkout_url)
      WHERE flw_checkout_url IS NOT NULL AND checkout_url IS NULL
    `);
  }

  const payCols = (db.prepare('PRAGMA table_info(payment_transactions)').all() as { name: string }[]).map((c) => c.name);
  if (!payCols.includes('payment_gateway')) {
    db.exec(`ALTER TABLE payment_transactions ADD COLUMN payment_gateway TEXT DEFAULT 'paystack'`);
  }
  if (!payCols.includes('provider_transaction_id')) {
    db.exec(`ALTER TABLE payment_transactions ADD COLUMN provider_transaction_id TEXT`);
  }
  if (payCols.includes('flw_transaction_id')) {
    db.exec(`
      UPDATE payment_transactions
      SET provider_transaction_id = COALESCE(provider_transaction_id, flw_transaction_id),
          payment_gateway = CASE WHEN flw_transaction_id IS NOT NULL THEN 'legacy' ELSE COALESCE(payment_gateway, 'paystack') END
      WHERE flw_transaction_id IS NOT NULL AND provider_transaction_id IS NULL
    `);
  }

  // Expand legacy ('NGN','USD') currency CHECK constraint and integer amount to all Paystack currencies + REAL
  const regDdl = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'registrations'")
    .get() as { sql?: string } | undefined;
  if (regDdl?.sql && !regDdl.sql.includes("'GHS'")) {
    db.pragma('foreign_keys = OFF');
    const rebuildRegs = db.transaction(() => {
      db.exec(`
        CREATE TABLE registrations_new (
          id TEXT PRIMARY KEY,
          event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
          full_name TEXT NOT NULL,
          email TEXT NOT NULL,
          phone TEXT NOT NULL,
          currency TEXT NOT NULL CHECK (currency IN ('NGN','USD','GHS','KES','ZAR','XOF')),
          expected_amount REAL NOT NULL,
          status TEXT NOT NULL CHECK (status IN (
            'Registration Started',
            'Checkout Initiated',
            'Payment Pending',
            'Payment Successful',
            'Payment Failed',
            'Payment Cancelled',
            'Payment Abandoned',
            'Refunded'
          )),
          tx_ref TEXT NOT NULL UNIQUE,
          payment_gateway TEXT DEFAULT 'paystack',
          provider_transaction_id TEXT,
          paystack_access_code TEXT,
          checkout_url TEXT,
          ticket_serial TEXT UNIQUE,
          is_test INTEGER NOT NULL DEFAULT 0,
          reminder_count INTEGER NOT NULL DEFAULT 0,
          last_reminder_at TEXT,
          confirmed_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO registrations_new (
          id, event_id, full_name, email, phone, currency, expected_amount, status, tx_ref,
          payment_gateway, provider_transaction_id, paystack_access_code, checkout_url,
          ticket_serial, is_test, reminder_count, last_reminder_at, confirmed_at, created_at, updated_at
        )
        SELECT
          id, event_id, full_name, email, phone, currency, expected_amount, status, tx_ref,
          payment_gateway, provider_transaction_id, paystack_access_code, checkout_url,
          ticket_serial, is_test, reminder_count, last_reminder_at, confirmed_at, created_at, updated_at
        FROM registrations;
        DROP TABLE registrations;
        ALTER TABLE registrations_new RENAME TO registrations;
        CREATE INDEX IF NOT EXISTS idx_registrations_event ON registrations(event_id);
        CREATE INDEX IF NOT EXISTS idx_registrations_email ON registrations(email);
        CREATE INDEX IF NOT EXISTS idx_registrations_status ON registrations(status);
        CREATE INDEX IF NOT EXISTS idx_registrations_test ON registrations(is_test);
      `);
    });
    rebuildRegs();
    db.pragma('foreign_keys = ON');
  }

  const payDdl = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'payment_transactions'")
    .get() as { sql?: string } | undefined;
  if (payDdl?.sql && !payDdl.sql.includes("'GHS'")) {
    db.pragma('foreign_keys = OFF');
    const rebuildPays = db.transaction(() => {
      db.exec(`
        CREATE TABLE payment_transactions_new (
          id TEXT PRIMARY KEY,
          registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
          event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
          tx_ref TEXT NOT NULL UNIQUE,
          payment_gateway TEXT DEFAULT 'paystack',
          provider_transaction_id TEXT,
          amount REAL NOT NULL,
          currency TEXT NOT NULL CHECK (currency IN ('NGN','USD','GHS','KES','ZAR','XOF')),
          status TEXT NOT NULL,
          environment TEXT NOT NULL CHECK (environment IN ('sandbox','live','test_mode')),
          verification_source TEXT,
          raw_payload TEXT,
          is_test INTEGER NOT NULL DEFAULT 0,
          verified_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO payment_transactions_new (
          id, registration_id, event_id, tx_ref, payment_gateway, provider_transaction_id,
          amount, currency, status, environment, verification_source, raw_payload,
          is_test, verified_at, created_at, updated_at
        )
        SELECT
          id, registration_id, event_id, tx_ref, payment_gateway, provider_transaction_id,
          amount, currency, status, environment, verification_source, raw_payload,
          is_test, verified_at, created_at, updated_at
        FROM payment_transactions;
        DROP TABLE payment_transactions;
        ALTER TABLE payment_transactions_new RENAME TO payment_transactions;
        CREATE INDEX IF NOT EXISTS idx_payments_reg ON payment_transactions(registration_id);
        CREATE INDEX IF NOT EXISTS idx_payments_event ON payment_transactions(event_id);
      `);
    });
    rebuildPays();
    db.pragma('foreign_keys = ON');
  }

  // Upgrade existing default events from legacy ['NGN','USD'] to all 6 Paystack currencies once
  const multicurrencyMigrated = db
    .prepare("SELECT value FROM app_settings WHERE key = 'multicurrency_paystack_migrated'")
    .get() as { value: string } | undefined;
  if (!multicurrencyMigrated) {
    db.prepare(`
      UPDATE events
      SET accepted_currencies = ?
      WHERE accepted_currencies = '["NGN","USD"]' OR accepted_currencies = '["NGN", "USD"]'
    `).run(JSON.stringify([...PAYSTACK_CURRENCY_CODES]));
    db.prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('multicurrency_paystack_migrated', 'true', datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at = datetime('now')
    `).run();
  }

  // Ensure admin_users supports delegated admins with immediate revocation
  const adminCols = (db.prepare('PRAGMA table_info(admin_users)').all() as { name: string }[]).map((c) => c.name);
  if (!adminCols.includes('is_active')) {
    db.exec(`ALTER TABLE admin_users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`);
  }
  if (!adminCols.includes('added_by')) {
    db.exec(`ALTER TABLE admin_users ADD COLUMN added_by TEXT`);
  }

  // One-time migration: set dznafrica@gmail.com as sole initial master account and purge legacy emails
  const rbacMigrated = db
    .prepare("SELECT value FROM app_settings WHERE key = 'admin_rbac_v2_migrated'")
    .get() as { value: string } | undefined;
  if (!rbacMigrated) {
    db.prepare('DELETE FROM admin_users WHERE LOWER(email) != ?').run(PRIMARY_ADMIN_EMAIL);
    const oldBackup = db.prepare("SELECT value FROM app_settings WHERE key = 'admin_backup_email'").get() as
      | { value: string }
      | undefined;
    if (
      oldBackup &&
      (oldBackup.value.trim().toLowerCase() === 'info.twinstamedia@gmail.com' ||
        oldBackup.value.trim().toLowerCase() === PRIMARY_ADMIN_EMAIL)
    ) {
      db.prepare("DELETE FROM app_settings WHERE key = 'admin_backup_email'").run();
    }
    db.prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('admin_rbac_v2_migrated', 'true', datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at = datetime('now')
    `).run();
  }

  // Keep ticket_serial_counters ahead of any existing historical ticket_serials
  const existingSerials = db
    .prepare('SELECT ticket_serial FROM registrations WHERE ticket_serial IS NOT NULL')
    .all() as { ticket_serial: string }[];
  for (const row of existingSerials) {
    const match = row.ticket_serial.match(/^(?:TEST-)?MC-(\d{4})-(\d+)$/);
    if (match) {
      const year = Number(match[1]);
      const seq = Number(match[2]);
      db.prepare(`
        INSERT INTO ticket_serial_counters (year, last_seq)
        VALUES (?, ?)
        ON CONFLICT(year) DO UPDATE SET last_seq = MAX(ticket_serial_counters.last_seq, excluded.last_seq)
      `).run(year, seq);
    }
  }
}

function seedDefaults() {
  const settingRow = db.prepare('SELECT value FROM app_settings WHERE key = ?').get('testing_mode') as { value: string } | undefined;
  if (!settingRow) {
    db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('testing_mode', 'false');
  }

  const backupCanLoginRow = db.prepare('SELECT value FROM app_settings WHERE key = ?').get('admin_backup_can_login') as
    | { value: string }
    | undefined;
  if (!backupCanLoginRow) {
    db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('admin_backup_can_login', 'false');
  }

  const passcodeHashRow = db.prepare('SELECT value FROM app_settings WHERE key = ?').get('admin_passcode_hash') as
    | { value: string }
    | undefined;
  if (!passcodeHashRow) {
    db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run(
      'admin_passcode_hash',
      JSON.stringify({
        hash: DEFAULT_ADMIN_PASSCODE_CREDENTIAL.hash,
        salt: DEFAULT_ADMIN_PASSCODE_CREDENTIAL.salt,
        updated_at: new Date().toISOString(),
      }),
    );
  }

  const masterRow = db.prepare('SELECT id FROM admin_users WHERE LOWER(email) = ?').get(PRIMARY_ADMIN_EMAIL) as
    | { id: string }
    | undefined;
  if (!masterRow) {
    db.prepare(`
      INSERT INTO admin_users (id, email, name, role, is_active, added_by, password_hash, password_salt)
      VALUES (?, ?, 'DZN Africa Master', 'master_admin', 1, NULL, ?, ?)
    `).run(
      'adm_master_dznafrica',
      PRIMARY_ADMIN_EMAIL,
      DEFAULT_ADMIN_PASSCODE_CREDENTIAL.hash,
      DEFAULT_ADMIN_PASSCODE_CREDENTIAL.salt,
    );
  } else {
    db.prepare(`UPDATE admin_users SET role = 'master_admin', is_active = 1 WHERE id = ?`).run(masterRow.id);
  }

  const emailSettingsRow = db.prepare('SELECT id FROM email_settings WHERE id = 1').get();
  if (!emailSettingsRow) {
    db.prepare(`
      INSERT INTO email_settings (
        id, sender_name, support_email,
        confirmation_subject, confirmation_intro,
        reminder_enabled, reminder_delay_minutes, reminder_max_count,
        reminder_subject, reminder_intro
      ) VALUES (
        1,
        'DZN Africa Masterclass',
        '',
        'Your Masterclass Seat & Ticket Serial Are Confirmed',
        'Thank you for registering. Your payment has been independently verified and your participant portal is now active.',
        1,
        60,
        1,
        'Need Help Completing Your Masterclass Registration?',
        'We noticed you started registering for the masterclass, and your payment has not been confirmed yet. No ticket or paid access has been issued yet.'
      )
    `).run();
  }

  const eventCount = db.prepare('SELECT COUNT(*) as count FROM events').get() as { count: number };
  if (eventCount.count === 0) {
    const id = 'evt_ai_apps_jan_2027';
    const outcomes = [
      'Build professional websites from clear prompts and practical layouts',
      'Build functional web applications with real user flows and working logic',
      'Create strong personal and client portfolios ready to showcase online',
      'Publish and launch completed projects live to the web',
    ];
    const schedule: { day: string; title: string; summary: string }[] = [];
    const resources = [
      {
        id: 'res_prep_checklist',
        title: 'Pre-Class Preparation Checklist',
        description: 'Confirm your device setup (smartphone or PC) and browser readiness ahead of 9 PM WAT.',
        url: '',
        type: 'guide',
      },
    ];

    db.prepare(`
      INSERT INTO events (
        id, slug, title, subtitle, description, duration, date_range, time_label,
        timezone, ngn_price, usd_price, accepted_currencies, device_note,
        learning_outcomes, schedule_items, resources, instructions,
        flyer_image_url, website_url, support_email, status, registration_open, is_featured
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 1, 1)
    `).run(
      id,
      'learn-how-to-build-apps-websites-using-ai',
      'Learn How to Build Apps/Websites Using AI',
      '7-Day Intensive Masterclass by DZN Africa',
      'A structured 7-day practical training focused on building professional websites, functional web applications, portfolios, and publishing finished projects live—accessible using either a smartphone or a PC.',
      '7 days',
      '10–16 January 2027',
      '9 PM WAT',
      'WAT (UTC+1)',
      7000,
      6,
      JSON.stringify([...PAYSTACK_CURRENCY_CODES]),
      'Participants can follow the entire training using either a smartphone or a PC. A PC is not compulsory.',
      JSON.stringify(outcomes),
      JSON.stringify(schedule),
      JSON.stringify(resources),
      'Join the active community group below for daily session links at 9 PM WAT. Remember to generate and download your attendance ticket.',
      '/assets/aistudio/dzn_logo_3f0e2196.jpg',
      '',
      '',
    );
  }

  const scheduleCount = db.prepare('SELECT COUNT(*) as count FROM report_schedules').get() as { count: number };
  if (scheduleCount.count === 0) {
    db.prepare(`
      INSERT INTO report_schedules (id, name, enabled, frequency, recipient_emails, delivery_time_hhmm, timezone, event_id)
      VALUES (?, ?, 0, 'daily', '', '20:00', 'Africa/Lagos', NULL)
    `).run('rep_default_daily', 'Daily Masterclass Sales & Registration Digest');
  }
}

export function rowToEvent(row: Record<string, unknown>): MasterclassEvent {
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
    accepted_currencies: normalizeAcceptedCurrencies(JSON.parse(String(row.accepted_currencies || '[]'))),
    device_note: String(row.device_note || ''),
    learning_outcomes: JSON.parse(String(row.learning_outcomes || '[]')),
    schedule_items: JSON.parse(String(row.schedule_items || '[]')),
    resources: JSON.parse(String(row.resources || '[]')),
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

export function getSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(key, value);
}

export function getEmailSettings(): EmailSettings {
  return db.prepare('SELECT * FROM email_settings WHERE id = 1').get() as EmailSettings;
}

export function recordAudit(actor: string, action: string, entityType: string, entityId: string | null = null, details: unknown = null) {
  const id = `aud_${crypto.randomUUID()}`;
  const serialized = details === null ? null : typeof details === 'string' ? details : JSON.stringify(details);
  db.prepare(`
    INSERT INTO audit_logs (id, actor, action, entity_type, entity_id, details)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, actor, action, entityType, entityId, serialized);
}

export interface AuthorizedAdminAccess {
  authorized: boolean;
  recoveryOnlyBackup?: boolean;
  revoked?: boolean;
  adminId?: string;
  email: string;
  name?: string;
  role?: 'master_admin' | 'admin';
  isMaster?: boolean;
  source?: 'master' | 'backup' | 'delegated';
}

export function resolveAuthorizedAdminAccess(rawEmail: string): AuthorizedAdminAccess {
  const email = rawEmail.trim().toLowerCase();
  if (!email) {
    return { authorized: false, email };
  }

  if (email === PRIMARY_ADMIN_EMAIL) {
    const masterRow = db
      .prepare('SELECT id, name FROM admin_users WHERE LOWER(email) = ? LIMIT 1')
      .get(PRIMARY_ADMIN_EMAIL) as { id: string; name: string } | undefined;
    return {
      authorized: true,
      adminId: masterRow?.id || 'adm_master_dznafrica',
      email: PRIMARY_ADMIN_EMAIL,
      name: masterRow?.name || 'DZN Africa Master',
      role: 'master_admin',
      isMaster: true,
      source: 'master',
    };
  }

  const backupEmail = (getSetting('admin_backup_email') || '').trim().toLowerCase();
  const backupCanLogin = getSetting('admin_backup_can_login') === 'true';

  const userRow = db
    .prepare('SELECT id, email, name, is_active FROM admin_users WHERE LOWER(email) = ? LIMIT 1')
    .get(email) as { id: string; email: string; name: string; is_active: number } | undefined;

  if (userRow) {
    if (!userRow.is_active) {
      return { authorized: false, revoked: true, email };
    }
    return {
      authorized: true,
      adminId: userRow.id,
      email: userRow.email.toLowerCase(),
      name: userRow.name || 'Administrator',
      role: 'admin',
      isMaster: false,
      source: 'delegated',
    };
  }

  if (backupEmail && email === backupEmail) {
    if (!backupCanLogin) {
      return { authorized: false, recoveryOnlyBackup: true, email };
    }
    return {
      authorized: true,
      adminId: 'backup_admin',
      email: backupEmail,
      name: 'Backup Administrator',
      role: 'admin',
      isMaster: false,
      source: 'backup',
    };
  }

  return { authorized: false, email };
}

/**
 * Atomically allocate a unique attendance ticket serial (e.g. MC-2027-0001)
 * and promote the registration to Payment Successful + create high-entropy participant portal access.
 * Safe against concurrent or duplicate calls (idempotent).
 */
export const promoteRegistrationToPaid = db.transaction(
  (params: {
    registrationId: string;
    providerTransactionId: string;
    paymentGateway?: string;
    verificationSource: string;
    environment: 'sandbox' | 'live' | 'test_mode';
    rawPayload: unknown;
  }): {
    alreadyConfirmed: boolean;
    registration: RegistrationRecord;
    ticketSerial: string;
    rawAccessToken: string | null;
  } => {
    const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(params.registrationId) as RegistrationRecord | undefined;
    if (!reg) {
      throw new Error('Registration record not found');
    }

    if (reg.status === 'Payment Successful' && reg.ticket_serial) {
      return {
        alreadyConfirmed: true,
        registration: reg,
        ticketSerial: reg.ticket_serial,
        rawAccessToken: null,
      };
    }

    const event = db.prepare('SELECT * FROM events WHERE id = ?').get(reg.event_id) as Record<string, unknown> | undefined;
    const yearMatch = event ? String(event.date_range || '').match(/\b(20\d{2})\b/) : null;
    const serialYear = yearMatch ? Number(yearMatch[1]) : new Date().getUTCFullYear();

    db.prepare(`
      INSERT INTO ticket_serial_counters (year, last_seq)
      VALUES (?, 0)
      ON CONFLICT(year) DO NOTHING
    `).run(serialYear);

    db.prepare(`
      UPDATE ticket_serial_counters
      SET last_seq = last_seq + 1
      WHERE year = ?
    `).run(serialYear);

    const seqRow = db.prepare('SELECT last_seq FROM ticket_serial_counters WHERE year = ?').get(serialYear) as { last_seq: number };
    const prefix = reg.is_test ? 'TEST-MC' : 'MC';
    const ticketSerial = `${prefix}-${serialYear}-${String(seqRow.last_seq).padStart(4, '0')}`;

    const nowIso = new Date().toISOString();

    db.prepare(`
      UPDATE registrations
      SET status = 'Payment Successful',
          payment_gateway = COALESCE(?, payment_gateway, 'paystack'),
          provider_transaction_id = ?,
          ticket_serial = ?,
          confirmed_at = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(params.paymentGateway ?? 'paystack', params.providerTransactionId, ticketSerial, nowIso, reg.id);

    db.prepare(`
      UPDATE payment_transactions
      SET status = 'Payment Successful',
          payment_gateway = COALESCE(?, payment_gateway, 'paystack'),
          provider_transaction_id = ?,
          environment = ?,
          verification_source = ?,
          raw_payload = ?,
          verified_at = ?,
          updated_at = datetime('now')
      WHERE registration_id = ?
    `).run(
      params.paymentGateway ?? 'paystack',
      params.providerTransactionId,
      params.environment,
      params.verificationSource,
      JSON.stringify(params.rawPayload ?? {}),
      nowIso,
      reg.id,
    );

    db.prepare(`
      INSERT INTO ticket_serials (serial, registration_id, event_id, tx_ref, participant_name, status, is_test, issued_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(ticketSerial, reg.id, reg.event_id, reg.tx_ref, reg.full_name, reg.is_test, nowIso);

    // Cancel any pending incomplete-payment reminders atomically
    db.prepare(`
      UPDATE email_jobs
      SET status = 'cancelled', updated_at = datetime('now')
      WHERE registration_id = ? AND status = 'pending'
    `).run(reg.id);

    // Create high-entropy participant portal token
    const existingAccess = db.prepare('SELECT id FROM participant_access WHERE registration_id = ?').get(reg.id) as { id: string } | undefined;
    let rawAccessToken: string | null = null;
    if (!existingAccess) {
      const { rawToken, tokenHash } = generateParticipantAccessToken();
      rawAccessToken = rawToken;
      db.prepare(`
        INSERT INTO participant_access (id, registration_id, event_id, token_hash, token_hint, is_active, is_test)
        VALUES (?, ?, ?, ?, ?, 1, ?)
      `).run(`acc_${crypto.randomUUID()}`, reg.id, reg.event_id, tokenHash, rawToken.slice(0, 6), reg.is_test);
    }

    const updatedReg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(reg.id) as RegistrationRecord;
    return {
      alreadyConfirmed: false,
      registration: updatedReg,
      ticketSerial,
      rawAccessToken,
    };
  }
);

export function updateRegistrationPaymentState(params: {
  registrationId: string;
  status: Exclude<RegistrationStatus, 'Payment Successful'>;
  providerTransactionId?: string | null;
  verificationSource?: string;
  rawPayload?: unknown;
}) {
  const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(params.registrationId) as RegistrationRecord | undefined;
  if (!reg) return;
  // Never downgrade an already confirmed successful payment unless moving to Refunded
  if (reg.status === 'Payment Successful' && params.status !== 'Refunded') {
    return;
  }

  db.prepare(`
    UPDATE registrations
    SET status = ?,
        provider_transaction_id = COALESCE(?, provider_transaction_id),
        updated_at = datetime('now')
    WHERE id = ?
  `).run(params.status, params.providerTransactionId ?? null, reg.id);

  db.prepare(`
    UPDATE payment_transactions
    SET status = ?,
        provider_transaction_id = COALESCE(?, provider_transaction_id),
        verification_source = COALESCE(?, verification_source),
        raw_payload = COALESCE(?, raw_payload),
        updated_at = datetime('now')
    WHERE registration_id = ?
  `).run(
    params.status,
    params.providerTransactionId ?? null,
    params.verificationSource ?? null,
    params.rawPayload ? JSON.stringify(params.rawPayload) : null,
    reg.id,
  );

  if (params.status === 'Payment Cancelled' || params.status === 'Refunded') {
    db.prepare(`
      UPDATE email_jobs
      SET status = 'cancelled', updated_at = datetime('now')
      WHERE registration_id = ? AND status = 'pending'
    `).run(reg.id);
  }

  if (params.status === 'Refunded') {
    db.prepare(`UPDATE ticket_serials SET status = 'revoked' WHERE registration_id = ?`).run(reg.id);
    db.prepare(`UPDATE participant_access SET is_active = 0 WHERE registration_id = ?`).run(reg.id);
  }
}

export function getEvents(includeNonPublished = false): MasterclassEvent[] {
  const rows = includeNonPublished
    ? (db.prepare('SELECT * FROM events ORDER BY is_featured DESC, created_at DESC').all() as Record<string, unknown>[])
    : (db.prepare("SELECT * FROM events WHERE status = 'published' ORDER BY is_featured DESC, created_at DESC").all() as Record<string, unknown>[]);
  return rows.map(rowToEvent);
}

export function getEventByIdOrSlug(idOrSlug: string): MasterclassEvent | null {
  const row = db
    .prepare('SELECT * FROM events WHERE id = ? OR slug = ?')
    .get(idOrSlug, idOrSlug) as Record<string, unknown> | undefined;
  return row ? rowToEvent(row) : null;
}

export function getActiveCommunityLinksForEvent(eventId: string, includeTest = false): CommunityLink[] {
  const rows = db
    .prepare(`
      SELECT * FROM community_links
      WHERE event_id = ?
        AND status IN ('Active', 'Nearly Full')
        AND (? = 1 OR is_test = 0)
      ORDER BY display_order ASC, created_at ASC
    `)
    .all(eventId, includeTest ? 1 : 0) as CommunityLink[];
  return rows;
}
