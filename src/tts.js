// Free voice: Microsoft Edge neural voices (edge-tts) -> Google Translate TTS -> espeak -> silent placeholder.
const fs = require('fs');
const path = require('path');
const { run, mediaDuration, sleep } = require('./util');

let engine = null; // { kind, cmd, args }
async function detect() {
  if (engine) return engine;
  const tries = [
    ['edge-tts', []], ['python', ['-m', 'edge_tts']], ['python3', ['-m', 'edge_tts']], ['py', ['-m', 'edge_tts']],
  ];
  for (const [cmd, pre] of tries) {
    const r = await run(cmd, [...pre, '--help']);
    if (r.code === 0 && /voice/i.test(r.stdout + r.stderr)) return (engine = { kind: 'edge', cmd, pre });
  }
  engine = { kind: 'gtts' }; // tried at runtime; falls back further if offline
  return engine;
}

const VOICES = [
  { id: 'hi-IN-MadhurNeural', label: 'Hindi – Madhur (male)' },
  { id: 'hi-IN-SwaraNeural', label: 'Hindi – Swara (female)' },
  { id: 'en-IN-PrabhatNeural', label: 'English India – Prabhat (male)' },
  { id: 'en-IN-NeerjaNeural', label: 'English India – Neerja (female)' },
  { id: 'en-US-AndrewNeural', label: 'English US – Andrew (male)' },
  { id: 'en-US-AvaNeural', label: 'English US – Ava (female)' },
  { id: 'en-US-GuyNeural', label: 'English US – Guy (male)' },
  { id: 'en-GB-RyanNeural', label: 'English UK – Ryan (male)' },
  { id: 'ur-IN-SalmanNeural', label: 'Urdu – Salman (male)' },
  { id: 'mr-IN-ManoharNeural', label: 'Marathi – Manohar (male)' },
  { id: 'pa-IN-OjasNeural', label: 'Punjabi – Ojas (male)' },
  { id: 'ta-IN-ValluvarNeural', label: 'Tamil – Valluvar (male)' },
  { id: 'te-IN-MohanNeural', label: 'Telugu – Mohan (male)' },
  { id: 'bn-IN-BashkarNeural', label: 'Bengali – Bashkar (male)' },
  { id: 'gu-IN-NiranjanNeural', label: 'Gujarati – Niranjan (male)' },
  { id: 'es-ES-AlvaroNeural', label: 'Spanish – Alvaro (male)' },
  { id: 'ar-SA-HamedNeural', label: 'Arabic – Hamed (male)' },
];

async function toWav(src, dst) {
  // normalise + trim silence at both ends so cuts feel snappy
  const r = await run('ffmpeg', ['-y', '-v', 'error', '-i', src, '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,apad=pad_dur=0.12', '-ar', '44100', '-ac', '1', dst]);
  return r.code === 0;
}

async function edge(text, out, voice, rate) {
  const e = await detect();
  if (e.kind !== 'edge') return false;
  const mp3 = out + '.mp3';
  const r = await run(e.cmd, [...e.pre, '--voice', voice, `--rate=${rate || '+0%'}`, '--text', text, '--write-media', mp3]);
  if (r.code !== 0 || !fs.existsSync(mp3) || fs.statSync(mp3).size < 500) return false;
  const ok = await toWav(mp3, out); fs.rmSync(mp3, { force: true });
  return ok;
}

async function gtts(text, out, lang) {
  const chunks = []; let cur = '';
  for (const w of text.split(/\s+/)) { if ((cur + ' ' + w).length > 180) { chunks.push(cur); cur = w; } else cur = (cur ? cur + ' ' : '') + w; }
  if (cur) chunks.push(cur);
  const parts = [];
  try {
    for (let i = 0; i < chunks.length; i++) {
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${lang}&q=${encodeURIComponent(chunks[i])}`;
      const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
      if (!r.ok) return false;
      const f = `${out}.g${i}.mp3`; fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); parts.push(f);
      await sleep(150);
    }
  } catch { parts.forEach((p) => fs.rmSync(p, { force: true })); return false; }
  const list = out + '.txt';
  fs.writeFileSync(list, parts.map((p) => `file '${path.resolve(p).replace(/'/g, "'\\''")}'`).join('\n'));
  const joined = out + '.join.mp3';
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', joined]);
  const ok = fs.existsSync(joined) && (await toWav(joined, out));
  [...parts, list, joined].forEach((p) => fs.rmSync(p, { force: true }));
  return ok;
}

async function espeak(text, out, lang) {
  for (const cmd of ['espeak-ng', 'espeak']) {
    const raw = out + '.raw.wav';
    const r = await run(cmd, ['-v', lang, '-s', '165', '-w', raw, text]);
    if (r.code === 0 && fs.existsSync(raw)) { const ok = await toWav(raw, out); fs.rmSync(raw, { force: true }); if (ok) return true; }
  }
  return false;
}

async function silent(text, out) {
  const dur = Math.max(1.6, text.split(/\s+/).length / 2.7);
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=mono`, '-t', dur.toFixed(2), out]);
  return true;
}

// Returns { file, duration, engine }
async function synth(text, out, { voice = 'hi-IN-MadhurNeural', rate = '+8%' } = {}) {
  const lang = voice.split('-')[0] || 'hi';
  if (await edge(text, out, voice, rate)) return { file: out, duration: await mediaDuration(out), engine: 'edge-tts' };
  if (await gtts(text, out, lang)) return { file: out, duration: await mediaDuration(out), engine: 'google-tts' };
  if (await espeak(text, out, lang)) return { file: out, duration: await mediaDuration(out), engine: 'espeak' };
  await silent(text, out);
  return { file: out, duration: await mediaDuration(out), engine: 'silent' };
}

module.exports = { synth, detect, VOICES };
