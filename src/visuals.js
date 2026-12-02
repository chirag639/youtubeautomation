// Free visuals: Pexels stock (free key) / Pollinations AI images (no key) / generated motion-graphics (offline).
const fs = require('fs');
const { getSettings } = require('./store');

async function fetchTimeout(url, opts = {}, ms = 60000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}
async function download(url, out, headers = {}) {
  const r = await fetchTimeout(url, { headers }, 90000);
  if (!r.ok) throw new Error('download ' + r.status);
  fs.writeFileSync(out, Buffer.from(await r.arrayBuffer()));
  if (fs.statSync(out).size < 3000) throw new Error('file too small');
  return out;
}

async function pexelsVideo(query, out, portrait) {
  const key = getSettings().pexelsKey; if (!key) return null;
  const r = await fetchTimeout(`https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=${portrait ? 'portrait' : 'landscape'}&per_page=8&size=medium`, { headers: { authorization: key } });
  const d = await r.json();
  const vids = (d.videos || []).filter((v) => v.duration >= 3);
  if (!vids.length) return null;
  const v = vids[Math.floor(Math.random() * Math.min(4, vids.length))];
  const files = v.video_files.filter((f) => f.file_type === 'video/mp4' && f.width && f.width <= 1440).sort((a, b) => b.width - a.width);
  if (!files.length) return null;
  await download(files[0].link, out);
  return { type: 'video', file: out, credit: `Pexels / ${v.user?.name || ''}` };
}
async function pexelsPhoto(query, out, portrait) {
  const key = getSettings().pexelsKey; if (!key) return null;
  const r = await fetchTimeout(`https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&orientation=${portrait ? 'portrait' : 'landscape'}&per_page=8`, { headers: { authorization: key } });
  const d = await r.json();
  const p = (d.photos || [])[Math.floor(Math.random() * Math.min(5, (d.photos || []).length))];
  if (!p) return null;
  await download(p.src.large2x || p.src.large, out);
  return { type: 'image', file: out, credit: `Pexels / ${p.photographer}` };
}
async function pollinations(prompt, out, w, h) {
  const seed = Math.floor(Math.random() * 1e6);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt + ', cinematic, high detail, vibrant, no text')}?width=${w}&height=${h}&nologo=true&seed=${seed}&model=flux`;
  await download(url, out);
  return { type: 'image', file: out, credit: 'AI image (Pollinations)' };
}

// style decides the source. Generated styles return {type:'generated'} — render.js draws them.
async function getVisual(style, scene, base, { portrait = true } = {}) {
  const w = portrait ? 720 : 1280, h = portrait ? 1280 : 720;
  const q = scene.search || scene.visual || scene.text;
  const tries = [];
  if (style === 'stock') tries.push(() => pexelsVideo(q, base + '.mp4', portrait), () => pexelsPhoto(q, base + '.jpg', portrait), () => pollinations(scene.visual || q, base + '.jpg', w, h));
  if (style === 'aiimage') tries.push(() => pollinations(scene.visual || q, base + '.jpg', w, h), () => pexelsPhoto(q, base + '.jpg', portrait));
  for (const t of tries) { try { const r = await t(); if (r) return r; } catch {} }
  return { type: 'generated' };
}

module.exports = { getVisual };
