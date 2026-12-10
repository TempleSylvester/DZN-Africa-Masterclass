/**
 * Derives the 4-digit Class Portal Access Code from the end of a ticket serial
 * (for example, "MC-2027-0008" or "TEST-MC-2027-0008" -> "0008").
 */
export function extractPortalAccessCode(ticketSerial?: string | null): string {
  const cleaned = String(ticketSerial || '').trim().toUpperCase();
  if (!cleaned) return '';
  const match = cleaned.match(/(\d{4})$/);
  if (match) return match[1];
  return cleaned.slice(-4);
}
