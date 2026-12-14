// Self-check for the parts of the logic that are easy to break: `npm test`
import assert from 'node:assert/strict';
import { applyReply, readInput, TOPICS, MAX_TURNS, cleanReport } from './lib/interview.js';
import { speechStats } from './public/metrics.js';

const last = TOPICS.length - 1;

// opening moves to the first topic, tag stripped
assert.deepEqual(applyReply('[NEXT] Hi Rahul, tell me about yourself.', { i: -1, f: 0, n: 0 }),
  { reply: 'Hi Rahul, tell me about yourself.', step: { i: 0, f: 0, n: 1 }, done: false });
// follow-up stays on the topic; next moves on; repeat stays put
assert.deepEqual(applyReply('[FOLLOWUP] What did you do?', { i: 1, f: 0, n: 2 }).step, { i: 1, f: 1, n: 3 });
assert.deepEqual(applyReply('[NEXT] Okay. Why this role?', { i: 1, f: 1, n: 3 }).step, { i: 2, f: 0, n: 4 });
assert.deepEqual(applyReply('[REPEAT] Sure, again:', { i: 2, f: 0, n: 4 }).step, { i: 2, f: 1, n: 5 });
// a repeat counts as an extra turn: the third live test was stuck on one question for six [REPEAT] turns
assert.deepEqual(applyReply('[REPEAT] Can you explain more?', { i: 1, f: 2, n: 6 }).step, { i: 2, f: 0, n: 7 });
assert.equal(applyReply('[OKAY] Thank you. [NEXT] Why this role?', { i: 0, f: 0, n: 1 }).reply, 'Thank you. Why this role?');
// no tag: keep moving; markdown and stray tags removed
assert.deepEqual(applyReply('**Okay**. [NEXT] Next one.', { i: 0, f: 0, n: 1 }), { reply: 'Okay. Next one.', step: { i: 1, f: 0, n: 2 }, done: false });
// the last topic ends after its one follow-up, and NEXT there also ends
assert.equal(applyReply('[FOLLOWUP] Anything else?', { i: last, f: 0, n: 10 }).done, false);
assert.equal(applyReply('Thanks, bye.', { i: last, f: 1, n: 11 }).done, true);
assert.equal(applyReply('[NEXT] Thanks.', { i: last, f: 0, n: 11 }).done, true);
// hard stop on turns
assert.equal(applyReply('[FOLLOWUP] More?', { i: 2, f: 0, n: MAX_TURNS }).done, true);

// input checks
assert.equal(typeof readInput(null), 'string');
assert.equal(typeof readInput({ name: 'A', role: 'B', history: [], step: { i: 99, f: 0, n: 0 } }), 'string');
assert.deepEqual(readInput({ name: ' A ', role: 'B', history: [{ role: 'system', content: 'x' }], step: { i: 0, f: 0, n: 0 } }).history,
  [{ role: 'user', content: 'x' }]);

// report: broken or empty JSON is rejected, extra fields dropped
assert.throws(() => cleanReport('not json'));
assert.throws(() => cleanReport('{"answers":[]}'));
assert.deepEqual(Object.keys(cleanReport('{"answers":[{"question":"q","x":1}],"verdict":"v"}').answers[0]), ['question', 'you_said', 'say_it_like_this', 'tip']);

// speech stats: Hindi share, fillers on word boundaries only, pace
const s = speechStats(['Um मेरा नाम Rahul है, basically I am a final year student.', 'Umbrella is not a filler, मतलब yes.'], 30);
assert.equal(s.words, 19);
assert.equal(s.hindiShare, 21);   // 4 Devanagari words out of 19
assert.deepEqual(s.fillers, { um: 1, basically: 1, 'मतलब': 1 });
assert.equal(s.wpm, 38);
assert.equal(speechStats([], 0).wpm, null);

console.log('all checks passed');
// models sometimes space the tag or put it after a sentence: still parsed, never spoken
assert.deepEqual(applyReply('Sure. [ REPEAT ] Where do you see yourself?', { i: 5, f: 0, n: 6 }),
  { reply: 'Sure. Where do you see yourself?', step: { i: 5, f: 1, n: 7 }, done: false });
console.log('tag checks passed');

// failure checks shared by the review page and the test bench
import { findIssues, englishRecall } from './public/checks.js';
assert.deepEqual(englishRecall('मैंने Python में dashboard बनाया', 'मैंने पाइथन में dashboard बनाया'), { recall: 50, missed: ['python'] });
assert.equal(englishRecall('सिर्फ हिंदी', 'x'), null);
const kinds = (s) => findIssues(s).map((i) => i.kind).sort();
assert.deepEqual(kinds({ log: [
  { who: 'interviewer', text: 'Tell me about yourself?', step: { i: 0 } },
  { who: 'candidate', text: 'I am Rahul.', truth: 'I am Rahul from Nagpur.' },
  { who: 'interviewer', text: 'Great answer! [NEXT] Tell me about yourself? Why this role?', llmMs: 3000, step: { i: 6 } },
], history: [{ role: 'user', content: 'I am Rahul.' }], report: { answers: [{ question: 'q', say_it_like_this: 'I led 4 people for [number] months.' }] } }),
['english-lost', 'praise', 'repeated-question', 'report-number', 'slow-reply', 'tag-leak', 'two-questions']);
// asking again after "please repeat" is not a failure
assert.deepEqual(kinds({ log: [
  { who: 'interviewer', text: 'Tell me about yourself?', step: { i: 6 } },
  { who: 'candidate', text: 'Sorry, can you repeat that?' },
  { who: 'interviewer', text: 'Sure. Tell me about yourself?', step: { i: 6 } },
] }), []);
assert.deepEqual(kinds({ log: [{ who: 'interviewer', text: 'Sure, we provide training in SQL. Any other question?', step: { i: 6 } }] }), ['company-claim']);
console.log('failure checks passed');

// several Groq keys, and the quota message only for real rate limits
import { groqKeys, isQuota } from './lib/llm.js';
process.env.GROQ_API_KEY = ' a, b ,,c ';
assert.deepEqual(groqKeys(), ['a', 'b', 'c']);
assert.equal(isQuota(new Error('openai/gpt-oss-20b key2 429: {"error":...}')), true);
assert.equal(isQuota(new Error('openai/gpt-oss-20b key1 500: server error')), false);
console.log('key checks passed');

// camera checks: the rules, fed samples 10 times a second
import { makeProctor } from './public/proctor.js';
const run = (ms, f) => { const p = makeProctor(); for (let t = 0; t <= ms; t += 100) p.sample({ t, ...f(t) }); return p; };
const kindsOf = (p) => p.events.map((e) => e.kind);
assert.deepEqual(kindsOf(run(3500, () => ({ faces: 1, jaw: 0.1, speaking: true }))), ['voice-no-lips']);             // a photo, or someone else talking
assert.deepEqual(kindsOf(run(3500, (t) => ({ faces: 1, jaw: t % 400 < 200 ? 0.05 : 0.35, speaking: true }))), []);  // lips moving with speech
assert.deepEqual(kindsOf(run(2500, () => ({ faces: 1, jaw: 0.1, speaking: false }))), []);                          // quiet and still is fine
assert.deepEqual(kindsOf(run(5000, () => ({ faces: 2, jaw: 0.2, speaking: false }))), ['second-face']);             // once, not every sample
assert.deepEqual(kindsOf(run(800, () => ({ faces: 2, jaw: 0.2, speaking: false }))), []);                           // a passing glitch is ignored
assert.deepEqual(kindsOf(run(3500, () => ({ faces: 0, jaw: 0, speaking: false }))), ['face-missing']);
assert.equal(run(1000, () => ({ faces: 1, jaw: 0.1, speaking: false })).summary().facePct, 100);
assert.deepEqual(kinds({ log: [], proctor: { events: [{ at: 4000, kind: 'second-face', detail: '2 faces' }] } }), ['second-face']);
console.log('camera checks passed');
// one event per episode, a new one after the face comes back and goes again
assert.deepEqual(kindsOf(run(30000, (t) => ({ faces: t > 12000 && t < 14000 ? 1 : 0, jaw: 0, speaking: false }))), ['face-missing', 'face-missing']);
console.log('episode checks passed');

// a key that hit its daily limit is tried last afterwards, not first on every turn
{
  process.env.GROQ_API_KEY = 'used,fresh';
  const realFetch = globalThis.fetch, tried = [];
  globalThis.fetch = async (url, opts) => {
    const key = opts.headers.Authorization.split(' ')[1];
    tried.push(key);
    return key === 'used'
      ? new Response('{"error":{"message":"Rate limit reached on requests per day (RPD)"}}', { status: 429 })
      : Response.json({ choices: [{ message: { content: 'ok' } }] });
  };
  const { groqChat } = await import('./lib/llm.js');
  await groqChat([{ role: 'user', content: 'x' }]);
  await groqChat([{ role: 'user', content: 'x' }]);
  globalThis.fetch = realFetch;
  assert.deepEqual(tried, ['used', 'fresh', 'fresh']);
  console.log('key resting checks passed');
}
// an honest "I don't have the salary range" is not a company claim; a stated amount is
assert.deepEqual(kinds({ log: [{ who: 'interviewer', text: 'Good question. I don\'t have the exact salary range; the company shares it after selection. Any other question?', step: { i: 6 } }] }), []);
assert.deepEqual(kinds({ log: [{ who: 'interviewer', text: 'The salary is 8 lakh per annum.', step: { i: 6 } }] }), ['company-claim']);
console.log('company check passed');

// live test 14 Dec: the mic heard the interviewer's own question; the report invented "a 10% increase"
import { isEcho } from './public/checks.js';
import { guessing } from './api/stt.js';
assert.equal(isEcho('From the HR team, could you please introduce yourself briefly', 'Hello Krishna, I am your AI interviewer from the HR team. Could you please introduce yourself briefly?'), true);
assert.equal(isEcho('I am from IIT Bombay, I did a team project', 'Could you please introduce yourself briefly?'), false);
assert.equal(isEcho('Hello', 'Hello Krishna'), false);   // too short to judge
const { saysDone } = await import('./public/checks.js');
for (const t of ['Thank you.', 'Done', 'So that was all', "That's my answer.", 'बस इतना ही।', 'Okay, done.']) assert.equal(saysDone(t).done, true, t);
for (const t of ['That was the work I had done.', 'Thank you for asking, so I started', 'It was all done by me', 'I am done with the first part and then']) assert.equal(saysDone(t).done, false, t);
assert.equal(saysDone('Done').only, true);
assert.equal(saysDone('So that was all').only, false);
const r1 = cleanReport(JSON.stringify({ answers: [{ question: 'q', you_said: 'y', say_it_like_this: 'It led to a 10% increase over 2 months and [your result].', tip: 't' }] }), 'I worked for 2 months');
assert.equal(r1.answers[0].say_it_like_this, 'It led to a [your number] increase over 2 months and [your result].');
assert.deepEqual(kinds({ log: [{ who: 'interviewer', text: 'कृपया अपना परिचय दें।', step: { i: 1 } }] }), ['ended-early', 'not-english']);
assert.equal(guessing([{ start: 0, end: 3, avg_logprob: -2.17 }]), true);
assert.equal(guessing([{ start: 0, end: 3, avg_logprob: -0.07 }, { start: 3, end: 4, avg_logprob: -1.2 }]), false);
assert.deepEqual(kindsOf(run(2400, () => ({ faces: 1, jaw: 0.1, speaking: true }))), []);   // a short "umm" with a still mouth is not flagged
import { mouthScore } from './public/proctor.js';
assert.equal(+mouthScore([{ categoryName: 'jawOpen', score: 0.1 }, { categoryName: 'mouthFunnel', score: 0.2 }, { categoryName: 'eyeBlinkLeft', score: 0.9 }]).toFixed(2), 0.3);
console.log('echo, report number, Hindi reply and Whisper guess checks passed');
