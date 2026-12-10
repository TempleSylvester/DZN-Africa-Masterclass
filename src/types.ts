import type { ExchangeRatesSnapshot, SupportedCurrency } from '../shared/currencies';

export type { ExchangeRatesSnapshot, SupportedCurrency };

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

export interface PublicBootstrap {
  testing_mode: boolean;
  paystack_mode: 'test' | 'live';
  paystack_configured: boolean;
  paystack_public_key: string;
  paystack_supported_currencies: SupportedCurrency[] | null;
  exchange_rates: ExchangeRatesSnapshot;
  resend_configured: boolean;
  support_email: string;
  events: MasterclassEvent[];
}

export interface CommunityLink {
  id: string;
  event_id: string;
  event_title?: string;
  name: string;
  platform: string;
  invite_url: string;
  status: CommunityLinkStatus;
  display_order: number;
  is_test: number;
  created_at: string;
  updated_at: string;
}

export interface RecoveryTicketMatch {
  ticket_serial: string;
  full_name: string;
  event_title: string;
  confirmed_at: string;
  token_hint?: string;
}

export interface PortalSessionData {
  participant: {
    full_name: string;
    email: string;
    currency: SupportedCurrency;
    amount_paid: number;
    status: RegistrationStatus;
    ticket_serial: string;
    token_hint?: string;
    tx_ref: string;
    confirmed_at: string | null;
    is_test: boolean;
  };
  event: MasterclassEvent;
  community_links: CommunityLink[];
  share_registration_url: string;
  verify_url: string;
  session_token?: string;
  session_expires_at?: number;
}

