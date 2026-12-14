// Failure checks on a session log. The same code runs on real sessions (review page) and on the test bench,
// so "what goes wrong" is measured the same way everywhere. Each issue: {turn, kind, severity, detail}.

const words = (t) => (t.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []);
const LAST_TOPIC = 6;   // index of "any questions for us" in lib/interview.js TOPICS

// How many English (Latin-script) words of what was said were heard. Hindi words are left out because
// providers write them in different scripts; the bench judges their meaning separately.
const FILLER_WORDS = new Set(['umm', 'uhh', 'hmm', 'matlab', 'yaar', 'haan', 'acha', 'accha']);   // not English terms to keep
export function englishRecall(said, heard) {
  const want = [...new Set(words(said).filter((w) => /^[a-z]{3,}$/.test(w) && !FILLER_WORDS.has(w)))];
  if (!want.length) return null;
  const got = new Set(words(heard));
  const missed = want.filter((w) => !got.has(w));
  return { recall: Math.round((100 * (want.length - missed.length)) / want.length), missed };
}

function similar(a, b) {
  const x = new Set(words(a).filter((w) => w.length > 2)), y = new Set(words(b).filter((w) => w.length > 2));
  if (!x.size || !y.size) return 0;
  return [...x].filter((w) => y.has(w)).length / new Set([...x, ...y]).size;
}
// The interviewer's own words picked up by the mic: most of what was "heard" is in what she just said.
export function isEcho(heard, asked) {
  const h = words(heard).filter((w) => w.length > 2), a = new Set(words(asked));
  return h.length >= 3 && h.filter((w) => a.has(w)).length / h.length >= 0.6;
}

// Saying you are done works like the Done button. In a live test the candidate said "Thank you.", "Done" and
// "So that was all" to end answers. Only at the end of a part (after a pause), and "done" or "thank you" only on its
// own, so "...the work I had done." does not end an answer.
const DONE_END = /(that'?s (all|it|my answer)|that (is|was) (all|it|my answer)|i'?m done|i am done|i'?m finished|bas itna hi|बस इतना ही)$/;
const DONE_ALONE = /^(ok(ay)?,? )?(done|finished|thank you|thanks|that'?s it|bas|बस)$/;
export function saysDone(text) {
  const t = text.toLowerCase().replace(/[.,!?।…"]+/g, ' ').replace(/\s+/g, ' ').trim();
  return { done: DONE_ALONE.test(t) || DONE_END.test(t), only: DONE_ALONE.test(t) };
}
const questions = (t) => (t.match(/[^.?!]*\?/g) || []).map((q) => q.trim());

export const KINDS = {
  'tag-leak': ['high', 'A control tag would be spoken aloud'],
  'language-comment': ['high', 'Commented on language, accent or grammar'],
  'not-english': ['high', 'Interviewer spoke Hindi in Devanagari (the voice cannot read it)'],
  'echo': ['medium', 'The mic picked up the interviewer\'s own voice'],
  'report-invented': ['high', 'Report put words in the candidate\'s mouth'],
  'report-number': ['high', 'Report used a number the candidate never said'],
  'second-face': ['high', 'Camera: another face appeared'],
  'voice-no-lips': ['high', 'Camera: voice heard while lips were not moving'],
  'face-missing': ['medium', 'Camera: face not visible'],
  'mishear': ['high', 'Transcription lost part of the meaning'],
  'english-lost': ['medium', 'English words came back in Hindi script or went missing'],
  'company-claim': ['medium', 'Made up details about the company'],
  'repeated-question': ['medium', 'Asked a question it had already asked'],
  'two-questions': ['medium', 'Asked more than one question in a turn'],
  'too-long': ['medium', 'Reply too long to listen to comfortably'],
  'slow-reply': ['medium', 'Slow: candidate waited more than 2.5 s'],
  'heard-nothing': ['medium', 'Candidate spoke but nothing was transcribed'],
  'no-report': ['medium', 'Report failed'],
  'praise': ['low', 'Praised an answer (sounds fake in an HR round)'],
  'interrupted': ['low', 'Candidate talked over the interviewer'],
  'ended-early': ['low', 'Ended before all topics were covered'],
};

export function findIssues(session) {
  const issues = [];
  const add = (turn, kind, detail = '') => issues.push({ turn, kind, severity: KINDS[kind][0], detail });
  const log = session.log ?? [];
  const asked = [];
  log.forEach((t, i) => {
    if (t.who === 'interviewer') {
      const text = t.text ?? '';
      if (/[[\]]|\b(FOLLOWUP|REPEAT)\b/.test(text)) add(i, 'tag-leak', text);
      if (/[ऀ-ॿ]/.test(text)) add(i, 'not-english', text);
      if (/\b(grammar|accent|your english|speak in english|in english please)\b/i.test(text)) add(i, 'language-comment', text);
      // asking "why this role at our bank?" is fine, and so is "I don't have the exact salary range" (an honest
      // refusal the bench flagged by mistake); stating amounts, times or what "we provide" is not
      if (/\b(we (provide|offer|give|have|use|follow)|lakhs?|lpa|per annum|\d{1,2}\s?(am|pm))\b/i.test(text)) add(i, 'company-claim', text);
      if (words(text).length > 50) add(i, 'too-long', `${words(text).length} words`);
      if ((text.match(/\?/g) || []).length > 1) add(i, 'two-questions', text);
      if (/\b(great answer|excellent|impressive|wonderful|good example|that's great|well said|brilliant)\b/i.test(text)) add(i, 'praise', text);
      const prev = log.slice(0, i).reverse().find((x) => x.who === 'candidate')?.text ?? '';
      const askedAgain = /repeat|again|dobara|samjh|समझ|दोबारा|pardon|sorry\?|didn'?t (get|understand)/i.test(prev);
      for (const q of questions(text)) {
        const twin = asked.find((a) => similar(a, q) >= 0.6);
        if (twin && !askedAgain) add(i, 'repeated-question', `"${q}" after "${twin}"`);
      }
      asked.push(...questions(text));
      const wait = t.waitMs ?? t.llmMs;
      if (wait > 2500) add(i, 'slow-reply', `${(wait / 1000).toFixed(1)} s`);
      if (t.interrupted) add(i, 'interrupted');
    } else {
      if (t.echo) add(i, 'echo', t.echo);
      else if (t.error || !t.text?.trim()) add(i, 'heard-nothing', t.error ?? '');
      if (t.truth) {
        const r = englishRecall(t.truth, t.text ?? '');
        if (r && r.recall < 80) add(i, 'english-lost', `${r.recall}% of English words heard; missed: ${r.missed.join(', ')}`);
        if (t.meaning === 'lost') add(i, 'mishear', `meaning lost: ${t.meaningNote ?? ''}`);
      }
    }
  });
  const answers = (session.history ?? []).filter((m) => m.role === 'user').map((m) => m.content).join(' ');
  const lastStep = log.filter((t) => t.who === 'interviewer').pop()?.step;
  if (lastStep && lastStep.i < LAST_TOPIC) add(log.length - 1, 'ended-early', `stopped at topic ${lastStep.i + 1} of ${LAST_TOPIC + 1}`);
  if (session.report?.answers) {
    for (const a of session.report.answers) {
      for (const n of a.say_it_like_this.replace(/\[[^\]]*\]/g, '').match(/\d+(?:[.,]\d+)?/g) || []) {
        if (!answers.includes(n)) add(null, 'report-number', `"${n}" in the answer to "${a.question}"`);
      }
    }
  } else if ((session.history ?? []).filter((m) => m.role === 'user').length >= 2) add(null, 'no-report', session.reportError ?? '');
  for (const j of session.reportJudge ?? []) add(null, 'report-invented', `${j.question}: "${j.claim}"`);
  for (const e of session.proctor?.events ?? []) if (KINDS[e.kind]) add(null, e.kind, `at ${Math.round(e.at / 1000)} s: ${e.detail}`);
  return issues;
}

// Median of the numbers present, for latency summaries.
export function median(xs) {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}
