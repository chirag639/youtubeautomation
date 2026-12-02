// YT Automation Office — zero-dependency Node.js server.  Start:  node server.js   →  http://localhost:3000
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./src/store');
const llm = require('./src/llm');
const yt = require('./src/youtube');
const tg = require('./src/telegram');
const tts = require('./src/tts');
const P = require('./src/pipeline');
const A = require('./src/agents');
const { hasCmd } = require('./src/util');

const PORT = Number(process.env.PORT || 3000);
const PUB = path.join(__dirname, 'public');
const SECRET = (() => { const f = path.join(store.DATA, '.secret'); if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex')); return fs.readFileSync(f, 'utf8'); })();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' };

/* ---------- auth: admin sees everything, a client password sees only that channel ---------- */
const sign = (v) => v + '.' + crypto.createHmac('sha256', SECRET).update(v).digest('hex').slice(0, 32);
const unsign = (s) => { const i = String(s || '').lastIndexOf('.'); if (i < 0) return null; const v = s.slice(0, i); return sign(v) === s ? v : null; };
function role(req) {
  if (!store.getSettings().adminPassword) return 'admin';
  const ck = Object.fromEntries(String(req.headers.cookie || '').split(';').map((x) => x.trim().split('=')).filter((x) => x[0]));
  return unsign(decodeURIComponent(ck.yto || ''));
}
const canSee = (r, cid) => r === 'admin' || r === 'client:' + cid;

/* ---------- helpers ---------- */
function send(res, code, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'content-type': isObj ? 'application/json' : 'text/plain; charset=utf-8', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
function readBody(req) {
  return new Promise((resolve) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 2e6) req.destroy(); }); req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({}); } }); });
}
function serveFile(req, res, file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'not found');
  const size = fs.statSync(file).size; const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  if (range) {
    const [s, e] = range.replace(/bytes=/, '').split('-'); const start = parseInt(s, 10) || 0; const end = e ? parseInt(e, 10) : size - 1;
    res.writeHead(206, { 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1, 'content-type': type });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-length': size, 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': type.startsWith('text/html') ? 'no-cache' : 'max-age=60' });
  fs.createReadStream(file).pipe(res);
}

/* ---------- system health for the status pills ---------- */
let sys = { ffmpeg: false, tts: 'checking' };
(async () => { sys.ffmpeg = await hasCmd('ffmpeg'); sys.tts = (await tts.detect()).kind === 'edge' ? 'edge-tts' : 'fallback'; })();

function pills(cid) {
  const s = store.getSettings(); const st = cid ? store.getState(cid) : {};
  const t = tg.status();
  return [
    { id: 'browser', label: 'Browser research', ok: !!st.researchSource && st.researchSource !== 'AI trend ideas', note: st.researchSource || 'not run yet' },
    { id: 'ytapi', label: 'YouTube API', ok: !!s.youtubeApiKey || (cid && yt.isConnected(cid)), note: s.youtubeApiKey ? 'key set' : 'no key (browser mode)' },
    { id: 'ytlogin', label: 'YouTube login', ok: !!(cid && yt.isConnected(cid)), note: st.youtube?.channelTitle || 'not connected' },
    { id: 'telegram', label: 'Telegram', ok: t.ok, note: t.enabled ? (t.ok ? 'connected' : t.error || 'connecting') : 'not set' },
    { id: 'llm', label: 'AI: ' + llm.activeProvider(), ok: llm.activeProvider() !== 'demo', note: llm.activeProvider() === 'demo' ? 'demo mode – add free Gemini key' : 'ready' },
    { id: 'ffmpeg', label: 'FFmpeg', ok: sys.ffmpeg, note: sys.ffmpeg ? 'ready' : 'install ffmpeg' },
    { id: 'voice', label: 'Voice: ' + sys.tts, ok: sys.tts === 'edge-tts', note: sys.tts === 'edge-tts' ? 'neural voices' : 'pip install edge-tts' },
  ];
}

function overview(cid) {
  const c = store.getClient(cid); if (!c) return null;
  const st = store.getState(cid);
  const vids = store.listVideos(cid);
  return {
    client: c, busy: P.busy[cid] || null, slots: P.nextSlots(c), pills: pills(cid),
    state: { nodes: st.nodes, outliers: st.outliers, hookBank: st.hookBank.slice(0, 120), hookCount: st.hookBank.length, contentMap: { proven: st.contentMap.proven.slice(-60), made: st.contentMap.made.slice(-60), provenCount: st.contentMap.proven.length + st.outliers.length, madeCount: st.contentMap.made.length }, lessons: st.lessons, counters: st.counters, youtube: st.youtube ? { channelTitle: st.youtube.channelTitle, subs: st.youtube.subs, thumb: st.youtube.thumb, connected: !!st.youtube.refresh_token } : null, pendingReplies: st.pendingReplies, researchSource: st.researchSource, lastResearchAt: st.lastResearchAt },
    videos: vids.slice(0, 60), logs: store.getLogs(cid).slice(-150),
    stats: { total: vids.length, posted: vids.filter((v) => v.youtubeId).length, waiting: vids.filter((v) => v.status === 'waiting_approval').length, manual: vids.filter((v) => v.status === 'ready_manual').length, today: vids.filter((v) => Date.now() - v.createdAt < 864e5 && !['skipped', 'failed'].includes(v.status)).length },
  };
}

/* ---------- SSE ---------- */
const sseClients = new Set();
store.bus.on('evt', (e) => {
  const data = `data: ${JSON.stringify(e.type === 'video' ? { type: 'video', clientId: e.clientId, id: e.video.id, status: e.video.status } : e)}\n\n`;
  for (const c of sseClients) if (!e.clientId || canSee(c.role, e.clientId)) c.res.write(data);
});
setInterval(() => { for (const c of sseClients) c.res.write(': ping\n\n'); }, 25000);

/* ---------- routes ---------- */
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'); const p = u.pathname; const m = req.method;
    const r = role(req);

    if (p === '/api/login' && m === 'POST') {
      const { password } = await readBody(req); const s = store.getSettings();
      let who = null;
      if (s.adminPassword && password === s.adminPassword) who = 'admin';
      else { const c = store.listClients().find((x) => x.clientPassword && x.clientPassword === password); if (c) who = 'client:' + c.id; }
      if (!who) return send(res, 401, { error: 'Wrong password' });
      return send(res, 200, { ok: true, role: who }, { 'set-cookie': `yto=${encodeURIComponent(sign(who))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}` });
    }
    if (p === '/api/logout') return send(res, 200, { ok: true }, { 'set-cookie': 'yto=; Path=/; Max-Age=0' });

    // OAuth callback must be reachable from Google redirect
    if (p === '/oauth/callback') {
      const cid = u.searchParams.get('state'); const code = u.searchParams.get('code');
      if (!code) return send(res, 400, 'OAuth cancelled: ' + (u.searchParams.get('error') || ''));
      try { const ch = await yt.exchangeCode(cid, code); store.log(cid, 'YouTube', `Connected channel: ${ch?.snippet?.title || 'ok'}`); res.writeHead(302, { location: '/?client=' + cid + '&connected=1' }); return res.end(); }
      catch (e) { return send(res, 500, 'OAuth error: ' + e.message); }
    }

    if (!p.startsWith('/api') && !p.startsWith('/files') && !p.startsWith('/oauth')) {
      const f = path.join(PUB, p === '/' ? 'index.html' : path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
      if (!f.startsWith(PUB)) return send(res, 403, 'no');
      return serveFile(req, res, fs.existsSync(f) ? f : path.join(PUB, 'index.html'));
    }

    if (!r) return send(res, 401, { error: 'login required' });
    const admin = r === 'admin';

    if (p === '/api/me') return send(res, 200, { role: r, brand: store.getSettings().brandName, needsLogin: !!store.getSettings().adminPassword, voices: tts.VOICES });

    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      const c = { res, role: r }; sseClients.add(c); req.on('close', () => sseClients.delete(c)); return;
    }

    if (p === '/api/clients' && m === 'GET') {
      const list = store.listClients().filter((c) => canSee(r, c.id)).map((c) => { const st = store.getState(c.id); const vids = store.listVideos(c.id); return { id: c.id, name: c.name, niche: c.niche, enabled: c.enabled, busy: P.busy[c.id] || null, connected: !!st.youtube?.refresh_token, channelTitle: st.youtube?.channelTitle, posted: st.counters.posted, waiting: vids.filter((v) => v.status === 'waiting_approval').length, videos: vids.length }; });
      return send(res, 200, list);
    }
    if (p === '/api/clients' && m === 'POST') {
      const b = await readBody(req);
      if (!admin) { if (!b.id || !canSee(r, b.id)) return send(res, 403, { error: 'forbidden' }); delete b.clientPassword; delete b.googleClientSecret; }
      const c = store.saveClient(b.id || null, b);
      store.log(c.id, 'Office', `Settings saved (${c.enabled ? 'automation ON' : 'automation paused'}).`);
      return send(res, 200, c);
    }
    let mm;
    if ((mm = p.match(/^\/api\/clients\/([\w-]+)$/)) && m === 'DELETE') { if (!admin) return send(res, 403, {}); store.deleteClient(mm[1]); return send(res, 200, { ok: true }); }

    if (p === '/api/settings') {
      if (!admin) return send(res, 403, { error: 'admin only' });
      if (m === 'POST') { const b = await readBody(req); store.saveSettings(b); return send(res, 200, { ok: true }); }
      return send(res, 200, store.getSettings());
    }
    if (p === '/api/test/telegram' && m === 'POST') {
      if (!admin) return send(res, 403, {});
      const b = await readBody(req);
      try { await tg.send(b.chatId || store.getSettings().telegramChatId, '✅ YT Automation Office connected! Approvals yahan aayengi.'); return send(res, 200, { ok: true }); } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
    }
    if (p === '/api/test/llm' && m === 'POST') {
      if (!admin) return send(res, 403, {});
      try { const out = await llm.ask('You are terse.', 'Reply with JSON {"ok":true,"msg":"hello from <your model name>"}', { json: true, temperature: 0 }); return send(res, 200, { ok: true, provider: llm.activeProvider(), out }); } catch (e) { return send(res, 200, { ok: false, provider: llm.activeProvider(), error: e.message }); }
    }

    if ((mm = p.match(/^\/api\/overview\/([\w-]+)$/))) { if (!canSee(r, mm[1])) return send(res, 403, {}); const o = overview(mm[1]); return o ? send(res, 200, o) : send(res, 404, { error: 'no client' }); }
    if (p === '/api/pills') return send(res, 200, pills(u.searchParams.get('client')));

    if ((mm = p.match(/^\/api\/run\/([\w-]+)\/(produce|research|analytics|replies)$/)) && m === 'POST') {
      const [, cid, what] = mm; if (!canSee(r, cid)) return send(res, 403, {});
      if (what === 'produce') P.enqueue(cid, 'Producing', () => P.produce(cid, { reason: 'Run now' }));
      if (what === 'research') P.enqueue(cid, 'Research', () => P.doResearch(cid));
      if (what === 'analytics') A.analytics(cid).catch((e) => store.log(cid, 'Analytics', e.message, 'error'));
      if (what === 'replies') A.replies(cid).catch((e) => store.log(cid, 'Reply', e.message, 'error'));
      return send(res, 200, { ok: true, queued: what });
    }

    if ((mm = p.match(/^\/api\/video\/([\w-]+)\/([\w-]+)(?:\/(approve|reject|meta))?$/))) {
      const [, cid, vid, act] = mm; if (!canSee(r, cid)) return send(res, 403, {});
      if (m === 'DELETE') { fs.rmSync(store.videoDir(cid, vid), { recursive: true, force: true }); store.bus.emit('evt', { type: 'state', clientId: cid }); return send(res, 200, { ok: true }); }
      if (act === 'approve') { P.enqueue(cid, 'Posting', () => P.approve(cid, vid, 'dashboard')); return send(res, 200, { ok: true }); }
      if (act === 'reject') return send(res, 200, P.reject(cid, vid, 'dashboard'));
      if (act === 'meta' && m === 'POST') { const b = await readBody(req); const v = store.getVideo(cid, vid); ['title', 'description'].forEach((k) => { if (b[k] !== undefined) v[k] = String(b[k]); }); if (b.tags) v.tags = String(b.tags).split(',').map((s) => s.trim()).filter(Boolean); return send(res, 200, store.saveVideo(v)); }
      return send(res, 200, store.getVideo(cid, vid));
    }

    if ((mm = p.match(/^\/api\/replies\/([\w-]+)\/([\w-]+)\/(send|drop)$/)) && m === 'POST') {
      const [, cid, rid, act] = mm; if (!canSee(r, cid)) return send(res, 403, {});
      const b = await readBody(req);
      const item = store.getState(cid).pendingReplies.find((x) => x.id === rid);
      if (item && act === 'send') { try { await yt.reply(cid, item.parentId, b.reply || item.reply); store.log(cid, 'Reply', `Replied to ${item.author}`); } catch (e) { return send(res, 200, { ok: false, error: e.message }); } }
      store.updateState(cid, (s) => { s.pendingReplies = s.pendingReplies.filter((x) => x.id !== rid); });
      return send(res, 200, { ok: true });
    }

    if (p === '/oauth/start') {
      const cid = u.searchParams.get('client'); if (!canSee(r, cid)) return send(res, 403, 'forbidden');
      try { res.writeHead(302, { location: yt.authUrl(cid) }); return res.end(); } catch (e) { return send(res, 400, e.message); }
    }

    if ((mm = p.match(/^\/files\/([\w-]+)\/([\w-]+)\/([^/]+)$/))) {
      const [, cid, vid, file] = mm; if (!canSee(r, cid)) return send(res, 403, 'no');
      return serveFile(req, res, path.join(store.videoDir(cid, vid), path.basename(decodeURIComponent(file))));
    }
    send(res, 404, { error: 'not found' });
  } catch (e) { console.error(e); send(res, 500, { error: e.message }); }
});

server.listen(PORT, () => {
  console.log(`\n  🎬  YT Automation Office running →  http://localhost:${PORT}\n      data folder: ${store.DATA}\n      AI: ${llm.activeProvider()}${llm.activeProvider() === 'demo' ? '  (demo mode — add a free Gemini key in Settings)' : ''}\n`);
  if (!store.listClients().length) store.saveClient(null, { name: 'My First Channel' });
  P.startScheduler();
  tg.loop();
});
