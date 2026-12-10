import {
  PAYSTACK_CURRENCY_CODES,
  type ExchangeRatesSnapshot,
  type SupportedCurrency,
  normalizeSupportedCurrency,
} from '../shared/currencies.ts';

const FX_CACHE_TTL_MS = 15 * 60 * 1000;
const PAYSTACK_BALANCE_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedFx: { expiresAt: number; snapshot: ExchangeRatesSnapshot } | null = null;
const cachedPaystackCurrencies = new Map<
  string,
  { expiresAt: number; currencies: SupportedCurrency[] }
>();

async function fetchJsonWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 5500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function getLiveExchangeRates(forceRefresh = false): Promise<ExchangeRatesSnapshot> {
  if (!forceRefresh && cachedFx && cachedFx.expiresAt > Date.now()) {
    return cachedFx.snapshot;
  }

  // Provider 1: ExchangeRate-API open access endpoint (NGN base, live rates, no API key required)
  try {
    const res = await fetchJsonWithTimeout('https://open.er-api.com/v6/latest/NGN');
    if (res.ok) {
      const json = (await res.json()) as {
        result?: string;
        time_last_update_utc?: string;
        rates?: Record<string, number>;
      };
      if (json.result === 'success' && json.rates) {
        const rates: Partial<Record<SupportedCurrency, number>> = { NGN: 1 };
        let validCount = 0;
        for (const code of PAYSTACK_CURRENCY_CODES) {
          const val = json.rates[code];
          if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
            rates[code] = code === 'NGN' ? 1 : val;
            if (code !== 'NGN') validCount++;
          }
        }
        if (validCount >= 4) {
          const snapshot: ExchangeRatesSnapshot = {
            base: 'NGN',
            available: true,
            provider: 'open.er-api.com',
            updated_at: json.time_last_update_utc || new Date().toUTCString(),
            rates,
          };
          cachedFx = { expiresAt: Date.now() + FX_CACHE_TTL_MS, snapshot };
          return snapshot;
        }
      }
    }
  } catch {
    // Fall through to secondary live FX provider
  }

  // Provider 2: Fawazahmed0 Currency API via jsDelivr CDN (NGN base, live rates)
  try {
    const res = await fetchJsonWithTimeout(
      'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/ngn.json',
    );
    if (res.ok) {
      const json = (await res.json()) as {
        date?: string;
        ngn?: Record<string, number>;
      };
      if (json.ngn) {
        const rates: Partial<Record<SupportedCurrency, number>> = { NGN: 1 };
        let validCount = 0;
        for (const code of PAYSTACK_CURRENCY_CODES) {
          const val = json.ngn[code.toLowerCase()];
          if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
            rates[code] = code === 'NGN' ? 1 : val;
            if (code !== 'NGN') validCount++;
          }
        }
        if (validCount >= 4) {
          const snapshot: ExchangeRatesSnapshot = {
            base: 'NGN',
            available: true,
            provider: 'currency-api (jsdelivr)',
            updated_at: json.date || new Date().toISOString().slice(0, 10),
            rates,
          };
          cachedFx = { expiresAt: Date.now() + FX_CACHE_TTL_MS, snapshot };
          return snapshot;
        }
      }
    }
  } catch {
    // Live FX temporarily unreachable; never inject hardcoded fake rates
  }

  if (cachedFx) {
    return cachedFx.snapshot;
  }

  return {
    base: 'NGN',
    available: false,
    provider: null,
    updated_at: null,
    rates: { NGN: 1 },
  };
}

/**
 * Checks which currencies are currently enabled on the merchant's Paystack integration
 * via Paystack's GET /balance endpoint. Never logs or exposes balances.
 */
export async function getPaystackMerchantCurrencies(
  secretKey: string,
  forceRefresh = false,
): Promise<{ checked: boolean; currencies: SupportedCurrency[] | null }> {
  const key = secretKey.trim();
  if (!key) {
    return { checked: false, currencies: null };
  }

  const cacheKey = `${key.slice(0, 12)}:${key.length}`;
  const cached = cachedPaystackCurrencies.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return { checked: true, currencies: cached.currencies };
  }

  try {
    const res = await fetchJsonWithTimeout('https://api.paystack.co/balance', {
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
    });
    const json = (await res.json()) as {
      status?: boolean;
      data?: Array<{ currency?: string }>;
    };

    if (!res.ok || json.status !== true || !Array.isArray(json.data)) {
      return { checked: false, currencies: null };
    }

    const enabled = Array.from(
      new Set(
        json.data
          .map((item) => normalizeSupportedCurrency(item?.currency))
          .filter((c): c is SupportedCurrency => Boolean(c)),
      ),
    );

    if (enabled.length === 0) {
      return { checked: false, currencies: null };
    }

    cachedPaystackCurrencies.set(cacheKey, {
      expiresAt: Date.now() + PAYSTACK_BALANCE_CACHE_TTL_MS,
      currencies: enabled,
    });
    return { checked: true, currencies: enabled };
  } catch {
    return { checked: false, currencies: null };
  }
}

export function clearFxAndPaystackCacheForTests(): void {
  cachedFx = null;
  cachedPaystackCurrencies.clear();
}
