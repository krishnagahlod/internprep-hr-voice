import { groqChat, isQuota, OUT_OF_QUOTA } from '../lib/llm.js';
import { cleanRetry, readRetry, retryMessages } from '../lib/interview.js';

export async function POST(request) {
  const input = readRetry(await request.json().catch(() => null));
  if (typeof input === 'string') return Response.json({ error: input }, { status: 400 });
  for (let attempt = 0; attempt < 2; attempt++) {   // one retry when the JSON comes back broken
    try {
      const { text, model } = await groqChat(retryMessages(input), { json: true });
      return Response.json({ ...cleanRetry(text), model });
    } catch (e) {
      console.error('retry', e.message);
      if (isQuota(e)) return Response.json({ error: OUT_OF_QUOTA }, { status: 429 });   // retrying cannot help
    }
  }
  return Response.json({ error: 'Could not compare the answers. Please try again.' }, { status: 502 });
}
