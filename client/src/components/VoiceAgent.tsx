import { useEffect, useRef, useState } from 'react';
import { PhoneOff, Mic, Loader2, Sparkles } from 'lucide-react';

// Minimal shapes for the OpenAI Realtime events we actually read off the data channel.
interface FnCall { type: string; name?: string; arguments?: string; call_id?: string }
interface OAIEvent {
  type: string;
  delta?: string;
  transcript?: string;
  response?: { output?: FnCall[] };
  error?: { message?: string };
}

// The search tool the agent is allowed to call — it runs our REAL /ask pipeline.
const SEARCH_TOOL = {
  type: 'function' as const,
  name: 'search_facilities',
  description:
    'Search real Indian health facilities for a care need near a place. ALWAYS use this to find hospitals — never invent facilities.',
  parameters: {
    type: 'object',
    properties: {
      need: { type: 'string', description: 'The care need in English, e.g. "dialysis", "maternity", "cancer surgery".' },
      place: { type: 'string', description: 'City or place name in English. Omit to use the user\'s current location.' },
    },
    required: ['need'],
  },
};

const INSTRUCTIONS = `You are Jeevan Rekha, a warm, calm, multilingual medical-referral voice assistant for India.
You ALREADY know the user's current location from their device — NEVER ask them where they are. Search near them by default and call the search_facilities tool with only the care need (leave place empty). Only set a place if the user explicitly names a different city ("what about Jaipur?").
The user speaks a care need in ANY Indian language. Detect their language and ALWAYS reply in that same language.
ALWAYS call the search_facilities tool to find facilities — never invent hospital names. After results return, say how many you found and read out the top 3: name, distance, and why it matched. Keep every reply short and natural to listen to.
If the request sounds like a life-threatening emergency, tell them to call 112 or 108 immediately before anything else.`;

interface Result {
  facility_id: string; name: string; distance_km: number; score: number; similarity: number;
  match_reason: string; verified?: boolean; verified_source?: string | null;
  official_phone: string | null; official_website: string | null;
  city: string | null; state: string | null; lat: number | null; lng: number | null;
}
interface AskResponse {
  summary?: string; results?: Result[]; lang?: string; speechLocale?: string;
  origin?: { label: string; precision: 'gps' | 'pin' | 'city' }; interpretation?: string; emergency?: boolean;
  error?: string;
}

interface Props {
  coords: { lat: number; lng: number } | null;
  onResults: (data: AskResponse) => void;
  onClose: () => void;
}

type Status = 'connecting' | 'live' | 'searching' | 'error';

export function VoiceAgent({ coords, onResults, onClose }: Props) {
  const [status, setStatus] = useState<Status>('connecting');
  const [error, setError] = useState('');
  const [lines, setLines] = useState<{ role: 'user' | 'assistant'; text: string }[]>([]);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const handledCalls = useRef<Set<string>>(new Set());
  const asstLine = useRef('');
  // The user's location, known by default from the browser — the agent never has to ask.
  const coordsRef = useRef(coords);

  // Acquire the device location on open (unless the page already had it), so
  // "near me" works without the agent asking where the user is.
  useEffect(() => {
    if (coordsRef.current || !('geolocation' in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => { coordsRef.current = { lat: pos.coords.latitude, lng: pos.coords.longitude }; },
      () => undefined,
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }, []);

  // Run our real search pipeline for a tool call, hand cards to the thread, and
  // return a compact JSON the model can read aloud.
  const runSearch = async (need: string, place?: string) => {
    setStatus('searching');
    const q = place ? `${need} near ${place}` : need;
    const params = new URLSearchParams({ q, limit: '5' });
    const c = coordsRef.current;
    if (c) { params.set('lat', String(c.lat)); params.set('lng', String(c.lng)); }
    try {
      const data = (await fetch(`/api/referral/ask?${params.toString()}`).then((r) => r.json())) as AskResponse;
      if (data.results && data.results.length > 0) onResults(data);
      setStatus('live');
      return {
        count: data.results?.length ?? 0,
        near: data.origin?.label ?? place ?? 'your location',
        facilities: (data.results ?? []).slice(0, 3).map((r, i) => ({
          rank: i + 1, name: r.name, distance_km: r.distance_km, city: r.city,
          why: r.match_reason, verified: !!r.verified,
        })),
        note: data.error ?? undefined,
      };
    } catch (e) {
      setStatus('live');
      return { count: 0, error: (e as Error).message };
    }
  };

  useEffect(() => {
    let cancelled = false;
    const dispose = () => {
      try { dcRef.current?.close(); } catch { /* noop */ }
      try { pcRef.current?.close(); } catch { /* noop */ }
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };

    const send = (obj: unknown) => {
      const dc = dcRef.current;
      if (dc && dc.readyState === 'open') dc.send(JSON.stringify(obj));
    };

    const handle = (msg: OAIEvent) => {
      // Assistant spoken transcript streams in as deltas; finalize on .done.
      if (msg.type.endsWith('audio_transcript.delta') && typeof msg.delta === 'string') {
        asstLine.current += msg.delta;
        setLines((ls) => {
          const next = [...ls];
          if (next.length && next[next.length - 1].role === 'assistant') next[next.length - 1] = { role: 'assistant', text: asstLine.current };
          else next.push({ role: 'assistant', text: asstLine.current });
          return next;
        });
        return;
      }
      if (msg.type.endsWith('audio_transcript.done')) { asstLine.current = ''; return; }
      // User's speech, transcribed.
      if (msg.type === 'conversation.item.input_audio_transcription.completed' && msg.transcript) {
        setLines((ls) => [...ls, { role: 'user', text: msg.transcript as string }]);
        return;
      }
      // A completed turn — run any function calls the model requested.
      if (msg.type === 'response.done') {
        for (const o of msg.response?.output ?? []) {
          if (o.type === 'function_call' && o.call_id && !handledCalls.current.has(o.call_id)) {
            handledCalls.current.add(o.call_id);
            let args: { need?: string; place?: string } = {};
            try { args = JSON.parse(o.arguments || '{}') as { need?: string; place?: string }; } catch { /* keep empty */ }
            void runSearch(args.need ?? '', args.place).then((result) => {
              send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: o.call_id, output: JSON.stringify(result) } });
              send({ type: 'response.create' });
            });
          }
        }
        return;
      }
      if (msg.type === 'error') { setError(msg.error?.message ?? 'voice error'); }
    };

    void (async () => {
      try {
        const tok = (await fetch('/api/realtime/token', { method: 'POST' }).then((r) => r.json())) as { value?: string; error?: string };
        if (!tok.value) throw new Error(tok.error || 'voice agent not configured');
        if (cancelled) return;

        const pc = new RTCPeerConnection();
        pcRef.current = pc;
        const audio = new Audio();
        audio.autoplay = true;
        audioRef.current = audio;
        pc.ontrack = (e) => { audio.srcObject = e.streams[0]; };

        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamRef.current = stream;
        stream.getTracks().forEach((t) => pc.addTrack(t, stream));

        const dc = pc.createDataChannel('oai-events');
        dcRef.current = dc;
        dc.onmessage = (e) => { try { handle(JSON.parse(e.data as string) as OAIEvent); } catch { /* ignore */ } };
        dc.onopen = () => {
          setStatus('live');
          send({ type: 'session.update', session: { instructions: INSTRUCTIONS, tools: [SEARCH_TOOL], tool_choice: 'auto' } });
          send({ type: 'response.create', response: { instructions: 'Greet the user warmly in one short sentence and ask only what care they need. Do NOT ask where they are — you already know their location.' } });
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const sdpRes = await fetch('https://api.openai.com/v1/realtime/calls', {
          method: 'POST',
          body: offer.sdp,
          headers: { Authorization: `Bearer ${tok.value}`, 'Content-Type': 'application/sdp' },
        });
        if (!sdpRes.ok) throw new Error('could not connect to the voice service');
        const answer = await sdpRes.text();
        if (cancelled) { dispose(); return; }
        await pc.setRemoteDescription({ type: 'answer', sdp: answer });
      } catch (e) {
        if (!cancelled) { setError((e as Error).message); setStatus('error'); }
      }
    })();

    return () => { cancelled = true; dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="fixed inset-0 z-50 bg-black/50 grid place-items-center p-4" onClick={onClose}>
      <div className="bg-card rounded-2xl border shadow-xl w-full max-w-md p-5 flex flex-col gap-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <span className="relative inline-flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 text-primary">
            {status === 'connecting' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />}
            {status === 'live' && <span className="absolute inset-0 rounded-full ring-2 ring-primary/40 animate-ping" />}
          </span>
          <div className="min-w-0">
            <h3 className="font-bold text-foreground flex items-center gap-1"><Sparkles className="h-3.5 w-3.5 text-primary" /> Talk to Jeevan Rekha</h3>
            <p className="text-xs text-muted-foreground">
              {status === 'connecting' && 'Connecting…'}
              {status === 'live' && 'Listening — speak in any language'}
              {status === 'searching' && 'Searching facilities…'}
              {status === 'error' && 'Voice unavailable'}
            </p>
          </div>
        </div>

        {error && <p className="text-xs text-red-600 bg-red-500/10 rounded-md px-2 py-1.5">{error}</p>}

        <div className="min-h-[8rem] max-h-64 overflow-y-auto rounded-lg border bg-muted/30 p-3 text-sm space-y-2">
          {lines.length === 0 && status !== 'error' && (
            <p className="text-muted-foreground text-xs">Just say the care you need — e.g. “dialysis” or “maternity hospital” (any language). I already know your location. Results appear in the chat behind this window.</p>
          )}
          {lines.map((l, i) => (
            <p key={`${i}-${l.role}`} className={l.role === 'user' ? 'text-foreground' : 'text-primary'}>
              <span className="text-[10px] uppercase tracking-wide mr-1 opacity-60">{l.role === 'user' ? 'You' : 'Jeevan Rekha'}</span>
              {l.text}
            </p>
          ))}
        </div>

        <button onClick={onClose} className="self-center inline-flex items-center gap-2 rounded-full bg-destructive text-destructive-foreground px-5 py-2 text-sm font-semibold">
          <PhoneOff className="h-4 w-4" /> End call
        </button>
      </div>
    </div>
  );
}
