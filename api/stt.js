import { groqKeys } from '../lib/llm.js';
// Speech to text. Providers are tried in order and skipped when their key is missing:
// Sarvam (built for Hindi, Hinglish and Indian English), Deepgram (multilingual, code-switching),
// then Groq Whisper, which is free, so the app keeps working when the credits run out.

const MAX_BYTES = 2_000_000;   // about 60 s of 16 kHz 16-bit mono WAV

export async function POST(request) {
  const audio = Buffer.from(await request.arrayBuffer());
  if (audio.length < 1000 || audio.length > MAX_BYTES) {
    return Response.json({ error: 'Audio is missing or longer than about a minute.' }, { status: 400 });
  }
  const t0 = Date.now();
  for (const [provider, transcribe] of available()) {
    try {
      return Response.json({ text: (await transcribe(audio)).trim(), provider, ms: Date.now() - t0 });
    } catch (e) {
      console.error(provider, e.message);
    }
  }
  return Response.json({ error: 'Could not hear that. Please say it again.' }, { status: 502 });
}

// Order from the test bench (14 Dec): on the same Hinglish audio Whisper with a style prompt kept 96% of
// English words in 1.2 s with no errors; Deepgram nova-3 kept 97% but took 3.1 s and failed 25 times
// with network errors, and heard "Excel" as "एक sale". Deepgram stays as the backup.
export const PROVIDERS = { sarvam, whisper, deepgram };
const KEYS = { sarvam: 'SARVAM_API_KEY', deepgram: 'DEEPGRAM_API_KEY', whisper: 'GROQ_API_KEY' };
export const available = () => Object.entries(PROVIDERS).filter(([name]) => process.env[KEYS[name]]);

async function check(r) {
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

function form(audio, fields) {
  const f = new FormData();
  f.append('file', new Blob([audio], { type: 'audio/wav' }), 'answer.wav');
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
}

async function sarvam(audio) {
  const r = await fetch('https://api.sarvam.ai/speech-to-text', {
    method: 'POST',
    headers: { 'api-subscription-key': process.env.SARVAM_API_KEY },
    // codemix: English words stay in English, Hindi words come back in Devanagari
    body: form(audio, { model: 'saaras:v4', mode: 'codemix', language_code: 'unknown' }),
  });
  return (await check(r)).transcript ?? '';
}

async function deepgram(audio) {
  const r = await fetch('https://api.deepgram.com/v1/listen?model=nova-3&language=multi&smart_format=true', {
    method: 'POST',
    headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, 'Content-Type': 'audio/wav' },
    body: audio,
  });
  return (await check(r)).results?.channels?.[0]?.alternatives?.[0]?.transcript ?? '';
}

async function whisper(audio) {
  let lastError;
  for (const key of groqKeys()) {   // next key only when this one is rate limited
    try { return await whisperWith(key, audio); } catch (e) { lastError = e; if (!/^429/.test(e.message)) throw e; }
  }
  throw lastError;
}

async function whisperWith(key, audio) {
  const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    // a style sample: without it, Whisper writes English words said in a Hindi sentence in Devanagari
    // ("इंटर्नशिप"), which breaks the Hindi-share count and English terms in the report. The terms in it are
    // ones the test bench saw misheard (Kanban as "kamban", spaCy as "Spacey").
    body: form(audio, { model: 'whisper-large-v3-turbo', response_format: 'verbose_json', prompt: 'मैंने internship में daily production के Excel reports बनाए, और project में Python, SQL, Power BI dashboard, Kanban board और spaCy use किया।' }),
  });
  const j = await check(r);
  return guessing(j.segments) ? '' : j.text ?? '';
}

// Whisper makes up words from noise and echo ("अधिया वुटारी काथी" in a live test). Its average log-probability
// was -0.07 on clear speech and -2.17 on such output (Groq's no_speech_prob is always 0, so it cannot be used).
// shortcut: threshold from a handful of samples; move it if real noisy-room answers get dropped.
export const guessing = (segments = []) => {
  const secs = segments.reduce((a, s) => a + (s.end - s.start), 0);
  return secs > 0 && segments.reduce((a, s) => a + s.avg_logprob * (s.end - s.start), 0) / secs < -0.8;
};
