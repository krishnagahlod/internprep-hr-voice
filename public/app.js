import { speechStats } from './metrics.js';

const $ = (id) => document.getElementById(id);
const S = {
  name: '', role: '', bargeIn: true,
  history: [],                // what the interviewer model sees: {role, content}
  step: { i: -1, f: 0, n: 0 }, // interview position, decided by the server
  draft: '',                  // the candidate's current answer, not yet replied to
  seq: 0,                     // bumped whenever a pending reply goes stale
  player: null, vad: null, muted: false, ended: false, ignoreSegment: false,
  speechSec: 0, sttQueue: Promise.resolve(), log: [], report: null, stats: null,
};

// ---------- small helpers ----------
async function api(path, body) {
  const audio = body instanceof Blob;
  const r = await fetch(`/api/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': audio ? 'audio/wav' : 'application/json' },
    body: audio ? body : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok && !data.fallback) throw new Error(data.error || `Something went wrong (${r.status}).`);
  return data;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;   // textContent only: model and transcript text is never parsed as HTML
  return e;
}

function setStatus(state, text) {
  $('orb').dataset.state = state;
  $('status').textContent = text;
}
const listening = () => setStatus('listening', S.muted ? 'Mic paused.' : 'Your turn. Speak whenever you are ready.');

function addLine(who, text) {
  const li = el('li', who, text);
  $('transcript').append(li);
  li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  return li;
}

// 16 kHz Float32 samples from the voice detector -> 16-bit mono WAV
function toWav(samples, rate = 16000) {
  const v = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const put = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  put(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); put(8, 'WAVE'); put(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  put(36, 'data'); v.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Blob([v], { type: 'audio/wav' });
}

// ---------- speaking ----------
function stopSpeaking() {
  S.player?.stop();
  S.player = null;
}

// Plays Sarvam's voice; if that is unavailable, the browser's own voice. Resolves when finished or interrupted.
async function play(text) {
  const t0 = performance.now();
  const data = await api('tts', { text: text.slice(0, 700) }).catch(() => ({ fallback: true }));
  const ttsMs = Math.round(performance.now() - t0);
  return { ttsMs, voice: data.audio ? 'sarvam' : 'browser', done: new Promise((resolve) => {
    if (data.audio) {
      const a = new Audio(`data:audio/mpeg;base64,${data.audio}`);
      a.onended = a.onerror = resolve;
      S.player = { stop: () => { a.pause(); resolve(); } };
      a.play().catch(resolve);
    } else {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-IN';
      u.onend = u.onerror = resolve;
      setTimeout(resolve, 2000 + text.length * 90);   // Chrome sometimes never fires onend; do not hang the call
      S.player = { stop: () => { speechSynthesis.cancel(); resolve(); } };
      speechSynthesis.speak(u);
    }
  }) };
}

// ---------- the conversation loop ----------
async function interviewerTurn() {
  const mine = ++S.seq;
  setStatus('thinking', 'Meera is thinking…');
  const answer = S.draft.trim();
  const history = answer ? [...S.history, { role: 'user', content: answer }] : S.history;
  let res;
  try {
    res = await api('chat', { name: S.name, role: S.role, history, step: S.step });
  } catch (e) {
    if (mine === S.seq) setStatus('error', `${e.message} Say your answer again, or end the interview.`);
    return;
  }
  if (mine !== S.seq || S.ended) return;   // the candidate kept talking: a newer turn will answer all of it
  S.history = [...history, { role: 'assistant', content: res.reply }];
  S.draft = '';
  S.step = res.step;
  const entry = { at: new Date().toISOString(), who: 'interviewer', text: res.reply, model: res.model, llmMs: res.ms, step: res.step };
  S.log.push(entry);
  addLine('agent', res.reply);
  setStatus('speaking', S.bargeIn ? 'Meera is speaking. Just start talking to interrupt.' : 'Meera is speaking…');
  const { ttsMs, voice, done } = await play(res.reply);
  Object.assign(entry, { ttsMs, voice });
  if (mine !== S.seq) { stopSpeaking(); return; }   // interrupted while the voice was loading
  await done;
  S.player = null;
  if (res.done) return finish();
  if (mine === S.seq && !S.ended) listening();
}

async function onSegment(samples) {
  if (S.ended) return;
  if (S.ignoreSegment) { S.ignoreSegment = false; return; }   // heard during Meera's turn with interrupting turned off
  const seconds = samples.length / 16000;
  S.speechSec += seconds;
  setStatus('thinking', 'Got it…');
  let res;
  try {
    res = await api('stt', toWav(samples));
  } catch (e) {
    S.log.push({ at: new Date().toISOString(), who: 'candidate', error: e.message, audioSec: +seconds.toFixed(1) });
    setStatus('error', e.message);
    return;
  }
  S.log.push({ at: new Date().toISOString(), who: 'candidate', text: res.text, stt: res.provider, sttMs: res.ms, audioSec: +seconds.toFixed(1) });
  if (res.text) {
    // a pause in the middle of an answer: join it to the earlier part instead of starting a new answer
    const open = S.draft ? $('transcript').lastElementChild : null;
    S.draft = `${S.draft} ${res.text}`.trim();
    if (open?.classList.contains('you')) open.textContent = S.draft; else addLine('you', S.draft);
  }
  if (S.draft) interviewerTurn(); else listening();
}

function onSpeechStart() {
  if (S.ended) return;
  if (S.player) {
    if (!S.bargeIn) { S.ignoreSegment = true; return; }
    stopSpeaking();
    const last = S.log.findLast((l) => l.who === 'interviewer');
    if (last) last.interrupted = true;
  }
  S.seq++;   // any reply still being written is now stale
  setStatus('hearing', 'Listening…');
}

async function start(e) {
  e.preventDefault();
  Object.assign(S, { name: $('name').value.trim(), role: $('role').value.trim(), bargeIn: $('barge').checked });
  $('setup').hidden = true;
  $('call').hidden = false;
  try {
    S.vad = await vad.MicVAD.new({
      model: 'v5',
      baseAssetPath: 'https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/',
      onnxWASMBasePath: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/',
      getStream: () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
      redemptionMs: 1500,   // silence that ends a turn; people pause to think in interviews, and later parts are joined anyway
      minSpeechMs: 300,
      onSpeechRealStart: onSpeechStart,
      onSpeechEnd: (audio) => { S.sttQueue = S.sttQueue.then(() => onSegment(audio)); },   // keep parts in order
    });
    S.vad.start();
  } catch (err) {
    setStatus('error', 'Could not use the microphone. Allow microphone access for this site and reload.');
    console.error(err);
    return;
  }
  interviewerTurn();
}

function toggleMute() {
  S.muted = !S.muted;
  S.muted ? S.vad?.pause() : S.vad?.start();
  $('mute').textContent = S.muted ? 'Resume mic' : 'Pause mic';
  if (!S.player) listening();
}

// ---------- report ----------
async function finish() {
  if (S.ended) return;
  S.ended = true;
  S.seq++;
  stopSpeaking();
  S.vad?.pause();
  $('call').hidden = true;
  $('report').hidden = false;
  const answers = S.history.filter((m) => m.role === 'user').map((m) => m.content);
  S.stats = speechStats(answers, S.speechSec);
  renderStats(S.stats);
  try {
    S.report = await api('report', { name: S.name, role: S.role, history: S.history });
    renderReport(S.report);
  } catch (e) {
    $('verdict').textContent = e.message;
  }
}

function renderStats(s) {
  const tiles = [
    ['Talk time', `${s.minutes} min`],
    ['Pace', s.wpm ? `${s.wpm} words/min` : '–'],
    ['Said in Hindi', `${s.hindiShare}%`],
    ['Filler words', `${s.fillerTotal}`],
  ];
  $('stats').replaceChildren(...tiles.map(([k, v]) => {
    const d = el('div', 'stat');
    d.append(el('strong', null, v), el('span', null, k));
    return d;
  }));
  if (s.fillerTotal) {
    const top = Object.entries(s.fillers).sort((a, b) => b[1] - a[1]).map(([w, n]) => `"${w}" ×${n}`).join(', ');
    $('stats').append(el('p', 'fine', `Fillers heard: ${top}. A pace of 120 to 160 words a minute is easy to follow.`));
  }
}

function renderReport(r) {
  $('verdict').textContent = r.verdict;
  $('answers').replaceChildren(...r.answers.map((a, i) => {
    const card = el('article', 'answer');
    const btn = el('button', 'play', '▶ Hear it');
    btn.type = 'button';
    btn.onclick = async () => {
      stopSpeaking();
      btn.disabled = true;
      const { done } = await play(a.say_it_like_this);
      await done;
      btn.disabled = false;
    };
    card.append(
      el('h3', null, `${i + 1}. ${a.question}`),
      el('p', 'said', `You said: ${a.you_said}`),
      el('p', 'label', 'Say it like this'),
      el('blockquote', null, a.say_it_like_this),
      btn,
      el('p', 'tip', `Tip: ${a.tip}`),
    );
    return card;
  }));
  $('strengths').replaceChildren(...r.strengths.map((t) => el('li', null, t)));
  $('work-on').replaceChildren(...r.work_on.map((t) => el('li', null, t)));
}

function download(name, text, type) {
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function reportMarkdown() {
  const r = S.report, s = S.stats;
  const lines = [`# HR round practice: ${S.role}`, '', `${S.name} · ${new Date().toLocaleDateString('en-IN')}`, ''];
  if (s) lines.push(`Talk time ${s.minutes} min · pace ${s.wpm ?? '–'} words/min · Hindi ${s.hindiShare}% · fillers ${s.fillerTotal}`, '');
  if (r) {
    lines.push(`**Verdict:** ${r.verdict}`, '');
    r.answers.forEach((a, i) => lines.push(`## ${i + 1}. ${a.question}`, '', `You said: ${a.you_said}`, '', `**Say it like this:** ${a.say_it_like_this}`, '', `Tip: ${a.tip}`, ''));
    lines.push('## What worked', ...r.strengths.map((t) => `- ${t}`), '', '## Work on next', ...r.work_on.map((t) => `- ${t}`), '');
  }
  lines.push('## Transcript', ...S.history.map((m) => `**${m.role === 'assistant' ? 'Meera' : S.name}:** ${m.content}`));
  return lines.join('\n');
}

$('setup-form').addEventListener('submit', start);
$('mute').addEventListener('click', toggleMute);
$('end').addEventListener('click', finish);
$('again').addEventListener('click', () => location.reload());
$('dl-report').addEventListener('click', () => download('hr-round-report.md', reportMarkdown(), 'text/markdown'));
$('dl-log').addEventListener('click', () => download('hr-round-session-log.json',
  JSON.stringify({ role: S.role, ua: navigator.userAgent, speechSec: S.speechSec, stats: S.stats, log: S.log, history: S.history }, null, 2), 'application/json'));
