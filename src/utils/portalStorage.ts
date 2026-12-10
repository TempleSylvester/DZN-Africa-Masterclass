export const PORTAL_SESSIONS_STORAGE_KEY = 'dzn_portal_sessions_v2';
const LEGACY_PORTAL_STORAGE_KEY = 'dzn_portal_session_v1';

export interface StoredTicketSession {
  ticketSerial: string;
  participantName: string;
  eventTitle?: string;
  sessionToken: string;
  expiresAt: number;
  accessCode?: string | null;
  lastUsedAt: number;
}

export interface PortalSessionStore {
  initialized: boolean;
  activeTicketSerial: string | null;
  sessions: Record<string, StoredTicketSession>;
}

function normalizeSerial(serial: string | null | undefined): string {
  return (serial || '').trim().toUpperCase();
}

function readRawStore(): PortalSessionStore {
  const empty: PortalSessionStore = { initialized: false, activeTicketSerial: null, sessions: {} };
  try {
    if (typeof window === 'undefined' || !window.localStorage) return empty;
    // Remove legacy single-slot key so shared devices never overwrite another attendee's session
    window.localStorage.removeItem(LEGACY_PORTAL_STORAGE_KEY);

    const raw = window.localStorage.getItem(PORTAL_SESSIONS_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<PortalSessionStore>;
    const now = Date.now();
    const cleanedSessions: Record<string, StoredTicketSession> = {};

    if (parsed && parsed.sessions && typeof parsed.sessions === 'object') {
      for (const [k, entry] of Object.entries(parsed.sessions)) {
        const serial = normalizeSerial(entry?.ticketSerial || k);
        if (
          serial &&
          entry &&
          typeof entry.sessionToken === 'string' &&
          entry.sessionToken &&
          typeof entry.expiresAt === 'number' &&
          entry.expiresAt > now
        ) {
          cleanedSessions[serial] = {
            ticketSerial: serial,
            participantName:
              typeof entry.participantName === 'string' && entry.participantName
                ? entry.participantName
                : 'Participant',
            eventTitle: typeof entry.eventTitle === 'string' ? entry.eventTitle : undefined,
            sessionToken: entry.sessionToken,
            expiresAt: entry.expiresAt,
            accessCode: typeof entry.accessCode === 'string' && entry.accessCode ? entry.accessCode : null,
            lastUsedAt: typeof entry.lastUsedAt === 'number' ? entry.lastUsedAt : now,
          };
        }
      }
    }

    const active = normalizeSerial(parsed?.activeTicketSerial);
    return {
      initialized: true,
      activeTicketSerial: active && cleanedSessions[active] ? active : null,
      sessions: cleanedSessions,
    };
  } catch {
    return empty;
  }
}

function writeStore(store: PortalSessionStore): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      PORTAL_SESSIONS_STORAGE_KEY,
      JSON.stringify({
        initialized: true,
        activeTicketSerial: store.activeTicketSerial,
        sessions: store.sessions,
      }),
    );
  } catch {
    // Ignore storage quota or private-browsing errors; HttpOnly cookie remains active
  }
}

export function getPortalStoreState(): PortalSessionStore {
  return readRawStore();
}

export function listSavedTicketSessions(): StoredTicketSession[] {
  const store = readRawStore();
  return Object.values(store.sessions).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

export function getActiveTicketSession(): StoredTicketSession | null {
  const store = readRawStore();
  if (!store.activeTicketSerial) return null;
  return store.sessions[store.activeTicketSerial] || null;
}

export function getTicketSessionBySerial(ticketSerial: string | null | undefined): StoredTicketSession | null {
  const serial = normalizeSerial(ticketSerial);
  if (!serial) return null;
  const store = readRawStore();
  return store.sessions[serial] || null;
}

export function upsertTicketSession(input: {
  ticketSerial?: string | null;
  participantName?: string | null;
  eventTitle?: string | null;
  sessionToken?: string | null;
  expiresAt?: number | null;
  accessCode?: string | null;
  makeActive?: boolean;
}): void {
  const serial = normalizeSerial(input.ticketSerial);
  if (!serial) return;

  const store = readRawStore();
  const existing = store.sessions[serial];
  const sessionToken = input.sessionToken || existing?.sessionToken || '';
  const expiresAt =
    typeof input.expiresAt === 'number' && input.expiresAt > Date.now()
      ? input.expiresAt
      : existing?.expiresAt || 0;

  if (!sessionToken || expiresAt <= Date.now()) return;

  const accessCode =
    input.accessCode !== undefined ? input.accessCode : existing?.accessCode || null;

  store.sessions[serial] = {
    ticketSerial: serial,
    participantName: input.participantName?.trim() || existing?.participantName || 'Participant',
    eventTitle: input.eventTitle?.trim() || existing?.eventTitle,
    sessionToken,
    expiresAt,
    accessCode,
    lastUsedAt: Date.now(),
  };

  if (input.makeActive !== false) {
    store.activeTicketSerial = serial;
  }
  store.initialized = true;
  writeStore(store);
}

export function setActiveTicketSerial(ticketSerial: string | null): void {
  const store = readRawStore();
  const serial = normalizeSerial(ticketSerial);
  if (serial && store.sessions[serial]) {
    store.sessions[serial].lastUsedAt = Date.now();
    store.activeTicketSerial = serial;
  } else {
    store.activeTicketSerial = null;
  }
  store.initialized = true;
  writeStore(store);
}

export function removeTicketSession(ticketSerial: string | null | undefined): void {
  const store = readRawStore();
  const serial = normalizeSerial(ticketSerial);
  if (serial && store.sessions[serial]) {
    delete store.sessions[serial];
  }
  if (store.activeTicketSerial === serial) {
    store.activeTicketSerial = null;
  }
  store.initialized = true;
  writeStore(store);
}

export function clearAllPortalSessions(): void {
  writeStore({ initialized: true, activeTicketSerial: null, sessions: {} });
}
