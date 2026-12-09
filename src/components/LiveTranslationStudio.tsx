import { useEffect, useRef, useState } from 'react';
import { Languages, Mic, MicOff, Volume2, AlertCircle } from 'lucide-react';

interface TranscriptEntry {
  id: string;
  source: string;
  translated: string;
  timestamp: string;
}

const TARGET_LANGUAGES = [
  { code: 'fr', label: 'French (Français)' },
  { code: 'es', label: 'Spanish (Español)' },
  { code: 'pt', label: 'Portuguese (Português)' },
  { code: 'ar', label: 'Arabic (العربية)' },
  { code: 'sw', label: 'Swahili (Kiswahili)' },
  { code: 'yo', label: 'Yoruba (Èdè Yorùbá)' },
  { code: 'ig', label: 'Igbo (Asụsụ Igbo)' },
  { code: 'ha', label: 'Hausa' },
  { code: 'de', label: 'German (Deutsch)' },
  { code: 'en', label: 'English' },
];

const VOICE_OPTIONS = [
  { id: '', label: 'Mirror Speaker Voice (Default)' },
  { id: 'Kore', label: 'Kore (Clear & Balanced)' },
  { id: 'Zephyr', label: 'Zephyr (Warm & Crisp)' },
  { id: 'Puck', label: 'Puck (Energetic)' },
  { id: 'Charon', label: 'Charon (Deep & Steady)' },
];

function float32ToPcm16Base64(float32: Float32Array): string {
  const pcm16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const clamped = Math.max(-1, Math.min(1, float32[i]));
    pcm16[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  const bytes = new Uint8Array(pcm16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const pcm16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(pcm16.length);
  for (let i = 0; i < pcm16.length; i++) {
    float32[i] = pcm16[i] / 32768;
  }
  return float32;
}

export function LiveTranslationStudio({ compact = false }: { compact?: boolean }) {
  const [targetLang, setTargetLang] = useState('fr');
  const [voice, setVoice] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [statusText, setStatusText] = useState('Ready to connect');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inputDraft, setInputDraft] = useState('');
  const [outputDraft, setOutputDraft] = useState('');
  const [history, setHistory] = useState<TranscriptEntry[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const isStreamingRef = useRef(false);
  const inputBufferRef = useRef('');
  const outputBufferRef = useRef('');

  const stopTranslation = () => {
    isStreamingRef.current = false;
    setIsStreaming(false);
    setStatusText('Session stopped');

    try {
      processorRef.current?.disconnect();
    } catch {
      // ignore
    }
    processorRef.current = null;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }

    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {
        // ignore
      }
    });
    activeSourcesRef.current.clear();

    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }

    if (inputBufferRef.current || outputBufferRef.current) {
      setHistory((prev) => [
        {
          id: `${Date.now()}`,
          source: inputBufferRef.current.trim(),
          translated: outputBufferRef.current.trim(),
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
        ...prev.slice(0, 14),
      ]);
      inputBufferRef.current = '';
      outputBufferRef.current = '';
      setInputDraft('');
      setOutputDraft('');
    }
  };

  useEffect(() => {
    return () => {
      stopTranslation();
    };
  }, []);

  const playPcmChunk = (base64Audio: string) => {
    const outCtx = outputCtxRef.current;
    if (!outCtx) return;
    if (outCtx.state === 'suspended') {
      outCtx.resume().catch(() => {});
    }

    const floatData = base64Pcm16ToFloat32(base64Audio);
    const audioBuffer = outCtx.createBuffer(1, floatData.length, 24000);
    audioBuffer.getChannelData(0).set(floatData);

    const source = outCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(outCtx.destination);

    const now = outCtx.currentTime;
    const startAt = Math.max(now + 0.02, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration;

    activeSourcesRef.current.add(source);
    source.onended = () => {
      activeSourcesRef.current.delete(source);
    };
  };

  const startTranslation = async () => {
    setErrorMsg(null);
    setStatusText('Requesting microphone...');
    inputBufferRef.current = '';
    outputBufferRef.current = '';
    setInputDraft('');
    setOutputDraft('');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      streamRef.current = stream;

      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      inputCtxRef.current = inputCtx;
      outputCtxRef.current = outputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams({ targetLang });
      if (voice) params.set('voice', voice);
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/live-translate?${params.toString()}`);
      wsRef.current = ws;
      setStatusText('Connecting to live interpreter...');

      ws.onopen = () => {
        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (e) => {
          if (!isStreamingRef.current || ws.readyState !== WebSocket.OPEN) return;
          const base64 = float32ToPcm16Base64(e.inputBuffer.getChannelData(0));
          ws.send(JSON.stringify({ audio: base64 }));
        };

        source.connect(processor);
        processor.connect(inputCtx.destination);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            status?: string;
            error?: string;
            inputTranscript?: string;
            outputTranscript?: string;
            audio?: string;
            interrupted?: boolean;
          };

          if (msg.error) {
            setErrorMsg(msg.error);
            stopTranslation();
            return;
          }
          if (msg.status === 'connected') {
            isStreamingRef.current = true;
            setIsStreaming(true);
            setStatusText('Live translation active — speak naturally');
          }
          if (msg.inputTranscript) {
            inputBufferRef.current += msg.inputTranscript;
            setInputDraft(inputBufferRef.current);
          }
          if (msg.outputTranscript) {
            outputBufferRef.current += msg.outputTranscript;
            setOutputDraft(outputBufferRef.current);
          }
          if (msg.interrupted) {
            activeSourcesRef.current.forEach((s) => {
              try {
                s.stop();
              } catch {
                // ignore
              }
            });
            activeSourcesRef.current.clear();
            if (outputCtxRef.current) {
              nextStartTimeRef.current = outputCtxRef.current.currentTime;
            }
          }
          if (msg.audio) {
            playPcmChunk(msg.audio);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        setErrorMsg('WebSocket connection error during live translation.');
        stopTranslation();
      };

      ws.onclose = () => {
        if (isStreamingRef.current) {
          stopTranslation();
        }
      };
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Microphone access is required for live speech translation.');
      stopTranslation();
    }
  };

  return (
    <div className="rounded-2xl border border-[#845522]/30 bg-[#100900] text-[#F1E5D2] p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#845522]/25 pb-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-[#F5A623]">
            <Languages className="w-4 h-4" />
            <span>Live Session Companion · Speech-to-Speech Translation</span>
          </div>
          <h3 className={`font-display font-bold text-[#F1E5D2] mt-1 ${compact ? 'text-lg' : 'text-xl'}`}>
            Real-Time Masterclass Interpreter
          </h3>
          <p className="text-sm text-[#F1E5D2]/70 mt-1 max-w-2xl">
            Speak or listen to live training sessions in your preferred language with low-latency audio translation and live dual transcripts.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-[#F1E5D2]/80">
          <span
            className={`inline-block w-2 h-2 rounded-full ${isStreaming ? 'bg-[#F5A623]' : 'bg-[#845522]'}`}
            aria-hidden="true"
          />
          <span>{statusText}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-5">
        <div>
          <label className="block text-xs font-medium text-[#F1E5D2]/75 mb-1.5" htmlFor="live-target-lang">
            Translate Spoken Audio To
          </label>
          <select
            id="live-target-lang"
            value={targetLang}
            disabled={isStreaming}
            onChange={(e) => setTargetLang(e.target.value)}
            className="w-full rounded-xl bg-[#291B0A] border border-[#845522]/40 px-3.5 py-2.5 text-sm text-[#F1E5D2] focus:outline-none focus:border-[#F5A623] disabled:opacity-60"
          >
            {TARGET_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#F1E5D2]/75 mb-1.5" htmlFor="live-voice-select">
            Output Voice
          </label>
          <select
            id="live-voice-select"
            value={voice}
            disabled={isStreaming}
            onChange={(e) => setVoice(e.target.value)}
            className="w-full rounded-xl bg-[#291B0A] border border-[#845522]/40 px-3.5 py-2.5 text-sm text-[#F1E5D2] focus:outline-none focus:border-[#F5A623] disabled:opacity-60"
          >
            {VOICE_OPTIONS.map((v) => (
              <option key={v.id || 'mirror'} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-end">
          {!isStreaming ? (
            <button
              type="button"
              onClick={startTranslation}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#F5A623] hover:bg-[#F5A623]/90 text-[#100900] font-semibold text-sm px-5 py-2.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Mic className="w-4 h-4" />
              Start Live Translation
            </button>
          ) : (
            <button
              type="button"
              onClick={stopTranslation}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#F1E5D2] hover:bg-white text-[#100900] font-semibold text-sm px-5 py-2.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <MicOff className="w-4 h-4" />
              Stop Translation
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl bg-red-950/60 border border-red-500/40 px-4 py-3 text-sm text-red-200">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-5">
        <div className="rounded-xl bg-[#291B0A]/70 border border-[#845522]/25 p-4 min-h-[112px]">
          <div className="flex items-center justify-between text-xs text-[#F1E5D2]/60 mb-2">
            <span>Speaker Input Transcript</span>
            <Mic className="w-3.5 h-3.5" />
          </div>
          <p className="text-sm text-[#F1E5D2]/90 leading-relaxed">
            {inputDraft || (isStreaming ? 'Listening for speech...' : 'Start a session to capture spoken audio.')}
          </p>
        </div>

        <div className="rounded-xl bg-[#291B0A]/70 border border-[#845522]/25 p-4 min-h-[112px]">
          <div className="flex items-center justify-between text-xs text-[#F5A623] mb-2">
            <span>Translated Audio &amp; Text</span>
            <Volume2 className="w-3.5 h-3.5" />
          </div>
          <p className="text-sm text-[#F1E5D2] leading-relaxed">
            {outputDraft || (isStreaming ? 'Translated speech plays automatically at 24kHz...' : 'Translated transcript will appear here.')}
          </p>
        </div>
      </div>

      {history.length > 0 && (
        <div className="mt-4 pt-4 border-t border-[#845522]/25 space-y-2 max-h-40 overflow-y-auto">
          <p className="text-xs font-medium text-[#F1E5D2]/60">Recent Session Log</p>
          {history.map((item) => (
            <div key={item.id} className="text-xs text-[#F1E5D2]/80 bg-[#291B0A]/40 rounded-lg px-3 py-2">
              <span className="font-mono text-[#F5A623] mr-2 tabular-nums">{item.timestamp}</span>
              <span className="text-[#F1E5D2]/60">{item.source}</span>
              {item.translated && <span className="block text-[#F1E5D2] mt-0.5">{item.translated}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
