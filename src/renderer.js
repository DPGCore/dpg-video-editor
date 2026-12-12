// DPG Video Editor - interface, timeline, preview, recording, export
// © 2026 DPGCore. All rights reserved.
'use strict';
const $ = (id) => document.getElementById(id);
// window.api comes from preload.js

const FORMATS = {
  '16:9': { w: 1920, h: 1080, label: '1920 × 1080 (YouTube)' },
  '9:16': { w: 1080, h: 1920, label: '1080 × 1920 (Shorts / Reels)' },
  '1:1': { w: 1080, h: 1080, label: '1080 × 1080 (Square)' },
  '16:9-720': { w: 1280, h: 720, label: '1280 × 720 (YouTube 720p)' },
};
const FRAME = 1 / 30;
const MIN_LEN = 0.1;

const state = {
  media: [],   // {id, path, name, kind, duration, width, height, hasAudio, needsProxy, url, proxy:{state,frac}, thumb, stripFrames, wave, missing}
  video: [],   // {id, mediaId, in, out, volume, muted}
  audio: [],   // {id, mediaId, track:'music'|'voice', start, in, out, volume, fadeIn, fadeOut}
  format: '16:9', fit: 'fit', zoom: 40, playhead: 0, selected: null,
  projectPath: null, playing: false, dirty: false,
};
let uid = Date.now();
const newId = () => 'c' + (uid++).toString(36);
const undoStack = [], redoStack = [];

// ---------------- helpers ----------------
function fmt(t) { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = t - m * 60; return String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0'); }
function fmtShort(t) { t = Math.round(t * 1000) / 1000; const m = Math.floor(t / 60), s = Math.floor(t % 60); return m + ':' + String(s).padStart(2, '0'); }
function fmtEta(s) { if (s == null || !isFinite(s)) return ''; if (s < 60) return `about ${Math.max(1, Math.round(s))} sec left`; return `about ${Math.round(s / 60)} min left`; }
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mediaById = (id) => state.media.find((m) => m.id === id);
const mediaOf = (c) => mediaById(c.mediaId);
const len = (c) => c.out - c.in;
const isImg = (m) => m && m.kind === 'image';
const PHOTO_SECONDS = 5;
const maxOut = (m) => (isImg(m) ? 3600 : m.duration); // a photo can be shown as long as you like
const total = () => state.video.reduce((s, c) => s + len(c), 0);
const contentEnd = () => Math.max(total(), ...state.audio.map((a) => a.start + len(a)), 0);
function clipStart(i) { let s = 0; for (let k = 0; k < i; k++) s += len(state.video[k]); return s; }
function locate(t) {
  let s = 0;
  for (let i = 0; i < state.video.length; i++) {
    const L = len(state.video[i]);
    if (t < s + L - 1e-6 || i === state.video.length - 1) return { index: i, clip: state.video[i], offset: clamp(t - s, 0, L), start: s };
    s += L;
  }
  return null;
}
function findClip(id) {
  if (!id) return null;
  let c = state.video.find((x) => x.id === id); if (c) return { type: 'video', clip: c };
  c = state.audio.find((x) => x.id === id); if (c) return { type: 'audio', clip: c };
  return null;
}
let toastTimer;
function toast(msg, ms = 2800) { const el = $('toast'); el.textContent = msg; el.classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), ms); }
function confirmBox(title, text, buttons) {
  return new Promise((resolve) => {
    $('cfTitle').textContent = title; $('cfText').textContent = text;
    const box = $('cfBtns'); box.innerHTML = '';
    for (const b of buttons) {
      const el = document.createElement('button'); el.textContent = b.label; if (b.primary) el.className = 'primary';
      el.onclick = () => { $('confirmModal').classList.add('hidden'); resolve(b.value); };
      box.appendChild(el);
    }
    $('confirmModal').classList.remove('hidden');
  });
}

// ---------------- history / autosave ----------------
function snapshot() { return JSON.stringify({ video: state.video, audio: state.audio, format: state.format, fit: state.fit }); }
function changed() { state.dirty = true; scheduleAutosave(); updateTitle(); }
function pushHistory() { undoStack.push(snapshot()); if (undoStack.length > 300) undoStack.shift(); redoStack.length = 0; changed(); updateButtons(); }
function restore(snap) {
  const s = JSON.parse(snap);
  Object.assign(state, { video: s.video, audio: s.audio, format: s.format, fit: s.fit });
  if (!findClip(state.selected)) state.selected = null;
  changed(); resetPrep(); renderAll(); seekTo(Math.min(state.playhead, total()));
}
function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); }
function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); }
let autosaveTimer;
function scheduleAutosave() { clearTimeout(autosaveTimer); autosaveTimer = setTimeout(() => { if (state.dirty && (state.video.length || state.audio.length)) api.autosave(projectJson()); }, 1500); }
function updateTitle() {
  const name = state.projectPath ? state.projectPath.split(/[\\/]/).pop().replace(/\.dpgvideo$/i, '') : 'Untitled';
  document.title = (state.dirty ? '• ' : '') + name + ' – DPG Video Editor';
}

// ---------------- media import ----------------
async function importPaths(paths, target) {
  paths = (paths || []).filter(Boolean);
  if (!paths.length) return;
  const wasEmpty = state.video.length === 0;
  let addedVideo = 0, historyPushed = false;
  const ensureHistory = () => { if (!historyPushed) { pushHistory(); historyPushed = true; } };
  for (const p of paths) {
    const name = p.split(/[\\/]/).pop();
    toast('Loading ' + name + '…', 1500);
    let m = state.media.find((x) => x.path === p && !x.missing);
    if (!m) {
      const info = await api.probe(p);
      if (!info.ok) { toast(`Can't open "${name}". ${info.error || ''}`, 5000); continue; }
      m = { id: newId(), path: p, name, kind: info.kind, duration: info.duration, width: info.width, height: info.height,
        hasAudio: info.hasAudio, needsProxy: info.needsProxy, url: info.needsProxy ? null : info.url, orient: info.orient || 1, proxy: { state: 'none', frac: 0 } };
      state.media.push(m);
      loadMediaExtras(m);
    }
    const asAudio = !isImg(m) && (target === 'music' || target === 'voice' || m.kind === 'audio');
    if (asAudio) {
      if (!m.hasAudio) { toast(`"${name}" has no sound.`, 4000); continue; }
      ensureHistory();
      addAudioClip(m, target === 'voice' ? 'voice' : 'music', state.playhead, paths.length === 1);
    } else {
      ensureHistory();
      if (wasEmpty && addedVideo === 0 && m.height > m.width && state.format !== '9:16') {
        state.format = '9:16'; toast('Vertical video found – switched to Shorts / Reels 9:16');
      }
      state.video.push(makeVideoClip(m));
      addedVideo++;
    }
    renderAll();
  }
  if (addedVideo) {
    if (wasEmpty) { state.selected = null; seekTo(0); }
    toast(`${addedVideo} clip${addedVideo > 1 ? 's' : ''} added to the timeline`);
  }
  renderAll();
}
const makeVideoClip = (m) => ({ id: newId(), mediaId: m.id, in: 0, out: isImg(m) ? PHOTO_SECONDS : m.duration, volume: 1, muted: false });

function addAudioClip(m, track, start, announce) {
  const T = total();
  start = Math.max(0, start || 0);
  if (start >= T - 0.5 && T > 1) start = 0;
  for (let guard = 0; guard < 50; guard++) { // don't put it on top of another clip on the same track
    const hit = state.audio.find((a) => a.track === track && start < a.start + len(a) - 0.01 && start + 0.5 > a.start);
    if (!hit) break;
    start = hit.start + len(hit);
  }
  const a = { id: newId(), mediaId: m.id, track, start, in: 0, out: m.duration, volume: track === 'music' ? 0.6 : 1,
    fadeIn: track === 'music' ? 0.5 : 0, fadeOut: track === 'music' ? 2 : 0 };
  if (track === 'music' && T > 1 && start + len(a) > T + 0.05 && T - start > 1) {
    a.out = T - start;
    if (announce) toast('🎵 Music cut to fit your video and set to fade out at the end. Drag its edge to change.', 4500);
  } else if (announce) toast(track === 'music' ? '🎵 Music added' : '🎙 Voice-over added');
  state.audio.push(a);
  state.selected = a.id;
  return a;
}

function loadMediaExtras(m) {
  if (isImg(m)) {
    m.thumb = m.url;
    const img = new Image(); img.onload = () => { m.stripFrames = [img]; renderTimeline(); renderMedia(); }; img.src = m.url;
    return;
  }
  if (m.needsProxy && !m.url) ensurePreview(m);
  if (m.kind === 'video') {
    api.thumb(m.path, Math.min(1, m.duration * 0.1)).then((t) => { m.thumb = t; renderMedia(); });
    api.filmstrip(m.path, m.duration, clamp(Math.ceil(m.duration / 3), 4, 40)).then((frames) => {
      if (!frames || !frames.length) return;
      let loaded = 0;
      m.stripFrames = frames.map((src) => { const img = new Image(); img.onload = () => { if (++loaded === frames.length || loaded % 8 === 0) renderTimeline(); }; if (src) img.src = src; return img; });
    });
  }
  if (m.hasAudio) api.waveform(m.path, '#ffffffcc').then((w) => { m.wave = w; renderTimeline(); });
}

function ensurePreview(m) {
  if (m.url || m.proxy.state === 'making' || m.missing) return;
  m.proxy = { state: 'making', frac: 0 };
  renderMedia(); updateStageMsg();
  api.makeProxy(m.path, m.kind, m.duration).then((url) => {
    if (url) { m.url = url; m.proxy = { state: 'ready', frac: 1 }; }
    else m.proxy = { state: 'failed', frac: 0 };
    renderMedia(); updateStageMsg();
    resetPrep();
    if (!state.playing) seekTo(state.playhead);
  });
}
api.onProxyProgress((file, frac) => {
  for (const m of state.media) if (m.path === file) m.proxy.frac = frac;
  renderMedia(); updateStageMsg();
});
function previewFailed(m) {
  if (!m || m.missing) return;
  if (!m.triedProxy && m.proxy.state !== 'ready') { m.triedProxy = true; m.url = null; ensurePreview(m); }
  else { m.proxy.state = 'failed'; updateStageMsg(); }
}

// ---------------- rendering ----------------
let dragMediaKind = null;
function renderMedia() {
  const list = $('mediaList');
  if (!state.media.length) { list.innerHTML = '<div class="empty">No media yet.<br>Click <b>Import videos</b> or drag files here.<br><br>Videos go on the 🎬 track,<br>music on the 🎵 track.</div>'; return; }
  list.innerHTML = '';
  for (const m of state.media) {
    const el = document.createElement('div');
    el.className = 'media-item ' + m.kind + (m.missing ? ' missing' : '');
    el.draggable = !m.missing;
    el.title = m.path;
    const sub = m.missing ? '⚠ File moved or deleted'
      : isImg(m) ? `Photo · ${m.width}×${m.height}`
      : m.kind === 'video' ? `${fmtShort(m.duration)} · ${m.width}×${m.height}${m.hasAudio ? '' : ' · no sound'}`
        : `${fmtShort(m.duration)} · audio`;
    const prox = m.proxy.state === 'making' ? `<div class="prox" title="Preparing preview"><div style="width:${Math.round(m.proxy.frac * 100)}%"></div></div>` : '';
    el.innerHTML = `<div class="th" ${m.thumb ? `style="background-image:url('${m.thumb}')"` : ''}>${m.kind === 'audio' ? '🎵' : (m.thumb ? '' : '🎬')}</div>` +
      `${isImg(m) ? '<span class="kind-badge">🖼</span>' : ''}<div class="meta"><div class="name"></div><div class="sub">${sub}</div></div><div class="acts"></div>${prox}`;
    el.querySelector('.name').textContent = m.name;
    const acts = el.querySelector('.acts');
    const btn = (txt, title, fn) => { const b = document.createElement('button'); b.textContent = txt; b.title = title; b.onclick = (e) => { e.stopPropagation(); fn(); }; acts.appendChild(b); };
    if (!m.missing) {
      if (isImg(m)) btn('+ Add photo', 'Add to the end of the video track', () => { pushHistory(); const c = makeVideoClip(m); state.video.push(c); renderAll(); seekTo(state.playhead); });
      if (m.kind === 'video') btn('+ Video', 'Add to the end of the video track', () => { pushHistory(); const c = makeVideoClip(m); state.video.push(c); renderAll(); seekTo(state.playhead); });
      if (m.hasAudio) btn(m.kind === 'video' ? '+ Sound' : '+ Music', 'Add as background music at the red line', () => { pushHistory(); addAudioClip(m, 'music', state.playhead, true); renderAll(); });
      if (m.kind === 'audio') btn('+ Voice', 'Add as voice-over at the red line', () => { pushHistory(); addAudioClip(m, 'voice', state.playhead, true); renderAll(); });
    }
    el.ondblclick = () => acts.querySelector('button')?.click();
    el.ondragstart = (e) => { e.dataTransfer.setData('text/dpg-media', m.id); e.dataTransfer.effectAllowed = 'copy'; dragMediaKind = m.kind; };
    el.ondragend = () => { dragMediaKind = null; document.querySelectorAll('.lane.drop').forEach((l) => l.classList.remove('drop')); };
    list.appendChild(el);
  }
}

function drawStrip(canvas, clip, m, w, h) {
  const frames = m.stripFrames; if (!frames) return;
  const cw = Math.min(Math.max(1, Math.round(w)), 8000), ch = Math.max(1, Math.round(h));
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext('2d');
  const scale = cw / Math.max(1, w);
  const tw = Math.max(8, ch * 16 / 9);
  const n = frames.length;
  for (let x = 0; x < cw; x += tw) {
    const t = clip.in + ((x + tw / 2) / scale) / state.zoom;
    const img = n === 1 ? frames[0] : frames[clamp(Math.floor((t / m.duration) * n), 0, n - 1)];
    if (img && img.complete && img.naturalWidth) { // crop to fill the tile without stretching
      const iw = img.naturalWidth, ih = img.naturalHeight, ta = tw / ch;
      let sw = iw, sh = ih; if (iw / ih > ta) sw = ih * ta; else sh = iw / ta;
      ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, 0, tw, ch);
    }
  }
}

function renderTimeline() {
  const z = state.zoom;
  const width = Math.max($('tlScroll').clientWidth, contentEnd() * z + 400);
  $('tlInner').style.width = width + 'px';

  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];
  const major = steps.find((s) => s * z >= 80) || 1200, minor = major / 5;
  let html = '';
  for (let k = 0; k * minor * z <= width; k++) {
    const t = k * minor, isMajor = k % 5 === 0;
    html += `<div class="tick${isMajor ? '' : ' minor'}" style="left:${t * z}px">${isMajor ? '<span>' + fmtShort(t) + '</span>' : ''}</div>`;
  }
  $('ruler').innerHTML = html;

  const lv = $('laneVideo');
  lv.innerHTML = state.video.length ? '' : '<div class="lane-empty">Import videos or photos – they appear here</div>';
  const laneH = lv.clientHeight || 92;
  state.video.forEach((c, i) => {
    const m = mediaOf(c);
    const w = Math.max(6, len(c) * z);
    const el = document.createElement('div');
    el.className = 'clip v' + (isImg(m) ? ' photo' : '') + (c.id === state.selected ? ' sel' : '');
    el.style.width = w + 'px';
    el.dataset.id = c.id;
    const cv = document.createElement('canvas'); el.appendChild(cv);
    el.insertAdjacentHTML('beforeend', '<div class="shade"></div><div class="h l" title="Drag to trim the start"></div><div class="label"></div><div class="dur"></div>' +
      (isImg(m) ? '<div class="badge">🖼</div>' : (c.muted || !m.hasAudio) ? '<div class="badge">🔇</div>' : '') + `<div class="h r" title="${isImg(m) ? 'Drag to show the photo longer or shorter' : 'Drag to trim the end'}"></div>`);
    el.querySelector('.label').textContent = m.name;
    el.querySelector('.dur').textContent = fmt(len(c));
    drawStrip(cv, c, m, w, laneH - 4);
    el.querySelector('.h.l').onmousedown = (e) => trimVideo(e, c, 'in');
    el.querySelector('.h.r').onmousedown = (e) => trimVideo(e, c, 'out');
    el.onmousedown = (e) => dragVideo(e, c, i, el);
    lv.appendChild(el);
  });

  for (const track of ['music', 'voice']) {
    const lane = track === 'music' ? $('laneMusic') : $('laneVoice');
    const clips = state.audio.filter((a) => a.track === track);
    lane.innerHTML = clips.length ? '' : `<div class="lane-empty">${track === 'music' ? '🎵 Click "Add music" to add background music' : '🎙 Click "Record voice" to add a voice-over'}</div>`;
    for (const a of clips) {
      const m = mediaOf(a);
      const el = document.createElement('div');
      el.className = `clip a ${track}` + (a.id === state.selected ? ' sel' : '');
      el.style.left = a.start * z + 'px';
      el.style.width = Math.max(6, len(a) * z) + 'px';
      el.dataset.id = a.id;
      if (m.wave) { el.style.backgroundImage = `url('${m.wave}')`; el.style.backgroundSize = `${m.duration * z}px 100%`; el.style.backgroundPosition = `${-a.in * z}px 0`; }
      el.innerHTML = `<div class="fade in" style="width:${Math.min(len(a) / 2, a.fadeIn || 0) * z}px"></div><div class="fade out" style="width:${Math.min(len(a) / 2, a.fadeOut || 0) * z}px"></div>` +
        '<div class="shade"></div><div class="h l" title="Drag to trim"></div><div class="label"></div><div class="dur"></div><div class="h r" title="Drag to trim"></div>';
      el.querySelector('.label').textContent = (track === 'music' ? '🎵 ' : '🎙 ') + m.name;
      el.querySelector('.dur').textContent = fmt(len(a)) + (a.volume !== 1 ? ` · ${Math.round(a.volume * 100)}%` : '');
      el.querySelector('.h.l').onmousedown = (e) => trimAudio(e, a, 'in');
      el.querySelector('.h.r').onmousedown = (e) => trimAudio(e, a, 'out');
      el.onmousedown = (e) => dragAudio(e, a, el);
      lane.appendChild(el);
    }
  }
  renderPlayhead();
}

function renderPlayhead() {
  $('playhead').style.left = state.playhead * state.zoom + 'px';
  $('timeLabel').textContent = fmt(state.playhead) + ' / ' + fmt(total());
}

function layoutStage() {
  const wrap = $('stageWrap'), st = $('stage'), f = FORMATS[state.format];
  const s = Math.min((wrap.clientWidth - 28) / f.w, (wrap.clientHeight - 28) / f.h);
  st.style.width = Math.max(10, Math.floor(f.w * s)) + 'px';
  st.style.height = Math.max(10, Math.floor(f.h * s)) + 'px';
  st.classList.toggle('fill', state.fit === 'fill');
  $('welcome').classList.toggle('hidden', state.video.length > 0 || state.audio.length > 0);
}

function updateButtons() {
  $('btnUndo').disabled = !undoStack.length; $('btnRedo').disabled = !redoStack.length;
  const sel = !!findClip(state.selected);
  $('btnDelete').disabled = !sel; $('btnDup').disabled = !sel;
  $('btnSplit').disabled = !state.video.length && !state.audio.length;
  $('btnExport').disabled = !state.video.length;
}

function renderAll() {
  $('selFormat').value = state.format; $('selFit').value = state.fit;
  layoutStage(); renderMedia(); renderTimeline(); renderInspector(); updateButtons(); updateStageMsg();
}

// ---------------- inspector ----------------
function slider(label, min, max, step, value, fmtFn, onInput) {
  const row = document.createElement('div'); row.className = 'row';
  row.innerHTML = `<label><span>${label}</span><span class="v"></span></label><input type="range" min="${min}" max="${max}" step="${step}">`;
  const inp = row.querySelector('input'), v = row.querySelector('.v');
  inp.value = value; v.textContent = fmtFn(value);
  inp.onpointerdown = () => pushHistory();
  inp.onkeydown = () => pushHistory();
  inp.oninput = () => { v.textContent = fmtFn(+inp.value); onInput(+inp.value); renderTimeline(); applyVideoAudio(); scheduleAutosave(); };
  return row;
}
function numberRow(pairs) {
  const row = document.createElement('div'); row.className = 'two';
  for (const p of pairs) {
    const d = document.createElement('div'); d.className = 'row';
    d.innerHTML = `<label>${p.label}</label><input type="number" step="0.1" min="0">`;
    const inp = d.querySelector('input'); inp.value = p.value.toFixed(2);
    inp.onchange = () => { const v = parseFloat(inp.value); if (isNaN(v)) return renderInspector(); pushHistory(); p.set(v); resetPrep(); renderAll(); seekTo(state.playhead); };
    row.appendChild(d);
  }
  return row;
}
function button(txt, fn, cls) { const b = document.createElement('button'); b.textContent = txt; if (cls) b.className = cls; b.onclick = fn; return b; }

function renderInspector() {
  const box = $('inspector'); box.innerHTML = '';
  const found = findClip(state.selected);
  if (!found) {
    $('inspTitle').textContent = 'Project';
    const nMusic = state.audio.filter((a) => a.track === 'music').length, nVoice = state.audio.length - nMusic;
    box.insertAdjacentHTML('beforeend', `
      <div class="row"><span class="lbl">Video length</span><div class="title">${fmt(total())}</div></div>
      <div class="muted">${state.video.length} video clip(s) · ${nMusic} music · ${nVoice} voice-over</div>
      <div class="row"><span class="lbl">Video size</span><div>${FORMATS[state.format].label}</div></div>
      <div class="tips"><b>Quick help</b><br>
      • Click the timeline to move the <span style="color:#ff6b75">red line</span>.<br>
      • Press <b>S</b> to cut there, then <b>Delete</b> the part you don't want.<br>
      • Drag the edges of a clip to make it shorter.<br>
      • Drag clips to change their order.<br>
      • Click a clip to change its volume here.<br>
      • 🎵 Music fades out at the end on its own.</div>`);
    return;
  }
  const { type, clip: c } = found;
  const m = mediaOf(c);
  if (type === 'video' && isImg(m)) {
    $('inspTitle').textContent = 'Photo';
    box.insertAdjacentHTML('beforeend', `<div><span class="tag photo">🖼 Photo</span><div class="title"></div><div class="muted small">${m.width}×${m.height}</div></div>`);
    box.querySelector('.title').textContent = m.name;
    box.insertAdjacentHTML('beforeend', `<div class="photo-prev" style="background-image:url('${m.url}')"></div>`);
    box.appendChild(numberRow([{ label: 'Show for (seconds)', value: len(c), set: (v) => { c.out = c.in + clamp(v, MIN_LEN, 3600); } }]));
    const quick = document.createElement('div'); quick.className = 'quick';
    for (const sec of [2, 3, 5, 10]) quick.appendChild(button(sec + ' s', () => { pushHistory(); c.out = c.in + sec; resetPrep(); renderAll(); seekTo(state.playhead); }));
    box.appendChild(quick);
    box.appendChild(button('Use this length for all photos', () => {
      pushHistory(); const L = len(c);
      for (const v of state.video) if (isImg(mediaOf(v))) v.out = v.in + L;
      toast(`All photos now show for ${L.toFixed(1)} seconds`); resetPrep(); renderAll(); seekTo(state.playhead);
    }));
    const two = document.createElement('div'); two.className = 'two';
    two.appendChild(button('⧉ Duplicate', duplicateSelected));
    two.appendChild(button('🗑 Delete', deleteSelected));
    box.appendChild(two);
    box.insertAdjacentHTML('beforeend', '<div class="tips">Tip: drag the photo\'s edge on the timeline to show it longer. Drag it left or right to change the order.</div>');
  } else if (type === 'video') {
    $('inspTitle').textContent = 'Video clip';
    box.insertAdjacentHTML('beforeend', `<div><span class="tag video">🎬 Video</span><div class="title"></div><div class="muted small">Full video ${fmt(m.duration)} · ${m.width}×${m.height}</div></div>`);
    box.querySelector('.title').textContent = m.name;
    box.appendChild(numberRow([
      { label: 'Start at (sec)', value: c.in, set: (v) => { c.in = clamp(v, 0, c.out - MIN_LEN); } },
      { label: 'End at (sec)', value: c.out, set: (v) => { c.out = clamp(v, c.in + MIN_LEN, maxOut(m)); } },
    ]));
    box.insertAdjacentHTML('beforeend', `<div class="row"><span class="lbl">Clip length</span><div>${fmt(len(c))}</div></div>`);
    if (m.hasAudio) {
      box.appendChild(slider('Clip sound', 0, 2, 0.05, c.volume ?? 1, (v) => Math.round(v * 100) + '%', (v) => { c.volume = v; }));
      const lab = document.createElement('label'); lab.className = 'check';
      lab.innerHTML = '<input type="checkbox"> Mute this clip';
      const chk = lab.querySelector('input'); chk.checked = c.muted;
      chk.onchange = () => { pushHistory(); c.muted = chk.checked; renderTimeline(); applyVideoAudio(); };
      box.appendChild(lab);
    } else box.insertAdjacentHTML('beforeend', '<div class="muted">This clip has no sound.</div>');
    const two = document.createElement('div'); two.className = 'two';
    two.appendChild(button('✂ Split here', splitAtPlayhead));
    two.appendChild(button('↺ Reset trim', () => { pushHistory(); c.in = 0; c.out = maxOut(m); resetPrep(); renderAll(); seekTo(state.playhead); }));
    box.appendChild(two);
    box.appendChild(button('🗑 Delete clip', deleteSelected));
  } else {
    const isMusic = c.track === 'music';
    $('inspTitle').textContent = isMusic ? 'Music' : 'Voice-over';
    box.insertAdjacentHTML('beforeend', `<div><span class="tag ${c.track}">${isMusic ? '🎵 Music' : '🎙 Voice-over'}</span><div class="title"></div><div class="muted small">Full length ${fmt(m.duration)}</div></div>`);
    box.querySelector('.title').textContent = m.name;
    box.appendChild(slider('Volume', 0, 2, 0.05, c.volume, (v) => Math.round(v * 100) + '%', (v) => { c.volume = v; }));
    box.appendChild(slider('Fade in', 0, 5, 0.1, c.fadeIn || 0, (v) => v.toFixed(1) + ' s', (v) => { c.fadeIn = v; }));
    box.appendChild(slider('Fade out', 0, 5, 0.1, c.fadeOut || 0, (v) => v.toFixed(1) + ' s', (v) => { c.fadeOut = v; }));
    box.appendChild(numberRow([
      { label: 'Plays at (sec)', value: c.start, set: (v) => { c.start = Math.max(0, v); } },
      { label: 'Length (sec)', value: len(c), set: (v) => { c.out = clamp(c.in + v, c.in + MIN_LEN, m.duration); } },
    ]));
    const sel = document.createElement('div'); sel.className = 'row';
    sel.innerHTML = '<label>Track</label><select><option value="music">🎵 Music</option><option value="voice">🎙 Voice-over</option></select>';
    const s = sel.querySelector('select'); s.value = c.track;
    s.onchange = () => { pushHistory(); c.track = s.value; renderAll(); };
    box.appendChild(sel);
    if (isMusic) box.appendChild(button('📏 Make music fit the whole video', () => fitMusic(c), 'primary'));
    const two = document.createElement('div'); two.className = 'two';
    two.appendChild(button('✂ Split here', splitAtPlayhead));
    two.appendChild(button('⏵ Start at red line', () => { pushHistory(); c.start = state.playhead; renderAll(); }));
    box.appendChild(two);
    box.appendChild(button('🗑 Delete', deleteSelected));
  }
}

// ---------------- preview engine ----------------
const vids = [$('vidA'), $('vidB')];
const photoEl = $('photo');
let showingPhoto = false;
function showPhoto(url) {
  for (const v of vids) { v.pause(); v.classList.add('off'); }
  if (photoEl.dataset.url !== url) { photoEl.dataset.url = url; photoEl.src = url; }
  photoEl.classList.remove('off'); showingPhoto = true;
}
function hidePhoto() { if (showingPhoto) { photoEl.classList.add('off'); showingPhoto = false; } }
let act = 0, curIndex = -1, loadToken = 0, advancing = false;
let recMuteVideo = false;
const audioEls = new Map(); // clipId -> HTMLAudioElement

function setSrc(el, url) {
  return new Promise((resolve) => {
    if (el.dataset.url === url && el.readyState >= 1 && !el.error) return resolve(true);
    el.dataset.url = url;
    const ok = () => { done(); resolve(true); };
    const bad = () => { done(); resolve(false); };
    const done = () => { el.removeEventListener('loadedmetadata', ok); el.removeEventListener('error', bad); clearTimeout(timer); };
    const timer = setTimeout(() => { done(); resolve(el.readyState >= 1); }, 15000);
    el.addEventListener('loadedmetadata', ok); el.addEventListener('error', bad);
    el.src = url;
  });
}
function resetPrep() { for (const v of vids) delete v.dataset.prep; }
function showVid(i) { hidePhoto(); act = i; vids[i].classList.remove('off'); vids[1 - i].classList.add('off'); }

function applyVideoAudio() {
  const c = state.video[curIndex];
  const el = vids[act];
  vids[1 - act].muted = true;
  if (!c) return;
  if (isImg(mediaOf(c))) { el.muted = true; return; }
  el.muted = !!c.muted || recMuteVideo;
  el.volume = clamp(c.volume ?? 1, 0, 1);
}

function updateStageMsg() {
  const msg = $('stageMsg');
  const loc = locate(state.playhead);
  const m = loc && mediaOf(loc.clip);
  let text = '';
  if (m && m.missing) text = '⚠ This video file was moved or deleted.';
  else if (m && !m.url && m.proxy.state === 'making') text = `Preparing preview for this clip… ${Math.round(m.proxy.frac * 100)}%\n(This video type needs a quick conversion first.\nYour export always uses the original.)`;
  else if (m && !m.url && m.proxy.state === 'failed') text = "Preview isn't available for this clip.\nExport will still work.";
  msg.textContent = text;
  msg.classList.toggle('hidden', !text);
}

async function seekTo(t, playAfter) {
  t = clamp(t, 0, Math.max(contentEnd(), 0));
  state.playhead = t;
  renderPlayhead();
  const token = ++loadToken;
  const loc = t < total() || !state.audio.length ? locate(t) : null;
  if (!loc) {
    if (!state.video.length) hidePhoto();
    curIndex = state.video.length ? state.video.length : -1;
    for (const v of vids) v.pause();
    if (!state.video.length) for (const v of vids) { v.removeAttribute('src'); delete v.dataset.url; v.load(); }
    updateStageMsg(); syncAudio(); return;
  }
  curIndex = loc.index;
  const m = mediaOf(loc.clip);
  updateStageMsg();
  if (isImg(m)) {
    showPhoto(m.url);
    clockBase = performance.now(); clockStart = t;
    syncAudio(); return;
  }
  if (!m.url) { if (!m.missing) ensurePreview(m); syncAudio(); return; }
  const el = vids[act];
  const ok = await setSrc(el, m.url);
  if (token !== loadToken) return;
  if (!ok) { previewFailed(m); return; }
  showVid(act);
  const target = loc.clip.in + Math.min(loc.offset, len(loc.clip) - 0.001);
  if (Math.abs(el.currentTime - target) > 0.03) el.currentTime = target;
  applyVideoAudio();
  if (playAfter && state.playing) el.play().catch(() => {});
  syncAudio();
}

let clockBase = 0, clockStart = 0, waitSince = 0;
function play() {
  if (!state.video.length && !state.audio.length) return;
  if (state.playhead >= contentEnd() - 0.05) state.playhead = 0;
  state.playing = true; $('btnPlay').textContent = '⏸';
  clockBase = performance.now(); clockStart = state.playhead;
  seekTo(state.playhead, true);
  requestAnimationFrame(tick);
}
function pause() {
  if (recorder && recorder.state === 'recording') { stopRecording(); return; }
  state.playing = false; $('btnPlay').textContent = '▶';
  for (const v of vids) v.pause();
  for (const a of audioEls.values()) a.pause();
}
function togglePlay() { state.playing ? pause() : play(); }

function tick() {
  if (!state.playing) return;
  const T = total();
  const c = state.video[curIndex];
  const el = vids[act];
  const m = c && mediaOf(c);
  let waiting = !!c;
  if (c && isImg(m)) {
    // photos run on the clock
    waiting = false;
    state.playhead = clockStart + (performance.now() - clockBase) / 1000;
    if (state.playhead - clipStart(curIndex) >= len(c)) { state.playhead = clipStart(curIndex) + len(c); advance(); }
    else if (clipStart(curIndex) + len(c) - state.playhead < 1.5) prepareNext();
  } else if (c && m && m.url && el.dataset.url === m.url) {
    if (!advancing && !el.seeking && el.readyState >= 2) {
      waiting = false;
      if (el.paused) el.play().catch(() => {});
      const src = el.currentTime;
      state.playhead = clipStart(curIndex) + clamp(src - c.in, 0, len(c));
      clockBase = performance.now(); clockStart = state.playhead;
      if (src >= c.out - 0.025 || el.ended) advance();
      else if (c.out - src < 1.5) prepareNext();
    }
  } else if (!c) {
    // after the last video clip (music still playing) or audio-only: run on the clock
    state.playhead = clockStart + (performance.now() - clockBase) / 1000;
    if (state.playhead >= contentEnd()) { state.playhead = contentEnd(); renderPlayhead(); pause(); syncAudio(); return; }
  } // else: waiting for this clip's video to load or its preview copy
  if (waiting) { if (!waitSince) waitSince = performance.now(); } else waitSince = 0;
  if (!state.playing) return;
  syncAudio(); renderPlayhead(); autoScroll(); updateRecInfo();
  if (recorder && recorder.state === 'recording' && state.playhead >= contentEnd() - 0.01) stopRecording();
  requestAnimationFrame(tick);
}

function prepareNext() {
  const c = state.video[curIndex], n = state.video[curIndex + 1];
  if (!n) return;
  const cm = mediaOf(c), nm = mediaOf(n);
  if (nm === cm && Math.abs(n.in - c.out) < 0.05) return; // continuous after a split – keeps playing
  if (isImg(nm)) { if (!nm._pre) { nm._pre = new Image(); nm._pre.src = nm.url; } return; }
  if (!nm.url) { ensurePreview(nm); return; }
  const sb = vids[1 - act];
  if (sb.dataset.prep === n.id) return;
  sb.dataset.prep = n.id;
  sb.pause(); sb.muted = true;
  setSrc(sb, nm.url).then((ok) => { if (ok && sb.dataset.prep === n.id) sb.currentTime = n.in; });
}

function advance() {
  const c = state.video[curIndex], n = state.video[curIndex + 1];
  if (!n) {
    vids[act].pause();
    curIndex = state.video.length; clockBase = performance.now(); clockStart = total(); state.playhead = total();
    if (!state.audio.some((a) => a.start + len(a) > total() + 0.05)) { renderPlayhead(); pause(); syncAudio(); }
    return;
  }
  const cm = mediaOf(c), nm = mediaOf(n);
  curIndex++;
  if (nm === cm && Math.abs(n.in - c.out) < 0.05) { applyVideoAudio(); return; }
  if (isImg(nm)) { vids[act].pause(); showPhoto(nm.url); clockBase = performance.now(); clockStart = clipStart(curIndex); state.playhead = clockStart; applyVideoAudio(); return; }
  const sb = vids[1 - act];
  if (sb.dataset.prep === n.id && nm.url && sb.dataset.url === nm.url && sb.readyState >= 2 && Math.abs(sb.currentTime - n.in) < 0.15) {
    delete sb.dataset.prep;
    sb.play().catch(() => {});
    vids[act].pause();
    showVid(1 - act);
    applyVideoAudio();
    return;
  }
  advancing = true;
  seekTo(clipStart(curIndex), true).finally(() => { advancing = false; });
}

function audioFor(a) {
  const m = mediaOf(a);
  if (!m || !m.url) { if (m && !m.missing) ensurePreview(m); return null; }
  let el = audioEls.get(a.id);
  if (!el) { el = new Audio(); el.preload = 'auto'; el.addEventListener('error', () => { if (el.getAttribute('src')) previewFailed(mediaOf(a)); }); audioEls.set(a.id, el); }
  if (el.dataset.url !== m.url) { el.dataset.url = m.url; el.src = m.url; }
  return el;
}
function syncAudio() {
  const live = new Set(state.audio.map((a) => a.id));
  for (const [id, el] of audioEls) if (!live.has(id)) { el.pause(); el.removeAttribute('src'); audioEls.delete(id); }
  const t = state.playhead;
  for (const a of state.audio) {
    const L = len(a);
    const inside = t >= a.start && t < a.start + L - 0.02;
    const el = (inside && state.playing) || audioEls.has(a.id) ? audioFor(a) : null;
    if (!el) continue;
    const stalled = waitSince && performance.now() - waitSince > 300; // video is still loading: let the music wait too
    if (!state.playing || !inside || stalled) { if (!el.paused) el.pause(); continue; }
    const pos = t - a.start;
    let v = a.volume;
    if (a.fadeIn > 0 && pos < a.fadeIn) v *= pos / a.fadeIn;
    if (a.fadeOut > 0 && L - pos < a.fadeOut) v *= (L - pos) / a.fadeOut;
    el.volume = recMuteVideo ? 0 : clamp(v, 0, 1); // no music in the speakers while recording (stops echo)
    if (el.readyState < 1) continue;
    const target = a.in + pos;
    if (el.paused) { el.currentTime = target; el.play().catch(() => {}); }
    else if (Math.abs(el.currentTime - target) > 0.25) el.currentTime = target;
  }
}

function autoScroll() {
  const sc = $('tlScroll'), x = state.playhead * state.zoom;
  if (x > sc.scrollLeft + sc.clientWidth - 60) sc.scrollLeft = x - 120;
  else if (x < sc.scrollLeft) sc.scrollLeft = Math.max(0, x - 120);
}

for (const v of vids) {
  v.addEventListener('error', () => {
    if (!v.dataset.url) return;
    const m = state.media.find((x) => x.url === v.dataset.url);
    if (m) previewFailed(m);
  });
}

// ---------------- timeline interaction ----------------
const timeAt = (clientX) => Math.max(0, (clientX - $('tlInner').getBoundingClientRect().left) / state.zoom);
let seekQueued = null;
function seekSoon(t) { // throttle seeks while dragging
  const first = seekQueued === null; seekQueued = t;
  if (first) requestAnimationFrame(() => { const x = seekQueued; seekQueued = null; seekTo(x); });
}
function scrub(e) {
  const was = state.playing; pause();
  const move = (ev) => seekSoon(timeAt(ev.clientX));
  move(e);
  const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); if (was) setTimeout(play, 60); };
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
}
$('ruler').onmousedown = scrub;
for (const id of ['laneVideo', 'laneMusic', 'laneVoice']) {
  $(id).addEventListener('mousedown', (e) => {
    if (e.target !== e.currentTarget && !e.target.classList.contains('lane-empty')) return;
    if (state.selected) { state.selected = null; renderTimeline(); renderInspector(); updateButtons(); }
    scrub(e);
  });
}

function selectClip(id) {
  state.selected = id;
  document.querySelectorAll('.clip.sel').forEach((n) => n.classList.remove('sel'));
  const el = document.querySelector(`.clip[data-id="${id}"]`); if (el) el.classList.add('sel');
  renderInspector(); updateButtons();
}

function trackDrag(onMove, onUp) {
  const move = (ev) => onMove(ev);
  const up = (ev) => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.style.cursor = ''; onUp(ev); };
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
}

function trimVideo(e, c, side) {
  e.stopPropagation(); e.preventDefault(); pause();
  const m = mediaOf(c), x0 = e.clientX, o = { in: c.in, out: c.out }, before = snapshot();
  const idx = state.video.indexOf(c);
  let moved = false;
  selectClip(c.id);
  document.body.style.cursor = 'ew-resize';
  trackDrag((ev) => {
    const dt = (ev.clientX - x0) / state.zoom;
    if (Math.abs(ev.clientX - x0) > 1) moved = true;
    if (side === 'in' && isImg(m)) c.out = clamp(o.out - dt, c.in + MIN_LEN, maxOut(m)); // photo: left edge also changes how long it shows
    else if (side === 'in') c.in = clamp(o.in + dt, 0, c.out - MIN_LEN);
    else c.out = clamp(o.out + dt, c.in + MIN_LEN, maxOut(m));
    renderTimeline();
    seekSoon(side === 'in' ? clipStart(idx) : clipStart(idx) + len(c) - 0.001);
  }, () => {
    if (moved) { undoStack.push(before); redoStack.length = 0; changed(); }
    resetPrep(); renderAll();
  });
}

function dropIndexAt(clientX) {
  const els = [...document.querySelectorAll('#laneVideo .clip')];
  for (let i = 0; i < els.length; i++) { const r = els[i].getBoundingClientRect(); if (clientX < r.left + r.width / 2) return i; }
  return els.length;
}
function showDropMarker(idx) {
  const els = [...document.querySelectorAll('#laneVideo .clip')];
  els.forEach((n) => n.classList.remove('drag-left', 'drag-right'));
  if (idx == null || !els.length) return;
  if (idx < els.length) els[idx].classList.add('drag-left'); else els[els.length - 1].classList.add('drag-right');
}

function dragVideo(e, c, index, el) {
  if (e.button !== 0) return;
  e.preventDefault();
  const x0 = e.clientX; let dragging = false;
  trackDrag((ev) => {
    if (!dragging && Math.abs(ev.clientX - x0) > 6) { dragging = true; pause(); el.style.opacity = '.5'; document.body.style.cursor = 'grabbing'; }
    if (dragging) showDropMarker(dropIndexAt(ev.clientX));
  }, (ev) => {
    if (dragging) {
      let to = dropIndexAt(ev.clientX);
      if (to !== index && to !== index + 1) {
        pushHistory();
        state.video.splice(index, 1); if (to > index) to--; state.video.splice(to, 0, c);
      }
      state.selected = c.id; resetPrep(); renderAll(); seekTo(clipStart(state.video.indexOf(c)));
    } else {
      const was = state.playing; pause();
      selectClip(c.id);
      seekTo(timeAt(ev.clientX)).then(() => { if (was) play(); });
    }
  });
}

function snapPoints(exceptId) {
  const pts = [0, state.playhead, total()];
  let s = 0; for (const v of state.video) { s += len(v); pts.push(s); }
  for (const a of state.audio) if (a.id !== exceptId) pts.push(a.start, a.start + len(a));
  return pts;
}
function snap(t, pts) {
  const th = 8 / state.zoom; let best = t, bd = th;
  for (const p of pts) { const d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } }
  return best;
}
function laneAt(clientY) {
  for (const [id, tr] of [['laneMusic', 'music'], ['laneVoice', 'voice']]) {
    const r = $(id).getBoundingClientRect(); if (clientY >= r.top - 4 && clientY <= r.bottom + 4) return tr;
  }
  return null;
}

function dragAudio(e, a, el) {
  if (e.button !== 0) return;
  e.preventDefault();
  const x0 = e.clientX, s0 = a.start, before = snapshot(), pts = snapPoints(a.id);
  let dragging = false;
  trackDrag((ev) => {
    if (!dragging && Math.abs(ev.clientX - x0) > 5) { dragging = true; pause(); document.body.style.cursor = 'grabbing'; selectClip(a.id); }
    if (!dragging) return;
    let ns = Math.max(0, s0 + (ev.clientX - x0) / state.zoom);
    const sEnd = snap(ns + len(a), pts) - len(a), sStart = snap(ns, pts);
    ns = Math.abs(sStart - ns) <= Math.abs(sEnd - ns) ? sStart : sEnd;
    a.start = Math.max(0, ns);
    const tr = laneAt(ev.clientY); if (tr) a.track = tr;
    renderTimeline();
  }, (ev) => {
    if (dragging) { undoStack.push(before); redoStack.length = 0; changed(); renderAll(); }
    else { const was = state.playing; pause(); selectClip(a.id); seekTo(timeAt(ev.clientX)).then(() => { if (was) play(); }); }
  });
}

function trimAudio(e, a, side) {
  e.stopPropagation(); e.preventDefault(); pause();
  const m = mediaOf(a), x0 = e.clientX, o = { in: a.in, out: a.out, start: a.start }, before = snapshot(), pts = snapPoints(a.id);
  let moved = false;
  selectClip(a.id);
  document.body.style.cursor = 'ew-resize';
  trackDrag((ev) => {
    let dt = (ev.clientX - x0) / state.zoom;
    if (Math.abs(ev.clientX - x0) > 1) moved = true;
    if (side === 'in') {
      dt = snap(o.start + dt, pts) - o.start;
      dt = clamp(dt, Math.max(-o.in, -o.start), o.out - o.in - MIN_LEN);
      a.in = o.in + dt; a.start = o.start + dt;
    } else {
      const end = snap(o.start + (o.out - o.in) + dt, pts);
      a.out = clamp(a.in + (end - a.start), a.in + MIN_LEN, m.duration);
    }
    renderTimeline();
  }, () => { if (moved) { undoStack.push(before); redoStack.length = 0; changed(); } renderAll(); });
}

// media list → timeline drag & drop
const laneTrack = { laneVideo: 'video', laneMusic: 'music', laneVoice: 'voice' };
for (const [id, track] of Object.entries(laneTrack)) {
  const lane = $(id);
  lane.addEventListener('dragover', (e) => {
    if (![...e.dataTransfer.types].includes('text/dpg-media')) return;
    if (track === 'video' && dragMediaKind === 'audio') return;
    e.preventDefault(); lane.classList.add('drop');
    if (track === 'video') showDropMarker(dropIndexAt(e.clientX));
  });
  lane.addEventListener('dragleave', () => { lane.classList.remove('drop'); showDropMarker(null); });
  lane.addEventListener('drop', (e) => {
    const m = mediaById(e.dataTransfer.getData('text/dpg-media'));
    lane.classList.remove('drop'); showDropMarker(null);
    if (!m) return;
    e.preventDefault(); e.stopPropagation();
    if (track !== 'video' && !m.hasAudio) return toast('This video has no sound to use.');
    pushHistory();
    if (track === 'video') { const c = makeVideoClip(m); state.video.splice(dropIndexAt(e.clientX), 0, c); state.selected = c.id; }
    else { const a = addAudioClip(m, track, timeAt(e.clientX), true); a.start = timeAt(e.clientX); }
    resetPrep(); renderAll(); seekTo(state.playhead);
  });
}

// files from File Explorer
let dragDepth = 0;
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (isFileDrag(e)) { dragDepth++; $('dropOverlay').classList.remove('hidden'); } });
window.addEventListener('dragleave', (e) => { if (isFileDrag(e) && --dragDepth <= 0) { dragDepth = 0; $('dropOverlay').classList.add('hidden'); } });
window.addEventListener('dragover', (e) => { if (isFileDrag(e)) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault(); dragDepth = 0; $('dropOverlay').classList.add('hidden');
  importPaths([...e.dataTransfer.files].map((f) => api.pathForFile(f)), laneAt(e.clientY) || undefined);
});

// ---------------- edit commands ----------------
function splitAtPlayhead() {
  const t = state.playhead;
  const sel = findClip(state.selected);
  if (sel && sel.type === 'audio') {
    const a = sel.clip, off = t - a.start;
    if (off < MIN_LEN || len(a) - off < MIN_LEN) return toast('Move the red line inside the selected sound clip to split it');
    pushHistory();
    const b = { ...a, id: newId(), start: t, in: a.in + off, fadeIn: 0 };
    a.out = a.in + off; a.fadeOut = 0;
    state.audio.push(b); state.selected = b.id;
    renderAll(); return;
  }
  const loc = locate(t);
  if (!loc) return;
  if (loc.offset < MIN_LEN || len(loc.clip) - loc.offset < MIN_LEN) return toast('Move the red line inside a clip to split it');
  pushHistory();
  const cut = loc.clip.in + loc.offset;
  const right = { ...loc.clip, id: newId(), in: cut };
  loc.clip.out = cut;
  state.video.splice(loc.index + 1, 0, right);
  state.selected = right.id;
  resetPrep(); renderAll(); seekTo(t);
}
function deleteSelected() {
  const f = findClip(state.selected); if (!f) return;
  pushHistory();
  if (f.type === 'audio') { state.audio = state.audio.filter((a) => a !== f.clip); state.selected = null; renderAll(); syncAudio(); return; }
  const i = state.video.indexOf(f.clip), start = clipStart(i);
  state.video.splice(i, 1);
  const next = state.video[i] || state.video[i - 1];
  state.selected = next ? next.id : null;
  resetPrep(); renderAll(); seekTo(Math.min(start, total()));
}
function duplicateSelected() {
  const f = findClip(state.selected); if (!f) return;
  pushHistory();
  if (f.type === 'audio') { const b = { ...f.clip, id: newId(), start: f.clip.start + len(f.clip) }; state.audio.push(b); state.selected = b.id; renderAll(); return; }
  const i = state.video.indexOf(f.clip);
  const copy = { ...f.clip, id: newId() };
  state.video.splice(i + 1, 0, copy); state.selected = copy.id;
  resetPrep(); renderAll(); seekTo(clipStart(i + 1));
}
function fitMusic(a) {
  const T = total(), m = mediaOf(a);
  if (T < 1) return toast('Add a video first');
  pushHistory();
  // remove other music clips that are copies of this one
  state.audio = state.audio.filter((x) => x === a || !(x.track === 'music' && x.mediaId === a.mediaId));
  a.start = 0;
  const parts = [a];
  if (len(a) >= T) a.out = a.in + T;
  else {
    a.out = m.duration;
    let pos = len(a);
    while (pos < T - 0.2 && parts.length < 60) {
      const L = Math.min(m.duration - a.in, T - pos);
      const b = { ...a, id: newId(), start: pos, out: a.in + L };
      state.audio.push(b); parts.push(b); pos += L;
    }
  }
  parts.forEach((p, i) => { p.fadeIn = i === 0 ? (a.fadeIn || 0) : 0; p.fadeOut = 0; });
  const last = parts[parts.length - 1]; last.fadeOut = Math.min(2, len(last) / 2);
  toast(parts.length > 1 ? `🎵 Music repeated ${parts.length}× to cover your whole video` : '🎵 Music now matches your video length');
  renderAll();
}

// ---------------- voice-over recording ----------------
let micStream = null, recorder = null, recChunks = [], recStartAt = 0, recBegan = 0, meterCtx = null, meterRaf = 0;
async function openRecorder() {
  pause();
  $('recBar').classList.remove('hidden');
  $('recInfo').textContent = 'Recording starts at the red line. Press Start, wait for 3-2-1, then talk.';
  await startMic($('selMic').value || undefined);
}
async function startMic(deviceId) {
  stopMic();
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    $('recInfo').innerHTML = '⚠ No microphone found, or it is blocked.<br>On Windows: <b>Settings → Privacy &amp; security → Microphone</b> → turn on <b>Microphone access</b> and <b>Let desktop apps access your microphone</b>.';
    $('btnRecStart').disabled = true;
    return;
  }
  $('btnRecStart').disabled = false;
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  const sel = $('selMic'); const cur = micStream.getAudioTracks()[0]?.getSettings().deviceId;
  sel.innerHTML = '';
  devs.forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || 'Microphone ' + (i + 1); sel.appendChild(o); });
  if (cur) sel.value = cur;
  meterCtx = new AudioContext();
  const an = meterCtx.createAnalyser(); an.fftSize = 512;
  meterCtx.createMediaStreamSource(micStream).connect(an);
  const buf = new Float32Array(an.fftSize);
  const loop = () => {
    an.getFloatTimeDomainData(buf);
    let peak = 0; for (const x of buf) peak = Math.max(peak, Math.abs(x));
    $('meterFill').style.width = Math.min(100, Math.round(Math.sqrt(peak) * 110)) + '%';
    meterRaf = requestAnimationFrame(loop);
  };
  loop();
}
function stopMic() {
  cancelAnimationFrame(meterRaf);
  if (meterCtx) { meterCtx.close().catch(() => {}); meterCtx = null; }
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
}
function closeRecorder() { if (recorder && recorder.state === 'recording') stopRecording(); stopMic(); $('recBar').classList.add('hidden'); }
let counting = false;
async function startRecording() {
  if (!micStream || counting) return;
  counting = true;
  const cd = $('recCount'); cd.classList.remove('hidden');
  for (const n of [3, 2, 1]) { cd.textContent = n; await new Promise((r) => setTimeout(r, 800)); }
  cd.classList.add('hidden'); counting = false;
  if (!micStream) return;
  recChunks = [];
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
  recorder = new MediaRecorder(micStream, mime ? { mimeType: mime, audioBitsPerSecond: 160000 } : undefined);
  recorder.ondataavailable = (e) => { if (e.data.size) recChunks.push(e.data); };
  recorder.onstop = finishRecording;
  if (state.playhead >= contentEnd() - 0.1) state.playhead = 0;
  recStartAt = state.playhead; recBegan = performance.now();
  recMuteVideo = $('chkRecMute').checked;
  recorder.start(250);
  const b = $('btnRecStart'); b.textContent = '■ Stop recording'; b.classList.add('on');
  if (state.video.length) play();
  updateRecInfo();
}
function stopRecording() { if (recorder && recorder.state === 'recording') recorder.stop(); }
function updateRecInfo() {
  if (!recorder || recorder.state !== 'recording') return;
  $('recInfo').textContent = `🔴 Recording… ${fmtShort((performance.now() - recBegan) / 1000)}  – press Stop (or Space) when you're done`;
}
async function finishRecording() {
  const b = $('btnRecStart'); b.textContent = '● Start recording'; b.classList.remove('on');
  recMuteVideo = false;
  const rec = recorder; recorder = null;
  if (state.playing) pause();
  applyVideoAudio();
  const blob = new Blob(recChunks, { type: (rec && rec.mimeType) || 'audio/webm' });
  if (blob.size < 2000) { $('recInfo').textContent = 'The recording was too short. Try again.'; return; }
  $('recInfo').textContent = 'Saving your voice-over…';
  const file = await api.saveRecording(new Uint8Array(await blob.arrayBuffer()));
  const info = await api.probe(file);
  if (!info.ok) { $('recInfo').textContent = 'Could not save the recording. ' + (info.error || ''); return; }
  const m = { id: newId(), path: file, name: file.split(/[\\/]/).pop(), kind: 'audio', duration: info.duration, width: 0, height: 0,
    hasAudio: true, needsProxy: info.needsProxy, url: info.needsProxy ? null : info.url, proxy: { state: 'none', frac: 0 } };
  state.media.push(m); loadMediaExtras(m);
  pushHistory();
  const a = { id: newId(), mediaId: m.id, track: 'voice', start: recStartAt, in: 0, out: info.duration, volume: 1, fadeIn: 0, fadeOut: 0 };
  state.audio.push(a); state.selected = a.id;
  renderAll(); seekTo(recStartAt);
  $('recInfo').textContent = '✅ Voice-over added! Record another take, or press Close.';
  toast('🎙 Voice-over added to the timeline');
}

// ---------------- project files ----------------
function projectJson() {
  return JSON.stringify({
    app: 'DPG Video Editor', version: 2, format: state.format, fit: state.fit,
    media: state.media.map((m) => ({ id: m.id, path: m.path, name: m.name, kind: m.kind, duration: m.duration, width: m.width, height: m.height, hasAudio: m.hasAudio, needsProxy: m.needsProxy, orient: m.orient || 1 })),
    video: state.video, audio: state.audio,
  }, null, 1);
}
async function saveProject() {
  const p = await api.saveProject(projectJson(), state.projectPath);
  if (!p) return false;
  state.projectPath = p; state.dirty = false; api.autosave(null); updateTitle(); toast('💾 Project saved');
  return true;
}
async function loadProjectData(data, projectPath) {
  pause();
  const media = (data.media || []).map((m) => ({ kind: 'video', hasAudio: true, ...m, url: null, proxy: { state: 'none', frac: 0 } }));
  const video = data.video || data.clips || []; // version 1 projects used "clips"
  Object.assign(state, { media, video: video.map((c) => ({ volume: 1, muted: false, ...c })), audio: data.audio || [],
    format: data.format || '16:9', fit: data.fit || 'fit', projectPath, selected: null, playhead: 0, dirty: !projectPath });
  undoStack.length = 0; redoStack.length = 0;
  let missing = 0;
  for (const m of state.media) {
    m.missing = !(await api.fileExists(m.path));
    if (m.missing) { missing++; continue; }
    if (!m.needsProxy) m.url = await api.fileUrl(m.path);
    loadMediaExtras(m);
  }
  const ok = (c) => { const m = mediaOf(c); return m && !m.missing; };
  const before = state.video.length + state.audio.length;
  state.video = state.video.filter(ok); state.audio = state.audio.filter(ok);
  resetPrep(); updateTitle(); renderAll(); seekTo(0);
  if (missing) toast(`⚠ ${missing} file(s) were moved or deleted – ${before - state.video.length - state.audio.length} clip(s) removed`, 6000);
}
async function askSaveFirst() {
  if (!state.dirty || (!state.video.length && !state.audio.length)) return true;
  const v = await confirmBox('Save your changes?', 'Your project has changes that are not saved yet.', [
    { label: 'Cancel', value: 'cancel' }, { label: "Don't save", value: 'no' }, { label: 'Save', value: 'save', primary: true }]);
  if (v === 'cancel') return false;
  if (v === 'save') return await saveProject();
  return true;
}
async function openProject() {
  if (!(await askSaveFirst())) return;
  const r = await api.openProject(); if (!r) return;
  let data; try { data = JSON.parse(r.json); } catch (_) { return toast('That project file is damaged'); }
  await loadProjectData(data, r.path);
}
async function newProject() {
  if (!(await askSaveFirst())) return;
  pause();
  Object.assign(state, { media: [], video: [], audio: [], selected: null, playhead: 0, projectPath: null, dirty: false });
  undoStack.length = 0; redoStack.length = 0; api.autosave(null);
  resetPrep(); updateTitle(); renderAll(); seekTo(0);
}
api.onRequestClose(async () => {
  if (exporting) {
    const v = await confirmBox('Your video is still exporting', 'If you close now, the export will stop and the video won\u2019t be finished.', [
      { label: 'Keep exporting', value: 'keep', primary: true }, { label: 'Stop and close', value: 'close' }]);
    if (v !== 'close') return;
    await api.cancelExport();
  }
  if (state.dirty && (state.video.length || state.audio.length)) {
    const v = await confirmBox('Save before closing?', 'Your project has changes that are not saved yet.', [
      { label: 'Cancel', value: 'cancel' }, { label: "Don't save", value: 'no' }, { label: 'Save', value: 'save', primary: true }]);
    if (v === 'cancel') return;
    if (v === 'save' && !(await saveProject())) return;
  }
  await api.autosave(null);
  api.reallyClose();
});

// ---------------- export ----------------
let lastExport = null, lastError = '', exporting = false;
async function openExport() {
  if (!state.video.length) return toast('Add at least one video clip first');
  pause(); closeRecorder();
  const f = FORMATS[state.format];
  $('exSize').textContent = f.label; $('exLen').textContent = fmt(total());
  $('exportSetup').classList.remove('hidden'); $('exportRun').classList.add('hidden');
  $('exportModal').classList.remove('hidden');
  const chk = $('chkGpu'); chk.disabled = true; chk.checked = false; $('gpuText').textContent = 'Checking your graphics card…';
  const hw = await api.hwEncoders();
  const names = { h264_qsv: 'Intel graphics', h264_nvenc: 'NVIDIA graphics', h264_amf: 'AMD graphics' };
  if (hw.length) { chk.disabled = false; chk.checked = true; $('gpuText').textContent = `Export faster using ${names[hw[0]]} (recommended)`; }
  else $('gpuText').textContent = 'Fast graphics-card export is not available on this PC (normal export will be used)';
}
async function runExport() {
  const base = state.projectPath ? state.projectPath.split(/[\\/]/).pop().replace(/\.dpgvideo$/i, '') : 'My Video';
  const out = await api.chooseExport(base);
  if (!out) return;
  const f = FORMATS[state.format];
  $('exportSetup').classList.add('hidden'); $('exportRun').classList.remove('hidden');
  $('progBar').style.width = '0%'; $('progPct').textContent = '0%'; $('progEta').textContent = ''; $('progText').textContent = 'Getting ready…';
  $('errBox').classList.add('hidden');
  for (const id of ['btnShowFile', 'btnPlayFile', 'btnExportClose']) $(id).classList.add('hidden');
  $('btnExportStop').classList.remove('hidden');
  const t0 = Date.now();
  const job = {
    output: out, width: f.w, height: f.h, fps: +$('selFps').value, fit: state.fit, quality: $('selQuality').value, useGpu: $('chkGpu').checked,
    video: state.video.map((c) => { const m = mediaOf(c); return { path: m.path, in: c.in, out: c.out, hasAudio: m.hasAudio && !isImg(m), muted: !!c.muted, volume: c.volume ?? 1, image: isImg(m), orient: m.orient || 1 }; }),
    audio: state.audio.map((a) => ({ path: mediaOf(a).path, start: a.start, in: a.in, out: a.out, volume: a.volume, fadeIn: a.fadeIn || 0, fadeOut: a.fadeOut || 0 })),
  };
  exporting = true;
  const r = await api.exportVideo(job);
  exporting = false;
  $('btnExportStop').classList.add('hidden'); $('btnExportClose').classList.remove('hidden');
  if (r.ok) {
    lastExport = r.output;
    $('progBar').style.width = '100%'; $('progPct').textContent = '100%'; $('progEta').textContent = '';
    $('progText').textContent = `✅ Your video is ready! (took ${Math.max(1, Math.round((Date.now() - t0) / 1000))} s)\n${r.output}`;
    $('btnShowFile').classList.remove('hidden'); $('btnPlayFile').classList.remove('hidden');
  } else if (r.cancelled) {
    $('progText').textContent = 'Export stopped.';
  } else {
    lastError = r.error || 'Unknown error';
    $('progText').textContent = '❌ Export failed. Check that the folder you saved to is not full or read-only and that your video files are still there, then try again. If it keeps failing, open "Error details" and copy them.';
    $('errText').textContent = lastError; $('errBox').classList.remove('hidden');
  }
}
api.onExportProgress(({ frac, eta, speed }) => {
  $('progBar').style.width = (frac * 100).toFixed(1) + '%';
  $('progPct').textContent = Math.floor(frac * 100) + '%';
  $('progEta').textContent = fmtEta(eta);
  $('progText').textContent = 'Exporting… ' + (speed ? speed.toFixed(1) + '× real time' : '');
});
api.onExportNote((n) => { $('progText').textContent = n; });

// ---------------- wiring ----------------
const importVideos = async () => importPaths(await api.openMedia('video'));
const addMusic = async () => importPaths(await api.openMedia('audio'), 'music');
const addPhotos = async () => importPaths(await api.openMedia('image'));
$('btnImport').onclick = importVideos;
$('btnWelcomeImport').onclick = importVideos;
$('btnImportAudio').onclick = addMusic;
$('btnAddPhotos').onclick = addPhotos;
$('btnAddPhotos2').onclick = addPhotos;
$('btnAddMusic').onclick = addMusic;
$('btnAddVoice').onclick = async () => importPaths(await api.openMedia('audio'), 'voice');
$('btnRecord').onclick = openRecorder;
$('btnRecCancel').onclick = closeRecorder;
$('btnRecStart').onclick = () => (recorder && recorder.state === 'recording') ? stopRecording() : startRecording();
$('selMic').onchange = () => startMic($('selMic').value);
$('btnNew').onclick = newProject; $('btnOpen').onclick = openProject; $('btnSave').onclick = saveProject;
$('btnUndo').onclick = undo; $('btnRedo').onclick = redo;
$('btnSplit').onclick = splitAtPlayhead; $('btnDelete').onclick = deleteSelected; $('btnDup').onclick = duplicateSelected;
$('btnPlay').onclick = togglePlay;
$('btnStart').onclick = () => { pause(); seekTo(0); autoScroll(); };
$('btnEnd').onclick = () => { pause(); seekTo(total()); autoScroll(); };
$('btnBack').onclick = () => { pause(); seekTo(state.playhead - FRAME); };
$('btnFwd').onclick = () => { pause(); seekTo(state.playhead + FRAME); };
$('selFormat').onchange = () => { pushHistory(); state.format = $('selFormat').value; layoutStage(); renderInspector(); };
$('selFit').onchange = () => { pushHistory(); state.fit = $('selFit').value; layoutStage(); };
function setZoom(z, keepCenter = true) {
  state.zoom = clamp(z, 2, 300); $('zoom').value = state.zoom; renderTimeline();
  if (keepCenter) { const sc = $('tlScroll'); sc.scrollLeft = Math.max(0, state.playhead * state.zoom - sc.clientWidth / 2); }
}
$('zoom').oninput = () => setZoom(+$('zoom').value);
$('btnZoomIn').onclick = () => setZoom(state.zoom * 1.4);
$('btnZoomOut').onclick = () => setZoom(state.zoom / 1.4);
$('btnZoomFit').onclick = () => { setZoom(($('tlScroll').clientWidth - 60) / Math.max(1, contentEnd()), false); $('tlScroll').scrollLeft = 0; };
$('tlScroll').addEventListener('wheel', (e) => {
  if (e.ctrlKey) { e.preventDefault(); setZoom(state.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)); }
  else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); $('tlScroll').scrollLeft += e.deltaY; }
}, { passive: false });
$('btnExport').onclick = openExport;
$('btnExportCancel').onclick = () => $('exportModal').classList.add('hidden');
$('btnExportGo').onclick = runExport;
$('btnExportStop').onclick = () => api.cancelExport();
$('btnExportClose').onclick = () => $('exportModal').classList.add('hidden');
$('btnShowFile').onclick = () => lastExport && api.showInFolder(lastExport);
$('btnPlayFile').onclick = () => lastExport && api.openFile(lastExport);
$('btnCopyErr').onclick = () => { navigator.clipboard.writeText(lastError).then(() => toast('Error details copied')); };
$('btnLogs').onclick = $('btnLogs2').onclick = () => api.openLogFolder();
$('btnHelp').onclick = () => $('helpModal').classList.remove('hidden');
$('btnHelpClose').onclick = () => $('helpModal').classList.add('hidden');

window.addEventListener('keydown', (e) => {
  if (e.target.matches('input[type=number], input[type=text], select, textarea')) return;
  const modalOpen = [...document.querySelectorAll('.modal')].some((m) => !m.classList.contains('hidden'));
  if (modalOpen) { if (e.key === 'Escape') $('helpModal').classList.add('hidden'); return; }
  const k = e.key.toLowerCase();
  if (recorder && recorder.state === 'recording') { if (k === ' ' || k === 'escape') { e.preventDefault(); stopRecording(); } return; }
  if (e.target.matches('input[type=range]') && k.startsWith('arrow')) return;
  if (e.ctrlKey) {
    const map = { z: e.shiftKey ? redo : undo, y: redo, s: saveProject, o: openProject, n: newProject, d: duplicateSelected, i: importVideos, e: openExport };
    if (map[k]) { e.preventDefault(); map[k](); }
    return;
  }
  if (k === ' ') { e.preventDefault(); togglePlay(); }
  else if (k === 's') splitAtPlayhead();
  else if (k === 'delete' || k === 'backspace') deleteSelected();
  else if (k === 'arrowleft') { e.preventDefault(); pause(); seekTo(state.playhead - (e.shiftKey ? 1 : FRAME)); }
  else if (k === 'arrowright') { e.preventDefault(); pause(); seekTo(state.playhead + (e.shiftKey ? 1 : FRAME)); }
  else if (k === 'home') $('btnStart').click();
  else if (k === 'end') $('btnEnd').click();
  else if (k === '+' || k === '=') setZoom(state.zoom * 1.4);
  else if (k === '-') setZoom(state.zoom / 1.4);
  else if (k === 'escape') { state.selected = null; renderTimeline(); renderInspector(); updateButtons(); }
});
document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('button'); if (b) setTimeout(() => b.blur(), 0); }, true);
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { layoutStage(); renderTimeline(); }, 60); });

// ---------------- start ----------------
(async function start() {
  updateTitle(); renderAll();
  const saved = await api.loadAutosave();
  if (!saved) return;
  let data = null; try { data = JSON.parse(saved); } catch (_) {}
  if (data && ((data.video || []).length || (data.audio || []).length)) {
    const v = await confirmBox('Continue where you left off?', 'DPG Video Editor found a project you were working on that was not saved.', [
      { label: 'Start new', value: 'new' }, { label: 'Continue', value: 'restore', primary: true }]);
    if (v === 'restore') { await loadProjectData(data, null); state.dirty = true; updateTitle(); }
    else api.autosave(null);
  }
})();
