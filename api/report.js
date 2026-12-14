import { groqChat, isQuota, OUT_OF_QUOTA } from '../lib/llm.js';
import { cleanReport, readInput, reportMessages } from '../lib/interview.js';

export async function POST(request) {
  const input = readInput(await request.json().catch(() => null), false);
  if (typeof input === 'string') return Response.json({ error: input }, { status: 400 });
  if (input.history.filter((m) => m.role === 'user').length < 2) {
    return Response.json({ error: 'The interview was too short for a report. Answer at least two questions.' }, { status: 400 });
  }
  for (let attempt = 0; attempt < 2; attempt++) {   // one retry when the JSON comes back broken
    try {
      const { text, model } = await groqChat(reportMessages(input), { json: true });
      const said = input.history.filter((m) => m.role === 'user').map((m) => m.content).join(' ');
      return Response.json({ ...cleanReport(text, said), model });
    } catch (e) {
      console.error('report', e.message);
      if (isQuota(e)) return Response.json({ error: OUT_OF_QUOTA }, { status: 429 });   // retrying cannot help
    }
  }
  return Response.json({ error: 'Could not write the report. Please try again.' }, { status: 502 });
}
