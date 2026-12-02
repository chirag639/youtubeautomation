// Orchestrates the agents + the scheduler ("Every day 6 AM" research, N videos/day or every X hours, analytics, replies).
const store = require('./store');
const A = require('./agents');
const tg = require('./telegram');
const { getClient, getState, updateState, log, setNode, saveVideo, getVideo, listClients, getSettings } = store;

/* ---------------- one-at-a-time render queue (ffmpeg is heavy) ---------------- */
let chain = Promise.resolve();
const busy = {}; // cid -> current stage text
function enqueue(cid, label, fn) {
  const p = chain.then(async () => {
    busy[cid] = label; store.bus.emit('evt', { type: 'busy', clientId: cid, busy: label });
    try { return await fn(); }
    catch (e) { log(cid, 'Pipeline', `${label} failed: ${e.message}`, 'error'); console.error(e); }
    finally { delete busy[cid]; store.bus.emit('evt', { type: 'busy', clientId: cid, busy: null }); }
  });
  chain = p.catch(() => {});
  return p;
}

/* ---------------- stages ---------------- */
async function doResearch(cid) {
  setNode(cid, 'trigger', 'done', 'Research run');
  await A.research(cid);
  await A.hooks(cid);
}

async function produce(cid, { slotAt = null, reason = 'manual' } = {}) {
  const c = getClient(cid);
  log(cid, 'Pipeline', `▶ New ${c.format === 'long' ? 'video' : 'short'} (${reason})`);
  ['strategy', 'script', 'factcheck', 'style', 'video', 'framecheck', 'cover', 'approval', 'post'].forEach((n) => setNode(cid, n, 'idle'));
  const st = getState(cid);
  if (!st.outliers.length || Date.now() - (st.lastResearchAt || 0) > 36 * 3600e3) await doResearch(cid);
  const v = store.newVideo(cid, { slotAt, reason });
  try {
    const plan = await A.strategy(cid, v);
    if (!plan) { v.status = 'skipped'; v.error = 'Strategy: no topic strong enough'; saveVideo(v); updateState(cid, (s) => { s.counters.skipped++; }); return v; }
    await A.script(cid, v);
    const fc = await A.factCheck(cid, v);
    if (fc.risky && c.autoDecide) { v.status = 'skipped'; v.error = 'Fact check: too many unsupported claims'; saveVideo(v); log(cid, 'Strategy', 'Video dropped: script could not be backed by sources.', 'warn'); return v; }
    A.pickStyle(cid, v);
    await A.makeVideo(cid, v);
    const ok = await A.checkFrames(cid, v);
    if (!ok) { v.status = 'failed'; v.error = 'Frame check failed'; saveVideo(v); return v; }
    await A.cover(cid, v);
    const approved = await A.requestApproval(cid, v);
    if (approved) await A.post(cid, v);
    return v;
  } catch (e) {
    v.status = 'failed'; v.error = e.message; saveVideo(v);
    throw e;
  }
}

async function approve(cid, vid, by = 'dashboard') {
  const v = getVideo(cid, vid); if (!v) throw new Error('video not found');
  if (v.status !== 'waiting_approval' && v.status !== 'rejected' && v.status !== 'ready_manual') return v;
  v.status = 'approved'; v.approvedBy = by; saveVideo(v);
  setNode(cid, 'approval', 'done', 'approved');
  log(cid, 'Approval', `Approved via ${by}: "${v.title}"`);
  await A.post(cid, v);
  return v;
}
function reject(cid, vid, by = 'dashboard') {
  const v = getVideo(cid, vid); if (!v) throw new Error('video not found');
  v.status = 'rejected'; v.rejectedBy = by; saveVideo(v);
  setNode(cid, 'approval', 'done', 'rejected');
  log(cid, 'Approval', `Rejected via ${by}: "${v.title}"`, 'warn');
  return v;
}

/* ---------------- Telegram buttons & commands ---------------- */
const pendingEdit = {}; // chatId -> {cid, vid}
tg.on('callback', async (data, chatId) => {
  const [act, cid, vid] = String(data).split('|');
  if (act === 'ok') { enqueue(cid, 'Posting', () => approve(cid, vid, 'telegram')); return 'Approved ✅ — posting'; }
  if (act === 'no') { reject(cid, vid, 'telegram'); return 'Rejected ❌'; }
  if (act === 'ed') { pendingEdit[chatId] = { cid, vid }; await tg.send(chatId, 'Naya title bhejo (sirf text):'); return 'Send new title'; }
  return 'OK';
});
tg.on('text', async (text, chatId) => {
  const t = text.trim();
  if (pendingEdit[chatId] && !t.startsWith('/')) {
    const { cid, vid } = pendingEdit[chatId]; delete pendingEdit[chatId];
    const v = getVideo(cid, vid); if (!v) return;
    v.title = t.slice(0, 100); saveVideo(v);
    log(cid, 'Approval', `Title edited on Telegram: "${v.title}"`);
    return tg.send(chatId, `Title updated: <b>${A.escapeHtml(v.title)}</b>`, [[{ text: '✅ Approve & post', callback_data: `ok|${cid}|${vid}` }, { text: '❌ Reject', callback_data: `no|${cid}|${vid}` }]]);
  }
  if (t === '/start' || t === '/chatid' || t === '/help') return tg.send(chatId, `👋 YT Automation Office bot\nYour chat id: <code>${chatId}</code>\n\n/status — sab channels ka status\n/run &lt;n&gt; — channel n ke liye abhi video banao\n/pause &lt;n&gt; · /resume &lt;n&gt;`);
  const clients = listClients();
  if (t === '/status') return tg.send(chatId, clients.map((c, i) => { const s = getState(c.id); const vids = store.listVideos(c.id); return `${i + 1}. <b>${A.escapeHtml(c.name)}</b> ${c.enabled ? '🟢' : '⏸'}\n   posted ${s.counters.posted} · waiting ${vids.filter((v) => v.status === 'waiting_approval').length} · hits ${s.counters.hits} · flops ${s.counters.flops}${busy[c.id] ? '\n   ⚙️ ' + busy[c.id] : ''}`; }).join('\n') || 'No channels yet');
  const m = t.match(/^\/(run|pause|resume)\s*(\d+)?/);
  if (m) {
    const c = clients[(Number(m[2]) || 1) - 1]; if (!c) return tg.send(chatId, 'Channel not found');
    if (m[1] === 'run') { enqueue(c.id, 'Producing', () => produce(c.id, { reason: 'telegram /run' })); return tg.send(chatId, `⚙️ ${A.escapeHtml(c.name)}: video ban raha hai…`); }
    store.saveClient(c.id, { enabled: m[1] === 'resume' });
    return tg.send(chatId, `${A.escapeHtml(c.name)}: ${m[1] === 'resume' ? '🟢 running' : '⏸ paused'}`);
  }
});

/* ---------------- scheduler ---------------- */
function nowTz() {
  const tz = getSettings().timezone || 'Asia/Kolkata';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
// slot list in minutes-of-day
function slots(c) {
  const start = c.startHour * 60, end = Math.max(c.endHour * 60, start + 60);
  if (c.mode === 'everyHours') { const out = []; for (let m = start; m <= end; m += Math.max(0.25, c.everyHours) * 60) out.push(Math.round(m)); return out; }
  const n = Math.max(1, Math.min(48, c.videosPerDay));
  if (n === 1) return [Math.round((start + end) / 2)];
  return Array.from({ length: n }, (_, i) => Math.round(start + ((end - start) * i) / (n - 1)));
}
const LEAD_MIN = 40; // start production this many minutes before the slot so it can be scheduled exactly on time
let lastAnalytics = {}, lastReplies = {};
async function tick() {
  const { day, min } = nowTz();
  for (const c of listClients()) {
    if (!c.enabled) continue;
    const st = getState(c.id);
    // daily research at researchHour
    if (st.lastResearchDay !== day && min >= c.researchHour * 60) {
      updateState(c.id, (s) => { s.lastResearchDay = day; });
      setNode(c.id, 'trigger', 'running', `Every day, ${c.researchHour}:00`);
      enqueue(c.id, 'Research', () => doResearch(c.id));
    }
    // production slots
    const done = (st.slotsDone[day] || []);
    for (const s of slots(c)) {
      if (done.includes(s)) continue;
      if (min >= s - LEAD_MIN && min <= s + 90) {
        updateState(c.id, (x) => { x.slotsDone = { [day]: [...(x.slotsDone[day] || []), s] }; });
        const slotAt = Date.now() + (s - min) * 60000;
        const hh = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
        enqueue(c.id, 'Producing', () => produce(c.id, { slotAt, reason: `slot ${hh}` }));
        break;
      } else if (min > s + 90) {
        updateState(c.id, (x) => { x.slotsDone = { [day]: [...(x.slotsDone[day] || []), s] }; }); // missed (server was off)
      }
    }
    // analytics every 6h, replies every 2h
    if (Date.now() - (lastAnalytics[c.id] || 0) > 6 * 3600e3) { lastAnalytics[c.id] = Date.now(); A.analytics(c.id).catch((e) => log(c.id, 'Analytics', e.message, 'error')); }
    if (c.replyEnabled && Date.now() - (lastReplies[c.id] || 0) > 2 * 3600e3) { lastReplies[c.id] = Date.now(); A.replies(c.id).catch((e) => log(c.id, 'Reply', e.message, 'error')); }
  }
}
function startScheduler() {
  setTimeout(() => { lastAnalytics = {}; lastReplies = {}; listClients().forEach((c) => { lastAnalytics[c.id] = Date.now() - 6 * 3600e3 + 5 * 60e3; lastReplies[c.id] = Date.now() - 2 * 3600e3 + 3 * 60e3; }); }, 0);
  setInterval(() => tick().catch((e) => console.error('tick', e)), 30000);
  setTimeout(() => tick().catch(() => {}), 3000);
}
function nextSlots(c) {
  const { min } = nowTz();
  return slots(c).map((s) => ({ s, label: `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`, past: min > s }));
}

module.exports = { enqueue, produce, doResearch, approve, reject, startScheduler, busy, nextSlots, slots };
