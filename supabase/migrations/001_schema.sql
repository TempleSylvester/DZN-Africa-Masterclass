-- DZN Africa Masterclass Platform — Supabase PostgreSQL Schema & Row Level Security
-- Run in Supabase SQL Editor or via `supabase db push`.

create extension if not exists "pgcrypto";

create table if not exists public.admin_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  role text not null default 'super_admin',
  password_hash text not null,
  password_salt text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.app_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.events (
  id text primary key,
  slug text not null unique,
  title text not null,
  subtitle text not null default '',
  description text not null default '',
  duration text not null,
  date_range text not null,
  time_label text not null,
  timezone text not null default 'WAT (UTC+1)',
  ngn_price integer not null default 7000,
  usd_price integer not null default 6,
  accepted_currencies jsonb not null default '["NGN","USD","GHS","KES","ZAR","XOF"]'::jsonb,
  device_note text not null,
  learning_outcomes jsonb not null default '[]'::jsonb,
  schedule_items jsonb not null default '[]'::jsonb,
  resources jsonb not null default '[]'::jsonb,
  instructions text not null default '',
  flyer_image_url text not null default '',
  website_url text not null default '',
  support_email text not null default '',
  status text not null default 'draft' check (status in ('draft','published','archived')),
  registration_open boolean not null default true,
  is_featured boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.registrations (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  full_name text not null,
  email text not null,
  phone text not null,
  currency text not null check (currency in ('NGN','USD','GHS','KES','ZAR','XOF')),
  expected_amount numeric(12, 2) not null,
  status text not null check (status in (
    'Registration Started',
    'Checkout Initiated',
    'Payment Pending',
    'Payment Successful',
    'Payment Failed',
    'Payment Cancelled',
    'Payment Abandoned',
    'Refunded'
  )),
  tx_ref text not null unique,
  payment_gateway text not null default 'paystack',
  provider_transaction_id text,
  paystack_access_code text,
  checkout_url text,
  ticket_serial text unique,
  is_test boolean not null default false,
  reminder_count integer not null default 0,
  last_reminder_at timestamptz,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_registrations_event on public.registrations(event_id);
create index if not exists idx_registrations_email on public.registrations(email);
create index if not exists idx_registrations_status on public.registrations(status);

create table if not exists public.payment_transactions (
  id text primary key,
  registration_id text not null references public.registrations(id) on delete cascade,
  event_id text not null references public.events(id) on delete cascade,
  tx_ref text not null unique,
  payment_gateway text not null default 'paystack',
  provider_transaction_id text,
  amount numeric(12, 2) not null,
  currency text not null check (currency in ('NGN','USD','GHS','KES','ZAR','XOF')),
  status text not null,
  environment text not null check (environment in ('sandbox','live','test_mode')),
  verification_source text,
  raw_payload jsonb,
  is_test boolean not null default false,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ticket_serial_counters (
  year integer primary key,
  last_seq integer not null default 0
);

create table if not exists public.ticket_serials (
  serial text primary key,
  registration_id text not null unique references public.registrations(id) on delete cascade,
  event_id text not null references public.events(id) on delete cascade,
  tx_ref text not null,
  participant_name text not null,
  status text not null default 'active' check (status in ('active','revoked')),
  is_test boolean not null default false,
  issued_at timestamptz not null default now()
);

create table if not exists public.participant_access (
  id text primary key,
  registration_id text not null unique references public.registrations(id) on delete cascade,
  event_id text not null references public.events(id) on delete cascade,
  token_hash text not null unique,
  token_hint text not null,
  is_active boolean not null default true,
  is_test boolean not null default false,
  last_accessed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.community_links (
  id text primary key,
  event_id text not null references public.events(id) on delete cascade,
  name text not null,
  platform text not null,
  invite_url text not null,
  status text not null default 'Active' check (status in ('Active','Nearly Full','Full','Inactive')),
  display_order integer not null default 1,
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.email_settings (
  id integer primary key check (id = 1),
  sender_name text not null,
  support_email text not null default '',
  confirmation_subject text not null,
  confirmation_intro text not null,
  reminder_enabled boolean not null default true,
  reminder_delay_minutes integer not null default 60,
  reminder_max_count integer not null default 1,
  reminder_subject text not null,
  reminder_intro text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.email_jobs (
  id text primary key,
  registration_id text not null references public.registrations(id) on delete cascade,
  event_id text not null references public.events(id) on delete cascade,
  email_type text not null check (email_type in ('incomplete_payment_reminder')),
  scheduled_for timestamptz not null,
  status text not null default 'pending' check (status in ('pending','sent','cancelled','skipped','failed')),
  attempts integer not null default 0,
  last_error text,
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.email_logs (
  id text primary key,
  registration_id text references public.registrations(id) on delete set null,
  event_id text references public.events(id) on delete set null,
  recipient_email text not null,
  email_type text not null,
  tx_ref text,
  scheduled_for timestamptz,
  sent_at timestamptz,
  provider_message_id text,
  provider_status text not null,
  failure_reason text,
  is_test boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.report_schedules (
  id text primary key,
  name text not null,
  enabled boolean not null default false,
  frequency text not null default 'daily' check (frequency in ('daily','weekly','monthly')),
  recipient_emails text not null default '',
  delivery_time_hhmm text not null default '20:00',
  timezone text not null default 'Africa/Lagos',
  event_id text references public.events(id) on delete set null,
  last_run_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.report_runs (
  id text primary key,
  schedule_id text references public.report_schedules(id) on delete set null,
  event_id text references public.events(id) on delete set null,
  summary_json jsonb not null,
  delivered_to text not null,
  status text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id text primary key,
  actor text not null,
  action text not null,
  entity_type text not null,
  entity_id text,
  details jsonb,
  created_at timestamptz not null default now()
);

-- Atomic ticket serial allocator RPC for concurrent Supabase PostgreSQL deployments
create or replace function public.allocate_ticket_serial(p_year integer, p_is_test boolean)
returns text
language plpgsql
security definer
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

-- Enable Row Level Security across all tables (public read only on published events)
alter table public.admin_users enable row level security;
alter table public.app_settings enable row level security;
alter table public.events enable row level security;
alter table public.registrations enable row level security;
alter table public.payment_transactions enable row level security;
alter table public.ticket_serials enable row level security;
alter table public.participant_access enable row level security;
alter table public.community_links enable row level security;
alter table public.email_settings enable row level security;
alter table public.email_jobs enable row level security;
alter table public.email_logs enable row level security;
alter table public.report_schedules enable row level security;
alter table public.report_runs enable row level security;
alter table public.audit_logs enable row level security;

create policy "Public can read published events"
  on public.events for select
  using (status = 'published');
