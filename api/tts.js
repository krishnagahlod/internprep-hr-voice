// Text to speech with Deepgram's Aura-2 voice (no Indian English voice, but natural and female; the browser's own
// voice was male and robotic in a live test). Raw 16-bit mono PCM at 24 kHz is passed through as Deepgram makes
// it, and the page plays each piece as it arrives (public/app.js makeVoice). Without a key the page falls back.

export async function GET(request) {
  const text = new URL(request.url).searchParams.get('text');
  if (!text?.trim() || text.length > 700) return new Response('Text is missing or too long.', { status: 400 });
  if (!process.env.DEEPGRAM_API_KEY) return new Response('No voice configured.', { status: 503 });
  try {
    const r = await fetch('https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=linear16&sample_rate=24000&container=none', {
      method: 'POST',
      headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(15000),   // also ends a stream that stalls
    });
    if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`);
    return new Response(r.body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('tts', e.message);
    return new Response('The voice failed.', { status: 502 });
  }
}
