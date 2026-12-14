import { groqChat } from '../lib/llm.js';
import { applyReply, buildMessages, readInput } from '../lib/interview.js';

export async function POST(request) {
  const input = readInput(await request.json().catch(() => null));
  if (typeof input === 'string') return Response.json({ error: input }, { status: 400 });
  const t0 = Date.now();
  try {
    const { text, model } = await groqChat(buildMessages(input));
    return Response.json({ ...applyReply(text, input.step), model, ms: Date.now() - t0 });
  } catch {
    return Response.json({ error: 'The interviewer could not reply. Please try again.' }, { status: 502 });
  }
}
