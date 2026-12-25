/* LR Pattern Trainer — vanilla JS, no build step. */
'use strict';

const S = {
  view: 'practice',
  questions: [], byId: new Map(), qtypes: [], signals: [],
  patterns: [], attempts: [], qmeta: {},
  filters: { types: [], status: 'all', pt: 'all', pattern: '', order: 'shuffle' },
  queue: [], pos: 0,
  cur: null,            // state of the question on screen
  patternSearch: '', patternType: '',
  editor: null,
};
const $ = (sel) => document.querySelector(sel);
const LETTERS = ['A', 'B', 'C', 'D', 'E'];

// ---------- utilities
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Tiny formatter for pattern text: **bold**, *italic*; newlines kept by CSS.
const fmt = (s) => esc(s)
  .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,;:!?]|$)/gm, '$1<em>$2</em>');
const label = (list, key) => (list.find((x) => x.key === key) || { label: key }).label;
const typeLabel = (key) => label(S.qtypes, key);
const signalLabel = (key) => label(S.signals, key);
const typeOf = (q) => (S.qmeta[q.id] && S.qmeta[q.id].type) || q.type;
const qTitle = (q) => `PT ${q.pt} · Section ${q.section} · Q${q.num}`;
const pct = (a, b) => (b ? Math.round((100 * a) / b) + '%' : '—');
const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ---------- storage: everything you create lives in this browser (localStorage)
const KEYS = { patterns: 'lr.patterns', attempts: 'lr.attempts', qmeta: 'lr.qmeta' };
const stamp = () => new Date().toISOString().slice(0, 19);
function persist(what) {
  try {
    localStorage.setItem(KEYS[what], JSON.stringify(S[what]));
  } catch (err) {
    toast('Could not save — browser storage is full or blocked');
    throw err;
  }
}
function load(what, fallback) {
  try {
    const raw = localStorage.getItem(KEYS[what]);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) { return fallback; }
}
const cleanList = (list) => [...new Set((list || []).map((x) => String(x).trim()).filter(Boolean))];
const store = {
  /** Create or update a pattern. Only the fields present in `body` are changed. */
  savePattern(body) {
    const existing = body.id ? S.patterns.find((p) => p.id === body.id) : null;
    const p = { title: '', cue: '', method: '', trap: '', notes: '', qtypes: [], signals: [], keywords: [], examples: [], ...(existing || {}) };
    for (const k of ['title', 'cue', 'method', 'trap', 'notes']) if (k in body) p[k] = String(body[k]).trim();
    for (const k of ['qtypes', 'signals', 'keywords']) if (k in body) p[k] = cleanList(body[k]);
    if ('examples' in body) {
      const seen = new Set();
      p.examples = (body.examples || [])
        .filter((e) => e.qid && !seen.has(e.qid) && seen.add(e.qid))
        .map((e) => ({ qid: e.qid, note: String(e.note || '').trim() }));
    }
    p.updated = stamp();
    if (existing) {
      S.patterns[S.patterns.indexOf(existing)] = p;
    } else {
      p.id = Math.random().toString(36).slice(2, 12);
      p.created = p.updated;
      S.patterns.push(p);
    }
    persist('patterns');
    return p;
  },
  deletePattern(id) {
    S.patterns = S.patterns.filter((p) => p.id !== id);
    persist('patterns');
  },
  addAttempt(a) {
    S.attempts.push({ ...a, ts: stamp() });
    persist('attempts');
  },
  /** Patch a question's note / star / type correction; empty values are dropped. */
  saveMeta(qid, patch) {
    const entry = { ...(S.qmeta[qid] || {}), ...patch };
    if (typeof entry.note === 'string') entry.note = entry.note.trim();
    for (const k of Object.keys(entry)) if (!entry[k]) delete entry[k];
    if (Object.keys(entry).length) S.qmeta[qid] = entry; else delete S.qmeta[qid];
    persist('qmeta');
  },
};

function exportData() {
  const payload = { app: 'lr-pattern-trainer', version: 1, exported: stamp(), patterns: S.patterns, attempts: S.attempts, qmeta: S.qmeta };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `lr-trainer-backup-${stamp().slice(0, 10)}.json` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  localStorage.setItem('lr.exported', stamp());
  render();
}
async function importData(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (_) { return toast('That file is not valid JSON'); }
  if (!data || !Array.isArray(data.patterns) || !Array.isArray(data.attempts) || typeof data.qmeta !== 'object') {
    return toast('That does not look like a trainer backup');
  }
  if (!confirm(`Replace everything in this browser with the backup?\n\nBackup: ${data.patterns.length} patterns, ${data.attempts.length} attempts.\nHere now: ${S.patterns.length} patterns, ${S.attempts.length} attempts.`)) return;
  S.patterns = [];
  S.attempts = data.attempts;
  S.qmeta = data.qmeta || {};
  data.patterns.forEach((p) => { if (p && p.title) S.patterns.push({ title: '', cue: '', method: '', trap: '', notes: '', qtypes: [], signals: [], keywords: [], examples: [], ...p, id: p.id || Math.random().toString(36).slice(2, 12) }); });
  ['patterns', 'attempts', 'qmeta'].forEach(persist);
  S.filters.pattern = '';
  rebuildQueue(false);
  toast('Backup restored');
  render();
}

// ---------- pattern matching (pure rules, no model)
function blob(q) {
  if (!q._blob) q._blob = [q.stimulus, q.stem, ...q.choices.map((c) => c.text)].join('\n').toLowerCase();
  return q._blob;
}
const kwCache = new Map();
function kwRegex(kw) {
  if (!kwCache.has(kw)) {
    const body = kw.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    kwCache.set(kw, new RegExp(`(^|[^a-z0-9])${body}([^a-z0-9]|$)`));
  }
  return kwCache.get(kw);
}

/** Returns null if the pattern is not relevant to the question, else {score, why[]}. */
function matchPattern(p, q) {
  const linked = (p.examples || []).some((e) => e.qid === q.id);
  const type = typeOf(q);
  const typeHit = p.qtypes.includes(type);
  const sig = p.signals.filter((s) => q.signals.includes(s));
  const kws = p.keywords.filter((k) => kwRegex(k).test(blob(q)));
  const hasTriggers = p.signals.length + p.keywords.length > 0;
  if (!linked) {
    if (p.qtypes.length && !typeHit) return null;
    if (!p.qtypes.length && hasTriggers && !sig.length && !kws.length) return null;
  }
  const why = [];
  if (linked) why.push({ cls: 'linked', text: 'you linked this question' });
  if (typeHit) why.push({ text: typeLabel(type) });
  sig.forEach((s) => why.push({ text: signalLabel(s) }));
  kws.forEach((k) => why.push({ text: `“${k}”` }));
  if (!why.length) why.push({ text: 'general' });
  const score = (linked ? 100 : 0) + (typeHit ? 10 : 0) + 3 * sig.length + 4 * kws.length
    + (p.qtypes.length === 1 && typeHit ? 2 : 0);
  return { score, why, linked };
}
function matchesFor(q) {
  return S.patterns
    .map((p) => ({ p, m: matchPattern(p, q) }))
    .filter((x) => x.m)
    .sort((a, b) => b.m.score - a.m.score || a.p.title.localeCompare(b.p.title));
}
const countMatches = (p) => S.questions.reduce((n, q) => n + (matchPattern(p, q) ? 1 : 0), 0);

// ---------- attempts
function lastAttempts() {
  const map = new Map();
  for (const a of S.attempts) map.set(a.qid, a);
  return map;
}

// ---------- queue / filters
function saveFilters() { localStorage.setItem('lr.filters', JSON.stringify(S.filters)); }
function filteredQuestions() {
  const f = S.filters;
  const last = lastAttempts();
  const pattern = f.pattern && S.patterns.find((p) => p.id === f.pattern);
  return S.questions.filter((q) => {
    if (f.types.length && !f.types.includes(typeOf(q))) return false;
    if (f.pt !== 'all' && String(q.pt) !== String(f.pt)) return false;
    if (pattern && !matchPattern(pattern, q)) return false;
    const a = last.get(q.id);
    switch (f.status) {
      case 'new': return !a;
      case 'lh_wrong': return q.lawhub.result === 'wrong';
      case 'lh_flag': return q.lawhub.flagged;
      case 'lh_either': return q.lawhub.result === 'wrong' || q.lawhub.flagged;
      case 'here_wrong': return a && !a.correct;
      case 'star': return !!(S.qmeta[q.id] && S.qmeta[q.id].star);
      default: return true;
    }
  });
}
function rebuildQueue(keepCurrent) {
  const list = filteredQuestions().map((q) => q.id);
  if (S.filters.order === 'shuffle') {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
  }
  if (keepCurrent && S.cur) {
    const at = list.indexOf(S.cur.qid);
    if (at >= 0) list.splice(at, 1);
    list.unshift(S.cur.qid);
  }
  S.queue = list;
  S.pos = 0;
  S.session = new Map(keepCurrent && S.cur ? [[S.cur.qid, S.cur]] : []);
  if (!keepCurrent || !S.cur) startQuestion();
}
function startQuestion() {
  stopTimer();
  const qid = S.queue[S.pos];
  if (!qid) { S.cur = null; return; }
  // Coming back to a question restores it as you left it (answered ones stay answered).
  S.cur = S.session.get(qid) || { qid, selected: null, out: new Set(), submitted: false, correct: null, seconds: 0, hint: 0, open: new Set() };
  S.session.set(qid, S.cur);
  if (!S.cur.submitted) {
    S.cur.started = Date.now() - S.cur.seconds * 1000;   // the clock resumes where it stopped
    startTimer();
  }
}
function openQuestion(qid) {
  if (!S.byId.has(qid)) return toast(`${qid} is not in the imported set`);
  const current = S.queue[S.pos];
  S.queue = S.queue.filter((id, i) => id !== qid || i === S.pos);
  S.pos = current ? S.queue.indexOf(current) : S.queue.length;
  if (S.cur && !S.cur.submitted) S.cur.seconds = Math.round((Date.now() - S.cur.started) / 1000);
  if (current !== qid) S.queue.splice(S.pos, 0, qid);
  if (S.session.get(qid) && S.session.get(qid).submitted) S.session.delete(qid);   // reopening = a fresh try
  S.view = 'practice';
  startQuestion();
  render();
  window.scrollTo(0, 0);
}

let timerId;
function startTimer() {
  timerId = setInterval(() => {
    if (!S.cur || S.cur.submitted) return;
    S.cur.seconds = Math.round((Date.now() - S.cur.started) / 1000);
    const el = $('#timer');
    if (el) el.textContent = clock(S.cur.seconds);
  }, 1000);
}
function stopTimer() { clearInterval(timerId); }

// ---------- rendering: shared pieces
function chipList(p) {
  return [
    ...p.qtypes.map((t) => `<span class="chip">${esc(typeLabel(t))}</span>`),
    ...p.signals.map((s) => `<span class="chip">${esc(signalLabel(s))}</span>`),
    ...p.keywords.map((k) => `<span class="chip">“${esc(k)}”</span>`),
  ].join('') || '<span class="chip">general</span>';
}
function field(name, value, cls = '') {
  return value ? `<div class="field ${cls}"><div class="label">${name}</div><div class="val">${fmt(value)}</div></div>` : '';
}
/** Body of a pattern: method, trap, notes, examples. `hideQid` withholds your worked note for the live question. */
function patternBody(p, hideQid) {
  const examples = (p.examples || []).map((e) => {
    const q = S.byId.get(e.qid);
    const name = q ? qTitle(q) : e.qid;
    if (e.qid === hideQid) return `<div class="example muted">Your note on this question shows after you answer.</div>`;
    return `<div class="example"><button class="linkish" data-action="open-q" data-qid="${esc(e.qid)}">${esc(name)}</button>${e.note ? `<div class="val">${fmt(e.note)}</div>` : ''}</div>`;
  }).join('');
  return field('Method', p.method) + field('Watch out', p.trap, 'trap') + field('Notes', p.notes)
    + (examples ? `<div class="field"><div class="label">Examples</div>${examples}</div>` : '');
}

// ---------- rendering: practice
function renderFilters() {
  const f = S.filters;
  const typeCounts = {};
  S.questions.forEach((q) => { typeCounts[typeOf(q)] = (typeCounts[typeOf(q)] || 0) + 1; });
  const pts = [...new Set(S.questions.map((q) => q.pt))].sort((a, b) => a - b);
  const bits = [];
  if (f.types.length) bits.push(f.types.map(typeLabel).join(', '));
  const statusNames = { all: 'All questions', new: 'Not done here yet', lh_wrong: 'Missed on LawHub', lh_flag: 'Flagged on LawHub', lh_either: 'Missed or flagged on LawHub', here_wrong: 'Missed here (last try)', star: 'Starred' };
  if (f.status !== 'all') bits.push(statusNames[f.status]);
  if (f.pt !== 'all') bits.push(`PT ${f.pt}`);
  const drill = f.pattern && S.patterns.find((p) => p.id === f.pattern);
  if (drill) bits.push(`Drilling: ${drill.title}`);
  const opt = (v, text, sel) => `<option value="${esc(v)}"${String(sel) === String(v) ? ' selected' : ''}>${esc(text)}</option>`;
  return `<details class="panel filters" ${S.filtersOpen ? 'open' : ''}>
    <summary><strong>${S.queue.length} question${S.queue.length === 1 ? '' : 's'} in queue</strong>
      <span class="muted">${esc(bits.join(' · ') || 'All LR questions')}</span></summary>
    <div class="body">
      <div class="chips">${S.qtypes.filter((t) => typeCounts[t.key]).map((t) =>
        `<button class="chip ${f.types.includes(t.key) ? 'on' : ''}" data-action="f-type" data-key="${t.key}">${esc(t.label)} <span class="n">${typeCounts[t.key]}</span></button>`).join('')}</div>
      <div class="row">
        <label>Show <select data-change="f-status">${Object.entries(statusNames).map(([k, v]) => opt(k, v, f.status)).join('')}</select></label>
        <label>Test <select data-change="f-pt">${opt('all', 'All PrepTests', f.pt)}${pts.map((p) => opt(p, `PT ${p}`, f.pt)).join('')}</select></label>
        <label>Drill pattern <select data-change="f-pattern">${opt('', 'None', f.pattern)}${S.patterns.map((p) => opt(p.id, p.title, f.pattern)).join('')}</select></label>
        <label>Order <select data-change="f-order">${opt('shuffle', 'Shuffled', f.order)}${opt('test', 'Test order', f.order)}</select></label>
        <button class="small ghost" data-action="f-clear">Clear filters</button>
      </div>
    </div>
  </details>`;
}

function renderHints(q) {
  const c = S.cur;
  const matches = matchesFor(q);
  const type = typeOf(q);
  if (!c.submitted) {
    const total = 1 + matches.length;
    const nextLabel = c.hint === 0 ? 'Reveal question type' : c.hint < total ? `Reveal pattern ${c.hint} of ${matches.length}` : 'No more hints';
    let html = `<div class="panel"><div class="row"><h2 style="margin:0">Hints</h2><span class="spacer"></span>
      <button class="small" data-action="hint" ${c.hint >= total ? 'disabled' : ''}>${nextLabel} <kbd>H</kbd></button></div>
      <div class="muted" style="font-size:13px;margin-top:6px">${matches.length ? `${matches.length} of your patterns could apply here.` : 'None of your patterns match this question yet.'} Try it cold first.</div>`;
    if (c.hint >= 1) {
      html += `<div class="rung"><div class="field" style="margin:0"><div class="label">Question type</div><div><strong>${esc(typeLabel(type))}</strong>${q.except ? ' · EXCEPT / LEAST' : ''}</div></div>
        ${q.signals.length ? `<div class="field"><div class="label">Signals in the stimulus</div><div class="chips">${q.signals.map((s) => `<span class="chip">${esc(signalLabel(s))}</span>`).join('')}</div></div>` : ''}</div>`;
    }
    matches.forEach(({ p, m }, i) => {
      if (c.hint >= i + 2) {
        const open = c.open.has(p.id);
        html += `<div class="rung pcard"><div class="title">${esc(p.title)}</div>
          <div class="chips why-row">${m.why.map((w) => `<span class="chip why ${w.cls || ''}">${esc(w.text)}</span>`).join('')}</div>
          ${field('Recognize', p.cue)}
          ${open ? patternBody(p, q.id) : `<button class="small" style="margin-top:8px" data-action="open-pattern" data-id="${p.id}">Show method</button>`}</div>`;
      }
    });
    const hidden = matches.length - Math.max(0, c.hint - 1);
    if (hidden > 0) html += `<div class="rung locked">${hidden} pattern${hidden === 1 ? '' : 's'} still hidden</div>`;
    return html + '</div>';
  }
  // After answering: everything is open, and you say which patterns applied.
  let html = `<div class="panel"><div class="row"><h2 style="margin:0">Which pattern was this?</h2><span class="spacer"></span>
    <button class="small primary" data-action="new-pattern">+ New pattern <kbd>P</kbd></button></div>
    <div class="muted" style="font-size:13px;margin-top:6px">${esc(typeLabel(type))}${q.signals.length ? ' · ' + q.signals.map(signalLabel).map(esc).join(', ') : ''}</div>`;
  if (!matches.length) html += `<div class="rung locked">No saved pattern matches. If you see what made this one work, save it.</div>`;
  matches.forEach(({ p, m }) => {
    const open = c.open.has(p.id) || m.linked;
    const ex = (p.examples || []).find((e) => e.qid === q.id);
    html += `<div class="rung pcard"><div class="row"><div class="title">${esc(p.title)}</div><span class="spacer"></span>
        <button class="small ${m.linked ? 'primary' : ''}" data-action="toggle-link" data-id="${p.id}" title="Save this question as an example of the pattern">${m.linked ? '✓ Applied' : 'Applied here'}</button></div>
      <div class="chips why-row">${m.why.map((w) => `<span class="chip why ${w.cls || ''}">${esc(w.text)}</span>`).join('')}</div>
      ${field('Recognize', p.cue)}
      ${m.linked ? `<div class="field"><div class="label">How it showed up in this question</div>
        <textarea rows="3" data-blur="example-note" data-id="${p.id}" placeholder="Your diagram or note for this question…">${esc(ex ? ex.note : '')}</textarea></div>` : ''}
      ${open ? patternBody({ ...p, examples: (p.examples || []).filter((e) => e.qid !== q.id) }) : `<button class="small" style="margin-top:8px" data-action="open-pattern" data-id="${p.id}">Show method</button>`}
      <div class="row" style="margin-top:8px"><button class="small ghost" data-action="edit-pattern" data-id="${p.id}">Edit pattern</button></div></div>`;
  });
  const others = S.patterns.filter((p) => !matches.some((x) => x.p.id === p.id));
  if (others.length) {
    html += `<div class="row" style="margin-top:12px"><select data-change="link-other" style="flex:1"><option value="">Link a pattern that didn’t match…</option>${others.map((p) => `<option value="${p.id}">${esc(p.title)}</option>`).join('')}</select></div>`;
  }
  return html + '</div>';
}

function renderPractice() {
  if (!S.cur) {
    return `${renderFilters()}<div class="panel"><h2>${S.queue.length ? 'End of the queue' : 'No questions match these filters'}</h2>
      <div class="row">${S.queue.length ? '<button data-action="back">← Back</button>' : ''}<button class="primary" data-action="restart">Start the queue again</button><button data-action="f-clear">Clear filters</button></div></div>`;
  }
  const q = S.byId.get(S.cur.qid);
  const c = S.cur;
  const meta = S.qmeta[q.id] || {};
  const choices = q.choices.map((ch) => {
    let cls = '';
    if (c.submitted) {
      cls = 'done' + (ch.letter === q.answer ? ' right' : ch.letter === c.selected ? ' wrong' : '');
    } else {
      cls = (c.selected === ch.letter ? 'sel' : '') + (c.out.has(ch.letter) ? ' out' : '');
    }
    return `<div class="choice ${cls}" data-action="select" data-letter="${ch.letter}" role="button" tabindex="0">
      <span class="letter">${ch.letter}</span><span class="text">${esc(ch.text)}</span>
      ${c.submitted ? '<span></span>' : `<button class="ghost small x" data-action="strike" data-letter="${ch.letter}" title="Cross out (Shift+${ch.letter})">${c.out.has(ch.letter) ? 'undo' : '✕'}</button>`}
      ${c.submitted && ch.rationale ? `<div class="rationale">${esc(ch.rationale)}</div>` : ''}</div>`;
  }).join('');

  let after = '';
  if (c.submitted) {
    const lh = q.lawhub;
    const lhText = lh.result === 'correct' ? 'On LawHub you got this right' : lh.result === 'wrong' ? `On LawHub you missed this${lh.selected ? ` (picked ${lh.selected})` : ''}` : '';
    const prior = S.attempts.filter((a) => a.qid === q.id).length - 1;
    after = `<div class="review">
      <div class="row"><span class="verdict ${c.correct ? 'good' : 'bad'}">${c.correct ? 'Correct' : `Incorrect — the answer is ${q.answer}`}</span>
        <span class="muted">${clock(c.seconds)}${c.hint ? ` · ${c.hint} hint${c.hint === 1 ? '' : 's'}` : ' · no hints'}</span><span class="spacer"></span>
        <button class="primary" data-action="next">Next question <kbd>Enter</kbd></button></div>
      <div class="muted" style="font-size:13px">${[lhText, lh.flagged ? 'flagged there' : '', prior > 0 ? `${prior} earlier attempt${prior === 1 ? '' : 's'} here` : ''].filter(Boolean).map(esc).join(' · ')}</div>
      <div><h3>My notes on this question</h3>
        <textarea rows="3" data-blur="q-note" placeholder="Why the right answer is right, why you fell for the wrong one…">${esc(meta.note || '')}</textarea></div>
      <div class="row"><label class="muted" style="font-size:13px">Tagged as <select data-change="q-type">${S.qtypes.map((t) => `<option value="${t.key}"${t.key === typeOf(q) ? ' selected' : ''}>${esc(t.label)}</option>`).join('')}</select></label>
        <span class="muted" style="font-size:12px">Fix this if the type is wrong; patterns match on it.</span></div>
    </div>`;
  }
  return `${renderFilters()}<div class="practice">
    <section class="panel">
      <div class="qmeta"><span>${esc(qTitle(q))}</span><span>·</span><span>${S.pos + 1} of ${S.queue.length}</span>
        <button class="small ghost nav" data-action="back" ${S.pos === 0 ? 'disabled' : ''} title="Previous question (←)">← Back</button>
        <button class="small ghost nav" data-action="next" title="Next question (→)">Forward →</button>
        <span class="spacer"></span><span class="timer" id="timer">${clock(c.seconds)}</span>
        <button class="star ${meta.star ? 'on' : ''}" data-action="star" title="Star this question">${meta.star ? '★' : '☆'}</button></div>
      <div class="stimulus">${q.stimulus.split('\n\n').map((p) => `<p>${esc(p)}</p>`).join('')}</div>
      <div class="stem">${esc(q.stem)}</div>
      <div class="choices">${choices}</div>
      ${c.submitted ? after : `<div class="row actions"><button class="primary" data-action="submit" ${c.selected ? '' : 'disabled'}>Submit <kbd>Enter</kbd></button>
        <button data-action="skip">Skip <kbd>S</kbd></button></div>`}
    </section>
    <aside class="side">${renderHints(q)}</aside>
  </div>
  <nav class="mobilebar">
    <button data-action="back" ${S.pos === 0 ? 'disabled' : ''} aria-label="Previous question">←</button>
    <button data-action="m-hint">${c.submitted ? 'Patterns' : hintsLeft(q) ? 'Hint' : 'Hints'}</button>
    ${c.submitted ? '<button class="primary go" data-action="next">Next</button>'
      : `<button class="primary go" data-action="submit" ${c.selected ? '' : 'disabled'}>Submit</button>`}
    <button data-action="next" aria-label="${c.submitted ? 'Next question' : 'Skip question'}">→</button>
  </nav>`;
}

// ---------- rendering: patterns library
function renderPatterns() {
  const term = S.patternSearch.trim().toLowerCase();
  const list = S.patterns.filter((p) => {
    if (S.patternType && !p.qtypes.includes(S.patternType)) return false;
    if (!term) return true;
    return [p.title, p.cue, p.method, p.trap, p.notes, p.keywords.join(' ')].join(' ').toLowerCase().includes(term);
  });
  const groups = new Map();
  for (const p of list) {
    const key = p.qtypes.length ? p.qtypes.map(typeLabel).join(' / ') : 'General';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const order = (p) => (p.qtypes.length ? S.qtypes.findIndex((t) => t.key === p.qtypes[0]) : -1);
  const sorted = [...groups.entries()].sort((a, b) => order(a[1][0]) - order(b[1][0]) || a[0].localeCompare(b[0]));
  const cards = sorted.map(([name, ps]) => `<h3 class="group-title">${esc(name)}</h3>` + ps.map((p) => {
    const open = S.openPatterns && S.openPatterns.has(p.id);
    return `<div class="panel pcard"><div class="row"><div class="title">${esc(p.title)}</div><span class="spacer"></span>
        <button class="small" data-action="drill" data-id="${p.id}">Drill</button>
        <button class="small" data-action="edit-pattern" data-id="${p.id}">Edit</button></div>
      <div class="chips why-row">${chipList(p)}</div>
      ${field('Recognize', p.cue)}
      ${open ? patternBody(p) + `<div class="row" style="margin-top:10px"><span class="muted" style="font-size:13px">Matches ${countMatches(p)} questions · ${(p.examples || []).length} linked</span><span class="spacer"></span><button class="small ghost danger" data-action="delete-pattern" data-id="${p.id}">Delete</button></div>`
        : `<button class="small ghost" style="margin-top:6px" data-action="lib-open" data-id="${p.id}">Show method, notes and examples (${(p.examples || []).length})</button>`}</div>`;
  }).join('')).join('');
  return `<div class="row toolbar">
      <input type="search" placeholder="Search patterns…" value="${esc(S.patternSearch)}" data-input="p-search" style="flex:1;min-width:200px">
      <select data-change="p-type"><option value="">All question types</option>${S.qtypes.map((t) => `<option value="${t.key}"${S.patternType === t.key ? ' selected' : ''}>${esc(t.label)}</option>`).join('')}</select>
      <button class="primary" data-action="new-pattern">+ New pattern</button></div>
    <div class="plist" id="plist">${cards || '<p class="muted">No patterns match.</p>'}</div>`;
}

// ---------- rendering: progress
function renderProgress() {
  const last = lastAttempts();
  const rows = S.qtypes.map((t) => {
    const qs = S.questions.filter((q) => typeOf(q) === t.key);
    if (!qs.length) return null;
    const lhRight = qs.filter((q) => q.lawhub.result === 'correct').length;
    const lhAll = qs.filter((q) => q.lawhub.result === 'correct' || q.lawhub.result === 'wrong').length;
    const mine = S.attempts.filter((a) => S.byId.has(a.qid) && typeOf(S.byId.get(a.qid)) === t.key);
    const clean = mine.filter((a) => !a.hints);
    const avg = mine.length ? Math.round(mine.reduce((s, a) => s + a.seconds, 0) / mine.length) : 0;
    return { t, n: qs.length, lhRight, lhAll, lhMiss: lhAll - lhRight, mine, clean, avg };
  }).filter(Boolean).sort((a, b) => (a.lhAll ? a.lhRight / a.lhAll : 2) - (b.lhAll ? b.lhRight / b.lhAll : 2));
  const all = S.attempts;
  const right = all.filter((a) => a.correct).length;
  const clean = all.filter((a) => !a.hints);
  const lhAll = S.questions.filter((q) => q.lawhub.result === 'wrong' || q.lawhub.result === 'correct').length;
  const lhRight = S.questions.filter((q) => q.lawhub.result === 'correct').length;

  const patternRows = S.patterns.map((p) => {
    const ids = new Set((p.examples || []).map((e) => e.qid));
    const tries = all.filter((a) => ids.has(a.qid));
    const shown = all.filter((a) => (a.patterns_seen || []).includes(p.id)).length;
    return `<tr><td><button class="linkish" data-action="drill" data-id="${p.id}">${esc(p.title)}</button></td>
      <td class="num">${ids.size}</td><td class="num">${tries.length ? `${tries.filter((a) => a.correct).length}/${tries.length}` : '—'}</td><td class="num">${shown || '—'}</td></tr>`;
  }).join('');

  const recent = all.slice(-40).reverse().map((a) => {
    const q = S.byId.get(a.qid);
    return `<tr><td class="muted">${esc(a.ts.replace('T', ' ').slice(0, 16))}</td>
      <td><button class="linkish" data-action="open-q" data-qid="${esc(a.qid)}">${esc(q ? qTitle(q) : a.qid)}</button></td>
      <td>${q ? esc(typeLabel(typeOf(q))) : ''}</td><td class="${a.correct ? 'ok' : 'no'}">${a.correct ? 'Right' : `Wrong (${esc(a.selected)})`}</td>
      <td class="num">${clock(a.seconds)}</td><td class="num">${a.hints || '—'}</td></tr>`;
  }).join('');

  const exported = localStorage.getItem('lr.exported');
  const dataPanel = `<div class="panel"><h2>Your data</h2>
    <p style="margin-top:0">Patterns, attempts and notes are stored in this browser only. Export a backup now and then, and import it to move to another browser or device.</p>
    <div class="row"><button data-action="export">Export backup</button>
      <button data-action="import">Import backup…</button><input type="file" id="import-file" accept="application/json,.json" hidden>
      <span class="muted" style="font-size:13px">${S.patterns.length} patterns · ${S.attempts.length} attempts · ${Object.keys(S.qmeta).length} question notes/stars · ${exported ? `last export ${esc(exported.replace('T', ' ').slice(0, 16))}` : 'never exported'}</span></div></div>`;
  return `<div class="sections">
    <div class="panel"><h2>Where you stand</h2>
      <p style="margin:0">Here: <strong>${all.length}</strong> answered, <strong>${pct(right, all.length)}</strong> right
        (${pct(clean.filter((a) => a.correct).length, clean.length)} without hints, on ${clean.length}).
        LawHub history: <strong>${pct(lhRight, lhAll)}</strong> right on ${lhAll} LR questions; ${lhAll - lhRight} missed.</p></div>
    <div class="panel"><h2>By question type</h2>
      <p class="muted" style="margin-top:0;font-size:13px">Weakest on LawHub first. Select a type to drill the questions you missed or flagged there.</p>
      <table class="data bytype"><thead><tr><th>Type</th><th class="num">Questions</th><th class="num">LawHub right</th><th class="num">LawHub missed</th><th class="num">Here right</th><th class="num">Here, no hints</th><th class="num">Avg time</th><th></th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td><button class="linkish" data-action="drill-type" data-key="${r.t.key}" title="Drill the ones you missed or flagged">${esc(r.t.label)}</button></td><td class="num">${r.n}</td><td class="num">${pct(r.lhRight, r.lhAll)}</td><td class="num">${r.lhMiss}</td>
        <td class="num">${r.mine.length ? `${pct(r.mine.filter((a) => a.correct).length, r.mine.length)} of ${r.mine.length}` : '—'}</td>
        <td class="num">${r.clean.length ? `${pct(r.clean.filter((a) => a.correct).length, r.clean.length)} of ${r.clean.length}` : '—'}</td>
        <td class="num">${r.mine.length ? clock(r.avg) : '—'}</td>
        <td class="num"><button class="small" data-action="drill-type" data-key="${r.t.key}">Drill misses</button></td></tr>`).join('')}</tbody></table></div>
    <div class="panel"><h2>By pattern</h2>
      <table class="data bypattern"><thead><tr><th>Pattern</th><th class="num">Linked questions</th><th class="num">Right on those</th><th class="num">Times revealed as a hint</th></tr></thead>
      <tbody>${patternRows || '<tr><td class="muted">No patterns yet.</td></tr>'}</tbody></table></div>
    <div class="panel"><h2>Recent attempts</h2>
      ${recent ? `<table class="data recent"><thead><tr><th>When</th><th>Question</th><th>Type</th><th>Result</th><th class="num">Time</th><th class="num">Hints</th></tr></thead><tbody>${recent}</tbody></table>` : '<p class="muted" style="margin:0">Nothing answered here yet.</p>'}
      <p class="muted" style="font-size:12px;margin-bottom:0">${last.size} distinct questions attempted here.</p></div>
    ${dataPanel}
  </div>`;
}

function render() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === S.view));
  const main = $('#main');
  if (S.view === 'practice') main.innerHTML = renderPractice();
  else if (S.view === 'patterns') main.innerHTML = renderPatterns();
  else main.innerHTML = renderProgress();
}

// ---------- pattern editor
function openEditor(pattern, contextQid) {
  const q = contextQid && S.byId.get(contextQid);
  const base = pattern || {
    title: '', qtypes: q ? [typeOf(q)] : [], signals: [], keywords: [], cue: '', method: '', trap: '', notes: '', examples: [],
  };
  const existing = q && (base.examples || []).find((e) => e.qid === q.id);
  S.editor = {
    id: pattern ? pattern.id : null, qid: q ? q.id : null,
    qtypes: new Set(base.qtypes), signals: new Set(base.signals),
    link: !!q && (!pattern || !!existing), exampleNote: existing ? existing.note : '',
    examples: base.examples || [],
  };
  const dlg = $('#editor');
  dlg.innerHTML = `<h2>${pattern ? 'Edit pattern' : 'New pattern'}</h2>
    <div class="form">
      <label>Name<input type="text" id="e-title" value="${esc(base.title)}" placeholder="e.g. NA Bridge" autocomplete="off"></label>
      <div class="lbl">Question types it applies to <span class="hint">None selected = any type.</span>
        <div class="chips" id="e-types"></div></div>
      <div class="lbl">Signals in the stimulus <span class="hint">Features detected automatically; ones this question has are marked •</span>
        <div class="chips" id="e-signals"></div></div>
      <label>Trigger words <span class="hint">Comma-separated words or phrases to look for in the stimulus, stem or answer choices.</span>
        <input type="text" id="e-keywords" value="${esc(base.keywords.join(', '))}" placeholder="unless, only if" autocomplete="off"></label>
      <div class="hint" id="e-count"></div>
      <label>Recognize — the first thing a hint shows<textarea id="e-cue" rows="2" placeholder="What in the question tells you this pattern is in play?">${esc(base.cue)}</textarea></label>
      <label>Method — what to do<textarea id="e-method" rows="4">${esc(base.method)}</textarea></label>
      <label>Watch out — the trap<textarea id="e-trap" rows="2">${esc(base.trap)}</textarea></label>
      <label>Notes<textarea id="e-notes" rows="3">${esc(base.notes)}</textarea></label>
      ${q ? `<div class="lbl"><label class="check"><input type="checkbox" id="e-link" ${S.editor.link ? 'checked' : ''}> Save ${esc(qTitle(q))} as an example</label>
        <textarea id="e-example" rows="3" placeholder="Your diagram or note for this question…">${esc(S.editor.exampleNote)}</textarea></div>` : ''}
      <div class="row"><span class="spacer"></span><button data-action="editor-cancel">Cancel</button><button class="primary" data-action="editor-save">Save pattern</button></div>
    </div>`;
  drawEditorChips();
  dlg.showModal();
  $('#e-title').focus();
}
function editorDraft() {
  const e = S.editor;
  return {
    qtypes: [...e.qtypes], signals: [...e.signals],
    keywords: $('#e-keywords').value.split(',').map((s) => s.trim()).filter(Boolean),
    examples: e.examples,
  };
}
function drawEditorChips() {
  const e = S.editor;
  const q = e.qid && S.byId.get(e.qid);
  $('#e-types').innerHTML = S.qtypes.map((t) => `<button type="button" class="chip ${e.qtypes.has(t.key) ? 'on' : ''}" data-action="e-type" data-key="${t.key}">${esc(t.label)}</button>`).join('');
  $('#e-signals').innerHTML = S.signals.map((s) => `<button type="button" class="chip ${e.signals.has(s.key) ? 'on' : ''}" data-action="e-signal" data-key="${s.key}">${esc(s.label)}${q && q.signals.includes(s.key) ? ' •' : ''}</button>`).join('');
  updateEditorCount();
}
function updateEditorCount() {
  const d = editorDraft();
  const n = countMatches({ ...d, examples: [] });
  $('#e-count').textContent = !d.qtypes.length && !d.signals.length && !d.keywords.length
    ? 'With no types, signals or trigger words this pattern is offered on every question.'
    : `These settings match ${n} of ${S.questions.length} questions.`;
}
async function saveEditor() {
  const e = S.editor;
  const d = editorDraft();
  let examples = e.examples.slice();
  if (e.qid) {
    examples = examples.filter((x) => x.qid !== e.qid);
    if ($('#e-link').checked) examples.push({ qid: e.qid, note: $('#e-example').value });
  }
  const body = {
    ...(e.id ? { id: e.id } : {}), title: $('#e-title').value, ...d, examples,
    cue: $('#e-cue').value, method: $('#e-method').value, trap: $('#e-trap').value, notes: $('#e-notes').value,
  };
  if (!body.title.trim()) { $('#e-title').focus(); return toast('Give the pattern a name'); }
  store.savePattern(body);
  $('#editor').close();
  toast('Pattern saved');
  render();
}

// ---------- actions
async function setLink(patternId, qid, on, note) {
  const p = S.patterns.find((x) => x.id === patternId);
  if (!p) return;
  let examples = (p.examples || []).filter((e) => e.qid !== qid);
  if (on) examples.push({ qid, note: note ?? ((p.examples || []).find((e) => e.qid === qid) || {}).note ?? '' });
  store.savePattern({ id: p.id, examples });
}
async function saveMeta(qid, patch) {
  store.saveMeta(qid, patch);
}
async function submit() {
  const c = S.cur;
  if (!c || c.submitted || !c.selected) return;
  const q = S.byId.get(c.qid);
  c.submitted = true;
  c.correct = c.selected === q.answer;
  c.seconds = Math.round((Date.now() - c.started) / 1000);
  stopTimer();
  const seen = matchesFor(q).slice(0, Math.max(0, c.hint - 1)).map((x) => x.p.id);
  store.addAttempt({ qid: q.id, selected: c.selected, correct: c.correct, seconds: c.seconds, hints: c.hint, patterns_seen: seen });
  render();
}
function go(delta) {
  const to = S.pos + delta;
  if (to < 0 || to > S.queue.length) return;
  if (S.cur && !S.cur.submitted) S.cur.seconds = Math.round((Date.now() - S.cur.started) / 1000);
  S.pos = to;
  startQuestion();
  render();
  window.scrollTo(0, 0);
}
const next = () => go(1);
const back = () => go(-1);
const hintsLeft = (q) => S.cur.hint < 1 + matchesFor(q).length;
/** Small screens: the hints sit below the question, so reveal the next one and bring it into view. */
function mobileHint() {
  const c = S.cur;
  if (!c) return;
  if (!c.submitted) revealHint();
  const side = $('.side');
  const target = c.submitted || c.hint <= 1 ? side : side.querySelector('.rung:last-of-type') || side;
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function revealHint() {
  const c = S.cur;
  if (!c || c.submitted) return;
  const total = 1 + matchesFor(S.byId.get(c.qid)).length;
  if (c.hint < total) { c.hint += 1; render(); }
}
function setFilters(patch) {
  Object.assign(S.filters, patch);
  saveFilters();
  rebuildQueue(false);
  S.view = 'practice';
  render();
}

const actions = {
  view: (el) => { S.view = el.dataset.view; render(); },
  keys: () => $('#keys').showModal(),
  select: (el) => { const c = S.cur; if (c.submitted) return; c.selected = c.selected === el.dataset.letter ? null : el.dataset.letter; c.out.delete(el.dataset.letter); render(); },
  strike: (el) => { const c = S.cur; const l = el.dataset.letter; if (c.out.has(l)) c.out.delete(l); else { c.out.add(l); if (c.selected === l) c.selected = null; } render(); },
  submit, next, back, skip: next,
  hint: revealHint,
  'm-hint': mobileHint,
  restart: () => { rebuildQueue(false); render(); },
  star: async () => { const id = S.cur.qid; await saveMeta(id, { star: !(S.qmeta[id] && S.qmeta[id].star) }); render(); },
  'open-pattern': (el) => { S.cur.open.add(el.dataset.id); render(); },
  'toggle-link': async (el) => {
    const p = S.patterns.find((x) => x.id === el.dataset.id);
    const on = !(p.examples || []).some((e) => e.qid === S.cur.qid);
    await setLink(p.id, S.cur.qid, on);
    toast(on ? 'Saved as an example of this pattern' : 'Unlinked');
    render();
  },
  'new-pattern': () => openEditor(null, S.view === 'practice' && S.cur && S.cur.submitted ? S.cur.qid : null),
  'edit-pattern': (el) => openEditor(S.patterns.find((p) => p.id === el.dataset.id), S.view === 'practice' && S.cur && S.cur.submitted ? S.cur.qid : null),
  'delete-pattern': async (el) => {
    const p = S.patterns.find((x) => x.id === el.dataset.id);
    if (!confirm(`Delete “${p.title}”? This cannot be undone.`)) return;
    store.deletePattern(p.id);
    if (S.filters.pattern === p.id) { S.filters.pattern = ''; saveFilters(); }
    render();
  },
  'lib-open': (el) => { (S.openPatterns = S.openPatterns || new Set()).add(el.dataset.id); render(); },
  'open-q': (el) => { if ($('#editor').open) $('#editor').close(); openQuestion(el.dataset.qid); },
  drill: (el) => setFilters({ pattern: el.dataset.id, types: [], status: 'all', pt: 'all' }),
  'drill-type': (el) => setFilters({ types: [el.dataset.key], status: 'lh_either', pattern: '', pt: 'all' }),
  'f-type': (el) => { const t = S.filters.types; const k = el.dataset.key; S.filtersOpen = true; setFilters({ types: t.includes(k) ? t.filter((x) => x !== k) : [...t, k] }); },
  'f-clear': () => setFilters({ types: [], status: 'all', pt: 'all', pattern: '' }),
  'e-type': (el) => { const s = S.editor.qtypes; s.has(el.dataset.key) ? s.delete(el.dataset.key) : s.add(el.dataset.key); drawEditorChips(); },
  'e-signal': (el) => { const s = S.editor.signals; s.has(el.dataset.key) ? s.delete(el.dataset.key) : s.add(el.dataset.key); drawEditorChips(); },
  'editor-cancel': () => $('#editor').close(),
  export: exportData,
  import: () => $('#import-file').click(),
  'editor-save': saveEditor,
};
const changes = {
  'f-status': (v) => { S.filtersOpen = true; setFilters({ status: v }); },
  'f-pt': (v) => { S.filtersOpen = true; setFilters({ pt: v }); },
  'f-pattern': (v) => { S.filtersOpen = true; setFilters({ pattern: v }); },
  'f-order': (v) => { S.filtersOpen = true; setFilters({ order: v }); },
  'p-type': (v) => { S.patternType = v; render(); },
  'q-type': async (v) => { const q = S.byId.get(S.cur.qid); await saveMeta(q.id, { type: v === q.type ? '' : v }); render(); },
  'link-other': async (v) => { if (!v) return; await setLink(v, S.cur.qid, true); toast('Saved as an example of this pattern'); render(); },
};

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.action];
  if (fn) { ev.preventDefault(); Promise.resolve(fn(el)).catch(() => {}); }
});
document.addEventListener('change', (ev) => {
  if (ev.target.id === 'import-file' && ev.target.files[0]) return void importData(ev.target.files[0]);
  const key = ev.target.dataset && ev.target.dataset.change;
  if (key && changes[key]) Promise.resolve(changes[key](ev.target.value)).catch(() => {});
});
document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.dataset && t.dataset.input === 'p-search') {
    S.patternSearch = t.value;
    const tmp = document.createElement('div');
    tmp.innerHTML = renderPatterns();
    $('#plist').innerHTML = tmp.querySelector('#plist').innerHTML;   // keep focus in the search box
  }
  if (t.id === 'e-keywords') updateEditorCount();
});
document.addEventListener('focusout', (ev) => {
  const t = ev.target;
  if (!t.dataset || !t.dataset.blur || !S.cur) return;
  if (t.dataset.blur === 'q-note') {
    if ((S.qmeta[S.cur.qid] || {}).note !== t.value.trim() && (t.value.trim() || (S.qmeta[S.cur.qid] || {}).note)) saveMeta(S.cur.qid, { note: t.value }).catch(() => {});
  } else if (t.dataset.blur === 'example-note') {
    const p = S.patterns.find((x) => x.id === t.dataset.id);
    const ex = p && (p.examples || []).find((e) => e.qid === S.cur.qid);
    if (ex && ex.note !== t.value.trim()) setLink(p.id, S.cur.qid, true, t.value).catch(() => {});
  }
});
document.addEventListener('toggle', (ev) => {
  if (ev.target.classList && ev.target.classList.contains('filters')) S.filtersOpen = ev.target.open;
}, true);
document.addEventListener('keydown', (ev) => {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const tag = ev.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.querySelector('dialog[open]')) return;
  if (S.view !== 'practice') return;
  if (ev.key === 'ArrowLeft') { ev.preventDefault(); return back(); }
  if (ev.key === 'ArrowRight' && S.cur) { ev.preventDefault(); return next(); }
  if (!S.cur) return;
  const c = S.cur;
  const key = ev.key.toLowerCase();
  const letter = 'abcde'.includes(key) && key.length === 1 ? key.toUpperCase() : ('12345'.includes(key) && key.length === 1 ? LETTERS[+key - 1] : null);
  if (letter && !c.submitted) {
    ev.preventDefault();
    if (ev.shiftKey) actions.strike({ dataset: { letter } }); else actions.select({ dataset: { letter } });
  } else if (key === 'enter') {
    if (tag === 'BUTTON') return;
    ev.preventDefault();
    if (c.submitted) next(); else submit();
  } else if (key === 'h') revealHint();
  else if (key === 's' && !c.submitted) next();
  else if (key === 'p' && c.submitted) { ev.preventDefault(); openEditor(null, c.qid); }
});

// ---------- boot
(async function boot() {
  let data;
  try {
    const res = await fetch('data/questions.json');
    if (!res.ok) throw new Error(`questions.json returned ${res.status}. Run scripts/import_tests.py to build it.`);
    data = await res.json();
    S.patterns = load('patterns', null);
    if (!S.patterns) {   // first visit in this browser: start from the starter patterns
      const seed = await fetch('seed-patterns.json');
      S.patterns = seed.ok ? (await seed.json()).patterns : [];
      persist('patterns');
    }
  } catch (err) {
    $('#main').innerHTML = `<div class="panel"><h2>Couldn’t load questions</h2><p>${esc(err.message)}</p></div>`;
    return;
  }
  Object.assign(S, { questions: data.questions, qtypes: data.qtypes, signals: data.signals, attempts: load('attempts', []), qmeta: load('qmeta', {}) });
  S.byId = new Map(S.questions.map((q) => [q.id, q]));
  try { Object.assign(S.filters, JSON.parse(localStorage.getItem('lr.filters') || '{}')); } catch (_) { /* ignore */ }
  if (S.filters.pattern && !S.patterns.some((p) => p.id === S.filters.pattern)) S.filters.pattern = '';
  rebuildQueue(false);
  render();
})();
