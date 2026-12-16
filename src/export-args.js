// Builds the FFmpeg command for the whole project.
// © 2026 DPGCore. All rights reserved.
'use strict';
const A = require('./anim');

const n3 = (x) => Math.max(0, x).toFixed(3);

function encoderArgs(encoder, quality) {
  const q = ['best', 'good', 'fast'].includes(quality) ? quality : 'good';
  switch (encoder) {
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', { best: 'slower', good: 'medium', fast: 'veryfast' }[q],
        '-global_quality', { best: '19', good: '23', fast: '27' }[q], '-look_ahead', '0'];
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', { best: 'p6', good: 'p4', fast: 'p2' }[q],
        '-rc', 'vbr', '-cq', { best: '19', good: '23', fast: '27' }[q], '-b:v', '0'];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', { best: 'quality', good: 'balanced', fast: 'speed' }[q],
        '-rc', 'cqp', '-qp_i', { best: '18', good: '22', fast: '26' }[q], '-qp_p', { best: '20', good: '24', fast: '28' }[q]];
    default:
      return ['-c:v', 'libx264', '-preset', { best: 'slow', good: 'veryfast', fast: 'ultrafast' }[q],
        '-crf', { best: '18', good: '20', fast: '23' }[q], '-pix_fmt', 'yuv420p'];
  }
}

// atempo works best between 0.5× and 2×, so bigger changes are done in steps (keeps a normal voice)
function atempoChain(speed) {
  const parts = []; let x = speed;
  while (x > 2.0001) { parts.push('atempo=2'); x /= 2; }
  while (x < 0.4999) { parts.push('atempo=0.5'); x /= 0.5; }
  if (Math.abs(x - 1) > 1e-4) parts.push(`atempo=${x.toFixed(4)}`);
  return parts;
}

function audioChain(len, volume, fadeIn, fadeOut, start) {
  const chain = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo', `atrim=duration=${n3(len)}`, 'asetpts=PTS-STARTPTS',
    `volume=${volume.toFixed(3)}`];
  const fi = Math.min(fadeIn || 0, len / 2), fo = Math.min(fadeOut || 0, len / 2);
  if (fi > 0) chain.push(`afade=t=in:st=0:d=${n3(fi)}`);
  if (fo > 0) chain.push(`afade=t=out:st=${n3(len - fo)}:d=${n3(fo)}`);
  const ms = Math.round(Math.max(0, start) * 1000);
  if (ms > 0) chain.push(`adelay=delays=${ms}:all=1`);
  return chain.join(',');
}

/**
 * job = {
 *   output, width, height, fps, fit: 'fit'|'fill', quality: 'best'|'good'|'fast',
 *   video:    [{ path, in, out, speed, hasAudio, muted, volume, image, tin, tinDur, tout, toutDur, motion }],  // one after another
 *   audio:    [{ path, start, in, out, volume, fadeIn, fadeOut }],                                      // music + voice
 *   overlays: [{ kind: 'video'|'image'|'text', path, start, in, out, cx, cy, widthPx, opacity,          // on top, in order
 *                hasAudio, muted, volume, animIn, animOut, animDur }],
 * }
 */
function buildExportArgs(job, encoder = 'libx264') {
  const { width: W, height: H, fps, fit } = job;
  const pixfmt = encoder === 'libx264' ? 'yuv420p' : 'nv12';
  const args = ['-hide_banner', '-y', '-nostdin'];
  const f = [];
  let concatIn = '';
  let input = 0;
  let total = 0;

  // ---- main video track ----
  job.video.forEach((c, i) => {
    const speed = !c.image && c.speed > 0 ? Math.min(4, Math.max(0.25, c.speed)) : 1;
    const src = Math.max(0.05, c.out - c.in);   // seconds taken from the file
    const dur = src / speed;                     // seconds on the timeline
    total += dur;
    const gif = c.image && /\.gif$/i.test(c.path);
    if (gif) args.push('-i', c.path);
    else if (c.image) args.push('-f', 'image2', '-loop', '1', '-framerate', String(fps), '-t', n3(dur), '-i', c.path);
    else args.push('-ss', n3(c.in), '-t', n3(src), '-i', c.path);
    // FFmpeg 6.1+ already turns phone photos upright from their EXIF data, like photo viewers do.
    const pre = gif ? `trim=end_frame=1,tpad=stop_mode=clone:stop_duration=${n3(dur + 1)},` : '';
    const scale = fit === 'fill'
      ? `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${H}`
      : `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`;
    const fx = A.clipFilters(c, dur, W, H);
    const retime = speed !== 1 ? `setpts=(PTS-STARTPTS)/${speed.toFixed(4)},` : '';
    f.push(`[${input}:v:0]${pre}${scale},setsar=1,${retime}fps=${fps},format=yuv420p,trim=duration=${n3(dur)},setpts=PTS-STARTPTS${fx.length ? ',' + fx.join(',') : ''}[v${i}]`);
    const vol = typeof c.volume === 'number' ? c.volume : 1;
    if (c.hasAudio && !c.image && !c.muted && vol > 0) {
      const fd = Math.min(0.02, dur / 4);
      const tempo = atempoChain(speed);
      f.push(`[${input}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol.toFixed(3)},apad,atrim=duration=${n3(src)},asetpts=PTS-STARTPTS,${tempo.length ? tempo.join(',') + ',' : ''}apad,atrim=duration=${n3(dur)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${n3(fd)},afade=t=out:st=${n3(dur - fd)}:d=${n3(fd)}[a${i}]`);
    } else {
      f.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${n3(dur)},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
    }
    concatIn += `[v${i}][a${i}]`;
    input++;
  });
  f.push(`${concatIn}concat=n=${job.video.length}:v=1:a=1[base_v][base_a]`);

  // ---- overlays (pictures, videos, text) on top ----
  let cur = 'base_v';
  const mixes = [];
  (job.overlays || []).forEach((o, k) => {
    const L = Math.max(0.05, o.out - o.in);
    if (o.start >= total - 0.01) return;
    const gif = o.kind === 'image' && /\.gif$/i.test(o.path);
    if (o.kind === 'video') args.push('-ss', n3(o.in), '-t', n3(L), '-i', o.path);
    else if (gif) args.push('-i', o.path);
    else args.push('-f', 'image2', '-loop', '1', '-framerate', String(fps), '-t', n3(L), '-i', o.path);
    const wpx = Math.max(2, Math.round(o.widthPx / 2) * 2);
    const chain = [];
    if (gif) chain.push('trim=end_frame=1', `tpad=stop_mode=clone:stop_duration=${n3(L + 1)}`);
    chain.push('setpts=PTS-STARTPTS', `fps=${fps}`);
    if (o.kind !== 'text') chain.push(`scale=${wpx}:-2:flags=bicubic`);
    chain.push('format=rgba');
    const op = o.opacity ?? 1;
    if (op < 0.999) chain.push(`colorchannelmixer=aa=${op.toFixed(3)}`);
    chain.push(...A.overlaySelfFilters(o, L, wpx));
    chain.push(`trim=duration=${n3(L)}`, `setpts=PTS-STARTPTS+${n3(o.start)}/TB`);
    f.push(`[${input}:v:0]${chain.join(',')}[ov${k}]`);
    const { x, y } = A.overlayXY(o, o.start, L, o.cx * W, o.cy * H);
    f.push(`[${cur}][ov${k}]overlay=x='${x}':y='${y}':eval=frame:eof_action=pass:enable='between(t,${n3(o.start)},${n3(o.start + L)})'[ob${k}]`);
    cur = `ob${k}`;
    if (o.kind === 'video' && o.hasAudio && !o.muted && (o.volume ?? 1) > 0) {
      f.push(`[${input}:a:0]${audioChain(L, o.volume ?? 1, 0, 0, o.start)}[om${k}]`);
      mixes.push(`[om${k}]`);
    }
    input++;
  });
  f.push(`[${cur}]format=${pixfmt}[outv]`);

  // ---- music and voice-over ----
  (job.audio || []).forEach((a, k) => {
    const len = Math.max(0.05, a.out - a.in);
    if (a.start >= total - 0.01 || !(a.volume > 0)) return;
    args.push('-ss', n3(a.in), '-t', n3(len), '-i', a.path);
    f.push(`[${input}:a:0]${audioChain(len, a.volume, a.fadeIn, a.fadeOut, a.start)}[m${k}]`);
    mixes.push(`[m${k}]`);
    input++;
  });
  if (mixes.length) {
    f.push(`[base_a]${mixes.join('')}amix=inputs=${mixes.length + 1}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.97:level=false[outa]`);
  } else {
    f.push('[base_a]anull[outa]');
  }

  args.push('-filter_complex', f.join(';'), '-map', '[outv]', '-map', '[outa]',
    ...encoderArgs(encoder, job.quality),
    '-r', String(fps), '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-max_muxing_queue_size', '4096', '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', job.output);
  return args;
}

module.exports = { buildExportArgs, encoderArgs };
