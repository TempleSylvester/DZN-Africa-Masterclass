export const PRIMARY_ADMIN_EMAIL = 'dznafrica@gmail.com';

// Salted scrypt digest for the initial server-side Admin Passcode (never stored in plaintext).
export const DEFAULT_ADMIN_PASSCODE_CREDENTIAL = {
  salt: '0cec712298fc41c4539f47bc5abe7ebf',
  hash: '675dc93d49be4b35aa298271e298afa1cb293aae244954da9acb864cc3c4767c811d41cad09294050a394948f5c18f029c5b52e409206d0064552241d7458ba9',
} as const;

interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

const jwksCache = new Map<string, { keys: JwkKey[]; expiresAt: number }>();

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtPart<T = Record<string, unknown>>(part: string): T | null {
  try {
    const bytes = base64UrlToUint8Array(part);
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

async function fetchJwksKeys(jwksUrl: string, forceRefresh = false): Promise<JwkKey[]> {
  const cached = jwksCache.get(jwksUrl);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.keys;
  }

  const res = await fetch(jwksUrl, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`Unable to fetch signing keys (${res.status}).`);
  }
  const body = (await res.json()) as { keys?: JwkKey[] };
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  jwksCache.set(jwksUrl, { keys, expiresAt: Date.now() + 30 * 60 * 1000 });
  return keys;
}

async function verifyJwtSignatureWithJwks(
  token: string,
  jwksUrl: string,
): Promise<{
  header: { alg?: string; kid?: string; typ?: string };
  payload: Record<string, unknown>;
}> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed authentication token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJwtPart<{ alg?: string; kid?: string; typ?: string }>(headerB64);
  const payload = decodeJwtPart<Record<string, unknown>>(payloadB64);
  if (!header || !payload) {
    throw new Error('Invalid token encoding.');
  }

  const alg = header.alg || '';
  if (alg !== 'RS256' && alg !== 'ES256') {
    throw new Error(`Unsupported signing algorithm: ${alg || 'unknown'}.`);
  }

  let keys = await fetchJwksKeys(jwksUrl, false);
  let matched = keys.find((k) => (!header.kid || k.kid === header.kid) && (!k.alg || k.alg === alg));
  if (!matched && header.kid) {
    keys = await fetchJwksKeys(jwksUrl, true);
    matched = keys.find((k) => k.kid === header.kid && (!k.alg || k.alg === alg));
  }
  if (!matched) {
    throw new Error('No matching public signing key found for token.');
  }

  const importAlg =
    alg === 'RS256'
      ? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
      : { name: 'ECDSA', namedCurve: 'P-256' };
  const verifyAlg =
    alg === 'RS256'
      ? { name: 'RSASSA-PKCS1-v1_5' }
      : { name: 'ECDSA', hash: 'SHA-256' };

  const cryptoKey = await globalThis.crypto.subtle.importKey('jwk', matched, importAlg, false, ['verify']);
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signatureBytes = base64UrlToUint8Array(sigB64);

  const valid = await globalThis.crypto.subtle.verify(
    verifyAlg,
    cryptoKey,
    signatureBytes as BufferSource,
    signingInput as BufferSource,
  );

  if (!valid) {
    throw new Error('Cryptographic signature verification failed.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < nowSec - 60) {
    throw new Error('Google authentication session has expired. Please sign in again.');
  }
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 60) {
    throw new Error('Authentication token is not active yet.');
  }

  return { header, payload };
}

export async function verifyGoogleCredential(params: {
  accessToken?: string;
  idToken?: string;
  supabaseAccessToken?: string;
  googleClientId?: string;
  supabaseUrl?: string;
  supabaseServerKey?: string;
  supabaseJwksUrl?: string;
  googleJwksUrl?: string;
}): Promise<
  | { ok: true; email: string; name: string; provider: 'google_oauth2' | 'google_gis' | 'supabase_google' }
  | { ok: false; status: number; error: string }
> {
  const accessToken = typeof params.accessToken === 'string' ? params.accessToken.trim() : '';
  const idToken = typeof params.idToken === 'string' ? params.idToken.trim() : '';
  const supabaseToken = typeof params.supabaseAccessToken === 'string' ? params.supabaseAccessToken.trim() : '';

  if (accessToken) {
    const clientId = params.googleClientId?.trim() || '';
    if (!clientId) {
      return {
        ok: false,
        status: 503,
        error: 'Google Sign-In is not configured on the server (GOOGLE_CLIENT_ID / VITE_GOOGLE_CLIENT_ID missing).',
      };
    }

    try {
      const [tokenInfoRes, userInfoRes] = await Promise.all([
        fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`, {
          headers: { Accept: 'application/json' },
        }),
        fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
        }),
      ]);

      if (!tokenInfoRes.ok) {
        return {
          ok: false,
          status: 401,
          error: 'Google Sign-In token could not be verified or has expired. Please try again.',
        };
      }

      const tokenInfo = (await tokenInfoRes.json()) as {
        aud?: string;
        azp?: string;
        expires_in?: string | number;
      };
      const tokenAud = String(tokenInfo.aud || '').trim();
      const tokenAzp = String(tokenInfo.azp || '').trim();
      if (tokenAud !== clientId && tokenAzp !== clientId) {
        return {
          ok: false,
          status: 401,
          error: 'Google Sign-In client ID mismatch. Please sign in from the authorized app domain.',
        };
      }

      if (tokenInfo.expires_in !== undefined && Number(tokenInfo.expires_in) <= 0) {
        return {
          ok: false,
          status: 401,
          error: 'Google Sign-In session expired. Please try again.',
        };
      }

      if (!userInfoRes.ok) {
        return {
          ok: false,
          status: 401,
          error: 'Unable to retrieve your Google account profile. Please try again.',
        };
      }

      const userInfo = (await userInfoRes.json()) as {
        email?: string;
        email_verified?: boolean;
        name?: string;
      };

      if (userInfo.email_verified !== true) {
        return {
          ok: false,
          status: 403,
          error: 'Your Google account email must be verified.',
        };
      }

      const email = String(userInfo.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        return {
          ok: false,
          status: 401,
          error: 'Google account email missing from profile.',
        };
      }

      const name = String(userInfo.name || email.split('@')[0] || 'Administrator').trim();
      return { ok: true, email, name, provider: 'google_oauth2' };
    } catch {
      return {
        ok: false,
        status: 502,
        error: 'Network error verifying Google account. Please try again.',
      };
    }
  }

  if (idToken) {
    const clientId = params.googleClientId?.trim() || '';
    if (!clientId) {
      return {
        ok: false,
        status: 503,
        error: 'Google Sign-In is not configured on the server (GOOGLE_CLIENT_ID missing).',
      };
    }

    try {
      const { payload } = await verifyJwtSignatureWithJwks(
        idToken,
        params.googleJwksUrl?.trim() || 'https://www.googleapis.com/oauth2/v3/certs',
      );
      const iss = String(payload.iss || '');
      if (iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') {
        return { ok: false, status: 401, error: 'Google token issuer mismatch.' };
      }
      if (String(payload.aud || '') !== clientId) {
        return { ok: false, status: 401, error: 'Google token audience mismatch.' };
      }
      if (payload.email_verified !== true) {
        return { ok: false, status: 403, error: 'Your Google account email must be verified.' };
      }
      const email = String(payload.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        return { ok: false, status: 401, error: 'Google account email missing from credential.' };
      }
      const name = String(payload.name || email.split('@')[0] || 'Administrator').trim();
      return { ok: true, email, name, provider: 'google_gis' };
    } catch (err) {
      return {
        ok: false,
        status: 401,
        error: err instanceof Error ? err.message : 'Unable to verify Google credential.',
      };
    }
  }

  if (supabaseToken) {
    const baseUrl = params.supabaseUrl?.trim().replace(/\/+$/, '') || '';
    if (!baseUrl) {
      return { ok: false, status: 503, error: 'Supabase Auth is not configured on the server.' };
    }

    const parts = supabaseToken.split('.');
    if (parts.length !== 3) {
      return { ok: false, status: 401, error: 'Malformed Supabase session token.' };
    }
    const header = decodeJwtPart<{ alg?: string }>(parts[0]);
    const alg = header?.alg || '';

    // Asymmetric tokens (RS256/ES256): verify via JWKS; Legacy symmetric HS256: verify via Supabase Auth /user endpoint
    if (alg === 'RS256' || alg === 'ES256') {
      try {
        const jwksUrl = params.supabaseJwksUrl?.trim() || `${baseUrl}/auth/v1/.well-known/jwks.json`;
        const { payload } = await verifyJwtSignatureWithJwks(supabaseToken, jwksUrl);
        if (String(payload.iss || '').replace(/\/+$/, '') !== `${baseUrl}/auth/v1`) {
          return { ok: false, status: 401, error: 'Supabase token issuer mismatch.' };
        }
        const appMeta = (payload.app_metadata || {}) as { provider?: string; providers?: string[] };
        const userMeta = (payload.user_metadata || {}) as { full_name?: string; name?: string; email_verified?: boolean };
        const isGoogle =
          appMeta.provider === 'google' ||
          (Array.isArray(appMeta.providers) && appMeta.providers.includes('google'));
        if (!isGoogle) {
          return { ok: false, status: 403, error: 'Please sign in with Google.' };
        }
        if (userMeta.email_verified === false) {
          return { ok: false, status: 403, error: 'Your Google email address is not verified.' };
        }
        const email = String(payload.email || '').trim().toLowerCase();
        if (!email || !email.includes('@')) {
          return { ok: false, status: 401, error: 'Google email address not found in session.' };
        }
        const name = String(userMeta.full_name || userMeta.name || email.split('@')[0] || 'Administrator').trim();
        return { ok: true, email, name, provider: 'supabase_google' };
      } catch (err) {
        return {
          ok: false,
          status: 401,
          error: err instanceof Error ? err.message : 'Unable to verify Google login session.',
        };
      }
    }

    const serverKey = params.supabaseServerKey?.trim() || '';
    if (!serverKey) {
      return { ok: false, status: 503, error: 'Server configuration missing for Supabase session verification.' };
    }

    try {
      const userRes = await fetch(`${baseUrl}/auth/v1/user`, {
        headers: {
          apikey: serverKey,
          Authorization: `Bearer ${supabaseToken}`,
        },
      });
      if (!userRes.ok) {
        return { ok: false, status: 401, error: 'Google login session could not be verified.' };
      }
      const userJson = (await userRes.json()) as {
        email?: string;
        email_confirmed_at?: string | null;
        app_metadata?: { provider?: string; providers?: string[] };
        user_metadata?: { full_name?: string; name?: string; email_verified?: boolean };
      };
      const isGoogle =
        userJson.app_metadata?.provider === 'google' ||
        (Array.isArray(userJson.app_metadata?.providers) && userJson.app_metadata.providers.includes('google'));
      if (!isGoogle) {
        return { ok: false, status: 403, error: 'Please sign in with Google.' };
      }
      if (!userJson.email_confirmed_at && userJson.user_metadata?.email_verified !== true) {
        return { ok: false, status: 403, error: 'Your Google email must be verified.' };
      }
      const email = String(userJson.email || '').trim().toLowerCase();
      if (!email) {
        return { ok: false, status: 401, error: 'No verified email found on this Google account.' };
      }
      const name = String(
        userJson.user_metadata?.full_name || userJson.user_metadata?.name || email.split('@')[0] || 'Administrator',
      ).trim();
      return { ok: true, email, name, provider: 'supabase_google' };
    } catch {
      return { ok: false, status: 502, error: 'Could not reach authentication verification service.' };
    }
  }

  return { ok: false, status: 400, error: 'Missing Google sign-in token.' };
}

export function renderOAuthPopupCallbackHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Completing Google Sign-In...</title>
  </head>
  <body style="font-family:sans-serif;background:#FAF7F2;color:#100900;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
    <div style="text-align:center;padding:24px;">
      <p style="font-weight:600;margin:0 0 8px;">Finishing Google Sign-In...</p>
      <p style="font-size:13px;color:#845522;margin:0;">You can close this window if it does not close automatically.</p>
    </div>
    <script>
      (function () {
        var searchParams = new URLSearchParams(window.location.search || '');
        var hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
        var payload = {
          type: 'DZN_GOOGLE_OAUTH_CALLBACK',
          code: searchParams.get('code') || '',
          access_token: hashParams.get('access_token') || '',
          error: searchParams.get('error_description') || searchParams.get('error') || hashParams.get('error_description') || hashParams.get('error') || ''
        };
        if (window.opener) {
          try {
            window.opener.postMessage(payload, window.location.origin);
          } catch (e) {}
          window.close();
        } else {
          window.location.replace('/?view=admin');
        }
      })();
    </script>
  </body>
</html>`;
}
