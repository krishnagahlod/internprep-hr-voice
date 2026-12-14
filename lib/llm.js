const GROQ = 'https://api.groq.com/openai/v1/chat/completions';
const MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];   // the smaller one only if the big one fails

export async function groqChat(messages, { json = false } = {}) {
  let lastError;
  for (const model of MODELS) {
    try {
      const r = await fetch(GROQ, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, messages,
          temperature: json ? 0.2 : 0.6,   // the report must stick to what was said; the interviewer can vary its wording
          max_completion_tokens: 1500,   // reasoning model: a small cap returns an empty reply
          reasoning_effort: 'low',       // speed matters more than depth on a voice call
          ...(json && { response_format: { type: 'json_object' } }),
        }),
      });
      if (!r.ok) throw new Error(`${model} ${r.status}: ${(await r.text()).slice(0, 300)}`);
      const text = (await r.json()).choices?.[0]?.message?.content?.trim();
      if (text) return { text, model };
      lastError = new Error(`${model} returned an empty reply`);
    } catch (e) {
      lastError = e;
    }
    console.error(lastError.message);
  }
  throw lastError;
}
