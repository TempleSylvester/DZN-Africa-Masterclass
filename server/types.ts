import type { SupportedCurrency } from '../shared/currencies.ts';

export type RegistrationStatus =
  | 'Registration Started'
  | 'Checkout Initiated'
  | 'Payment Pending'
  | 'Payment Successful'
  | 'Payment Failed'
  | 'Payment Cancelled'
  | 'Payment Abandoned'
  | 'Refunded';

export type EventStatus = 'draft' | 'published' | 'archived';

export type CommunityLinkStatus = 'Active' | 'Nearly Full' | 'Full' | 'Inactive';

export interface EventScheduleItem {
  day: string;
  title: string;
  summary: string;
}

export interface EventResourceItem {
  id: string;
  title: string;
  description: string;
  url: string;
  type: 'link' | 'guide' | 'recording' | 'file';
}

export interface MasterclassEvent {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  description: string;
  duration: string;
  date_range: string;
  time_label: string;
  timezone: string;
  ngn_price: number;
  usd_price: number;
  accepted_currencies: SupportedCurrency[];
  device_note: string;
  learning_outcomes: string[];
  schedule_items: EventScheduleItem[];
  resources: EventResourceItem[];
  instructions: string;
  flyer_image_url: string;
  website_url: string;
  support_email: string;
  status: EventStatus;
  registration_open: boolean;
  is_featured: boolean;
  created_at: string;
  updated_at: string;
}

export interface RegistrationRecord {
  id: string;
  event_id: string;
  full_name: string;
  email: string;
  phone: string;
  currency: SupportedCurrency;
  expected_amount: number;
  status: RegistrationStatus;
  tx_ref: string;
  payment_gateway: string | null;
  provider_transaction_id: string | null;
  paystack_access_code: string | null;
  checkout_url: string | null;
  ticket_serial: string | null;
  is_test: number;
  reminder_count: number;
  last_reminder_at: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentTransaction {
  id: string;
  registration_id: string;
  event_id: string;
  tx_ref: string;
  payment_gateway: string | null;
  provider_transaction_id: string | null;
  amount: number;
  currency: SupportedCurrency;
  status: RegistrationStatus;
  environment: 'sandbox' | 'live' | 'test_mode';
  verification_source: string | null;
  raw_payload: string | null;
  is_test: number;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CommunityLink {
  id: string;
  event_id: string;
  name: string;
  platform: string;
  invite_url: string;
  status: CommunityLinkStatus;
  display_order: number;
  is_test: number;
  created_at: string;
  updated_at: string;
}

export interface EmailSettings {
  id: number;
  sender_name: string;
  support_email: string;
  confirmation_subject: string;
  confirmation_intro: string;
  reminder_enabled: number;
  reminder_delay_minutes: number;
  reminder_max_count: number;
  reminder_subject: string;
  reminder_intro: string;
  updated_at: string;
}

export interface EmailLog {
  id: string;
  registration_id: string | null;
  event_id: string | null;
  recipient_email: string;
  email_type: 'purchase_confirmation' | 'incomplete_payment_reminder' | 'scheduled_report' | 'test_template';
  tx_ref: string | null;
  scheduled_for: string | null;
  sent_at: string | null;
  provider_message_id: string | null;
  provider_status: string;
  failure_reason: string | null;
  is_test: number;
  created_at: string;
}

export interface ReportSchedule {
  id: string;
  name: string;
  enabled: number;
  frequency: 'daily' | 'weekly' | 'monthly';
  recipient_emails: string;
  delivery_time_hhmm: string;
  timezone: string;
  event_id: string | null;
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditLog {
  id: string;
  actor: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: string | null;
  created_at: string;
}
