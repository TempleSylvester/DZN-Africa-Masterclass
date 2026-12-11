-- DZN Africa Masterclass — Security Hardening & Row-Level Security Lockout Migration
-- Run in Supabase SQL Editor after 001_schema.sql, 002_multicurrency_paystack.sql, and 003_admin_rbac_2fa.sql.

-- 1. Ensure Row-Level Security is enabled on EVERY table (including ticket_serial_counters)
alter table public.admin_users enable row level security;
alter table public.app_settings enable row level security;
alter table public.events enable row level security;
alter table public.registrations enable row level security;
alter table public.payment_transactions enable row level security;
alter table public.ticket_serial_counters enable row level security;
alter table public.ticket_serials enable row level security;
alter table public.participant_access enable row level security;
alter table public.community_links enable row level security;
alter table public.email_settings enable row level security;
alter table public.email_jobs enable row level security;
alter table public.email_logs enable row level security;
alter table public.report_schedules enable row level security;
alter table public.report_runs enable row level security;
alter table public.audit_logs enable row level security;

-- 2. Revoke direct table privileges for anon/authenticated on private tables
--    (All private mutations and reads happen strictly via the backend / Worker using secret/service credentials)
revoke all on table
  public.admin_users,
  public.app_settings,
  public.registrations,
  public.payment_transactions,
  public.ticket_serial_counters,
  public.ticket_serials,
  public.participant_access,
  public.community_links,
  public.email_settings,
  public.email_jobs,
  public.email_logs,
  public.report_schedules,
  public.report_runs,
  public.audit_logs
from anon, authenticated;

-- 3. Restrict events table to read-only published catalog for anon/authenticated
revoke insert, update, delete, truncate on table public.events from anon, authenticated;
grant select on table public.events to anon, authenticated;

drop policy if exists "Public can read published events" on public.events;
create policy "Public can read published events"
  on public.events for select
  to anon, authenticated
  using (status = 'published');

-- 4. Explicit deny-all RLS policies on private tables as defense-in-depth
drop policy if exists "Deny direct client access on admin_users" on public.admin_users;
create policy "Deny direct client access on admin_users" on public.admin_users for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on app_settings" on public.app_settings;
create policy "Deny direct client access on app_settings" on public.app_settings for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on registrations" on public.registrations;
create policy "Deny direct client access on registrations" on public.registrations for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on payment_transactions" on public.payment_transactions;
create policy "Deny direct client access on payment_transactions" on public.payment_transactions for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on ticket_serial_counters" on public.ticket_serial_counters;
create policy "Deny direct client access on ticket_serial_counters" on public.ticket_serial_counters for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on ticket_serials" on public.ticket_serials;
create policy "Deny direct client access on ticket_serials" on public.ticket_serials for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on participant_access" on public.participant_access;
create policy "Deny direct client access on participant_access" on public.participant_access for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on community_links" on public.community_links;
create policy "Deny direct client access on community_links" on public.community_links for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on email_settings" on public.email_settings;
create policy "Deny direct client access on email_settings" on public.email_settings for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on email_jobs" on public.email_jobs;
create policy "Deny direct client access on email_jobs" on public.email_jobs for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on email_logs" on public.email_logs;
create policy "Deny direct client access on email_logs" on public.email_logs for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on report_schedules" on public.report_schedules;
create policy "Deny direct client access on report_schedules" on public.report_schedules for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on report_runs" on public.report_runs;
create policy "Deny direct client access on report_runs" on public.report_runs for all to anon, authenticated using (false) with check (false);

drop policy if exists "Deny direct client access on audit_logs" on public.audit_logs;
create policy "Deny direct client access on audit_logs" on public.audit_logs for all to anon, authenticated using (false) with check (false);

-- 5. Lock down ticket serial allocator RPC (fixed search_path + service_role only)
create or replace function public.allocate_ticket_serial(p_year integer, p_is_test boolean)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_seq integer;
  v_prefix text;
begin
  insert into public.ticket_serial_counters(year, last_seq)
  values (p_year, 0)
  on conflict (year) do nothing;

  update public.ticket_serial_counters
  set last_seq = last_seq + 1
  where year = p_year
  returning last_seq into v_seq;

  v_prefix := case when p_is_test then 'TEST-MC' else 'MC' end;
  return v_prefix || '-' || p_year::text || '-' || lpad(v_seq::text, 4, '0');
end;
$$;

revoke all on function public.allocate_ticket_serial(integer, boolean) from public, anon, authenticated;
grant execute on function public.allocate_ticket_serial(integer, boolean) to service_role;
