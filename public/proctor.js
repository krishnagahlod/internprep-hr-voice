// Camera checks. Everything runs on this device: the video is never uploaded or stored, only events
// ("second person in view at 03:12") are kept in the session log and the report.

const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.4.0';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

export const PROCTOR_KINDS = {
  'second-face': 'Another face appeared in the camera',
  'voice-no-lips': 'A voice was heard while the candidate\'s lips were not moving (someone else talking nearby, or audio playing)',
  'face-missing': 'The candidate\'s face was not visible',
};

// STILL_MOUTH from one real laptop webcam (14 Dec, /camera-check.html): lips still while a voice played gave
// mouth movement 0.000, quiet 0.001, talking 0.039, so 0.01 sits well clear of both. The rule cannot tell a
// roommate talking from audio played in, so it is a practice signal, not proof.
// The second live test flagged the candidate's own speech (movement 0.000-0.008 in 2 s windows): some people talk
// with little jaw movement, and "so..." or "umm" barely opens the mouth. So the score adds the lips (not only the jaw)
// and the rule needs 2.5 s of speech in a 3 s window.
// shortcut: one webcam, one person, a noisy room; re-check on phones and in dim light before trusting the flags.
const SECOND_FACE_MS = 1000, MISSING_MS = 3000, LIP_WINDOW_MS = 3000, LIP_MIN_SPEECH_MS = 2500, STILL_MOUTH = 0.01, COOLDOWN_MS = 10000;

const std = (xs) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};

// Pure rules, fed one sample at a time (about 10 a second), so they can be tested without a camera.
// sample: {t: ms, faces: number, jaw: 0..1 mouth-open score of the main face, speaking: candidate voice heard}
export function makeProctor() {
  const events = [], lastAt = {}, since = {}, window = [];
  const n = { samples: 0, withFace: 0, multi: 0, speakingJaw: [], silentJaw: [] };
  const emit = (t, kind, detail) => {
    if (t - (lastAt[kind] ?? -Infinity) < COOLDOWN_MS) return null;
    lastAt[kind] = t;
    const e = { at: Math.round(t), kind, detail };
    events.push(e);
    return e;
  };
  // true once per episode: when a condition has lasted ms; again only after it has ended and come back
  const fired = {};
  const lasting = (key, on, t, ms) => {
    if (!on) { delete since[key]; delete fired[key]; return false; }
    since[key] ??= t;
    if (fired[key] || t - since[key] < ms) return false;
    return (fired[key] = true);
  };
  return {
    events,
    sample({ t, faces, jaw, speaking }) {
      n.samples++;
      if (faces >= 1) n.withFace++;
      if (faces >= 2) n.multi++;
      if (faces === 1) (speaking ? n.speakingJaw : n.silentJaw).push(jaw);
      const out = [];
      if (lasting('multi', faces >= 2, t, SECOND_FACE_MS)) out.push(emit(t, 'second-face', `${faces} faces`));
      if (lasting('none', faces === 0, t, MISSING_MS)) out.push(emit(t, 'face-missing', `for ${((t - since.none) / 1000).toFixed(0)} s`));
      window.push({ t, faces, jaw, speaking });
      while (window.length && t - window[0].t > LIP_WINDOW_MS) window.shift();
      const talk = window.filter((s) => s.speaking && s.faces === 1);
      const span = talk.length > 1 ? talk.at(-1).t - talk[0].t : 0;
      if (span >= LIP_MIN_SPEECH_MS) {
        const move = std(talk.map((s) => s.jaw));
        if (move < STILL_MOUTH) out.push(emit(t, 'voice-no-lips', `mouth movement ${move.toFixed(3)} while speaking`));
      }
      return out.filter(Boolean);
    },
    summary() {
      const pct = (x) => (n.samples ? Math.round((100 * x) / n.samples) : 0);
      const move = (xs) => (xs.length > 5 ? +std(xs).toFixed(3) : null);
      return {
        facePct: pct(n.withFace), multiFacePct: pct(n.multi),
        // calibration numbers: on a real face, movement while speaking should be clearly above silent
        mouthMoveSpeaking: move(n.speakingJaw), mouthMoveSilent: move(n.silentJaw),
        counts: Object.fromEntries(Object.keys(PROCTOR_KINDS).map((k) => [k, events.filter((e) => e.kind === k).length])),
      };
    },
  };
}

// How open and shaped the mouth is: the jaw plus the lips moving on their own.
const MOUTH = ['jawOpen', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthUpperUpLeft', 'mouthUpperUpRight', 'mouthFunnel', 'mouthPucker'];
export const mouthScore = (categories) => categories.reduce((a, c) => a + (MOUTH.includes(c.categoryName) ? c.score : 0), 0);

// Browser side: camera, face tracker, and a loop feeding makeProctor. isSpeaking() says whether the candidate's
// voice is being heard right now (and the interviewer is not talking). Returns {proctor, stop}.
export async function startCamera(video, { isSpeaking, onEvent, onFaces }) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: 'user' } });
  video.srcObject = stream;
  await video.play();
  const { FilesetResolver, FaceLandmarker } = await import(`${MP}/vision_bundle.mjs`);
  const vision = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
  const make = (delegate) => FaceLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numFaces: 3, outputFaceBlendshapes: true,
  });
  const tracker = await make('GPU').catch(() => make('CPU'));
  const proctor = makeProctor();
  const t0 = performance.now();
  let lastFrame = -1;
  const timer = setInterval(() => {
    if (video.readyState < 2 || video.currentTime === lastFrame) return;
    lastFrame = video.currentTime;
    const now = performance.now();
    const r = tracker.detectForVideo(video, now);
    const faces = r.faceLandmarks.length;
    const jaw = mouthScore(r.faceBlendshapes[0]?.categories ?? []);
    const speaking = isSpeaking();
    onFaces?.(faces, jaw, speaking);
    for (const e of proctor.sample({ t: now - t0, faces, jaw, speaking })) onEvent?.(e);
  }, 100);
  return {
    proctor,
    stop() {
      clearInterval(timer);
      stream.getTracks().forEach((tr) => tr.stop());
      tracker.close();
    },
  };
}
