// Builds the FFmpeg command for the whole project.
// © 2026 DPGCore. All rights reserved.
'use strict';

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

/**
 * job = {
 *   output, width, height, fps, fit: 'fit'|'fill', quality: 'best'|'good'|'fast',
 *   video: [{ path, in, out, hasAudio, muted, volume, image, orient }], // played one after another (photos: image=true)
 *   audio: [{ path, start, in, out, volume, fadeIn, fadeOut }],       // music + voice, placed at "start"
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

  job.video.forEach((c, i) => {
    const dur = Math.max(0.05, c.out - c.in);
    total += dur;
    const gif = c.image && /\.gif$/i.test(c.path);
    if (gif) args.push('-i', c.path);                       // GIF: first frame is held (tpad below)
    else if (c.image) args.push('-f', 'image2', '-loop', '1', '-framerate', String(fps), '-t', n3(dur), '-i', c.path);
    else args.push('-ss', n3(c.in), '-t', n3(dur), '-i', c.path);
    // FFmpeg 6.1+ already turns phone photos upright from their EXIF data, like photo viewers do.
    const orient = gif ? `trim=end_frame=1,tpad=stop_mode=clone:stop_duration=${n3(dur + 1)},` : '';
    const scale = fit === 'fill'
      ? `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${H}`
      : `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`;
    f.push(`[${input}:v:0]${orient}${scale},setsar=1,fps=${fps},format=${pixfmt},trim=duration=${n3(dur)},setpts=PTS-STARTPTS[v${i}]`);
    const vol = typeof c.volume === 'number' ? c.volume : 1;
    if (c.hasAudio && !c.image && !c.muted && vol > 0) {
      const fd = Math.min(0.02, dur / 4);
      f.push(`[${input}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol.toFixed(3)},apad,atrim=duration=${n3(dur)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${n3(fd)},afade=t=out:st=${n3(dur - fd)}:d=${n3(fd)}[a${i}]`);
    } else {
      f.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${n3(dur)},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
    }
    concatIn += `[v${i}][a${i}]`;
    input++;
  });
  const vOnlyAudio = (job.audio || []).length ? '[base]' : '[outa]';
  f.push(`${concatIn}concat=n=${job.video.length}:v=1:a=1[outv]${vOnlyAudio}`);

  const mixes = [];
  (job.audio || []).forEach((a, k) => {
    const len = Math.max(0.05, a.out - a.in);
    if (a.start >= total - 0.01 || !(a.volume > 0)) return;
    args.push('-ss', n3(a.in), '-t', n3(len), '-i', a.path);
    const chain = [`aresample=48000`, `aformat=sample_fmts=fltp:channel_layouts=stereo`, `atrim=duration=${n3(len)}`, `asetpts=PTS-STARTPTS`,
      `volume=${(a.volume).toFixed(3)}`];
    const fi = Math.min(a.fadeIn || 0, len / 2), fo = Math.min(a.fadeOut || 0, len / 2);
    if (fi > 0) chain.push(`afade=t=in:st=0:d=${n3(fi)}`);
    if (fo > 0) chain.push(`afade=t=out:st=${n3(len - fo)}:d=${n3(fo)}`);
    const ms = Math.round(Math.max(0, a.start) * 1000);
    if (ms > 0) chain.push(`adelay=delays=${ms}:all=1`);
    f.push(`[${input}:a:0]${chain.join(',')}[m${k}]`);
    mixes.push(`[m${k}]`);
    input++;
  });
  if ((job.audio || []).length) {
    if (mixes.length) {
      f.push(`[base]${mixes.join('')}amix=inputs=${mixes.length + 1}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.97:level=false[outa]`);
    } else {
      f.push(`[base]anull[outa]`);
    }
  }

  args.push('-filter_complex', f.join(';'), '-map', '[outv]', '-map', '[outa]',
    ...encoderArgs(encoder, job.quality),
    '-r', String(fps), '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-max_muxing_queue_size', '4096', '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', job.output);
  return args;
}

module.exports = { buildExportArgs, encoderArgs };
