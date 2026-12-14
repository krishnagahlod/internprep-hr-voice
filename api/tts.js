// Text to speech with an Indian voice. With no Sarvam key or credit left, the browser falls back to its own voice.

export async function POST(request) {
  const text = (await request.json().catch(() => null))?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 700) {
    return Response.json({ error: 'Text is missing or too long.' }, { status: 400 });
  }
  if (!process.env.SARVAM_API_KEY) return Response.json({ fallback: true }, { status: 503 });
  const t0 = Date.now();
  try {
    const r = await fetch('https://api.sarvam.ai/text-to-speech', {
      method: 'POST',
      headers: { 'api-subscription-key': process.env.SARVAM_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text, language_code: 'en-IN', model: 'bulbul:v3', speaker: 'priya',
        speech_sample_rate: 24000, output_audio_codec: 'mp3',
      }),
    });
    if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`);
    return Response.json({ audio: (await r.json()).audios[0], ms: Date.now() - t0 });
  } catch (e) {
    console.error('tts', e.message);
    return Response.json({ fallback: true }, { status: 503 });
  }
}
