// Text to speech: Sarvam's Indian voice when its key is set, else Deepgram's Aura-2 (no Indian English voice,
// but a natural one; the browser's own voice was male and robotic in a live test). With neither, the browser speaks.
// A GET with ?text= so the page can play it as an <audio> source: Deepgram's audio is passed through as it
// arrives, so playback starts before the whole sentence is made (about 2 s per sentence when waited for in full).

export async function GET(request) {
  const text = new URL(request.url).searchParams.get('text');
  if (!text?.trim() || text.length > 700) return new Response('Text is missing or too long.', { status: 400 });
  for (const [provider, speak] of [['sarvam', sarvam], ['deepgram', deepgram]]) {
    if (!process.env[`${provider.toUpperCase()}_API_KEY`]) continue;
    try {
      return new Response(await speak(text), { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Voice': provider } });
    } catch (e) {
      console.error('tts', provider, e.message);
    }
  }
  return new Response('No voice available.', { status: 503 });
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
  return Buffer.from((await r.json()).audios[0], 'base64');
}

async function deepgram(text) {
  const r = await fetch('https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=mp3', {
    method: 'POST',
    headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(15000),   // also ends a stream that stalls
  });
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.body;   // streamed through
}
