// FFmpeg renderer: scenes -> motion background clips -> ASS captions/graphics -> voice + music mix -> MP4.
const fs = require('fs');
const path = require('path');
const { run, mediaDuration } = require('./util');

const PALETTES = {
  neon: [['0x0b0221', '0x3a0ca3', '0xf72585'], ['0x050816', '0x240046', '0x7b2cbf'], ['0x03071e', '0x370617', '0xd00000'], ['0x001219', '0x005f73', '0x0a9396']],
  boxworld: [['0xff6b35', '0xf7c59f', '0xffd23f'], ['0x06d6a0', '0x118ab2', '0x073b4c'], ['0xef476f', '0xffd166', '0xff9f1c'], ['0x8338ec', '0x3a86ff', '0x00f5d4'], ['0xffbe0b', '0xfb5607', '0xff006e']],
  chapters: [['0x0d1b2a', '0x1b263b', '0x415a77'], ['0x10002b', '0x240046', '0x3c096c'], ['0x081c15', '0x1b4332', '0x2d6a4f']],
};
const ACCENT = { neon: ['#f72585', '#4cc9f0', '#b5179e', '#7df9ff'], boxworld: ['#ffd23f', '#06d6a0', '#ef476f', '#3a86ff'], chapters: ['#ffd166', '#90e0ef', '#f4a261'], stock: ['#ffd23f', '#4cc9f0'], aiimage: ['#ffd23f', '#f72585'] };

function assColor(hex, alpha = 0) { const h = hex.replace('#', ''); return `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase(); }
const esc = (s) => String(s || '').replace(/[{}\\]/g, '').replace(/\r?\n/g, ' ').trim();
function ts(sec) { sec = Math.max(0, sec); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = (sec % 60); return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`; }
const hasDeva = (s) => /[\u0900-\u097F]/.test(s);

function defaultFont(text) {
  const deva = hasDeva(text);
  if (process.platform === 'win32') return deva ? 'Nirmala UI' : 'Arial Black';
  if (process.platform === 'darwin') return deva ? 'Kohinoor Devanagari' : 'Arial Black';
  return deva ? 'Noto Sans Devanagari' : 'DejaVu Sans';
}

function chunkWords(text, maxWords = 3, maxChars = 18) {
  const words = esc(text).split(/\s+/).filter(Boolean); const out = []; let cur = [];
  for (const w of words) { if (cur.length >= maxWords || (cur.join(' ') + ' ' + w).length > maxChars) { if (cur.length) out.push(cur.join(' ')); cur = [w]; } else cur.push(w); }
  if (cur.length) out.push(cur.join(' '));
  return out;
}

/* ---------- 1. background clip per scene ---------- */
async function sceneClip(scene, i, dur, opt, out) {
  const { W, H, style } = opt; const fr = 30; const frames = Math.max(1, Math.ceil(dur * fr));
  const enc = ['-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(fr), '-frames:v', String(frames), out];
  const v = scene.visualFile;
  let r;
  if (v && v.type === 'video') {
    r = await run('ffmpeg', ['-y', '-v', 'error', '-stream_loop', '-1', '-i', v.file, '-t', dur.toFixed(3), '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fr},eq=brightness=-0.06:saturation=1.15`, ...enc]);
  } else if (v && v.type === 'image') {
    const zin = i % 2 === 0;
    const z = zin ? `min(1+0.18*on/${frames},1.18)` : `1.18-0.18*on/${frames}`;
    r = await run('ffmpeg', ['-y', '-v', 'error', '-i', v.file, '-vf', `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${fr},setsar=1,eq=brightness=-0.05:saturation=1.15`, ...enc]);
  }
  if (!r || r.code !== 0) {
    const pal = PALETTES[style] || PALETTES.neon; const p = pal[i % pal.length];
    r = await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `gradients=s=${W}x${H}:c0=${p[0]}:c1=${p[1]}:c2=${p[2]}:n=3:speed=0.012:r=${fr}:d=${(dur + 0.5).toFixed(2)}`, '-vf', `noise=alls=5:allf=t,setsar=1`, ...enc]);
  }
  if (r.code !== 0) throw new Error('scene render failed: ' + r.stderr.slice(-400));
  return out;
}

/* ---------- 2. ASS: captions + motion graphics ---------- */
function buildASS(scenes, opt) {
  const { W, H, style, title, font } = opt; const portrait = H > W;
  const acc = ACCENT[style] || ACCENT.neon;
  const capSize = Math.round(W * (portrait ? 0.085 : 0.05));
  const bigSize = Math.round(W * (portrait ? 0.13 : 0.075));
  const generated = (sc) => !sc.visualFile || sc.visualFile.type === 'generated';
  const styles = [
    `Style: Cap,${font},${capSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,${Math.round(capSize * 0.12)},${Math.round(capSize * 0.06)},2,40,40,${Math.round(H * (portrait ? 0.24 : 0.1))},1`,
    `Style: Hook,${font},${Math.round(capSize * 0.82)},&H0000E6FF,&H00FFFFFF,&H00000000,&HD0000000,-1,0,0,0,100,100,0,0,3,${Math.round(capSize * 0.28)},0,8,50,50,${Math.round(H * 0.08)},1`,
    `Style: Big,${font},${bigSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${Math.round(bigSize * 0.08)},${Math.round(bigSize * 0.08)},5,60,60,0,1`,
    `Style: Card,${font},${bigSize},&H00111111,&H00FFFFFF,${assColor(acc[0])},&H00000000,-1,0,0,0,100,100,0,0,3,${Math.round(bigSize * 0.3)},0,5,60,60,0,1`,
    `Style: Small,${font},${Math.round(capSize * 0.55)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,2,0,1,3,0,7,40,40,40,1`,
    `Style: Shape,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
  ];
  const ev = [];
  const add = (layer, s, e, st, txt) => ev.push(`Dialogue: ${layer},${ts(s)},${ts(e)},${st},,0,0,0,,${txt}`);
  let t = 0; const total = scenes.reduce((a, s) => a + s.dur, 0);

  // progress bar (whole video)
  add(9, 0, total, 'Shape', `{\\an7\\pos(0,${H - 10})\\c${assColor(acc[0])}\\fscx0\\t(0,${Math.round(total * 1000)},\\fscx100)\\p1}m 0 0 l ${W} 0 ${W} 10 0 10{\\p0}`);

  scenes.forEach((sc, i) => {
    const s = t, e = t + sc.dur; t = e;
    const a = acc[i % acc.length];
    // hook title on the first scene
    if (i === 0 && title) add(8, s, Math.min(e, s + 3.2), 'Hook', `{\\fad(120,200)\\fscx70\\fscy70\\t(0,160,\\fscx104\\fscy104)\\t(160,260,\\fscx100\\fscy100)}${esc(title).slice(0, 60)}`);

    // style graphics
    if (style === 'boxworld' || (generated(sc) && style !== 'neon' && style !== 'chapters')) {
      for (let k = 0; k < 4; k++) {
        const sz = Math.round(W * (0.08 + 0.05 * ((i + k) % 3))); const x1 = Math.round((W * ((k * 37 + i * 23) % 100)) / 100); const y1 = Math.round(H * (0.15 + 0.7 * (((k * 53 + i * 31) % 100) / 100)));
        const col = acc[(i + k) % acc.length];
        add(1, s, e, 'Shape', `{\\an7\\move(${x1},${y1},${x1 + (k % 2 ? 40 : -40)},${y1 - 60})\\c${assColor(col)}\\alpha&H70&\\blur2\\frz${(k * 17) % 45}\\t(\\frz${(k * 17) % 45 + 25})\\p1}m 0 0 l ${sz} 0 ${sz} ${sz} 0 ${sz}{\\p0}`);
      }
    }
    if (style === 'neon') {
      const m = Math.round(W * 0.04);
      add(1, s, e, 'Shape', `{\\an7\\pos(${m},${m})\\1a&HFF&\\3c${assColor(a)}\\bord6\\blur10\\t(0,${Math.round(sc.dur * 500)},\\blur3)\\t(${Math.round(sc.dur * 500)},${Math.round(sc.dur * 1000)},\\blur10)\\p1}m 0 0 l ${W - 2 * m} 0 ${W - 2 * m} ${H - 2 * m} 0 ${H - 2 * m}{\\p0}`);
      add(1, s, e, 'Shape', `{\\an7\\pos(${m * 2},${Math.round(H * 0.5)})\\c${assColor(a)}\\blur6\\alpha&H40&\\fscx0\\t(0,400,\\fscx100)\\p1}m 0 0 l ${W - 4 * m} 0 ${W - 4 * m} 4 0 4{\\p0}`);
    }
    if (style === 'chapters') {
      add(7, s, e, 'Small', `{\\fad(150,0)\\c${assColor(a)}}PART ${String(i + 1).padStart(2, '0')} / ${String(scenes.length).padStart(2, '0')}`);
      add(1, s, e, 'Shape', `{\\an7\\pos(40,${Math.round(H * 0.075)})\\c${assColor(a)}\\fscx0\\t(0,300,\\fscx100)\\p1}m 0 0 l ${Math.round(W * 0.3)} 0 ${Math.round(W * 0.3)} 6 0 6{\\p0}`);
    }
    // centre keyword card when there is no real picture
    if (generated(sc) && sc.keyword) {
      const kw = esc(sc.keyword).slice(0, 28);
      const st = style === 'boxworld' ? 'Card' : 'Big';
      const col = style === 'boxworld' ? '' : style === 'neon' ? `\\c&HFFFFFF&\\3c${assColor(a)}\\bord5\\blur4` : `\\c${assColor(a)}`;
      add(5, s + 0.05, e, st, `{\\pos(${W / 2},${Math.round(H * (portrait ? 0.42 : 0.4))})${col}\\fad(80,120)\\fscx40\\fscy40\\t(0,170,\\fscx108\\fscy108)\\t(170,260,\\fscx100\\fscy100)}${kw}`);
    }
    // captions: 2-3 words at a time, timed by character length
    const chunks = chunkWords(sc.text, hasDeva(sc.text) ? 3 : 3, hasDeva(sc.text) ? 16 : 18);
    const totalChars = chunks.reduce((n, c) => n + c.length + 2, 0) || 1;
    let ct = s; const emph = (sc.emphasis || []).map((w) => w.toLowerCase());
    chunks.forEach((c, k) => {
      const d = sc.dur * ((c.length + 2) / totalChars); const ce = k === chunks.length - 1 ? e : ct + d;
      const txt = c.split(' ').map((w) => (emph.includes(w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')) || /\d/.test(w) ? `{\\c${assColor(acc[0])}}${w}{\\c&HFFFFFF&}` : w)).join(' ');
      add(6, ct, ce, 'Cap', `{\\fscx82\\fscy82\\t(0,90,\\fscx104\\fscy104)\\t(90,150,\\fscx100\\fscy100)}${txt}`);
      ct = ce;
    });
  });

  return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n${styles.join('\n')}\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${ev.join('\n')}\n`;
}

/* ---------- 3. full render ---------- */
// scenes: [{text, keyword, emphasis, audio (wav), visualFile}], opt: {dir, format, style, title, musicFile, font}
async function render(scenes, opt) {
  const portrait = opt.format !== 'long';
  const W = portrait ? 720 : 1280, H = portrait ? 1280 : 720;
  const dir = opt.dir; const work = path.join(dir, 'work'); fs.mkdirSync(work, { recursive: true });
  const font = opt.font || defaultFont(scenes.map((s) => s.text).join(' '));
  // durations from voice
  for (const sc of scenes) sc.dur = Math.max(1.2, (await mediaDuration(sc.audio)) || 2);
  // voice track
  const alist = path.join(work, 'audio.txt');
  fs.writeFileSync(alist, scenes.map((s) => `file '${path.resolve(s.audio).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  let r = await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', alist, '-ar', '44100', '-ac', '1', path.join(work, 'voice.wav')]);
  if (r.code !== 0) throw new Error('voice concat: ' + r.stderr.slice(-300));
  // background clips
  const segs = [];
  for (let i = 0; i < scenes.length; i++) {
    if (opt.onProgress) opt.onProgress(`scene ${i + 1}/${scenes.length}`);
    segs.push(await sceneClip(scenes[i], i, scenes[i].dur, { W, H, style: opt.style }, path.join(work, `seg${String(i).padStart(3, '0')}.mp4`)));
  }
  const vlist = path.join(work, 'video.txt');
  fs.writeFileSync(vlist, segs.map((s) => `file '${path.basename(s)}'`).join('\n'));
  r = await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', 'video.txt', '-c', 'copy', 'bg.mp4'], { cwd: work });
  if (r.code !== 0) throw new Error('video concat: ' + r.stderr.slice(-300));
  // captions & graphics
  fs.writeFileSync(path.join(work, 'subs.ass'), buildASS(scenes, { W, H, style: opt.style, title: opt.title, font }));
  // mix
  const total = scenes.reduce((a, s) => a + s.dur, 0);
  const args = ['-y', '-v', 'error', '-i', 'bg.mp4', '-i', 'voice.wav'];
  let fc = `[0:v]ass=subs.ass,format=yuv420p[v];`;
  if (opt.musicFile === 'generated') {
    args.push('-f', 'lavfi', '-t', total.toFixed(2), '-i', `aevalsrc='0.05*sin(2*PI*110*t)*(0.6+0.4*sin(2*PI*0.2*t))+0.035*sin(2*PI*164.81*t)*(0.6+0.4*sin(2*PI*0.27*t))+0.03*sin(2*PI*220*t)+0.02*sin(2*PI*329.63*t)*(0.5+0.5*sin(2*PI*2*t))':s=44100`);
  } else if (opt.musicFile) args.push('-stream_loop', '-1', '-i', path.resolve(opt.musicFile));
  if (opt.musicFile) {
    fc += `[2:a]volume=${opt.musicFile === 'generated' ? 0.9 : 0.16},afade=t=in:d=1,afade=t=out:st=${Math.max(0, total - 1.5).toFixed(2)}:d=1.5,aformat=channel_layouts=stereo[m];[1:a]aformat=channel_layouts=stereo,asplit[v1][v2];[m][v2]sidechaincompress=threshold=0.04:ratio=6:attack=20:release=300[md];[v1][md]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[a]`;
  } else fc += `[1:a]aformat=channel_layouts=stereo,loudnorm=I=-14:TP=-1.5:LRA=11[a]`;
  args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]', '-t', total.toFixed(2), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-movflags', '+faststart', path.resolve(opt.out));
  r = await run('ffmpeg', args, { cwd: work });
  if (r.code !== 0) throw new Error('final render: ' + r.stderr.slice(-500));
  return { file: opt.out, duration: total, W, H, scenes: scenes.map((s) => s.dur) };
}

module.exports = { render, defaultFont, buildASS };
