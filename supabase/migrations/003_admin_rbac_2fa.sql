-- DZN Africa Masterclass — Two-Layer Google Auth, Admin Passcode & Master RBAC Migration
-- Run in Supabase SQL Editor after 001_schema.sql and 002_multicurrency_paystack.sql.

alter table public.admin_users
  add column if not exists is_active boolean not null default true,
  add column if not exists added_by text;

-- Remove any legacy non-master Gmail accounts before establishing master ownership
delete from public.admin_users
where lower(email) <> 'dznafrica@gmail.com';

delete from public.app_settings
where key = 'admin_backup_email'
  and lower(value) in ('info.twinstamedia@gmail.com', 'dznafrica@gmail.com');

-- Ensure dznafrica@gmail.com is registered as the sole master administrator
insert into public.admin_users (id, email, name, role, is_active, added_by, password_hash, password_salt)
values (
  '00000000-0000-4000-8000-000000000001',
  'dznafrica@gmail.com',
  'DZN Africa Master',
  'master_admin',
  true,
  null,
  '675dc93d49be4b35aa298271e298afa1cb293aae244954da9acb864cc3c4767c811d41cad09294050a394948f5c18f029c5b52e409206d0064552241d7458ba9',
  '0cec712298fc41c4539f47bc5abe7ebf'
)
on conflict (email) do update
set role = 'master_admin',
    is_active = true,
    added_by = null;

-- Backup email is recovery-only by default unless explicitly granted admin access by dznafrica@gmail.com
insert into public.app_settings (key, value)
values ('admin_backup_can_login', 'false')
on conflict (key) do nothing;

-- Seed initial salted scrypt hash for server-side Admin Passcode verification
insert into public.app_settings (key, value)
values (
  'admin_passcode_hash',
  '{"hash":"675dc93d49be4b35aa298271e298afa1cb293aae244954da9acb864cc3c4767c811d41cad09294050a394948f5c18f029c5b52e409206d0064552241d7458ba9","salt":"0cec712298fc41c4539f47bc5abe7ebf"}'
)
on conflict (key) do nothing;
