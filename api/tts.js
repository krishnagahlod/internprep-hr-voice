// Text to speech: Sarvam's Indian voice when its key is set, else Deepgram's Aura-2 (no Indian English voice,
// but a natural one; the browser's own voice was male and robotic in a live test). With neither, the browser speaks.

export async function POST(request) {
  const text = (await request.json().catch(() => null))?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 700) {
    return Response.json({ error: 'Text is missing or too long.' }, { status: 400 });
  }
  const t0 = Date.now();
  for (const [provider, speak] of [['sarvam', sarvam], ['deepgram', deepgram]]) {
    if (!process.env[`${provider.toUpperCase()}_API_KEY`]) continue;
    try {
      return Response.json({ audio: await speak(text), provider, ms: Date.now() - t0 });
    } catch (e) {
      console.error('tts', provider, e.message);
    }
  }
  return Response.json({ fallback: true }, { status: 503 });
}

async function sarvam(text) {
  const r = await fetch('https://api.sarvam.ai/text-to-speech', {
    method: 'POST',
    headers: { 'api-subscription-key': process.env.SARVAM_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text, language_code: 'en-IN', model: 'bulbul:v3', speaker: 'priya',
      speech_sample_rate: 24000, output_audio_codec: 'mp3',
    }),
  });
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json()).audios[0];
}

async function deepgram(text) {
  const r = await fetch('https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=mp3', {
    method: 'POST',
    headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`);
  return Buffer.from(await r.arrayBuffer()).toString('base64');
}
