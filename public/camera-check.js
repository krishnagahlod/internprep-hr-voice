// Calibration for the camera checks: the same tracker and rules as the interview, run through four
// short scripted situations, each summarised separately. Nothing leaves the browser unless downloaded.
import { startCamera, makeProctor, PROCTOR_KINDS } from './proctor.js';

const $ = (id) => document.getElementById(id);
const STEP_MS = 15000;
const STEPS = [
  { id: 'silent', say: 'Look at the camera and stay quiet.', expect: 'nothing flagged' },
  { id: 'talking', say: 'Talk normally about your day, in English or Hindi.', expect: 'nothing flagged' },
  { id: 'lips-still', say: 'Keep your lips still while a voice plays: a voice note on your phone, or a friend speaking off camera.', expect: 'voice without lip movement' },
  { id: 'second-person', say: 'Ask someone to lean into the frame next to you (or hold up a photo of a face).', expect: 'another face' },
];
const results = { ua: navigator.userAgent, startedAt: new Date().toISOString(), steps: [] };
let speechProb = 0, current = null;

const std = (xs) => {
  if (xs.length < 5) return null;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return +Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length).toFixed(3);
};

function renderSteps() {
  $('steps').replaceChildren(...STEPS.map((s, i) => {
    const li = document.createElement('li');
    const r = results.steps[i];
    li.className = r ? 'done' : current?.i === i ? 'now' : '';
    const head = document.createElement('strong');
    head.textContent = s.say;
    const detail = document.createElement('p');
    detail.className = 'fine';
    detail.textContent = r
      ? `Flagged: ${r.events.map((e) => PROCTOR_KINDS[e.kind]).join(', ') || 'nothing'} (expected: ${s.expect}). Mouth movement while a voice was heard: ${r.mouthMoveSpeaking ?? 'no speech heard'}; while quiet: ${r.mouthMoveSilent ?? '–'}.`
      : `Expected: ${s.expect}.`;
    li.append(head, detail);
    if (!r && current === null && i === results.steps.length) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'primary small';
      b.textContent = `Start step ${i + 1} (15 s)`;
      b.onclick = () => runStep(i);
      li.append(b);
    }
    return li;
  }));
}

// Each step gets its own copy of the rules, so its events and numbers are not mixed with the others.
function runStep(i) {
  const proctor = makeProctor(), speakingJaw = [], silentJaw = [], t0 = performance.now();
  let faces1 = 0, samples = 0;
  current = { i, feed: (faces, jaw, speaking) => {
    samples++;
    if (faces === 1) { faces1++; (speaking ? speakingJaw : silentJaw).push(jaw); }
    proctor.sample({ t: performance.now() - t0, faces, jaw, speaking });
  } };
  renderSteps();
  setTimeout(() => {
    results.steps[i] = {
      step: STEPS[i].id, events: proctor.events, oneFacePct: samples ? Math.round((100 * faces1) / samples) : 0,
      mouthMoveSpeaking: std(speakingJaw), mouthMoveSilent: std(silentJaw), speakingSamples: speakingJaw.length,
    };
    current = null;
    renderSteps();
    $('download').disabled = false;
  }, STEP_MS);
}

$('start').addEventListener('click', async () => {
  $('start').hidden = true;
  $('live').hidden = false;
  try {
    const mic = await vad.MicVAD.new({
      model: 'v5',
      baseAssetPath: 'https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/',
      onnxWASMBasePath: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/',
      onFrameProcessed: (p) => { speechProb = p.isSpeech; },
    });
    mic.start();
    await startCamera($('cam'), {
      isSpeaking: () => speechProb > 0.6,
      onFaces: (faces, jaw, speaking) => {
        $('readout').textContent = `${faces} face${faces === 1 ? '' : 's'} · mouth ${jaw.toFixed(2)} · ${speaking ? 'voice heard' : 'quiet'}`;
        current?.feed?.(faces, jaw, speaking);
      },
    });
    renderSteps();
  } catch (e) {
    $('readout').textContent = `Could not start: ${e.message}. Allow camera and microphone for this site.`;
  }
});

$('download').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(results, null, 2)], { type: 'application/json' }));
  a.download = `camera-check-${Date.now()}.json`;
  a.click();
});
