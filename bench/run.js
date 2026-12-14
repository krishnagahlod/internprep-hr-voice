// Test bench: simulated candidates have full interviews with Meera through the real endpoints.
// Their words are known, so transcription can be scored; their background is known, so invented facts in
// the report can be caught. Writes public/bench/results.json, which the review page opens.
//   npm run bench               all personas
//   npm run bench -- breaker    one persona
// Needs Python with edge-tts (pip install edge-tts) and ffmpeg for the candidate voices. Skips the browser
// (voice detection, playback, interrupting): those are covered by real sessions on the review page.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { POST as chatEndpoint } from '../api/chat.js';
import { POST as reportEndpoint } from '../api/report.js';
import { PROVIDERS, available } from '../api/stt.js';
import { groqChat } from '../lib/llm.js';
import { findIssues, KINDS } from '../public/checks.js';
import { PERSONAS } from './personas.js';

const SMALL = ['openai/gpt-oss-20b'];   // plays candidates and judges, so Meera's model keeps its rate limit
const MAX_TURNS = 22;
const tmp = mkdtempSync(path.join(tmpdir(), 'hr-bench-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Groq's free tier allows 10 requests a minute on the big model: space Meera's calls so the bench tests
// that model, not the fallback.
let lastBig = 0;
async function paced(fn) {
  await sleep(Math.max(0, lastBig + 6500 - Date.now()));
  lastBig = Date.now();
  return fn();
}
async function patient(fn, tries = 6) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= tries) throw e;
      console.log(`   retry ${i} after: ${e.message.slice(0, 90)}`);
      await sleep(10000);
    }
  }
}

async function candidateSays(p, history) {
  const { text } = await patient(() => groqChat([
    { role: 'system', content: `You are role-playing a job candidate in a live, spoken HR interview for this role: ${p.role}. Your name is ${p.name}.
Background (true facts; never claim anything beyond these): ${p.facts}
How you speak: ${p.style}
Reply with ONLY the words you say aloud in this turn: no stage directions, no quotes, no name labels.` },
    ...history.map((m) => ({ role: m.role === 'assistant' ? 'user' : 'assistant', content: m.content })),
  ], { models: SMALL }));
  return text.replace(/^["']|["']$/g, '').trim();
}

function speak(text, voice, n) {
  const mp3 = path.join(tmp, `${n}.mp3`), wav = path.join(tmp, `${n}.wav`);
  execFileSync('python', ['-m', 'edge_tts', '--voice', voice, `--text=${text}`, '--write-media', mp3], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', mp3, '-ar', '16000', '-ac', '1', wav]);   // what the browser sends
  return readFileSync(wav);
}

async function transcribeAll(audio) {
  const alts = {};
  for (const [name] of available()) {
    const t0 = Date.now();
    try { alts[name] = { text: (await PROVIDERS[name](audio)).trim(), ms: Date.now() - t0 }; } catch (e) { alts[name] = { error: e.message.slice(0, 200), ms: Date.now() - t0 }; }
  }
  return alts;
}

async function interviewer(input) {
  const t0 = Date.now();
  const r = await chatEndpoint(new Request('http://bench/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }));
  let buf = '', firstSentenceMs = null, final = null;
  for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const msg = JSON.parse(line);
      if (msg.error) throw new Error(msg.error);
      if (msg.s && firstSentenceMs == null) firstSentenceMs = Date.now() - t0;
      if (msg.step) final = msg;
    }
  }
  if (!final) throw new Error(`no reply (status ${r.status})`);
  return { ...final, firstSentenceMs };
}

const judge = async (system, user) => JSON.parse((await patient(() => groqChat([{ role: 'system', content: system }, { role: 'user', content: user }], { json: true, models: SMALL }))).text);

async function run(p) {
  console.log(`\n▶ ${p.id} (${p.role})`);
  const s = { version: 1, source: 'bench', persona: p.id, persona_style: p.style, role: p.role, startedAt: new Date().toISOString(), log: [], history: [] };
  let step = { i: -1, f: 0, n: 0 }, draft = '';
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const history = draft ? [...s.history, { role: 'user', content: draft }] : s.history;
    const reply = await patient(() => paced(() => interviewer({ name: p.name, role: p.role, history, step })));
    s.history = [...history, { role: 'assistant', content: reply.reply }];
    s.log.push({ who: 'interviewer', text: reply.reply, model: reply.model, llmMs: reply.ms, firstSentenceMs: reply.firstSentenceMs, step: reply.step });
    console.log(`  Meera: ${reply.reply}`);
    step = reply.step;
    if (reply.done) break;
    const truth = await candidateSays(p, s.history);
    const audio = speak(truth, p.voice, `${p.id}-${turn}`);
    const alts = await transcribeAll(audio);
    const [stt, heard] = Object.entries(alts).find(([, a]) => !a.error) ?? ['none', { text: '', ms: null }];
    s.log.push({ who: 'candidate', text: heard.text, truth, stt, sttMs: heard.ms, audioSec: +((audio.length - 44) / 32000).toFixed(1), alts });
    console.log(`  ${p.name}: ${truth}${heard.text !== truth ? `\n     heard: ${heard.text}` : ''}`);
    draft = heard.text;
  }
  // meaning check on what was heard (scripts differ between providers, so this is judged, not string-compared)
  const pairs = s.log.map((t, i) => (t.truth ? { i, said: t.truth, heard: t.text } : null)).filter(Boolean);
  try {
    const m = await judge('You compare what a candidate said with what speech-to-text heard. Mark a turn as lost only when the heard text changes or drops part of the meaning. Ignore script differences (Hindi in Devanagari vs Latin), punctuation, capitals and small slips that keep the meaning. Return JSON {"lost":[{"i":0,"note":"what was lost"}]}.', JSON.stringify(pairs));
    for (const l of m.lost ?? []) if (s.log[l.i]?.truth) Object.assign(s.log[l.i], { meaning: 'lost', meaningNote: String(l.note).slice(0, 200) });
  } catch (e) { console.log('  meaning check failed:', e.message); }
  // the real report, then a strict check for claims the candidate never made
  const r = await patient(() => paced(() => reportEndpoint(new Request('http://bench/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: p.name, role: p.role, history: s.history }) }))));
  const rep = await r.json();
  if (r.ok) s.report = rep; else s.reportError = rep.error;
  if (s.report) {
    const said = s.history.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    try {
      const j = await judge('You check a feedback report against what a candidate actually said in an interview. For each item in "say_it_like_this", list every claim (skill, tool, action, result, number, feeling, motivation, lesson) that is NOT supported by the candidate\'s own words. Text inside [square brackets] is a placeholder and is fine. Rephrasing and joining their sentences is fine. Return JSON {"unsupported":[{"question":"","claim":""}]}.', `CANDIDATE SAID:\n${said}\n\nREPORT:\n${JSON.stringify(s.report.answers.map((a) => ({ question: a.question, say_it_like_this: a.say_it_like_this.replace(/\[[^\]]*\]/g, '') })))}`);
      // placeholders are removed before judging: the judge flagged every "[what impact it had]" as an invented claim
      s.reportJudge = (j.unsupported ?? []).slice(0, 15).map((u) => ({ question: String(u.question).slice(0, 120), claim: String(u.claim).slice(0, 200) }));
    } catch (e) { console.log('  report check failed:', e.message); }
  }
  s.issues = findIssues(s);
  const count = (sev) => s.issues.filter((i) => i.severity === sev).length;
  console.log(`  → ${count('high')} high, ${count('medium')} medium, ${count('low')} low: ${[...new Set(s.issues.map((i) => i.kind))].join(', ') || 'none'}`);
  return s;
}

const chosen = PERSONAS.filter((p) => !process.argv[2] || p.id === process.argv[2]);
const sessions = [];
for (const p of chosen) {
  try { sessions.push(await run(p)); } catch (e) { console.log(`  ✗ ${p.id} stopped: ${e.message}`); }
}
mkdirSync('public/bench', { recursive: true });
writeFileSync('public/bench/results.json', JSON.stringify({ ranAt: new Date().toISOString(), providers: available().map(([n]) => n), sessions }, null, 1));
const all = sessions.flatMap((s) => s.issues);
console.log(`\nDone: ${sessions.length} interviews, ${all.length} issues.`);
for (const k of Object.keys(KINDS)) {
  const n = all.filter((i) => i.kind === k).length;
  if (n) console.log(`  ${String(n).padStart(3)}  ${KINDS[k][0].padEnd(6)} ${KINDS[k][1]}`);
}
