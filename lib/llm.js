const GROQ = 'https://api.groq.com/openai/v1/chat/completions';
const MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];   // the smaller one only if the big one fails

// GROQ_API_KEY may hold several comma-separated keys. Each free Groq account allows about 100 requests a day
// per model (measured: the bench used one up), so keys from separate accounts add capacity.
export const groqKeys = () => (process.env.GROQ_API_KEY ?? '').split(',').map((k) => k.trim()).filter(Boolean);
export const OUT_OF_QUOTA = 'The AI interviewer has used up today\'s free capacity. Please try again in a few hours.';
export const isQuota = (e) => / 429[: ]/.test(e?.message ?? '');

function call(model, key, messages, extra) {
  return fetch(GROQ, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model, messages,
      max_completion_tokens: 1500,   // reasoning model: a small cap returns an empty reply
      reasoning_effort: 'low',       // speed matters more than depth on a voice call
      ...extra,
    }),
  });
}

// A model × key pair that hit its daily or minute limit is skipped for a while, so every turn does not first
// wait for the same refusals (measured: two used-up keys were tried before the working one on every turn).
// Per server instance: shortcut, a shared store (e.g. Vercel KV) would let all instances skip it.
const resting = new Map();
const REST_MS = 10 * 60 * 1000;
function noteFailure(label, e) {
  if (isQuota(e)) resting.set(label, Date.now() + (/per day/.test(e.message) ? REST_MS : 20000));
}

// Every model × key pair, best model first; resting pairs go last instead of disappearing.
const attempts = (models) => {
  const all = models.flatMap((model) => groqKeys().map((key, k) => ({ model, key, label: `${model} key${k + 1}` })));
  const ready = (a) => (resting.get(a.label) ?? 0) < Date.now();
  return [...all.filter(ready), ...all.filter((a) => !ready(a))];
};

// Whole reply at once (report, re-answer feedback, test bench).
export async function groqChat(messages, { json = false, models = MODELS } = {}) {
  let lastError = new Error('GROQ_API_KEY is not set');
  for (const { model, key, label } of attempts(models)) {
    try {
      const r = await call(model, key, messages, {
        temperature: json ? 0.2 : 0.6,   // feedback must stick to what was said; the interviewer can vary its wording
        ...(json && { response_format: { type: 'json_object' } }),
      });
      if (!r.ok) throw new Error(`${label} ${r.status}: ${(await r.text()).slice(0, 300)}`);
      const text = (await r.json()).choices?.[0]?.message?.content?.trim();
      if (text) return { text, model };
      lastError = new Error(`${label} returned an empty reply`);
    } catch (e) {
      lastError = e;
    }
    noteFailure(label, lastError);
    console.error(lastError.message);
  }
  throw lastError;
}

// Streams the interviewer's reply: onText gets each piece of text as it is written.
// Moves to the next model or key only if nothing was written yet.
export async function groqStream(messages, onText) {
  let lastError = new Error('GROQ_API_KEY is not set');
  for (const { model, key, label } of attempts(MODELS)) {
    let wrote = false;
    try {
      const r = await call(model, key, messages, { temperature: 0.6, stream: true });
      if (!r.ok) throw new Error(`${label} ${r.status}: ${(await r.text()).slice(0, 300)}`);
      let buf = '';
      for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
        buf += chunk;
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
          const text = JSON.parse(line.slice(6)).choices?.[0]?.delta?.content;
          if (text) { wrote = true; onText(text); }
        }
      }
      if (wrote) return { model };
      lastError = new Error(`${label} returned an empty reply`);
    } catch (e) {
      lastError = e;
      if (wrote) throw e;   // half a reply already went out: do not mix in another model's words
    }
    noteFailure(label, lastError);
    console.error(lastError.message);
  }
  throw lastError;
}
