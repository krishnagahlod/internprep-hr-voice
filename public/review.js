import { findIssues, KINDS, median, englishRecall } from './checks.js';

const $ = (id) => document.getElementById(id);
const sessions = [];

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;   // logs come from files: never parsed as HTML
  return e;
}
function table(head, rows) {
  const t = el('table');
  const tr = el('tr');
  tr.append(...head.map((h) => el('th', null, h)));
  t.append(tr, ...rows.map((r) => {
    const row = el('tr');
    row.append(...r.map((c) => (c instanceof Node ? (() => { const td = el('td'); td.append(c); return td; })() : el('td', null, c ?? '–'))));
    return row;
  }));
  return t;
}
const sec = (ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : '–');
const pill = (sev, text) => el('span', `pill ${sev}`, text);

function add(list, label) {
  for (const s of list) {
    if (!Array.isArray(s?.log)) continue;
    sessions.push({ ...s, label: s.persona ? `${label} · ${s.persona}` : `${label} · ${s.role ?? ''}`, issues: findIssues(s) });
  }
  render();
}

function render() {
  const all = sessions.flatMap((s) => s.issues.map((i) => ({ ...i, session: s.label })));
  const turns = sessions.flatMap((s) => s.log);
  const interviewer = turns.filter((t) => t.who === 'interviewer');
  const summary = $('summary');
  summary.hidden = !sessions.length;
  const counts = Object.keys(KINDS).map((k) => [k, all.filter((i) => i.kind === k).length]).filter(([, n]) => n);
  summary.replaceChildren(
    el('h2', null, `${sessions.length} interviews · ${interviewer.length} interviewer turns · ${all.filter((i) => i.severity === 'high').length} high-severity issues`),
    el('p', 'fine', `Median wait after the candidate stops talking: ${sec(median(interviewer.map((t) => t.waitMs)))} in the browser (plus the 1.2 s of silence that ends a turn). Median reply writing time: ${sec(median(interviewer.map((t) => t.llmMs)))}.`),
    table(['Issue', 'Severity', 'Count', 'Interviews'], counts.map(([k, n]) => [
      KINDS[k][1], pill(KINDS[k][0], KINDS[k][0]), String(n),
      [...new Set(all.filter((i) => i.kind === k).map((i) => i.session))].length + ` of ${sessions.length}`,
    ])),
    ...providerTable(turns),
  );
  $('sessions').replaceChildren(...sessions.map(sessionCard));
}

// Test-bench turns carry every provider's transcript of the same audio: compare them.
function providerTable(turns) {
  const rows = {};
  for (const t of turns.filter((x) => x.alts && x.truth)) {
    for (const [p, a] of Object.entries(t.alts)) {
      const r = rows[p] ??= { recall: [], ms: [], fail: 0 };
      if (a.error) { r.fail++; continue; }
      const er = englishRecall(t.truth, a.text);
      if (er) r.recall.push(er.recall);
      r.ms.push(a.ms);
    }
  }
  const names = Object.keys(rows);
  if (!names.length) return [];
  const avg = (xs) => (xs.length ? `${Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)}%` : '–');
  return [el('h3', null, 'Speech-to-text on the same audio (test bench)'),
    table(['Provider', 'English words heard', 'Median time', 'Failures'], names.map((p) => [p, avg(rows[p].recall), sec(median(rows[p].ms)), String(rows[p].fail)]))];
}

function sessionCard(s) {
  const card = el('section', 'card session');
  const byTurn = Object.groupBy(s.issues, (i) => i.turn ?? 'session');
  const head = el('div', 'row tight');
  head.append(el('h3', null, s.label), ...['high', 'medium', 'low'].map((sev) => {
    const n = s.issues.filter((i) => i.severity === sev).length;
    return n ? pill(sev, `${n} ${sev}`) : '';
  }));
  card.append(head);
  if (s.persona_style) card.append(el('p', 'fine', s.persona_style));
  for (const i of byTurn.session ?? []) card.append(el('p', `issue ${i.severity}`, `${KINDS[i.kind][1]}: ${i.detail}`));
  card.append(table(['#', 'Who', 'Text', 'Timing', 'Issues'], s.log.map((t, n) => {
    const text = el('div');
    text.append(el('div', null, t.text ?? t.error ?? ''));
    if (t.truth && t.truth !== t.text) text.append(el('div', 'fine', `Actually said: ${t.truth}`));
    const timing = t.who === 'interviewer'
      ? `wait ${sec(t.waitMs)} · write ${sec(t.llmMs)}${t.model ? ` · ${t.model.split('/').pop()}` : ''}`
      : `${t.stt ?? ''} ${sec(t.sttMs)} · ${t.audioSec ?? '–'} s audio`;
    const flags = el('div');
    flags.append(...(byTurn[n] ?? []).map((i) => el('div', `issue ${i.severity}`, `${KINDS[i.kind][1]}${i.detail ? `: ${i.detail}` : ''}`)));
    return [String(n + 1), t.who === 'interviewer' ? 'Interviewer' : 'Candidate', text, timing, flags];
  })));
  if (s.report?.answers) {
    const d = el('details');
    d.append(el('summary', null, 'Report given to the candidate'),
      ...s.report.answers.map((a) => el('p', null, `${a.question}: ${a.say_it_like_this}`)));
    card.append(d);
  }
  return card;
}

$('files').addEventListener('change', async (e) => {
  for (const f of e.target.files) {
    try {
      const data = JSON.parse(await f.text());
      add(data.sessions ?? [data], f.name.replace(/\.json$/, ''));
    } catch {
      alert(`${f.name} is not a session log.`);
    }
  }
  e.target.value = '';
});
for (const b of document.querySelectorAll('[data-run]')) {
  fetch(b.dataset.run, { method: 'HEAD' }).then((r) => { b.hidden = !r.ok; }, () => { b.hidden = true; });
  b.addEventListener('click', async () => {
    const r = await fetch(b.dataset.run);
    if (!r.ok) return alert('That test-bench run has not been published.');
    const data = await r.json();
    add(data.sessions, `${b.dataset.run.includes('baseline') ? 'before fixes' : 'bench'} ${data.ranAt?.slice(0, 16).replace('T', ' ') ?? ''}`);
    b.disabled = true;
  });
}
