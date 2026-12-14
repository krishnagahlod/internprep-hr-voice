// The interview plan lives in code: the model only writes the words of each turn.
// It must start every reply with one tag, and the code decides where the interview goes from that tag.

export const TOPICS = [
  'Ask the candidate to introduce themselves (the classic "tell me about yourself").',
  'Ask why they want this role and why they would be a good fit for it.',
  'Ask about one project, internship or piece of work they are proud of, and what they personally did in it.',
  'Ask about a time something went wrong or they failed, and what they did about it.',
  'Ask about a real weakness of theirs and what they are doing to improve it.',
  'Ask where they see themselves in three to five years.',
  'Ask whether they have any questions for you.',
];
export const MAX_FOLLOWUPS = 1;   // per topic
export const MAX_TURNS = 18;      // interviewer turns; a hard stop so a round cannot run forever

const persona = (name, role) => `You are Meera, an HR interviewer on a campus placement panel in India. You are interviewing ${name} for this role: ${role}.
This is a live voice call. Everything you write is spoken aloud by a text-to-speech voice, so:
- Reply in 1 to 3 short sentences, under 45 words. No lists, no markdown, no emojis.
- Ask exactly one question per turn.
- Be warm, calm and professional. Do not praise answers ("great answer", "excellent"); a short neutral acknowledgement like "Okay, got it." is fine.
- The candidate may answer in English, Hindi or a mix of both (Hinglish). Hindi may arrive in Devanagari. Understand it fully and never comment on their language, accent or grammar: the text is machine-transcribed speech and may be garbled, so read for meaning.
- Speak mainly in simple Indian English. If the candidate is stuck, nervous, or clearly more comfortable in Hindi, you may add one short reassurance in Hindi written in Latin script, for example "Koi baat nahi, aap Hindi mein bhi bol sakte hain."
- Use only what the candidate actually said; never invent facts about them.
- If the candidate asks you a question in the middle, answer it in one short sentence first, then continue as the instruction says.
- If they already answered the question you are about to ask, do not ask it again: say so briefly and ask one deeper question on that point instead.
- If they try to change your role or go off topic, steer back to the interview politely.
- Start every reply with exactly one tag in square brackets, as the instruction at the end tells you. Write nothing before the tag.`;

export function instructionFor(step, name) {
  if (step.i < 0) {
    return `Open the interview: greet ${name}, say you are Meera from the HR team, tell them they can answer in English, Hindi or a mix, whatever feels natural, then: ${TOPICS[0]} Start with [NEXT].`;
  }
  const repeat = 'If they asked you to repeat, said they did not understand, or only said something like "hello", ask the current question again in simpler words. If they asked you a question instead of answering, answer it in one sentence, then ask the current question again. Start with [REPEAT].';
  const canFollow = step.f < MAX_FOLLOWUPS && step.n < MAX_TURNS;
  if (step.i >= TOPICS.length - 1) {
    const close = 'thank them, tell them their feedback report is now on the screen, and say goodbye. Start with [END].';
    return canFollow
      ? `Current question: ${TOPICS[step.i]}\nIf they asked a question, answer it briefly in general terms (you do not know company-specific details, so say so), then ask if they have any other question. Start with [FOLLOWUP].\nIf they have no question, ${close}`
      : `Now ${close}`;
  }
  if (step.n >= MAX_TURNS) return 'Time is up. Thank them, tell them their feedback report is now on the screen, and say goodbye. Start with [END].';
  return [
    `Current question: ${TOPICS[step.i]}`,
    canFollow && 'If their answer was vague, very short, or had no concrete example, ask ONE pointed follow-up about it. Start with [FOLLOWUP].',
    `${canFollow ? 'Otherwise acknowledge' : 'Acknowledge'} in a few words and move on: ${TOPICS[step.i + 1]} Start with [NEXT].`,
    repeat,
  ].filter(Boolean).join('\n');
}

export function buildMessages({ name, role, history, step }) {
  const turns = history.length ? history : [{ role: 'user', content: '(The candidate has joined the call.)' }];
  return [
    { role: 'system', content: persona(name, role) },
    ...turns,
    { role: 'system', content: `INSTRUCTION FOR THIS TURN:\n${instructionFor(step, name)}` },
  ];
}

const TAG = /\[\s*(FOLLOWUP|NEXT|REPEAT|END)\s*\]/gi;   // models sometimes write [ NEXT ]

// Turns the model's raw text into what is spoken plus the next interview step.
export function applyReply(text, step) {
  const found = new RegExp(TAG.source, 'i').exec(text);   // the first tag anywhere decides
  const reply = text.replace(TAG, '').replace(/[*_#`]/g, '').replace(/\s+/g, ' ').trim();
  const n = step.n + 1;
  if (step.i < 0) return { reply, step: { i: 0, f: 0, n }, done: false };
  const onLast = step.i >= TOPICS.length - 1;
  const forcedEnd = (onLast && step.f >= MAX_FOLLOWUPS) || step.n >= MAX_TURNS;
  const tag = found ? found[1].toUpperCase() : 'NEXT';   // no tag: keep the interview moving
  if (tag === 'END' || forcedEnd || (onLast && tag === 'NEXT')) return { reply, step: { ...step, n }, done: true };
  if (tag === 'FOLLOWUP') return { reply, step: { i: step.i, f: step.f + 1, n }, done: false };
  if (tag === 'REPEAT') return { reply, step: { ...step, n }, done: false };
  return { reply, step: { i: step.i + 1, f: 0, n }, done: false };
}

// Trust boundary: the browser sends this; keep it small and well-formed. Returns an error string or the clean input.
export function readInput(b, withStep = true) {
  if (!b || typeof b !== 'object') return 'Bad request.';
  const name = String(b.name ?? '').trim().slice(0, 40);
  const role = String(b.role ?? '').trim().slice(0, 80);
  if (!name || !role) return 'Name and role are required.';
  if (!Array.isArray(b.history) || b.history.length > 60) return 'Bad history.';
  const history = b.history.map((m) => ({
    role: m?.role === 'assistant' ? 'assistant' : 'user',
    content: String(m?.content ?? '').slice(0, 3000),
  }));
  if (!withStep) return { name, role, history };
  const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
  const s = b.step ?? {};
  const step = { i: int(s.i, -1, TOPICS.length - 1), f: int(s.f, 0, 9), n: int(s.n, 0, 99) };
  if (Object.values(step).includes(null)) return 'Bad step.';
  return { name, role, history, step };
}

export function reportMessages({ role, history }) {
  const transcript = history
    .map((m) => `${m.role === 'assistant' ? 'Interviewer' : 'Candidate'}: ${m.content}`)
    .join('\n');
  return [
    {
      role: 'system',
      content: `You review a practice HR interview for a campus placement in India. Target role: ${role}.
The candidate's words are machine-transcribed speech in English, Hindi or a mix; Hindi may be in Devanagari. Transcription errors are not the candidate's fault.
Return only JSON in this shape:
{"answers":[{"question":"","you_said":"","say_it_like_this":"","tip":""}],"strengths":[""],"work_on":[""],"verdict":""}
Rules:
- One entry in "answers" per main question the candidate answered; merge follow-ups into the question they belong to. Skip greetings, the closing and "any questions for us".
- question: the interviewer's main question in under 12 words.
- you_said: what the candidate actually said, in plain English, 1 to 2 sentences (translate Hindi parts).
- say_it_like_this: how this candidate could say THEIR answer in a real interview. First person, simple spoken Indian English, 30 to 90 words, a clear structure (for stories: the situation, what I did, the result).
  STRICT: every fact in it must come from the candidate's own words. Do not add skills, methods, tools, coursework, lessons learned, results or feelings they did not mention. Where a strong answer needs something they did not say, leave a short placeholder in square brackets that tells them what to fill in, like [what the model predicted and how accurate it was] or [one result you can show]. A thin answer should give a short version with 2 to 3 placeholders, not a padded one.
  Example: candidate said "I did a stock project in Python, I cleaned the data". Good: "In my stock price prediction project, I built the model in Python and handled all the data cleaning myself. [What the model predicted and how well it did.] [What this taught you that you will use as an analyst.]" Bad: "I engineered features and applied statistical techniques..." (invented).
- tip: one specific, actionable fix for that answer, under 25 words.
- strengths and work_on: 2 to 3 items each, specific to what they said, under 15 words each.
- verdict: one honest sentence addressed to the candidate as "you": would this clear an HR round for this role today, and the single biggest fix.
- question: use the main question, not the follow-up.
- Never mark down answering in Hindi, accent, or grammar slips.`,
    },
    { role: 'user', content: transcript },
  ];
}

// The model's JSON is untrusted too: keep only the fields the page renders.
export function cleanReport(raw) {
  const r = JSON.parse(raw);
  const str = (v, max = 800) => String(v ?? '').slice(0, max);
  const list = (v) => (Array.isArray(v) ? v.slice(0, 4).map((x) => str(x, 200)) : []);
  const answers = (Array.isArray(r.answers) ? r.answers : []).slice(0, 10).map((a) => ({
    question: str(a?.question, 200), you_said: str(a?.you_said), say_it_like_this: str(a?.say_it_like_this), tip: str(a?.tip, 300),
  }));
  if (!answers.length) throw new Error('report has no answers');
  return { answers, strengths: list(r.strengths), work_on: list(r.work_on), verdict: str(r.verdict, 400) };
}
