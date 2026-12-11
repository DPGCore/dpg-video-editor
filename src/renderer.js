// DPG Video Editor - renderer (UI + timeline + preview)
'use strict';
const $ = (id) => document.getElementById(id);
// window.api is provided by preload.js

const FORMATS = {
  '16:9': { w: 1920, h: 1080 },
  '9:16': { w: 1080, h: 1920 },
  '1:1': { w: 1080, h: 1080 },
  '16:9-720': { w: 1280, h: 720 },
};
const FRAME = 1 / 30;
const MIN_LEN = 0.1;

const state = {
  media: [],          // {id, path, name, duration, width, height, hasAudio, fps, thumb, missing}
  clips: [],          // {id, mediaId, in, out, muted, volume}
  format: '16:9',
  fit: 'fit',
  zoom: 40,           // pixels per second
  playhead: 0,        // seconds on the timeline
  selected: null,
  projectPath: null,
  playing: false,
};
let uid = Date.now();
const newId = () => 'x' + (uid++).toString(36);
const undoStack = [];
const redoStack = [];

// ---------- helpers ----------
function fmt(t) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60), s = t - m * 60;
  return String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0');
}
function fmtShort(t) {
  t = Math.round(t * 1000) / 1000;
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return m + ':' + String(s).padStart(2, '0');
}
const mediaOf = (clip) => state.media.find((m) => m.id === clip.mediaId);
const clipLen = (c) => c.out - c.in;
const total = () => state.clips.reduce((s, c) => s + clipLen(c), 0);
function clipStart(index) { let s = 0; for (let i = 0; i < index; i++) s += clipLen(state.clips[i]); return s; }
function locate(t) {
  let s = 0;
  for (let i = 0; i < state.clips.length; i++) {
    const len = clipLen(state.clips[i]);
    if (t < s + len - 1e-6 || i === state.clips.length - 1) return { index: i, clip: state.clips[i], offset: Math.min(Math.max(0, t - s), len), start: s };
    s += len;
  }
  return null;
}
let toastTimer;
function toast(msg, ms = 2600) {
  const el = $('toast'); el.textContent = msg; el.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

// ---------- history ----------
function snapshot() { return JSON.stringify({ clips: state.clips, format: state.format, fit: state.fit }); }
function pushHistory() { undoStack.push(snapshot()); if (undoStack.length > 200) undoStack.shift(); redoStack.length = 0; updateButtons(); }
function restore(snap) {
  const s = JSON.parse(snap);
  state.clips = s.clips; state.format = s.format; state.fit = s.fit;
  if (!state.clips.find((c) => c.id === state.selected)) state.selected = null;
  state.playhead = Math.min(state.playhead, total());
  renderAll(); seekTo(state.playhead);
}
function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); }
function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); }

// ---------- import ----------
async function importPaths(paths) {
  const wasEmpty = state.clips.length === 0;
  const added = [];
  for (const p of paths) {
    if (!p) continue;
    const name = p.split(/[\\/]/).pop();
    toast('Loading ' + name + '…', 1500);
    const info = await api.probe(p);
    if (!info.ok || !info.duration) { toast("Can't read " + name + ' (not a video?)', 4000); continue; }
    const m = { id: newId(), path: p, name, duration: info.duration, width: info.width, height: info.height,
      hasAudio: info.hasAudio, fps: info.fps, thumb: null };
    state.media.push(m); added.push(m);
    renderMedia();
    api.thumb(p, Math.min(1, info.duration * 0.1)).then((t) => { m.thumb = t; renderMedia(); renderTimeline(); });
  }
  if (!added.length) return;
  if (wasEmpty) {
    pushHistory();
    if (added[0].height > added[0].width && state.format !== '9:16') {
      state.format = '9:16'; toast('Vertical video detected – switched to Shorts 9:16');
    }
    for (const m of added) state.clips.push(makeClip(m));
    renderAll(); seekTo(0);
  } else {
    toast(added.length + ' video(s) added to Media. Double-click to put on timeline.');
  }
}
function makeClip(m) { return { id: newId(), mediaId: m.id, in: 0, out: m.duration, muted: false, volume: 1 }; }

function addMediaToTimeline(mediaId, index) {
  const m = state.media.find((x) => x.id === mediaId);
  if (!m || m.missing) return;
  pushHistory();
  const c = makeClip(m);
  if (index == null || index > state.clips.length) index = state.clips.length;
  state.clips.splice(index, 0, c);
  state.selected = c.id;
  renderAll(); seekTo(clipStart(index));
}

// ---------- rendering ----------
function renderMedia() {
  const list = $('mediaList');
  if (!state.media.length) { list.innerHTML = '<div class="empty">Click <b>Import</b> or drag video files here.</div>'; return; }
  list.innerHTML = '';
  for (const m of state.media) {
    const el = document.createElement('div');
    el.className = 'media-item' + (m.missing ? ' missing' : '');
    el.draggable = !m.missing;
    el.title = m.path;
    el.innerHTML = (m.thumb ? `<img src="${m.thumb}">` : '<div class="ph"></div>') +
      `<div class="meta"><div class="name"></div><div class="sub">${m.missing ? 'File missing!' : fmtShort(m.duration) + ' · ' + m.width + '×' + m.height + (m.hasAudio ? '' : ' · no sound')}</div></div>` +
      '<button class="small add" title="Add to timeline">+</button>';
    el.querySelector('.name').textContent = m.name;
    el.querySelector('.add').onclick = (e) => { e.stopPropagation(); addMediaToTimeline(m.id); };
    el.ondblclick = () => addMediaToTimeline(m.id);
    el.ondragstart = (e) => { e.dataTransfer.setData('text/dpg-media', m.id); e.dataTransfer.effectAllowed = 'copy'; };
    list.appendChild(el);
  }
}

function renderTimeline() {
  const z = state.zoom, T = total();
  const inner = $('tlInner'), track = $('track'), ruler = $('ruler');
  const width = Math.max($('tlScroll').clientWidth - 20, T * z + 300);
  inner.style.width = width + 20 + 'px';

  // ruler
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const major = steps.find((s) => s * z >= 70) || 600;
  const minor = major / 5;
  let html = '';
  for (let k = 0; k * minor * z <= width; k++) {
    const t = k * minor, isMajor = k % 5 === 0;
    html += `<div class="tick${isMajor ? '' : ' minor'}" style="left:${t * z}px">${isMajor ? '<span>' + fmtShort(t) + '</span>' : ''}</div>`;
  }
  ruler.innerHTML = html;

  // clips
  track.innerHTML = state.clips.length ? '' : '<div class="track-empty">Drag media here or double-click a video in Media</div>';
  state.clips.forEach((c, i) => {
    const m = mediaOf(c);
    const el = document.createElement('div');
    el.className = 'clip' + (c.id === state.selected ? ' sel' : '');
    el.style.width = Math.max(4, clipLen(c) * z) + 'px';
    if (m && m.thumb) el.style.backgroundImage = `url("${m.thumb}")`;
    el.dataset.index = i;
    el.innerHTML = '<div class="h l"></div><div class="label"></div><div class="dur"></div>' +
      (c.muted || (m && !m.hasAudio) ? '<div class="mute">🔇</div>' : '') + '<div class="h r"></div>';
    el.querySelector('.label').textContent = m ? m.name : '?';
    el.querySelector('.dur').textContent = fmt(clipLen(c));
    el.querySelector('.h.l').onmousedown = (e) => startTrim(e, c, 'in', el);
    el.querySelector('.h.r').onmousedown = (e) => startTrim(e, c, 'out', el);
    el.onmousedown = (e) => startClipDrag(e, c, i, el);
    track.appendChild(el);
  });
  renderPlayhead();
}

function renderPlayhead() {
  $('playhead').style.left = state.playhead * state.zoom + 'px';
  $('timeLabel').textContent = fmt(state.playhead) + ' / ' + fmt(total());
  const has = state.clips.length > 0;
  $('stageMsg').classList.toggle('hidden', has && !$('stageMsg').dataset.err);
  if (!has) { $('stageMsg').textContent = 'Add videos to the timeline to start'; delete $('stageMsg').dataset.err; }
}

function renderInspector() {
  const box = $('inspector');
  const c = state.clips.find((x) => x.id === state.selected);
  if (!c) { box.innerHTML = '<div class="empty">Select a clip on the timeline.</div>'; return; }
  const m = mediaOf(c);
  box.innerHTML = `
    <div class="title"></div>
    <div class="muted">Source length ${fmt(m.duration)} · ${m.width}×${m.height}</div>
    <div class="two">
      <div class="row"><label>Start (sec)</label><input id="iIn" type="number" step="0.1" min="0"></div>
      <div class="row"><label>End (sec)</label><input id="iOut" type="number" step="0.1" min="0"></div>
    </div>
    <div class="row"><label>Clip length</label><div>${fmt(clipLen(c))}</div></div>
    <div class="row"><label class="check"><input id="iMute" type="checkbox"> Mute this clip</label></div>
    <div class="row"><label>Volume <span id="iVolTxt"></span></label><input id="iVol" type="range" min="0" max="200" step="5"></div>
    <button id="iReset">Reset trim</button>
    <div class="muted" style="font-size:11px;line-height:1.5">Tip: put the red playhead where you want to cut and press <b>S</b> to split. Delete the part you don't want.</div>`;
  box.querySelector('.title').textContent = m.name;
  const iIn = $('iIn'), iOut = $('iOut');
  iIn.value = c.in.toFixed(2); iOut.value = c.out.toFixed(2);
  iIn.max = m.duration; iOut.max = m.duration;
  const commit = () => {
    let a = parseFloat(iIn.value), b = parseFloat(iOut.value);
    if (isNaN(a) || isNaN(b)) return renderInspector();
    a = Math.max(0, Math.min(a, m.duration - MIN_LEN));
    b = Math.min(m.duration, Math.max(b, a + MIN_LEN));
    pushHistory(); c.in = a; c.out = b; renderAll(); seekTo(state.playhead);
  };
  iIn.onchange = commit; iOut.onchange = commit;
  if (!m.hasAudio) { $('iMute').disabled = true; $('iVol').disabled = true; }
  $('iMute').checked = c.muted;
  $('iMute').onchange = () => { pushHistory(); c.muted = $('iMute').checked; renderTimeline(); applyAudio(); };
  $('iVol').value = Math.round(c.volume * 100);
  $('iVolTxt').textContent = Math.round(c.volume * 100) + '%';
  $('iVol').oninput = () => { $('iVolTxt').textContent = $('iVol').value + '%'; c.volume = $('iVol').value / 100; applyAudio(); };
  $('iVol').onpointerdown = () => pushHistory();
  $('iReset').onclick = () => { pushHistory(); c.in = 0; c.out = m.duration; renderAll(); seekTo(state.playhead); };
}

function layoutStage() {
  const wrap = $('stageWrap'), st = $('stage');
  const f = FORMATS[state.format];
  const W = wrap.clientWidth - 28, H = wrap.clientHeight - 28;
  const scale = Math.min(W / f.w, H / f.h);
  st.style.width = Math.floor(f.w * scale) + 'px';
  st.style.height = Math.floor(f.h * scale) + 'px';
  st.classList.toggle('fill', state.fit === 'fill');
}

function updateButtons() {
  $('btnUndo').disabled = !undoStack.length;
  $('btnRedo').disabled = !redoStack.length;
  const sel = !!state.selected;
  $('btnDelete').disabled = !sel; $('btnDup').disabled = !sel;
  const idx = state.clips.findIndex((c) => c.id === state.selected);
  $('btnLeft').disabled = idx <= 0; $('btnRight').disabled = idx < 0 || idx >= state.clips.length - 1;
  $('btnSplit').disabled = !state.clips.length;
  $('btnExport').disabled = !state.clips.length;
}

function renderAll() {
  $('selFormat').value = state.format; $('selFit').value = state.fit;
  layoutStage(); renderMedia(); renderTimeline(); renderInspector(); updateButtons();
}

// ---------- preview playback ----------
const player = $('player');
let curIndex = -1;
let loadToken = 0;

function setSource(path) {
  return new Promise((resolve) => {
    const url = api.fileUrl(path);
    if (player.dataset.path === path && player.readyState >= 1) return resolve(true);
    player.dataset.path = path;
    delete $('stageMsg').dataset.err;
    const ok = () => { cleanup(); resolve(true); };
    const bad = () => { cleanup(); resolve(false); };
    const cleanup = () => { player.removeEventListener('loadedmetadata', ok); player.removeEventListener('error', bad); };
    player.addEventListener('loadedmetadata', ok); player.addEventListener('error', bad);
    player.src = url;
  });
}

function applyAudio() {
  const c = state.clips[curIndex];
  if (!c) return;
  player.muted = !!c.muted;
  player.volume = Math.min(1, Math.max(0, c.volume));
}

async function seekTo(t, keepPlaying) {
  t = Math.max(0, Math.min(t, total()));
  state.playhead = t;
  renderPlayhead();
  const loc = locate(t);
  if (!loc) { player.removeAttribute('src'); player.load(); delete player.dataset.path; curIndex = -1; return; }
  const m = mediaOf(loc.clip);
  const token = ++loadToken;
  curIndex = loc.index;
  const ok = await setSource(m.path);
  if (token !== loadToken) return;
  if (!ok) {
    const msg = $('stageMsg'); msg.dataset.err = '1'; msg.classList.remove('hidden');
    msg.textContent = "Preview can't play this file type.\nExport will still work.";
    return;
  }
  renderPlayhead();
  const target = loc.clip.in + Math.min(loc.offset, clipLen(loc.clip) - 0.001);
  if (Math.abs(player.currentTime - target) > 0.04) player.currentTime = target;
  applyAudio();
  if (keepPlaying && state.playing) player.play().catch(() => {});
}

function play() {
  if (!state.clips.length) return;
  if (state.playhead >= total() - 0.05) state.playhead = 0;
  state.playing = true; $('btnPlay').textContent = '⏸';
  seekTo(state.playhead, true);
  requestAnimationFrame(tick);
}
function pause() {
  state.playing = false; $('btnPlay').textContent = '▶';
  player.pause();
}
function togglePlay() { state.playing ? pause() : play(); }

function tick() {
  if (!state.playing) return;
  const c = state.clips[curIndex];
  if (c && player.dataset.path === (mediaOf(c) || {}).path && !player.seeking && player.readyState >= 2) {
    const src = player.currentTime;
    if (src >= c.out - 0.015 || player.ended) {
      const next = curIndex + 1;
      if (next >= state.clips.length) { state.playhead = total(); renderPlayhead(); pause(); return; }
      seekTo(clipStart(next), true);
    } else {
      state.playhead = clipStart(curIndex) + Math.max(0, src - c.in);
      renderPlayhead(); autoScroll();
    }
  }
  requestAnimationFrame(tick);
}

function autoScroll() {
  const sc = $('tlScroll'), x = state.playhead * state.zoom + 10;
  if (x > sc.scrollLeft + sc.clientWidth - 40) sc.scrollLeft = x - 80;
  else if (x < sc.scrollLeft) sc.scrollLeft = Math.max(0, x - 80);
}

// ---------- timeline interaction ----------
function timeFromEvent(e) {
  const r = $('tlInner').getBoundingClientRect();
  return Math.max(0, (e.clientX - r.left - 10) / state.zoom);
}

$('ruler').onmousedown = (e) => {
  const was = state.playing; pause();
  const move = (ev) => seekTo(timeFromEvent(ev));
  move(e);
  const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); if (was) play(); };
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
};

function startTrim(e, clip, side, el) {
  e.stopPropagation(); e.preventDefault();
  pause();
  const m = mediaOf(clip);
  const x0 = e.clientX, origIn = clip.in, origOut = clip.out;
  let moved = false;
  state.selected = clip.id; renderInspector(); updateButtons();
  document.querySelectorAll('.clip.sel').forEach((n) => n.classList.remove('sel')); el.classList.add('sel');
  const before = snapshot();
  const idx = state.clips.indexOf(clip);
  const move = (ev) => {
    const dt = (ev.clientX - x0) / state.zoom;
    if (Math.abs(ev.clientX - x0) > 1) moved = true;
    if (side === 'in') clip.in = Math.min(Math.max(0, origIn + dt), clip.out - MIN_LEN);
    else clip.out = Math.max(Math.min(m.duration, origOut + dt), clip.in + MIN_LEN);
    el.style.width = Math.max(4, clipLen(clip) * state.zoom) + 'px';
    el.querySelector('.dur').textContent = fmt(clipLen(clip));
    // show the frame at the edge being trimmed
    seekTo(side === 'in' ? clipStart(idx) : clipStart(idx) + clipLen(clip) - 0.001);
  };
  const up = () => {
    window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
    if (moved) { undoStack.push(before); redoStack.length = 0; }
    renderAll();
  };
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
}

function dropIndexAt(clientX) {
  const els = [...document.querySelectorAll('#track .clip')];
  for (let i = 0; i < els.length; i++) {
    const r = els[i].getBoundingClientRect();
    if (clientX < r.left + r.width / 2) return i;
  }
  return els.length;
}
function showDropMarker(idx) {
  const els = [...document.querySelectorAll('#track .clip')];
  els.forEach((n) => n.classList.remove('drag-over-left', 'drag-over-right'));
  if (idx == null || !els.length) return;
  if (idx < els.length) els[idx].classList.add('drag-over-left');
  else els[els.length - 1].classList.add('drag-over-right');
}

function startClipDrag(e, clip, index, el) {
  if (e.button !== 0) return;
  e.preventDefault();
  const x0 = e.clientX;
  let dragging = false;
  const move = (ev) => {
    if (!dragging && Math.abs(ev.clientX - x0) > 6) { dragging = true; el.style.opacity = '.5'; document.body.style.cursor = 'grabbing'; }
    if (dragging) showDropMarker(dropIndexAt(ev.clientX));
  };
  const up = (ev) => {
    window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
    document.body.style.cursor = '';
    if (dragging) {
      let to = dropIndexAt(ev.clientX);
      if (to !== index && to !== index + 1) {
        pushHistory();
        state.clips.splice(index, 1);
        if (to > index) to--;
        state.clips.splice(to, 0, clip);
      }
      state.selected = clip.id;
      renderAll(); seekTo(clipStart(state.clips.indexOf(clip)));
    } else {
      state.selected = clip.id;
      const was = state.playing; pause();
      renderTimeline(); renderInspector(); updateButtons();
      seekTo(timeFromEvent(ev)).then(() => { if (was) play(); });
    }
  };
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
}

// media → timeline drop
const track = $('track');
track.addEventListener('dragover', (e) => {
  if ([...e.dataTransfer.types].includes('text/dpg-media')) { e.preventDefault(); showDropMarker(dropIndexAt(e.clientX)); }
});
track.addEventListener('dragleave', () => showDropMarker(null));
track.addEventListener('drop', (e) => {
  const id = e.dataTransfer.getData('text/dpg-media');
  showDropMarker(null);
  if (id) { e.preventDefault(); e.stopPropagation(); addMediaToTimeline(id, dropIndexAt(e.clientX)); }
});

// files from Windows Explorer
let dragDepth = 0;
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (isFileDrag(e)) { dragDepth++; $('dropOverlay').classList.remove('hidden'); } });
window.addEventListener('dragleave', (e) => { if (isFileDrag(e) && --dragDepth <= 0) { dragDepth = 0; $('dropOverlay').classList.add('hidden'); } });
window.addEventListener('dragover', (e) => { if (isFileDrag(e)) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault(); dragDepth = 0; $('dropOverlay').classList.add('hidden');
  importPaths([...e.dataTransfer.files].map((f) => api.pathForFile(f)));
});

// ---------- edit commands ----------
function splitAtPlayhead() {
  const loc = locate(state.playhead);
  if (!loc) return;
  const cut = loc.clip.in + loc.offset;
  if (loc.offset < MIN_LEN || clipLen(loc.clip) - loc.offset < MIN_LEN) { toast('Move the playhead inside a clip to split'); return; }
  pushHistory();
  const right = { ...loc.clip, id: newId(), in: cut };
  loc.clip.out = cut;
  state.clips.splice(loc.index + 1, 0, right);
  state.selected = right.id;
  renderAll(); seekTo(state.playhead);
}
function deleteSelected() {
  const i = state.clips.findIndex((c) => c.id === state.selected);
  if (i < 0) return;
  pushHistory();
  const start = clipStart(i);
  state.clips.splice(i, 1);
  const next = state.clips[i] || state.clips[i - 1];
  state.selected = next ? next.id : null;
  renderAll(); seekTo(Math.min(start, total()));
}
function duplicateSelected() {
  const i = state.clips.findIndex((c) => c.id === state.selected);
  if (i < 0) return;
  pushHistory();
  const copy = { ...state.clips[i], id: newId() };
  state.clips.splice(i + 1, 0, copy);
  state.selected = copy.id;
  renderAll(); seekTo(clipStart(i + 1));
}
function moveSelected(dir) {
  const i = state.clips.findIndex((c) => c.id === state.selected);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= state.clips.length) return;
  pushHistory();
  [state.clips[i], state.clips[j]] = [state.clips[j], state.clips[i]];
  renderAll(); seekTo(clipStart(j));
}

// ---------- project ----------
function projectJson() {
  return JSON.stringify({
    app: 'DPG Video Editor', version: 1, format: state.format, fit: state.fit,
    media: state.media.map(({ thumb, missing, ...m }) => m), clips: state.clips,
  }, null, 2);
}
async function saveProject() {
  const p = await api.saveProject(projectJson(), state.projectPath);
  if (p) { state.projectPath = p; toast('Project saved'); document.title = 'DPG Video Editor – ' + p.split(/[\\/]/).pop(); }
}
async function openProject() {
  const r = await api.openProject();
  if (!r) return;
  let data;
  try { data = JSON.parse(r.json); } catch (_) { toast('That project file is damaged'); return; }
  pause();
  state.media = data.media || []; state.clips = data.clips || [];
  state.format = data.format || '16:9'; state.fit = data.fit || 'fit';
  state.projectPath = r.path; state.selected = null; state.playhead = 0;
  undoStack.length = 0; redoStack.length = 0;
  let missing = 0;
  for (const m of state.media) {
    m.missing = !(await api.fileExists(m.path));
    if (m.missing) missing++;
    else api.thumb(m.path, Math.min(1, m.duration * 0.1)).then((t) => { m.thumb = t; renderMedia(); renderTimeline(); });
  }
  const before = state.clips.length;
  state.clips = state.clips.filter((c) => { const m = mediaOf(c); return m && !m.missing; });
  document.title = 'DPG Video Editor – ' + r.path.split(/[\\/]/).pop();
  renderAll(); seekTo(0);
  if (missing) toast(`${missing} video file(s) were moved or deleted – ${before - state.clips.length} clip(s) removed`, 5000);
}
function newProject() {
  if (state.clips.length && !confirm('Start a new project? Unsaved changes will be lost.')) return;
  pause();
  Object.assign(state, { media: [], clips: [], selected: null, playhead: 0, projectPath: null });
  undoStack.length = 0; redoStack.length = 0;
  document.title = 'DPG Video Editor';
  renderAll(); seekTo(0);
}

// ---------- export ----------
const modal = $('exportModal');
let lastExport = null;
function openExport() {
  if (!state.clips.length) return;
  pause();
  const f = FORMATS[state.format];
  $('exportInfo').textContent = `${state.clips.length} clip(s) · length ${fmt(total())} · ${f.w}×${f.h} MP4`;
  $('exportSetup').classList.remove('hidden'); $('exportRun').classList.add('hidden');
  modal.classList.remove('hidden');
}
async function runExport() {
  const name = state.projectPath ? state.projectPath.split(/[\\/]/).pop().replace(/\.dpgvideo$/i, '') : 'My Video';
  const out = await api.chooseExport(name);
  if (!out) return;
  const f = FORMATS[state.format];
  $('exportSetup').classList.add('hidden'); $('exportRun').classList.remove('hidden');
  $('progBar').style.width = '0%'; $('progText').textContent = 'Exporting… 0%';
  $('btnExportStop').classList.remove('hidden'); $('btnShowFile').classList.add('hidden'); $('btnExportClose').classList.add('hidden');
  const t0 = Date.now();
  const job = {
    output: out, width: f.w, height: f.h, fps: +$('selFps').value, fit: state.fit, quality: $('selQuality').value,
    clips: state.clips.map((c) => { const m = mediaOf(c); return { path: m.path, in: c.in, out: c.out, hasAudio: m.hasAudio, muted: c.muted, volume: c.volume }; }),
  };
  const r = await api.exportVideo(job);
  $('btnExportStop').classList.add('hidden'); $('btnExportClose').classList.remove('hidden');
  if (r.ok) {
    lastExport = r.output;
    $('progBar').style.width = '100%';
    $('progText').textContent = `✅ Done in ${Math.round((Date.now() - t0) / 1000)} s!\n${r.output}`;
    $('btnShowFile').classList.remove('hidden');
  } else if (r.cancelled) {
    $('progText').textContent = 'Export stopped.';
  } else {
    $('progText').textContent = '❌ Export failed:\n' + (r.error || 'unknown error');
  }
}
api.onExportProgress((v) => {
  $('progBar').style.width = (v * 100).toFixed(1) + '%';
  $('progText').textContent = 'Exporting… ' + Math.floor(v * 100) + '%';
});

// ---------- wire up ----------
$('btnImport').onclick = async () => importPaths(await api.openVideos());
$('btnNew').onclick = newProject;
$('btnOpen').onclick = openProject;
$('btnSave').onclick = saveProject;
$('btnUndo').onclick = undo;
$('btnRedo').onclick = redo;
$('btnSplit').onclick = splitAtPlayhead;
$('btnDelete').onclick = deleteSelected;
$('btnDup').onclick = duplicateSelected;
$('btnLeft').onclick = () => moveSelected(-1);
$('btnRight').onclick = () => moveSelected(1);
$('btnPlay').onclick = togglePlay;
$('btnStart').onclick = () => { pause(); seekTo(0); autoScroll(); };
$('btnEnd').onclick = () => { pause(); seekTo(total()); autoScroll(); };
$('btnBack').onclick = () => { pause(); seekTo(state.playhead - FRAME); };
$('btnFwd').onclick = () => { pause(); seekTo(state.playhead + FRAME); };
$('selFormat').onchange = () => { pushHistory(); state.format = $('selFormat').value; layoutStage(); };
$('selFit').onchange = () => { pushHistory(); state.fit = $('selFit').value; layoutStage(); };
$('zoom').oninput = () => {
  state.zoom = +$('zoom').value; renderTimeline();
  const sc = $('tlScroll'); sc.scrollLeft = Math.max(0, state.playhead * state.zoom - sc.clientWidth / 2);
};
$('tlScroll').addEventListener('wheel', (e) => {
  if (e.ctrlKey) {
    e.preventDefault();
    const z = Math.min(300, Math.max(4, state.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    $('zoom').value = z; $('zoom').oninput();
  } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.preventDefault(); $('tlScroll').scrollLeft += e.deltaY;
  }
}, { passive: false });
$('btnExport').onclick = openExport;
$('btnExportCancel').onclick = () => modal.classList.add('hidden');
$('btnExportGo').onclick = runExport;
$('btnExportStop').onclick = () => api.cancelExport();
$('btnExportClose').onclick = () => modal.classList.add('hidden');
$('btnShowFile').onclick = () => lastExport && api.showInFolder(lastExport);
player.addEventListener('error', () => {
  if (!player.getAttribute('src')) return;
  const msg = $('stageMsg'); msg.dataset.err = '1'; msg.classList.remove('hidden');
  msg.textContent = "Preview can't play this file type.\nExport will still work.";
});

window.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  if (!modal.classList.contains('hidden')) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey) {
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    else if (k === 's') { e.preventDefault(); saveProject(); }
    else if (k === 'o') { e.preventDefault(); openProject(); }
    else if (k === 'n') { e.preventDefault(); newProject(); }
    else if (k === 'd') { e.preventDefault(); duplicateSelected(); }
    else if (k === 'i') { e.preventDefault(); $('btnImport').click(); }
    else if (k === 'e') { e.preventDefault(); openExport(); }
    return;
  }
  if (k === ' ') { e.preventDefault(); togglePlay(); }
  else if (k === 's') splitAtPlayhead();
  else if (k === 'delete' || k === 'backspace') deleteSelected();
  else if (k === 'arrowleft') { pause(); seekTo(state.playhead - (e.shiftKey ? 1 : FRAME)); }
  else if (k === 'arrowright') { pause(); seekTo(state.playhead + (e.shiftKey ? 1 : FRAME)); }
  else if (k === 'home') $('btnStart').click();
  else if (k === 'end') $('btnEnd').click();
});
window.addEventListener('resize', () => { layoutStage(); renderTimeline(); });

renderAll();
