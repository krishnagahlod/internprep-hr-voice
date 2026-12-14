// Speech to text. Sarvam first (built for Hindi, Hinglish and Indian English); Groq Whisper when Sarvam
// is missing, out of free credit or down, so the app keeps working for free.

const MAX_BYTES = 2_000_000;   // about 60 s of 16 kHz 16-bit mono WAV

export async function POST(request) {
  const audio = Buffer.from(await request.arrayBuffer());
  if (audio.length < 1000 || audio.length > MAX_BYTES) {
    return Response.json({ error: 'Audio is missing or longer than about a minute.' }, { status: 400 });
  }
  const t0 = Date.now();
  const providers = process.env.SARVAM_API_KEY ? [['sarvam', sarvam], ['groq-whisper', whisper]] : [['groq-whisper', whisper]];
  for (const [provider, transcribe] of providers) {
    try {
      return Response.json({ text: (await transcribe(audio)).trim(), provider, ms: Date.now() - t0 });
    } catch (e) {
      console.error(provider, e.message);
    }
  }
  return Response.json({ error: 'Could not hear that. Please say it again.' }, { status: 502 });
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
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json()).transcript ?? '';
}

async function whisper(audio) {
  const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: form(audio, { model: 'whisper-large-v3-turbo', response_format: 'json' }),
  });
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json()).text ?? '';
}
