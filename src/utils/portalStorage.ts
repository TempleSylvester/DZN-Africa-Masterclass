export const PORTAL_STORAGE_KEY = 'dzn_portal_session_v1';

export interface StoredPortalSession {
  sessionToken: string;
  expiresAt: number;
  accessCode?: string | null;
}

export function loadPortalSession(): StoredPortalSession | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(PORTAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPortalSession>;
    if (
      !parsed ||
      typeof parsed.sessionToken !== 'string' ||
      !parsed.sessionToken ||
      typeof parsed.expiresAt !== 'number' ||
      parsed.expiresAt <= Date.now()
    ) {
      window.localStorage.removeItem(PORTAL_STORAGE_KEY);
      return null;
    }
    return {
      sessionToken: parsed.sessionToken,
      expiresAt: parsed.expiresAt,
      accessCode: typeof parsed.accessCode === 'string' && parsed.accessCode ? parsed.accessCode : null,
    };
  } catch {
    return null;
  }
}

export function savePortalSession(session: {
  sessionToken?: string | null;
  expiresAt?: number | null;
  accessCode?: string | null;
}): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const existing = loadPortalSession();
    const sessionToken = session.sessionToken || existing?.sessionToken || '';
    const expiresAt =
      typeof session.expiresAt === 'number' && session.expiresAt > Date.now()
        ? session.expiresAt
        : existing?.expiresAt || 0;
    if (!sessionToken || expiresAt <= Date.now()) return;
    const accessCode =
      session.accessCode !== undefined ? session.accessCode : existing?.accessCode || null;
    window.localStorage.setItem(
      PORTAL_STORAGE_KEY,
      JSON.stringify({ sessionToken, expiresAt, accessCode }),
    );
  } catch {
    // Ignore storage quota or private browsing errors; HttpOnly cookie remains active
  }
}

export function clearPortalSession(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(PORTAL_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
