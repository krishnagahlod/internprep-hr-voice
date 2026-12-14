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
assert.deepEqual(applyReply('[REPEAT] Sure, again:', { i: 2, f: 0, n: 4 }).step, { i: 2, f: 0, n: 5 });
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
  { reply: 'Sure. Where do you see yourself?', step: { i: 5, f: 0, n: 7 }, done: false });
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
