export const PAYSTACK_CURRENCY_CODES = ['NGN', 'USD', 'GHS', 'KES', 'ZAR', 'XOF'] as const;

export type SupportedCurrency = (typeof PAYSTACK_CURRENCY_CODES)[number];

export interface CurrencyMetadata {
  code: SupportedCurrency;
  name: string;
  symbol: string;
  decimals: 0 | 2;
  /**
   * Paystack expects all amounts in subunits (kobo, pesewas, cents).
   * Even though XOF has 0 practical decimal places, Paystack API requires multiplying whole XOF by 100.
   */
  paystackSubunitMultiplier: 100;
}

export const PAYSTACK_CURRENCIES: Record<SupportedCurrency, CurrencyMetadata> = {
  NGN: {
    code: 'NGN',
    name: 'Nigerian Naira',
    symbol: '₦',
    decimals: 0,
    paystackSubunitMultiplier: 100,
  },
  USD: {
    code: 'USD',
    name: 'US Dollar',
    symbol: '$',
    decimals: 2,
    paystackSubunitMultiplier: 100,
  },
  GHS: {
    code: 'GHS',
    name: 'Ghanaian Cedi',
    symbol: '₵',
    decimals: 2,
    paystackSubunitMultiplier: 100,
  },
  KES: {
    code: 'KES',
    name: 'Kenyan Shilling',
    symbol: 'KSh',
    decimals: 2,
    paystackSubunitMultiplier: 100,
  },
  ZAR: {
    code: 'ZAR',
    name: 'South African Rand',
    symbol: 'R',
    decimals: 2,
    paystackSubunitMultiplier: 100,
  },
  XOF: {
    code: 'XOF',
    name: 'West African CFA Franc',
    symbol: 'CFA',
    decimals: 0,
    paystackSubunitMultiplier: 100,
  },
};

export interface ExchangeRatesSnapshot {
  base: 'NGN';
  available: boolean;
  provider: string | null;
  updated_at: string | null;
  rates: Partial<Record<SupportedCurrency, number>>;
}

export function isSupportedCurrency(value: unknown): value is SupportedCurrency {
  return typeof value === 'string' && (PAYSTACK_CURRENCY_CODES as readonly string[]).includes(value.toUpperCase());
}

export function normalizeSupportedCurrency(value: unknown): SupportedCurrency | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  return (PAYSTACK_CURRENCY_CODES as readonly string[]).includes(upper)
    ? (upper as SupportedCurrency)
    : null;
}

export function normalizeAcceptedCurrencies(input: unknown): SupportedCurrency[] {
  if (!Array.isArray(input)) return [...PAYSTACK_CURRENCY_CODES];
  const valid = input
    .map((c) => normalizeSupportedCurrency(c))
    .filter((c): c is SupportedCurrency => Boolean(c));
  const unique = Array.from(new Set(valid));
  if (!unique.includes('NGN')) unique.unshift('NGN');
  return unique.length > 0 ? unique : [...PAYSTACK_CURRENCY_CODES];
}

export function convertFromNgnBase(
  ngnBaseAmount: number,
  targetCurrency: SupportedCurrency,
  rates: Partial<Record<SupportedCurrency, number>>,
): number | null {
  const base = Math.max(0, Number(ngnBaseAmount) || 0);
  if (targetCurrency === 'NGN') {
    return Math.round(base);
  }
  const rate = rates[targetCurrency];
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return null;
  }
  const raw = base * rate;
  const meta = PAYSTACK_CURRENCIES[targetCurrency];
  if (meta.decimals === 0) {
    return Math.max(1, Math.round(raw));
  }
  return Math.max(0.01, Math.round(raw * 100) / 100);
}

export function toPaystackSubunitAmount(amount: number, currency: SupportedCurrency): number {
  const meta = PAYSTACK_CURRENCIES[currency];
  return Math.round(Number(amount) * meta.paystackSubunitMultiplier);
}

export function formatCurrencyAmount(amount: number, currency: string): string {
  const normalized = normalizeSupportedCurrency(currency) || 'NGN';
  const meta = PAYSTACK_CURRENCIES[normalized];
  const numeric = Number(amount) || 0;

  if (normalized === 'NGN') {
    return `₦${Math.round(numeric).toLocaleString('en-NG')}`;
  }
  if (normalized === 'USD') {
    return `$${numeric.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (normalized === 'GHS') {
    return `₵${numeric.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (normalized === 'KES') {
    return `KSh ${numeric.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (normalized === 'ZAR') {
    return `R ${numeric.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  // XOF
  return `CFA ${Math.round(numeric).toLocaleString('en-US')}`;
}
