// Animation maths shared by the live preview (numbers) and the export (FFmpeg expressions),
// so what you see in the preview is what you get in the MP4.
// © 2026 DPGCore. All rights reserved.
(function (root) {
  'use strict';
  const clamp01 = (x) => Math.min(1, Math.max(0, x));
  const ease = (p) => 1 - Math.pow(1 - clamp01(p), 3);

  const OVERLAY_IN = [['none', 'None'], ['fade', 'Fade in'], ['pop', 'Pop in'], ['slide-left', 'Slide in from left'],
    ['slide-right', 'Slide in from right'], ['slide-up', 'Slide up from bottom'], ['slide-down', 'Drop in from top']];
  const OVERLAY_OUT = [['none', 'None'], ['fade', 'Fade out'], ['pop', 'Pop out'], ['slide-left', 'Slide out to left'],
    ['slide-right', 'Slide out to right'], ['slide-up', 'Slide out to top'], ['slide-down', 'Drop out to bottom']];
  const CLIP_IN = [['none', 'None (cut)'], ['fade-black', 'Fade from black'], ['fade-white', 'Fade from white'], ['zoom', 'Zoom in'],
    ['slide-left', 'Slide in from left'], ['slide-right', 'Slide in from right'], ['slide-up', 'Slide up from bottom'], ['slide-down', 'Slide down from top']];
  const CLIP_OUT = [['none', 'None (cut)'], ['fade-black', 'Fade to black'], ['fade-white', 'Fade to white']];
  const MOTION = [['none', 'None'], ['zoomin', 'Slow zoom in'], ['zoomout', 'Slow zoom out']];

  const animDur = (o, L) => Math.max(0.05, Math.min(o.animDur || 0.5, L / 2));
  const clipDur = (d, L) => Math.max(0.05, Math.min(d || 0.5, L / 2));

  // ---- overlays & text: numbers for the preview ----
  // g = { W, H, cx, cy, w, h } in pixels (cx, cy = centre of the overlay)
  function overlayState(o, lt, L, g) {
    const D = animDur(o, L);
    const ein = ease(lt / D), eout = ease((L - lt) / D);
    let alpha = o.opacity ?? 1, scale = 1, dx = 0, dy = 0;
    const slide = (kind, k) => {
      if (kind === 'slide-left') dx += -(g.cx + g.w / 2) * (1 - k);
      if (kind === 'slide-right') dx += (g.W - g.cx + g.w / 2) * (1 - k);
      if (kind === 'slide-up') dy += (g.H - g.cy + g.h / 2) * (1 - k);
      if (kind === 'slide-down') dy += -(g.cy + g.h / 2) * (1 - k);
    };
    if (o.animIn === 'fade') alpha *= clamp01(lt / D);
    if (o.animIn === 'pop') { scale *= 0.3 + 0.7 * ein; alpha *= clamp01(lt / (0.4 * D)); }
    if (o.animIn && o.animIn.startsWith('slide')) slide(o.animIn, ein);
    if (o.animOut === 'fade') alpha *= clamp01((L - lt) / D);
    if (o.animOut === 'pop') { scale *= 0.3 + 0.7 * eout; alpha *= clamp01((L - lt) / (0.4 * D)); }
    if (o.animOut === 'slide-left') dx += -(g.cx + g.w / 2) * (1 - eout);
    if (o.animOut === 'slide-right') dx += (g.W - g.cx + g.w / 2) * (1 - eout);
    if (o.animOut === 'slide-up') dy += -(g.cy + g.h / 2) * (1 - eout);
    if (o.animOut === 'slide-down') dy += (g.H - g.cy + g.h / 2) * (1 - eout);
    return { alpha, scale, dx, dy };
  }

  // ---- clips on the video track: numbers for the preview ----
  // returns scale, tx/ty as a fraction of the frame, and a fade colour/amount
  function clipState(c, lt, L) {
    let scale = 1, tx = 0, ty = 0, fadeColor = null, fadeAlpha = 0;
    if (c.motion === 'zoomin') scale *= 1 + 0.12 * clamp01(lt / L);
    if (c.motion === 'zoomout') scale *= 1.12 - 0.12 * clamp01(lt / L);
    const Di = clipDur(c.tinDur, L), Do = clipDur(c.toutDur, L);
    const ein = ease(lt / Di);
    switch (c.tin) {
      case 'zoom': scale *= 1 + 0.25 * (1 - ein); break;
      case 'slide-left': tx = -(1 - ein); break;
      case 'slide-right': tx = 1 - ein; break;
      case 'slide-up': ty = 1 - ein; break;
      case 'slide-down': ty = -(1 - ein); break;
      case 'fade-black': case 'fade-white':
        fadeColor = c.tin === 'fade-black' ? '#000' : '#fff'; fadeAlpha = 1 - clamp01(lt / Di); break;
      default:
    }
    if (c.tout === 'fade-black' || c.tout === 'fade-white') {
      const a = 1 - clamp01((L - lt) / Do);
      if (a > fadeAlpha) { fadeAlpha = a; fadeColor = c.tout === 'fade-black' ? '#000' : '#fff'; }
    }
    return { scale, tx, ty, fadeColor, fadeAlpha };
  }

  // ---- FFmpeg expressions for the export ----
  const f3 = (x) => (Math.round(x * 1000) / 1000).toString();
  const eIn = (t0, D) => `(1-pow(1-clip((t-${f3(t0)})/${f3(D)},0,1),3))`;
  const eOut = (t1, D) => `(1-pow(1-clip((${f3(t1)}-t)/${f3(D)},0,1),3))`;

  // Filters applied to one clip after it is W×H and its time starts at 0.
  function clipFilters(c, L, W, H) {
    const out = [];
    const Di = clipDur(c.tinDur, L), Do = clipDur(c.toutDur, L);
    const factors = [];
    if (c.motion === 'zoomin') factors.push(`(1+0.12*clip(t/${f3(L)},0,1))`);
    if (c.motion === 'zoomout') factors.push(`(1.12-0.12*clip(t/${f3(L)},0,1))`);
    if (c.tin === 'zoom') factors.push(`(1+0.25*(1-${eIn(0, Di)}))`);
    if (factors.length) out.push(`scale=w='max(${W},trunc(${W}*${factors.join('*')}/2)*2)':h=-2:eval=frame:flags=bicubic`, `crop=${W}:${H}`);
    const E = eIn(0, Di);
    if (c.tin === 'slide-left') out.push(`pad=${2 * W}:${H}:0:0:color=black`, `crop=${W}:${H}:x='${W}*(1-${E})':y=0`);
    if (c.tin === 'slide-right') out.push(`pad=${2 * W}:${H}:${W}:0:color=black`, `crop=${W}:${H}:x='${W}*${E}':y=0`);
    if (c.tin === 'slide-up') out.push(`pad=${W}:${2 * H}:0:${H}:color=black`, `crop=${W}:${H}:x=0:y='${H}*${E}'`);
    if (c.tin === 'slide-down') out.push(`pad=${W}:${2 * H}:0:0:color=black`, `crop=${W}:${H}:x=0:y='${H}*(1-${E})'`);
    if (c.tin === 'fade-black') out.push(`fade=t=in:st=0:d=${f3(Di)}:color=black`);
    if (c.tin === 'fade-white') out.push(`fade=t=in:st=0:d=${f3(Di)}:color=white`);
    if (c.tout === 'fade-black') out.push(`fade=t=out:st=${f3(L - Do)}:d=${f3(Do)}:color=black`);
    if (c.tout === 'fade-white') out.push(`fade=t=out:st=${f3(L - Do)}:d=${f3(Do)}:color=white`);
    return out;
  }

  // Filters on the overlay picture itself (its own time starts at 0): pop size + fades.
  function overlaySelfFilters(o, L, baseW) {
    const out = [];
    const D = animDur(o, L);
    const sc = [];
    if (o.animIn === 'pop') sc.push(`(0.3+0.7*${eIn(0, D)})`);
    if (o.animOut === 'pop') sc.push(`(0.3+0.7*${eOut(L, D)})`);
    if (sc.length) out.push(`scale=w='max(2,trunc(${baseW}*${sc.join('*')}/2)*2)':h=-2:eval=frame`);
    if (o.animIn === 'fade') out.push(`fade=t=in:st=0:d=${f3(D)}:alpha=1`);
    if (o.animIn === 'pop') out.push(`fade=t=in:st=0:d=${f3(0.4 * D)}:alpha=1`);
    if (o.animOut === 'fade') out.push(`fade=t=out:st=${f3(L - D)}:d=${f3(D)}:alpha=1`);
    if (o.animOut === 'pop') out.push(`fade=t=out:st=${f3(L - 0.4 * D)}:d=${f3(0.4 * D)}:alpha=1`);
    return out;
  }

  // x / y expressions for the overlay filter (time t is the video's time).
  function overlayXY(o, S, L, CX, CY) {
    const D = animDur(o, L);
    let x = `${f3(CX)}-w/2`, y = `${f3(CY)}-h/2`;
    const ei = eIn(S, D), eo = eOut(S + L, D);
    if (o.animIn === 'slide-left') x += `-(${f3(CX)}+w/2)*(1-${ei})`;
    if (o.animIn === 'slide-right') x += `+(W-${f3(CX)}+w/2)*(1-${ei})`;
    if (o.animIn === 'slide-up') y += `+(H-${f3(CY)}+h/2)*(1-${ei})`;
    if (o.animIn === 'slide-down') y += `-(${f3(CY)}+h/2)*(1-${ei})`;
    if (o.animOut === 'slide-left') x += `-(${f3(CX)}+w/2)*(1-${eo})`;
    if (o.animOut === 'slide-right') x += `+(W-${f3(CX)}+w/2)*(1-${eo})`;
    if (o.animOut === 'slide-up') y += `-(${f3(CY)}+h/2)*(1-${eo})`;
    if (o.animOut === 'slide-down') y += `+(H-${f3(CY)}+h/2)*(1-${eo})`;
    return { x, y };
  }

  const api = { ease, overlayState, clipState, clipFilters, overlaySelfFilters, overlayXY, OVERLAY_IN, OVERLAY_OUT, CLIP_IN, CLIP_OUT, MOTION };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DPGAnim = api;
})(typeof window !== 'undefined' ? window : globalThis);
