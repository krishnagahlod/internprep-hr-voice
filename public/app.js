import { speechStats } from './metrics.js';
import { startCamera, PROCTOR_KINDS } from './proctor.js';
import { isEcho, saysDone } from './checks.js';

const $ = (id) => document.getElementById(id);
const REDEMPTION_MS = 1200;   // silence that ends a turn; a longer pause is fine, the parts are joined
// On laptop speakers the mic hears the interviewer (a live test transcribed 32 s of her own question as the answer
// and cut her off mid-sentence), so speech that starts while she is audible, or this long after, is dropped.
const ECHO_TAIL_MS = 500;
const S = {
  name: '', role: '', bargeIn: false,   // interrupting by talking: only safe with headphones
  // A pause is not always the end of an answer (a live test replied to 'So this project only'), so by default she
  // waits for Done (or Space). manual false: she replies after a pause, as before.
  manual: true, wantReply: false,
  talking: false,             // the voice detector is hearing the candidate right now
  history: [],                // what the interviewer model sees: {role, content}
  step: { i: -1, f: 0, n: 0 }, // interview position, decided by the server
  draft: '',                  // the candidate's current answer, not yet replied to
  seq: 0,                     // bumped whenever a pending reply goes stale
  voice: null, vad: null, muted: false, ended: false, ignoreSegment: false,
  speechEndAt: 0,             // when the candidate last stopped talking (for the wait they felt)
  speechSec: 0, sttQueue: Promise.resolve(), log: [], report: null, reportError: null, stats: null,
  startedAt: new Date().toISOString(),
  retry: null,                // {samples: [], onDone} while re-answering a question on the report
  cam: null, camError: null,  // camera checks (proctor.js), if turned on
  capSkip: 0, capLen: 0,      // live-caption results already covered by the draft
  speechProb: 0,              // voice detector's latest "someone is speaking" probability
  quietAt: 0,                 // the interviewer's voice (and its echo) is gone after this time
};
const interviewerAudible = () => S.voice?.audible || performance.now() < S.quietAt;

const clock = (ms) => `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

function startCameraChecks() {
  $('cam').hidden = false;
  let warnUntil = 0;
  startCamera($('cam'), {
    isSpeaking: () => S.speechProb > 0.6 && !interviewerAudible(),   // the interviewer's voice from the speakers is not the candidate
    onFaces: (n) => {
      if (performance.now() < warnUntil) return;
      $('cam-status').textContent = n === 1 ? 'Face visible' : n === 0 ? 'Face not visible' : `${n} faces in view`;
      $('cam-status').className = `cam-status ${n === 1 ? 'ok' : 'warn'}`;
    },
    onEvent: (e) => {
      warnUntil = performance.now() + 4000;
      $('cam-status').textContent = PROCTOR_KINDS[e.kind];
      $('cam-status').className = 'cam-status warn';
    },
  }).then((c) => {
    if (S.ended) return c.stop();
    S.cam = c;
  }).catch((err) => {
    S.camError = err.name === 'NotAllowedError' ? 'camera permission denied' : err.message;
    $('cam').hidden = true;
    $('cam-status').textContent = 'Camera off';
    $('cam-status').className = 'cam-status warn';
    console.error(err);
  });
}

// ---------- small helpers ----------
async function api(path, body) {
  const audio = body instanceof Blob;
  const r = await fetch(`/api/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': audio ? 'audio/wav' : 'application/json' },
    body: audio ? body : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok && !data.fallback) throw Object.assign(new Error(data.error || `Something went wrong (${r.status}).`), { status: r.status });
  return data;
}

// Reads the interviewer's streamed reply: calls onSentence as each sentence arrives, returns the final message.
async function streamChat(body, onSentence) {
  const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Something went wrong (${r.status}).`);
  let buf = '', final = null;
  for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const msg = JSON.parse(line);
      if (msg.error) throw Object.assign(new Error(msg.error), { quota: !!msg.quota });
      if (msg.s) onSentence(msg.s);
      if (msg.step) final = msg;
    }
  }
  if (!final) throw new Error('The interviewer could not reply. Please try again.');
  return final;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;   // textContent only: model and transcript text is never parsed as HTML
  return e;
}

function setStatus(state, text) {
  $('orb').dataset.state = $('call').dataset.state = state;
  $('status').textContent = text;
}
const TOPIC_COUNT = 7;   // lib/interview.js TOPICS
function renderProgress() {
  $('progress').replaceChildren(...Array.from({ length: TOPIC_COUNT }, (_, i) => {
    const li = el('li', i < S.step.i ? 'done' : i === S.step.i ? 'now' : '');
    li.title = `Question ${i + 1} of ${TOPIC_COUNT}`;
    return li;
  }));
}
const listening = () => setStatus('listening', S.muted ? 'Mic paused.'
  : S.manual && S.draft ? 'Take your time. When you have finished, press Done or Space, or say “that’s all”.' : 'Your turn. Speak whenever you are ready.');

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
// The interviewer's voice: raw audio streamed from /api/tts and played on one Web Audio timeline. Each piece
// plays as soon as it arrives, always after what is already scheduled, so two sentences can never overlap (they
// did with one <audio> per sentence), and `end` says exactly when she stops, which keeps the mic closed until then.
const RATE = 24000;   // api/tts.js asks Deepgram for 16-bit mono PCM at this rate
let audioCtx = null;
const ctx = () => (audioCtx ??= new AudioContext());   // first made inside the Start click, so sound is allowed

// One retry, then the sentence is read by a female browser voice, or only shown on screen (a male fallback voice
// in the middle of the round sounded broken in a live test).
const fetchVoice = (text) => {
  const get = () => fetch(`/api/tts?text=${encodeURIComponent(text.slice(0, 700))}`).then((r) => (r.ok ? r : null), () => null);
  return get().then((r) => r ?? get());
};

function makeVoice({ onFirstSound, audible = false } = {}) {
  const queue = [], sources = new Set();
  let closed = false, stopped = false, wake = () => {}, heard = false, end = 0;
  const nap = (ms) => new Promise((r) => { wake = r; setTimeout(r, ms); });
  const v = {
    audible,   // from the first sound (or from the start, for the greeting) until the last sentence ends
    get playing() { return ctx().currentTime < end || speechSynthesis.speaking; },
    say(text) { queue.push({ text, res: fetchVoice(text) }); wake(); },   // fetched now: ready when its turn comes
    end() { closed = true; wake(); },
    stop() {
      stopped = true;
      for (const s of sources) s.stop();
      end = 0;
      speechSynthesis.cancel();
      wake();
    },
  };
  const first = (via) => { if (!heard) { heard = true; v.audible = true; onFirstSound?.(via); } };
  // Deepgram sends audio about twice as fast as it plays, but unevenly at first: played as it came, playback ran
  // only 0.1-0.3 s ahead and a slow moment made her stutter. So when nothing is queued, 0.7 s is gathered first.
  const PREBUFFER_S = 0.7;
  let carry = null, held = [], heldS = 0;   // carry: a chunk can end halfway through a 2-byte sample
  const flush = () => {
    for (const buf of held) {
      const src = ctx().createBufferSource();
      src.buffer = buf;
      src.connect(ctx().destination);
      const at = Math.max(end, ctx().currentTime + 0.05);
      src.start(at);
      end = at + buf.duration;
      sources.add(src);
      src.onended = () => sources.delete(src);
    }
    if (held.length) first('server');
    held = [];
    heldS = 0;
  };
  const schedule = (bytes) => {
    if (carry) { const b = new Uint8Array(carry.length + bytes.length); b.set(carry); b.set(bytes, carry.length); bytes = b; carry = null; }
    if (bytes.length % 2) { carry = bytes.slice(-1); bytes = bytes.subarray(0, bytes.length - 1); }
    if (!bytes.length) return;
    const pcm = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    const buf = ctx().createBuffer(1, pcm.length, RATE);
    buf.getChannelData(0).set(Float32Array.from(pcm, (x) => x / 32768));
    held.push(buf);
    heldS += buf.duration;
    const starving = end < ctx().currentTime + 0.1;
    if (!starving || heldS >= PREBUFFER_S) flush();
  };
  const speakOne = async ({ text, res }) => {
    const r = await res;
    if (stopped) return;
    if (r) {
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true }));
        if (stopped) { reader.cancel(); return; }
        if (done) break;
        schedule(value);
      }
      flush();   // a short sentence may never reach the pre-buffer
      carry = null;
      return;
    }
    const voice = femaleVoice();
    if (!voice) return;   // the caption still shows it
    while (!stopped && ctx().currentTime < end) await nap((end - ctx().currentTime) * 1000);
    if (stopped) return;
    first('browser');
    await new Promise((done) => {
      const u = new SpeechSynthesisUtterance(text);
      Object.assign(u, { voice, lang: voice.lang, onend: done, onerror: done });
      setTimeout(done, 3000 + text.length * 120);   // Chrome sometimes never fires onend
      speechSynthesis.speak(u);
    });
  };
  v.done = (async () => {
    for (;;) {
      if (stopped) break;
      if (queue.length) { await speakOne(queue.shift()); continue; }
      if (closed) break;
      await new Promise((r) => { wake = r; });
    }
    while (!stopped && ctx().currentTime < end) await nap((end - ctx().currentTime) * 1000 + 20);
    if (v.audible) { v.audible = false; S.quietAt = performance.now() + ECHO_TAIL_MS; }
  })();
  return v;
}

// The interviewer is a woman's voice everywhere; the browser default on Windows is often male.
const femaleVoice = () => {
  const vs = speechSynthesis.getVoices();
  return vs.find((v) => /^en-IN/i.test(v.lang) && /heera|neerja|female/i.test(v.name))
    ?? vs.find((v) => /^en/i.test(v.lang) && /heera|neerja|zira|aria|jenny|samantha|female/i.test(v.name)) ?? null;
};

function stopSpeaking() {
  S.voice?.stop();
  S.voice = null;
}

// What the candidate is saying, shown under the question. The browser's own speech recognition (Chrome, Edge)
// gives words live while they talk; it is display only: the answer is what /api/stt hears, and that transcript
// replaces the live words when it arrives.
function showYou(text) {
  $('you-caption').hidden = !text;
  $('you-caption').textContent = text.length > 220 ? `…${text.slice(-220)}` : text;
}

function startCaptions() {
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  if (!Recognition) return;
  const r = S.captions = new Recognition();
  Object.assign(r, { lang: 'en-IN', continuous: true, interimResults: true });
  r.onresult = (e) => {
    // only while the voice detector hears the candidate: late results, or her voice from the speakers, are not them
    if ($('call').dataset.state !== 'hearing' || S.retry || S.ended) return;
    S.capLen = e.results.length;
    const live = Array.from(e.results).slice(S.capSkip).map((x) => x[0].transcript).join(' ');   // skip parts already in the draft
    showYou(`${S.draft} ${live}`.replace(/\s+/g, ' ').trim());
  };
  r.onerror = (e) => { if (/not-allowed|service-not-allowed|language-not-supported/.test(e.error)) r.onend = null; };
  r.onend = () => { S.capSkip = S.capLen = 0; try { r.start(); } catch { /* already restarting */ } };   // it stops itself after silence
  try { r.start(); } catch { /* captions are optional */ }
}

// ---------- the conversation loop ----------
async function interviewerTurn() {
  const mine = ++S.seq;
  setStatus('thinking', 'Thinking…');
  const answer = S.draft.trim();
  const history = answer ? [...S.history, { role: 'user', content: answer }] : S.history;
  const t0 = performance.now();
  const entry = { at: new Date().toISOString(), who: 'interviewer' };
  S.voice?.stop();   // never two replies at once
  const voice = S.voice = makeVoice({
    audible: !answer,   // the greeting: nothing the mic hears before it ends is an answer
    onFirstSound: (via) => {
      showYou('');
      S.captions?.abort();   // restarts fresh, so the next caption holds only the next answer
      entry.voice = via;
      entry.firstSoundMs = Math.round(performance.now() - t0);
      if (answer && S.speechEndAt) entry.waitMs = Math.round(performance.now() - S.speechEndAt);
    },
  });
  let line = null, final;
  try {
    final = await streamChat({ name: S.name, role: S.role, history, step: S.step }, (sentence) => {
      if (mine !== S.seq) return;
      if (!line) {
        line = addLine('agent', '');
        setStatus('speaking', S.bargeIn ? 'Speaking. Start talking to interrupt.' : 'Speaking… answer when she finishes.');
      }
      line.textContent = `${line.textContent} ${sentence}`.trim();
      $('caption').textContent = line.textContent;
      voice.say(sentence);
    });
  } catch (e) {
    voice.stop();
    if (S.voice === voice) S.voice = null;
    line?.remove();
    if (e.quota && mine === S.seq) return outOfCapacity();
    if (mine === S.seq) setStatus('error', `${e.message} Say your answer again, or end the interview.`);
    return;
  }
  if (mine !== S.seq || S.ended) {   // the candidate kept talking: a newer turn will answer all of it
    voice.stop();
    line?.remove();
    $('caption').textContent = S.history.findLast((m) => m.role === 'assistant')?.content ?? '';
    return;
  }
  const before = { history: S.history, step: S.step };
  S.history = [...history, { role: 'assistant', content: final.reply }];
  S.draft = '';
  S.step = final.step;
  renderProgress();
  Object.assign(entry, { text: final.reply, model: final.model, llmMs: final.ms, step: final.step });
  S.log.push(entry);
  voice.end();
  await voice.done;
  S.captions?.abort();   // drop whatever it heard of her voice
  if (mine !== S.seq) {   // interrupted
    if (!entry.voice) {   // before her first sound: the candidate was still answering, so this reply never happened
      Object.assign(S, before, { draft: `${answer} ${S.draft}`.trim() });
      S.log.splice(S.log.indexOf(entry), 1);
      line?.remove();
      $('caption').textContent = S.history.findLast((m) => m.role === 'assistant')?.content ?? '';
      renderProgress();
    }
    return;
  }
  S.voice = null;
  if (final.done) return finish();
  if (!S.ended) listening();
}

async function onSegment(samples) {
  if (S.retry) { S.retry.samples.push(samples); return; }
  if (S.ended) return;
  if (S.ignoreSegment) { S.ignoreSegment = false; return; }   // started while the interviewer was audible
  const seconds = samples.length / 16000;
  S.speechSec += seconds;
  S.speechEndAt = performance.now();
  if (!S.talking && !S.manual) setStatus('thinking', 'Got it…');   // with Done, a pause is not the end of the answer
  let res;
  try {
    res = await api('stt', toWav(samples));
  } catch (e) {
    S.log.push({ at: new Date().toISOString(), who: 'candidate', error: e.message, audioSec: +seconds.toFixed(1) });
    setStatus('error', e.message);
    return;
  }
  S.log.push({ at: new Date().toISOString(), who: 'candidate', text: res.text, stt: res.provider, sttMs: res.ms, audioSec: +seconds.toFixed(1) });
  const asked = S.history.findLast((m) => m.role === 'assistant')?.content ?? '';
  if (isEcho(res.text, asked)) { S.log.at(-1).echo = res.text; res.text = ''; }   // her own words, heard through the speakers
  const said = saysDone(res.text);
  if (said.done && S.manual) S.wantReply = true;   // 'that is all' works like the Done button
  if (said.only && S.draft) res.text = '';         // a bare 'Done' is not part of the answer
  if (res.text) {
    // a pause in the middle of an answer: join it to the earlier part instead of starting a new answer
    const open = S.draft ? $('transcript').lastElementChild : null;
    S.draft = `${S.draft} ${res.text}`.trim();
    if (open?.classList.contains('you')) open.textContent = S.draft; else addLine('you', S.draft);
    showYou(S.draft);   // what was actually heard replaces the live caption
    S.capSkip = S.capLen;
  }
  maybeReply();
}

// The one place that decides to reply: not while they are talking, and (by default) only after Done.
function maybeReply() {
  if (S.talking || S.ended || S.retry || S.voice) return;
  if (S.draft && (S.wantReply || !S.manual)) { S.wantReply = false; interviewerTurn(); } else listening();
}

function done() {
  if (S.ended || S.retry || S.voice || !S.vad) return;
  S.wantReply = true;
  S.sttQueue = S.sttQueue.then(maybeReply);   // after the parts still being transcribed; if still talking, the part's end replies
  if (S.talking) setStatus('hearing', 'Got it. Finishing your last words…');
}

function onSpeechStart() {
  if (S.retry || S.ended) return;
  if (interviewerAudible()) {
    if (!S.bargeIn) { S.ignoreSegment = true; return; }
    const last = S.log.findLast((l) => l.who === 'interviewer');
    if (last && S.voice?.playing) last.interrupted = true;
  }
  S.talking = true;
  stopSpeaking();
  S.seq++;   // any reply still being written is now stale
  setStatus('hearing', S.manual ? 'Listening… when you finish, press Done or say “that’s all”.' : 'Listening…');
}

async function start(e) {
  e.preventDefault();
  ctx().resume();               // inside the click, before any await: browsers allow sound from here on
  speechSynthesis.getVoices();  // starts loading the fallback voices, which Chrome lists late
  Object.assign(S, { name: $('name').value.trim(), role: $('role').value.trim(), bargeIn: $('barge').checked, manual: $('manual').checked });
  $('setup').hidden = true;
  $('call').hidden = false;
  $('role-label').textContent = `HR round · ${S.role}`;
  $('you-name').textContent = S.name;
  $('you-initial').textContent = S.name.charAt(0).toUpperCase();
  renderProgress();
  const t0 = Date.now();
  S.timer = setInterval(() => { $('timer').textContent = clock(Date.now() - t0); }, 1000);
  try {
    S.vad = await vad.MicVAD.new({
      model: 'v5',
      baseAssetPath: 'https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/',
      onnxWASMBasePath: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/',
      getStream: () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
      redemptionMs: REDEMPTION_MS,
      minSpeechMs: 300,
      submitUserSpeechOnPause: true,   // pausing (mute, Done) keeps what was already said
      onSpeechRealStart: onSpeechStart,
      onFrameProcessed: (p) => { S.speechProb = p.isSpeech; },
      onSpeechEnd: (audio) => { S.talking = false; S.sttQueue = S.sttQueue.then(() => onSegment(audio)); },   // keep parts in order
      onVADMisfire: () => { S.talking = false; },
    });
    S.vad.start();
  } catch (err) {
    setStatus('error', 'Could not use the microphone. Allow microphone access for this site and reload.');
    console.error(err);
    return;
  }
  startCaptions();
  if ($('camera').checked) startCameraChecks();   // not awaited: the face model loads during the greeting
  interviewerTurn();
}

function toggleMute() {
  S.muted = !S.muted;
  S.muted ? S.vad?.pause() : S.vad?.start();
  $('mute').textContent = S.muted ? 'Resume mic' : 'Pause mic';
  if (!S.voice?.playing) listening();
}

// ---------- report ----------
async function finish() {
  if (S.ended) return;
  S.ended = true;
  clearInterval(S.timer);
  S.seq++;
  stopSpeaking();
  S.vad?.pause();
  S.cam?.stop();
  if (S.captions) { S.captions.onend = null; S.captions.abort(); }
  renderCamera();
  $('call').hidden = true;
  $('report').hidden = false;
  const answers = S.history.filter((m) => m.role === 'user').map((m) => m.content);
  S.stats = speechStats(answers, S.speechSec);
  renderStats(S.stats);
  writeReport();
}

async function writeReport() {
  $('verdict').textContent = 'Writing your report…';
  $('answers').replaceChildren();
  try {
    S.report = await api('report', { name: S.name, role: S.role, history: S.history });
    S.reportError = null;
    renderReport(S.report);
  } catch (e) {
    S.reportError = e.message;
    renderNoReport(e);
  }
}

// No report (capacity used up, or a failure): the answers are still shown, and the report can be tried again later.
function renderNoReport(e) {
  $('verdict').textContent = e.message;
  $('strengths').closest('.two').hidden = true;
  const pairs = S.history.flatMap((m, i) => (m.role === 'user' ? [[S.history[i - 1]?.content ?? '', m.content]] : []));
  if (!pairs.length) return;
  const note = el('div', 'row tight');
  note.append(el('p', 'said', 'Your answers are below and in the session log.'));
  if (e.status !== 400) note.append(button('Try the report again', 'primary', writeReport));   // 400: too short, trying again cannot help
  $('answers').replaceChildren(note, ...pairs.map(([q, a]) => {
    const card = el('article', 'answer');
    card.append(el('h3', null, q), el('p', 'said', `You said: ${a}`));
    return card;
  }));
}

// The model's free capacity ran out mid-interview: she says so (the voice is a separate service), then the call ends
// with everything said so far kept, instead of a dead call.
async function outOfCapacity() {
  if (S.draft) S.history = [...S.history, { role: 'user', content: S.draft }];   // the answer she could not reply to is kept
  S.draft = '';
  const text = S.history.some((m) => m.role === 'user')
    ? "Sorry, I have to stop here: today's free interview capacity is used up. Your answers so far are on the next screen."
    : "Sorry, today's free interview capacity is used up, so we cannot start. Please try again in a few hours.";
  S.log.push({ at: new Date().toISOString(), who: 'interviewer', text, outOfCapacity: true });
  $('caption').textContent = text;
  setStatus('speaking', 'Ending the interview…');
  const v = S.voice = makeVoice({ audible: true });
  v.say(text);
  v.end();
  await v.done;
  S.voice = null;
  finish();
}

const cameraLog = () => (S.cam
  ? { on: true, events: S.cam.proctor.events, summary: S.cam.proctor.summary() }
  : { on: false, error: S.camError });

function renderCamera() {
  const c = cameraLog();
  const box = $('camera-report');
  if (!c.on) {
    box.replaceChildren(el('h3', null, 'Camera checks'), el('p', 'fine', c.error ? `Off: ${c.error}.` : 'Off for this interview.'));
    return;
  }
  const s = c.summary;
  box.replaceChildren(
    el('h3', null, 'Camera checks'),
    el('p', 'fine', `Your face was visible ${s.facePct}% of the time. Checked on this device only; no video was recorded or uploaded.`),
    ...(c.events.length
      ? [listOf(c.events.map((e) => `${clock(e.at)} · ${PROCTOR_KINDS[e.kind]} (${e.detail})`))]
      : [el('p', null, s.mouthMoveSpeaking == null
        ? 'No other face seen. The lip check did not get enough speech with your face in view to say anything.'
        : 'Nothing unusual: no other face seen, and your lips moved when a voice was heard.')]),
  );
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

async function hear(text, btn) {
  stopSpeaking();
  btn.disabled = true;
  const v = S.voice = makeVoice();
  v.say(text);
  v.end();
  await v.done;
  btn.disabled = false;
}

function button(label, cls, onclick) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.onclick = onclick;
  return b;
}

// Re-answer one question out loud and get it compared with the first attempt.
function retryBox(a) {
  const box = el('div', 'retry');
  const result = el('div', 'retry-result');
  const go = button('🎙 Answer it again', 'play', async () => {
    if (S.retry) return;   // one recording at a time
    stopSpeaking();
    go.hidden = true;
    done.hidden = false;
    result.replaceChildren(el('p', 'fine', 'Recording… answer the question out loud, then press Done.'));
    S.retry = { samples: [] };
    S.vad?.start();
  });
  const done = button('Done', 'primary small', async () => {
    done.hidden = true;
    S.vad?.pause();
    await new Promise((r) => setTimeout(r, 300));   // let the voice detector hand over its last piece
    const parts = S.retry.samples;
    S.retry = null;
    const total = parts.reduce((n, p) => n + p.length, 0);
    if (!total) { result.replaceChildren(el('p', 'fine', 'Nothing was heard. Try again a little louder.')); go.hidden = false; return; }
    const all = new Float32Array(total);
    parts.reduce((at, p) => (all.set(p, at), at + p.length), 0);
    result.replaceChildren(el('p', 'fine', 'Comparing with your first answer…'));
    try {
      const heard = await api('stt', toWav(all));
      const r = await api('retry', { role: S.role, question: a.question, first: a.you_said, target: a.say_it_like_this, second: heard.text });
      (S.retries ??= []).push({ question: a.question, said: heard.text, ...r });
      const head = { better: 'Better than your first try', same: 'About the same as your first try', worse: 'Weaker than your first try' }[r.verdict];
      result.replaceChildren(
        el('p', `verdict-${r.verdict}`, `${head}. ${r.line}`),
        el('p', 'said', `This time you said: ${heard.text}`),
        ...(r.improved.length ? [el('p', 'label', 'Improved'), listOf(r.improved)] : []),
        ...(r.still_missing.length ? [el('p', 'label', 'Still missing'), listOf(r.still_missing)] : []),
      );
    } catch (e) {
      result.replaceChildren(el('p', 'fine', e.message));
    }
    go.textContent = '🎙 Try once more';
    go.hidden = false;
  });
  done.hidden = true;
  box.append(go, done, result);
  return box;
}

const listOf = (items) => {
  const ul = el('ul');
  ul.append(...items.map((t) => el('li', null, t)));
  return ul;
};

function renderReport(r) {
  $('verdict').textContent = r.verdict;
  $('strengths').closest('.two').hidden = false;
  $('answers').replaceChildren(...r.answers.map((a, i) => {
    const card = el('article', 'answer');
    const hearBtn = button('▶ Hear it', 'play', () => hear(a.say_it_like_this, hearBtn));
    card.append(
      el('h3', null, `${i + 1}. ${a.question}`),
      el('p', 'said', `You said: ${a.you_said}`),
      el('p', 'label', 'Say it like this'),
      el('blockquote', null, a.say_it_like_this),
      el('div', 'row tight'),
      el('p', 'tip', `Tip: ${a.tip}`),
    );
    card.querySelector('.row').append(hearBtn, retryBox(a));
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
  const c = cameraLog();
  lines.push('## Camera checks', c.on
    ? `Face visible ${c.summary.facePct}% of the time.${c.events.map((e) => `\n- ${clock(e.at)} ${PROCTOR_KINDS[e.kind]} (${e.detail})`).join('')}`
    : 'Off.', '');
  lines.push('## Transcript', ...S.history.map((m) => `**${m.role === 'assistant' ? 'Interviewer' : S.name}:** ${m.content}`));
  return lines.join('\n');
}

// Same shape as the test bench's sessions, so the review page reads both.
const sessionLog = () => ({
  version: 1, source: 'browser', role: S.role, startedAt: S.startedAt, ua: navigator.userAgent,
  redemptionMs: REDEMPTION_MS, bargeIn: S.bargeIn, manual: S.manual, speechSec: S.speechSec, stats: S.stats,
  log: S.log, history: S.history, report: S.report, reportError: S.reportError, retries: S.retries ?? [],
  proctor: cameraLog(),
});

$('setup-form').addEventListener('submit', start);
$('mute').addEventListener('click', toggleMute);
$('done').addEventListener('click', done);
document.addEventListener('keydown', (e) => {   // Space = Done, unless a button or field has focus (Space works those)
  if (e.code !== 'Space' || e.repeat || $('call').hidden || e.target.closest('button, input, textarea')) return;
  e.preventDefault();
  done();
});
$('end').addEventListener('click', finish);
$('log-toggle').addEventListener('click', () => {
  const open = $('log-panel').hidden;
  $('log-panel').hidden = !open;
  $('call').classList.toggle('with-log', open);
  $('log-toggle').setAttribute('aria-expanded', String(open));
});
$('again').addEventListener('click', () => location.reload());
$('dl-report').addEventListener('click', () => download('hr-round-report.md', reportMarkdown(), 'text/markdown'));
$('dl-log').addEventListener('click', () => download(`hr-round-session-${Date.now()}.json`, JSON.stringify(sessionLog(), null, 2), 'application/json'));
