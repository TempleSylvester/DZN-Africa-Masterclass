import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, CheckCircle2, Loader2, Search, Ticket, XCircle } from 'lucide-react';

interface TicketVerifyViewProps {
  initialSerial?: string | null;
  onBackHome: () => void;
}

export function TicketVerifyView({ initialSerial, onBackHome }: TicketVerifyViewProps) {
  const [serialInput, setSerialInput] = useState(initialSerial || '');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{
    valid: boolean;
    serial?: string;
    status?: string;
    participant_display?: string;
    event_title?: string;
    date_range?: string;
    is_test?: boolean;
    error?: string;
  } | null>(null);

  const verifySerial = async (serial: string) => {
    const cleaned = serial.trim().toUpperCase();
    if (!cleaned) return;
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch(`/api/tickets/verify/${encodeURIComponent(cleaned)}`);
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) {
        setResult({ valid: false, error: 'Unable to reach verification service.' });
        return;
      }
      const data = await res.json().catch(() => null);
      if (!data) {
        setResult({ valid: false, error: 'Invalid response from verification service.' });
        return;
      }
      setResult(data);
    } catch {
      setResult({ valid: false, error: 'Unable to reach verification service.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialSerial) {
      verifySerial(initialSerial);
    }
  }, [initialSerial]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    verifySerial(serialInput);
  };

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#100900]">
      <header className="max-w-[960px] mx-auto px-4 sm:px-6 py-5 flex items-center justify-between border-b border-[#E5D9C5]">
        <button
          type="button"
          onClick={onBackHome}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#291B0A] hover:text-[#100900] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Home</span>
        </button>
        <div className="bg-[#100900] rounded-lg px-2.5 py-1.5">
          <img src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`} alt="DZN Africa" className="h-7 w-auto object-contain" />
        </div>
      </header>

      <main className="max-w-xl mx-auto px-4 sm:px-6 py-12">
        <div className="rounded-2xl bg-white border border-[#E5D9C5] p-8">
          <div className="w-11 h-11 rounded-xl bg-[#100900] text-[#F5A623] flex items-center justify-center mb-4">
            <Ticket className="w-5 h-5" />
          </div>
          <h1 className="font-display text-2xl font-bold text-[#100900]">Check a Ticket</h1>
          <p className="text-sm text-[#291B0A]/80 mt-2">
            Enter a DZN Africa ticket number (like MC-2027-0001) to confirm it is valid. Personal contact details stay private.
          </p>

          <form onSubmit={handleSubmit} className="mt-6 flex gap-2">
            <input
              type="text"
              value={serialInput}
              onChange={(e) => setSerialInput(e.target.value)}
              placeholder="MC-2027-0001"
              className="flex-1 rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-3 text-sm font-mono uppercase focus:outline-none focus:border-[#845522]"
            />
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-xl bg-[#100900] text-[#F5A623] font-semibold text-sm px-5 py-3 cursor-pointer"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
              <span>Check Ticket</span>
            </button>
          </form>

          {result && (
            <div
              className={`mt-6 rounded-xl border p-5 ${
                result.valid
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-base">
                {result.valid ? (
                  <>
                    <CheckCircle2 className="w-5 h-5 text-emerald-700" />
                    <span>Valid Ticket</span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-5 h-5 text-red-700" />
                    <span>{result.error || 'Ticket Not Valid'}</span>
                  </>
                )}
              </div>
              {result.serial && (
                <div className="mt-3 space-y-1 text-sm">
                  <p>
                    Ticket Number: <span className="font-mono font-bold">{result.serial}</span>
                  </p>
                  <p>Class: {result.event_title}</p>
                  <p>Dates: {result.date_range}</p>
                  <p>First Name: {result.participant_display}</p>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
