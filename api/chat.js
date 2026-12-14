import { groqStream, isQuota, OUT_OF_QUOTA } from '../lib/llm.js';
import { applyReply, buildMessages, readInput, sentences } from '../lib/interview.js';

// Replies as newline-separated JSON: {"s": sentence} as each sentence is ready, so the browser can start
// speaking early, then one final {"reply", "step", "done", "model", "ms"} (or {"error"}).
export async function POST(request) {
  const input = readInput(await request.json().catch(() => null));
  if (typeof input === 'string') return Response.json({ error: input }, { status: 400 });
  const t0 = Date.now();
  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(out) {
      const send = (o) => out.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
      let raw = '', sent = 0;
      const flush = (final) => {
        const done = sentences(raw, final);
        for (; sent < done.length; sent++) send({ s: done[sent] });
      };
      try {
        const { model } = await groqStream(buildMessages(input), (text) => { raw += text; flush(false); });
        flush(true);
        send({ ...applyReply(raw, input.step), model, ms: Date.now() - t0 });
      } catch (e) {
        console.error('chat', e.message);
        send(isQuota(e) ? { error: OUT_OF_QUOTA, quota: true } : { error: 'The interviewer could not reply. Please try again.' });
      }
      out.close();
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' } });
}
