-- DZN Africa Masterclass — Live Production Reset & Pre-Launch Cleanup
-- Run ONCE in Supabase SQL Editor right before opening live public registrations.
-- Preserves: public.events, public.admin_users (dznafrica@gmail.com), public.email_settings,
--            public.report_schedules, live public.community_links, and admin passcode/backup settings.

BEGIN;

-- 1. Delete all test-era operational participant, payment, ticket, access, email, report run, and audit rows
DELETE FROM public.email_jobs;
DELETE FROM public.email_logs;
DELETE FROM public.participant_access;
DELETE FROM public.ticket_serials;
DELETE FROM public.payment_transactions;
DELETE FROM public.registrations;
DELETE FROM public.community_links WHERE is_test = true;
DELETE FROM public.report_runs;
DELETE FROM public.audit_logs;

-- 2. Reset ticket serial counter so the first live paid participant receives MC-2027-0001
UPDATE public.ticket_serial_counters
SET last_seq = 0;

INSERT INTO public.ticket_serial_counters (year, last_seq)
VALUES (2027, 0)
ON CONFLICT (year) DO UPDATE
SET last_seq = 0;

-- 3. Lock Website Testing Mode OFF and clear any temporary recovery challenge state
INSERT INTO public.app_settings (key, value, updated_at)
VALUES ('testing_mode', 'false', now())
ON CONFLICT (key) DO UPDATE
SET value = 'false',
    updated_at = now();

DELETE FROM public.app_settings
WHERE key = 'admin_recovery_state';

COMMIT;

-- 4. Post-reset verification check (run together to confirm clean launch state)
SELECT
  (SELECT count(*) FROM public.events) AS events_preserved,
  (SELECT count(*) FROM public.admin_users WHERE lower(email) = 'dznafrica@gmail.com' AND is_active = true) AS master_admin_active,
  (SELECT count(*) FROM public.registrations) AS registrations_count,
  (SELECT count(*) FROM public.payment_transactions) AS payments_count,
  (SELECT count(*) FROM public.ticket_serials) AS tickets_count,
  (SELECT count(*) FROM public.participant_access) AS access_codes_count,
  (SELECT count(*) FROM public.email_logs) AS email_logs_count,
  (SELECT coalesce((SELECT last_seq FROM public.ticket_serial_counters WHERE year = 2027), 0)) AS serial_2027_counter,
  (SELECT value FROM public.app_settings WHERE key = 'testing_mode') AS testing_mode;
