-- Migration: Expand Paystack supported currencies (NGN, USD, GHS, KES, ZAR, XOF) and decimal amounts
alter table public.events
  alter column accepted_currencies set default '["NGN","USD","GHS","KES","ZAR","XOF"]'::jsonb;

update public.events
set accepted_currencies = '["NGN","USD","GHS","KES","ZAR","XOF"]'::jsonb
where accepted_currencies = '["NGN","USD"]'::jsonb;

alter table public.registrations
  drop constraint if exists registrations_currency_check;

alter table public.registrations
  alter column expected_amount type numeric(12, 2) using expected_amount::numeric(12, 2);

alter table public.registrations
  add constraint registrations_currency_check
  check (currency in ('NGN','USD','GHS','KES','ZAR','XOF'));

alter table public.payment_transactions
  drop constraint if exists payment_transactions_currency_check;

alter table public.payment_transactions
  alter column amount type numeric(12, 2) using amount::numeric(12, 2);

alter table public.payment_transactions
  add constraint payment_transactions_currency_check
  check (currency in ('NGN','USD','GHS','KES','ZAR','XOF'));
