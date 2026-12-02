// Frame check (QA) + cover/thumbnail maker.
const fs = require('fs');
const path = require('path');
const { run, mediaDuration } = require('./util');
const llm = require('./llm');
const { getSettings } = require('./store');
const { defaultFont } = require('./render');

async function probe(file) {
  const r = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', file]);
  try { return JSON.parse(r.stdout).streams || []; } catch { return []; }
}

// Spots broken frames: black frames, frozen video, dead audio, wrong size/duration. Builds a 36-frame contact sheet.
async function frameCheck(file, { expectedDur, W, H, script, silentVoiceOk = false, dir }) {
  const issues = [], warnings = [];
  if (!fs.existsSync(file) || fs.statSync(file).size < 50000) return { ok: false, issues: ['file missing or too small'], warnings };
  const st = await probe(file);
  const v = st.find((s) => s.codec_type === 'video'), a = st.find((s) => s.codec_type === 'audio');
  if (!v) issues.push('no video stream'); if (!a) issues.push('no audio stream');
  if (v && (v.width !== W || v.height !== H)) issues.push(`wrong size ${v.width}x${v.height}`);
  const dur = await mediaDuration(file);
  if (expectedDur && Math.abs(dur - expectedDur) > 0.8) issues.push(`duration ${dur.toFixed(1)}s vs voice ${expectedDur.toFixed(1)}s`);
  const b = await run('ffmpeg', ['-v', 'info', '-i', file, '-vf', 'blackdetect=d=0.4:pix_th=0.08', '-an', '-f', 'null', '-']);
  const blacks = [...b.stderr.matchAll(/black_start:([\d.]+)/g)].map((m) => +m[1]);
  if (blacks.length) issues.push(`black frames at ${blacks.map((x) => x.toFixed(1) + 's').join(', ')}`);
  const f = await run('ffmpeg', ['-v', 'info', '-i', file, '-vf', 'freezedetect=n=0.0008:d=4', '-an', '-f', 'null', '-']);
  const freezes = [...f.stderr.matchAll(/freeze_start: ([\d.]+)/g)].map((m) => +m[1]);
  if (freezes.length) warnings.push(`frozen video at ${freezes.map((x) => x.toFixed(1) + 's').join(', ')}`);
  const s = await run('ffmpeg', ['-v', 'info', '-i', file, '-af', 'silencedetect=noise=-50dB:d=2.5', '-vn', '-f', 'null', '-']);
  const silences = [...s.stderr.matchAll(/silence_start: ([\d.]+)/g)].map((m) => +m[1]);
  if (silences.length) (silentVoiceOk ? warnings : issues).push(`silent audio at ${silences.map((x) => x.toFixed(1) + 's').join(', ')}`);
  // contact sheet (36 frames)
  const sheet = path.join(dir, 'contact-sheet.jpg');
  const step = Math.max(dur / 36, 0.1);
  await run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-vf', `fps=1/${step.toFixed(3)},scale=${W > H ? 240 : 135}:-2,tile=6x6:padding=4:color=0x1a1030`, '-frames:v', '1', '-q:v', '4', sheet]);
  // optional AI vision review (Gemini free tier can see images)
  let vision = null;
  if (getSettings().geminiKey && fs.existsSync(sheet)) {
    try {
      vision = await llm.ask('You are a strict video QA editor for YouTube Shorts.',
        `This is a 36-frame contact sheet of a rendered short. Script:\n${script}\n\nCheck for: unreadable/cut-off captions, broken or empty frames, glitches, text overlapping badly. Answer JSON {"ok":true|false,"issues":["..."]}. Minor style notes are not issues.`,
        { json: true, temperature: 0.2, images: [{ base64: fs.readFileSync(sheet).toString('base64'), mime: 'image/jpeg' }] });
      if (vision && vision.ok === false && vision.issues?.length) warnings.push(...vision.issues.map((x) => 'AI: ' + x));
    } catch {}
  }
  return { ok: issues.length === 0, issues, warnings, duration: dur, sheet: fs.existsSync(sheet) ? sheet : null, framesChecked: 36 };
}

// Cover: best frame + big title.
async function makeCover(videoFile, { title, at = 0.6, W, H, dir }) {
  const raw = path.join(dir, 'cover-raw.jpg');
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(at), '-i', videoFile, '-frames:v', '1', '-q:v', '2', raw]);
  const cw = W > H ? 1280 : 720, chh = W > H ? 720 : 1280;
  const font = defaultFont(title);
  const size = Math.round(cw * (W > H ? 0.075 : 0.1));
  const words = String(title).replace(/#\S+/g, '').replace(/[{}\\]/g, '').trim().split(/\s+/);
  const lines = []; let cur = '';
  for (const w of words) { if ((cur + ' ' + w).trim().length > (W > H ? 22 : 14)) { lines.push(cur.trim()); cur = w; } else cur += ' ' + w; }
  if (cur.trim()) lines.push(cur.trim());
  const ass = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${cw}\nPlayResY: ${chh}\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: T,${font},${size},&H0000E6FF,&H00FFFFFF,&H00000000,&HA0000000,-1,0,0,0,100,100,0,0,1,${Math.round(size * 0.12)},${Math.round(size * 0.08)},5,40,40,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:05.00,T,,0,0,0,,${lines.slice(0, 4).join('\\N')}\n`;
  fs.writeFileSync(path.join(dir, 'cover.ass'), ass);
  const out = path.join(dir, 'cover.jpg');
  const r = await run('ffmpeg', ['-y', '-v', 'error', '-i', 'cover-raw.jpg', '-vf', `scale=${cw}:${chh}:force_original_aspect_ratio=increase,crop=${cw}:${chh},eq=brightness=-0.08,ass=cover.ass`, '-frames:v', '1', '-q:v', '2', 'cover.jpg'], { cwd: dir });
  fs.rmSync(raw, { force: true }); fs.rmSync(path.join(dir, 'cover.ass'), { force: true });
  return r.code === 0 ? out : null;
}

module.exports = { frameCheck, makeCover };
