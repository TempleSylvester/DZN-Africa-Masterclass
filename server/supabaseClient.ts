export interface SupabaseServerConfig {
  url: string;
  secretKey: string;
  jwksUrl: string;
  configured: boolean;
}

export function getSupabaseServerConfig(): SupabaseServerConfig {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '') || '';
  const secretKey =
    process.env.SUPABASE_SECRET_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    '';
  const jwksUrl =
    process.env.SUPABASE_JWKS_URL?.trim() ||
    (url ? `${url}/auth/v1/.well-known/jwks.json` : '');

  return {
    url,
    secretKey,
    jwksUrl,
    configured: Boolean(url && secretKey),
  };
}

export function buildSupabaseHeaders(secretKey: string, prefer?: string): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: secretKey,
    'Content-Type': 'application/json',
  };
  // New sb_secret_ keys are opaque keys (not JWTs) and must only be sent via `apikey`.
  // Legacy service_role JWTs (eyJ...) are also sent in Authorization Bearer.
  if (!secretKey.startsWith('sb_')) {
    headers.Authorization = `Bearer ${secretKey}`;
  }
  if (prefer) {
    headers.Prefer = prefer;
  }
  return headers;
}

export class SupabaseServerClient {
  public readonly url: string;
  public readonly jwksUrl: string;
  private readonly secretKey: string;

  constructor(config: SupabaseServerConfig) {
    this.url = config.url;
    this.secretKey = config.secretKey;
    this.jwksUrl = config.jwksUrl;
  }

  async request<T = unknown>(
    path: string,
    options: { method?: string; body?: unknown; prefer?: string } = {},
  ): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
    const res = await fetch(`${this.url}/rest/v1/${path}`, {
      method: options.method || 'GET',
      headers: buildSupabaseHeaders(this.secretKey, options.prefer),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let parsed: T | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as T;
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const errMsg =
        (parsed && typeof parsed === 'object' && 'message' in parsed
          ? String((parsed as Record<string, unknown>).message)
          : '') ||
        text ||
        `Supabase HTTP ${res.status}`;
      return { ok: false, status: res.status, data: parsed, error: errMsg };
    }
    return { ok: true, status: res.status, data: parsed };
  }
}

let cachedClient: SupabaseServerClient | null = null;

export function initSupabaseServerClient(): SupabaseServerClient | null {
  const cfg = getSupabaseServerConfig();
  if (!cfg.configured) {
    cachedClient = null;
    return null;
  }
  cachedClient = new SupabaseServerClient(cfg);
  return cachedClient;
}

export function getSupabaseServerClient(): SupabaseServerClient | null {
  return cachedClient || initSupabaseServerClient();
}
