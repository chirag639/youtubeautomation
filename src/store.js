// JSON-file storage + live event bus (SSE). No database needed.
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { readJSON, writeJSON, ensureDir, uid, slug } = require('./util');

const DATA = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
ensureDir(path.join(DATA, 'clients'));

const bus = new EventEmitter();
bus.setMaxListeners(200);

/* ---------------- global settings ---------------- */
const DEFAULT_SETTINGS = {
  llmProvider: 'auto',            // auto | gemini | groq | openrouter | ollama | demo
  geminiKey: '', geminiModel: 'gemini-2.5-flash',
  groqKey: '', groqModel: 'llama-3.3-70b-versatile',
  openrouterKey: '', openrouterModel: 'meta-llama/llama-3.3-70b-instruct:free',
  ollamaUrl: 'http://localhost:11434', ollamaModel: 'llama3.1',
  youtubeApiKey: '',              // for research (search.list) – free 10k units/day
  googleClientId: '', googleClientSecret: '', // OAuth for upload/comments/analytics
  baseUrl: 'http://localhost:3000',
  pexelsKey: '',                  // free stock footage (optional)
  telegramToken: '', telegramChatId: '',
  adminPassword: '',              // empty = no login
  brandName: 'YT Automation Office',
  timezone: 'Asia/Kolkata',
};
function getSettings() { return { ...DEFAULT_SETTINGS, ...readJSON(path.join(DATA, 'settings.json'), {}) }; }
function saveSettings(patch) { const s = { ...getSettings(), ...patch }; writeJSON(path.join(DATA, 'settings.json'), s); bus.emit('evt', { type: 'settings' }); return s; }

/* ---------------- clients (channels) ---------------- */
const DEFAULT_CLIENT = {
  name: 'My Channel',
  niche: 'amazing science facts',
  audience: 'Indian viewers 16-35',
  language: 'Hinglish',          // Hindi | Hinglish | English
  format: 'short',                // short (9:16, ~45s) | long (16:9, ~4-6 min)
  enabled: false,                 // scheduler on/off
  mode: 'perDay',                 // perDay | everyHours
  videosPerDay: 3,
  everyHours: 1,
  startHour: 9, endHour: 22,      // posting window
  researchHour: 6,                // "Every day, 6 AM" research run
  style: 'auto',                  // auto | neon | boxworld | chapters | stock | aiimage
  voice: 'hi-IN-MadhurNeural',
  voiceRate: '+8%',
  music: true,
  autoDecide: true,               // Strategy agent may SKIP a slot if no topic is strong enough
  minTopicScore: 60,
  autoApprove: false,             // false = Telegram/Dashboard "You tap yes"
  privacy: 'public',              // public | unlisted | private
  scheduleUpload: true,           // use YouTube publishAt at the slot time
  replyEnabled: true, replyNeedsApproval: false, maxRepliesPerRun: 10,
  analyticsAfterDays: 3,
  voiceProfile: 'Friendly, confident, short sentences, talks like a smart friend. Uses simple Hinglish.',
  channelHandle: '',
  telegramChatId: '',             // optional: client gets their own approvals
  clientPassword: '',             // optional: client can log in and see only their office
  keywords: '',                   // extra search keywords, comma separated
  googleClientId: '', googleClientSecret: '', // optional per-client Google project (separate quota)
};
const clientDir = (cid) => path.join(DATA, 'clients', cid);

function listClients() {
  const dir = path.join(DATA, 'clients');
  return fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'config.json')))
    .map((d) => getClient(d)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}
function getClient(cid) {
  const c = readJSON(path.join(clientDir(cid), 'config.json'), null);
  return c ? { ...DEFAULT_CLIENT, ...c, id: cid } : null;
}
function saveClient(cid, patch) {
  const id = cid || (slug(patch.name || 'channel') + '-' + uid(4));
  const cur = getClient(id) || { createdAt: Date.now() };
  const next = { ...DEFAULT_CLIENT, ...cur, ...patch, id };
  ['videosPerDay', 'everyHours', 'startHour', 'endHour', 'researchHour', 'minTopicScore', 'maxRepliesPerRun', 'analyticsAfterDays']
    .forEach((k) => { if (next[k] !== undefined) next[k] = Number(next[k]); });
  writeJSON(path.join(clientDir(id), 'config.json'), next);
  bus.emit('evt', { type: 'clients' });
  return next;
}
function deleteClient(cid) {
  fs.rmSync(clientDir(cid), { recursive: true, force: true });
  bus.emit('evt', { type: 'clients' });
}

/* ---------------- per-client memory (hook bank, content map, lessons...) ---------------- */
const DEFAULT_STATE = {
  outliers: [], hookBank: [], contentMap: { proven: [], made: [] }, lessons: [],
  lastResearchDay: '', slotsDone: {}, nodes: {}, youtube: null, replied: [], pendingReplies: [],
  counters: { hits: 0, flops: 0, posted: 0, skipped: 0 },
};
function getState(cid) { return { ...DEFAULT_STATE, ...readJSON(path.join(clientDir(cid), 'state.json'), {}) }; }
function saveState(cid, st) { writeJSON(path.join(clientDir(cid), 'state.json'), st); }
function updateState(cid, fn) { const st = getState(cid); const r = fn(st); saveState(cid, st); bus.emit('evt', { type: 'state', clientId: cid }); return r; }

/* ---------------- videos ---------------- */
const videoDir = (cid, vid) => path.join(clientDir(cid), 'videos', vid);
function listVideos(cid) {
  const dir = path.join(clientDir(cid), 'videos');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map((v) => readJSON(path.join(dir, v, 'meta.json'), null)).filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}
function getVideo(cid, vid) { return readJSON(path.join(videoDir(cid, vid), 'meta.json'), null); }
function saveVideo(v) { writeJSON(path.join(videoDir(v.clientId, v.id), 'meta.json'), v); bus.emit('evt', { type: 'video', clientId: v.clientId, video: v }); return v; }
function newVideo(cid, extra = {}) {
  const id = new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + uid(5);
  ensureDir(videoDir(cid, id));
  return saveVideo({ id, clientId: cid, createdAt: Date.now(), status: 'planning', files: {}, ...extra });
}

/* ---------------- live logs + node status ---------------- */
const logsMem = {}; // cid -> array
function log(cid, agent, msg, level = 'info') {
  const e = { t: Date.now(), clientId: cid, agent, msg: String(msg), level };
  (logsMem[cid] = logsMem[cid] || []).push(e);
  if (logsMem[cid].length > 400) logsMem[cid].shift();
  try { fs.appendFileSync(path.join(clientDir(cid), 'activity.log'), `${new Date(e.t).toISOString()} [${agent}] ${level.toUpperCase()} ${e.msg}\n`); } catch {}
  const tag = level === 'error' ? '✖' : level === 'warn' ? '!' : '•';
  console.log(`${new Date().toLocaleTimeString()} ${tag} [${cid}] ${agent}: ${e.msg}`);
  bus.emit('evt', { type: 'log', ...e });
}
function getLogs(cid) {
  if (!logsMem[cid]) {
    try {
      const lines = fs.readFileSync(path.join(clientDir(cid), 'activity.log'), 'utf8').trim().split('\n').slice(-150);
      logsMem[cid] = lines.map((l) => { const m = l.match(/^(\S+) \[([^\]]+)\] (\w+) (.*)$/); return m ? { t: Date.parse(m[1]), agent: m[2], level: m[3].toLowerCase(), msg: m[4], clientId: cid } : null; }).filter(Boolean);
    } catch { logsMem[cid] = []; }
  }
  return logsMem[cid];
}
// status: idle | running | done | error | skipped | waiting
function setNode(cid, node, status, sub) {
  const st = getState(cid);
  st.nodes[node] = { status, sub: sub !== undefined ? sub : (st.nodes[node] || {}).sub, t: Date.now() };
  saveState(cid, st);
  bus.emit('evt', { type: 'node', clientId: cid, node, ...st.nodes[node] });
}

module.exports = {
  DATA, bus, getSettings, saveSettings, listClients, getClient, saveClient, deleteClient, clientDir,
  getState, saveState, updateState, listVideos, getVideo, saveVideo, newVideo, videoDir, log, getLogs, setNode, DEFAULT_CLIENT,
};
