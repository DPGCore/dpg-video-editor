'use strict';
// Build the ffmpeg command for the whole timeline.
function buildExportArgs(job) {
  const { clips, width: W, height: H, fps, fit, quality, output } = job;
  const args = ['-hide_banner', '-y'];
  const filters = [];
  let concatIn = '';
  clips.forEach((c, i) => {
    const dur = Math.max(0.05, c.out - c.in);
    args.push('-ss', c.in.toFixed(3), '-t', dur.toFixed(3), '-i', c.path);
    const scale = fit === 'fill'
      ? `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`
      : `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`;
    filters.push(`[${i}:v:0]${scale},setsar=1,fps=${fps},format=yuv420p,trim=duration=${dur.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`);
    if (c.hasAudio && !c.muted) {
      const vol = typeof c.volume === 'number' ? c.volume : 1;
      filters.push(`[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol.toFixed(2)},apad,atrim=duration=${dur.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`);
    } else {
      filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${dur.toFixed(3)},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
    }
    concatIn += `[v${i}][a${i}]`;
  });
  filters.push(`${concatIn}concat=n=${clips.length}:v=1:a=1[outv][outa]`);
  const q = { high: ['medium', '18'], normal: ['veryfast', '21'], fast: ['ultrafast', '24'] }[quality] || ['veryfast', '21'];
  args.push('-filter_complex', filters.join(';'), '-map', '[outv]', '-map', '[outa]',
    '-c:v', 'libx264', '-preset', q[0], '-crf', q[1], '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output);
  return args;
}

module.exports = { buildExportArgs };
