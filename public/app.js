// YT Automation Office — dashboard (vanilla JS, no build step)
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const api = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, headers: { 'content-type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (r.status === 401) { showLogin(); throw new Error('login'); }
  return r.json();
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2600); };
const ago = (t) => { if (!t) return ''; const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + 'm ago' : s < 86400 ? Math.floor(s / 3600) + 'h ago' : Math.floor(s / 86400) + 'd ago'; };
const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n ?? 0));

let ME = null, CID = null, OV = null, VOICES = [];

/* ================= the office board (same flow as the video) ================= */
const NODES = [
  { id: 'trigger', x: 40, y: 82, cls: 'trig', ic: '⏰', t: 'Every day, 6 AM', d: '' },
  { id: 'research', x: 215, y: 62, ic: '🔎', t: 'Research agent', d: 'Browses YouTube, reads views, finds outliers' },
  { id: 'hook', x: 445, y: 62, ic: '🪝', t: 'Hook agent', d: 'Saves how each outlier starts' },
  { id: 'strategy', x: 675, y: 62, ic: '🎯', t: 'Strategy agent', d: "Picks today's topic (or skips)" },
  { id: 'script', x: 905, y: 62, ic: '✍️', t: 'Script agent', d: 'Writes with a hook that already won' },
  { id: 'factcheck', x: 1135, y: 62, ic: '🛡️', t: 'Fact check', d: "Flags what it can't back up" },
  { id: 'hookbank', x: 470, y: 182, cls: 'mem', ic: '🏦', t: 'Hook bank', d: '' },
  { id: 'contentmap', x: 700, y: 182, cls: 'mem', ic: '🗺️', t: 'Content map', d: '' },
  { id: 'lessons', x: 930, y: 182, cls: 'mem', ic: '📚', t: 'Lessons', d: '' },
  { id: 'style', x: 1135, y: 352, ic: '🎨', t: 'Pick a style', d: 'Box world · neon · chapters · stock · AI' },
  { id: 'video', x: 905, y: 352, ic: '🎬', t: 'Video agent', d: 'Voice, music, scenes, captions' },
  { id: 'framecheck', x: 675, y: 352, ic: '🔍', t: 'Frame check', d: 'Spots broken frames, fixes, renders' },
  { id: 'cover', x: 445, y: 352, ic: '🖼️', t: 'Cover + caption', d: 'Best frame, title, tags' },
  { id: 'approval', x: 215, y: 352, ic: '👍', t: 'You tap yes', d: 'Telegram Approve / Edit' },
  { id: 'post', x: 40, y: 570, ic: '🚀', t: 'Post', d: 'Scheduled YouTube upload' },
  { id: 'reply', x: 290, y: 668, cls: 'learn', ic: '💬', t: 'Reply agent', d: 'Answers comments in your voice' },
  { id: 'analytics', x: 560, y: 570, cls: 'learn', ic: '📈', t: 'Analytics agent', d: 'After 3 days: views, shares, subs' },
  { id: 'remake', x: 900, y: 548, cls: 'learn', ic: '🔥', t: 'Hit → remake', d: '3 new hooks → hook bank + content map' },
  { id: 'flop', x: 900, y: 662, cls: 'learn', ic: '🧊', t: 'Flop → lesson', d: 'One lesson → every future script' },
];
const EDGES = [
  ['trigger', 'research', 'r', 'l'], ['research', 'hook', 'r', 'l'], ['hook', 'strategy', 'r', 'l'], ['strategy', 'script', 'r', 'l'], ['script', 'factcheck', 'r', 'l'],
  ['hook', 'hookbank', 'b', 't', { dash: 1 }], ['strategy', 'contentmap', 'b', 't', { dash: 1 }], ['lessons', 'script', 't', 'b', { dash: 1 }],
  ['factcheck', 'style', 'b', 't'], ['style', 'video', 'l', 'r'], ['video', 'framecheck', 'l', 'r'], ['framecheck', 'cover', 'l', 'r'], ['cover', 'approval', 'l', 'r'],
  ['approval', 'post', 'b', 't'], ['post', 'reply', 'b', 'l'], ['post', 'analytics', 'r', 'l', { label: '3 days' }],
  ['analytics', 'remake', 'r', 'l', { label: 'hit' }], ['analytics', 'flop', 'r', 'l', { label: 'flop' }],
  ['remake', 'hookbank', 't', 'b', { dash: 1, curve: 1 }], ['flop', 'lessons', 'r', 'b', { dash: 1, curve: 1 }],
];
function nodeSize(n) { return n.cls === 'mem' ? [150, 56] : n.cls === 'trig' ? [150, 58] : [200, 82]; }
function anchor(n, side) { const [w, h] = nodeSize(n); return side === 'r' ? [n.x + w, n.y + h / 2] : side === 'l' ? [n.x, n.y + h / 2] : side === 't' ? [n.x + w / 2, n.y] : [n.x + w / 2, n.y + h]; }
function buildBoard() {
  const b = $('#board');
  NODES.forEach((n) => {
    const el = document.createElement('div');
    el.className = 'node ' + (n.cls || ''); el.id = 'n-' + n.id; el.style.left = n.x + 'px'; el.style.top = n.y + 'px';
    el.innerHTML = `<div class="ck">✓</div><div class="h"><span class="ic">${n.ic}</span>${esc(n.t)}</div>${n.d ? `<div class="d">${esc(n.d)}</div>` : ''}<div class="s"></div>`;
    el.onclick = () => openNode(n.id);
    b.appendChild(el);
  });
  const list = $('#agentList'); let lane = '';
  NODES.forEach((n) => {
    const ln = n.y < 280 ? 'RESEARCH & WRITE' : n.y < 500 ? 'MAKE THE VIDEO' : 'POST & LEARN';
    if (ln !== lane) { lane = ln; list.insertAdjacentHTML('beforeend', `<div class="lane-title">${ln}</div>`); }
    list.insertAdjacentHTML('beforeend', `<div class="agent-card" id="a-${n.id}"><span class="ic" style="font-size:20px">${n.ic}</span><div><div class="t">${esc(n.t)}</div><div class="s"></div></div></div>`);
    $('#a-' + n.id).onclick = () => openNode(n.id);
  });
  drawEdges();
  fitBoard(); window.addEventListener('resize', fitBoard);
}
function fitBoard() { const w = $('#boardWrap').clientWidth; const sc = Math.min(1, w / 1500); $('#board').style.transform = `scale(${sc})`; $('#boardWrap').style.height = 780 * sc + 'px'; }
function drawEdges() {
  const st = OV?.state?.nodes || {}; const byId = Object.fromEntries(NODES.map((n) => [n.id, n]));
  let html = '';
  for (const [a, b, sa, sb, o = {}] of EDGES) {
    const [x1, y1] = anchor(byId[a], sa), [x2, y2] = anchor(byId[b], sb);
    let d;
    if (o.curve) { const my = Math.min(y1, y2) - 0; d = `M${x1},${y1} C${x1 + (sa === 'r' ? 60 : 0)},${y1 + (sa === 't' ? -60 : 0)} ${x2},${y2 + 60} ${x2},${y2}`; }
    else if (sa === 'b' || sa === 't') { const my = (y1 + y2) / 2; d = `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`; }
    else { const mx = (x1 + x2) / 2; d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`; }
    const on = st[a]?.status === 'done' && st[b] && st[b].status !== 'idle';
    const run = st[b]?.status === 'running';
    html += `<path d="${d}" class="${o.dash ? 'dash ' : ''}${run ? 'run' : on ? 'on' : ''}"/>`;
    if (o.label) html += `<text x="${(x1 + x2) / 2 - 12}" y="${(y1 + y2) / 2 - 6}">${o.label}</text>`;
  }
  $('#edges').innerHTML = html;
}
function paintNodes() {
  const st = OV?.state?.nodes || {};
  const c = OV.client;
  NODES.forEach((n) => {
    const s = st[n.id] || {}; const status = s.status || 'idle';
    let sub = s.sub || '';
    if (n.id === 'trigger') { $('#n-trigger .h').innerHTML = `<span class="ic">⏰</span>Every day, ${c.researchHour} AM`; sub = sub || (OV.state.lastResearchAt ? 'last: ' + ago(OV.state.lastResearchAt) : 'not run yet'); }
    if (n.id === 'hookbank') sub = `${OV.state.hookCount} hooks`;
    if (n.id === 'contentmap') sub = `${OV.state.contentMap.provenCount} proven · ${OV.state.contentMap.madeCount} made`;
    if (n.id === 'lessons') sub = `${OV.state.lessons.length} lessons`;
    if (n.id === 'remake') sub = `${OV.state.counters.hits} hits`;
    if (n.id === 'flop') sub = `${OV.state.counters.flops} flops`;
    if (n.id === 'analytics') { const d = $('#n-analytics .d'); if (d) d.textContent = `After ${c.analyticsAfterDays} days: views, shares, subs`; }
    if (n.id === 'approval' && c.autoApprove) { const d = $('#n-approval .d'); if (d) d.textContent = 'Auto-approve ON'; }
    const el = $('#n-' + n.id); el.className = 'node ' + (n.cls || '') + ' ' + (['trigger', 'hookbank', 'contentmap', 'lessons'].includes(n.id) && status === 'idle' && sub ? '' : status);
    $('.s', el).textContent = sub; el.title = sub;
    const ac = $('#a-' + n.id); ac.className = 'agent-card ' + status; $('.s', ac).textContent = sub || n.d;
  });
  drawEdges();
}

/* ================= data refresh ================= */
async function loadClients(selectId) {
  const list = await api('/api/clients');
  const sel = $('#clientSel');
  sel.innerHTML = list.map((c) => `<option value="${c.id}">${esc(c.name)}${c.waiting ? ` (${c.waiting} ⏳)` : ''}${c.enabled ? ' 🟢' : ''}</option>`).join('');
  CID = selectId || (list.find((c) => c.id === CID) ? CID : (new URLSearchParams(location.search).get('client') || localStorage.ytoClient || list[0]?.id));
  if (!list.find((c) => c.id === CID)) CID = list[0]?.id;
  sel.value = CID; localStorage.ytoClient = CID;
  window._clients = list;
  renderClients();
}
async function refresh() {
  if (!CID) return;
  OV = await api('/api/overview/' + CID);
  if (OV.error) return;
  const c = OV.client;
  $('#enabledToggle').checked = !!c.enabled; $('#enabledLbl').textContent = c.enabled ? 'Automation ON' : 'Paused';
  $('#pills').innerHTML = OV.pills.map((p) => `<span class="pill ${p.ok ? 'ok' : 'bad'}" title="${esc(p.note)}">${esc(p.label)}</span>`).join('');
  setBusy(OV.busy);
  const next = OV.slots.find((s) => !s.past);
  $('#stats').innerHTML = [
    ['🎬', OV.stats.today, 'made today'], ['🚀', OV.state.counters.posted, 'posted'], ['⏳', OV.stats.waiting, 'waiting your yes'],
    ['📥', OV.stats.manual, 'upload by hand'], ['🔥', OV.state.counters.hits, 'hits'], ['🧊', OV.state.counters.flops, 'flops'],
    ['⏭️', c.enabled ? (next ? next.label : 'tomorrow') : 'paused', 'next slot'],
    ['📺', OV.state.youtube?.connected ? esc(OV.state.youtube.channelTitle) : '—', OV.state.youtube?.connected ? fmt(OV.state.youtube.subs) + ' subs' : 'YouTube not connected'],
  ].map(([i, b, s]) => `<div class="stat"><b>${i} ${b}</b><span>${s}</span></div>`).join('');
  $('#slotInfo').textContent = `Today's slots: ${OV.slots.map((s) => (s.past ? '✓' : '') + s.label).join('  ')}`;
  paintNodes();
  renderLogs(); renderVideos(); renderMemory(); renderReplies();
  if (!$('#channelForm').dataset.cid || $('#channelForm').dataset.cid !== CID) renderChannelForm();
}
let rT; const refreshSoon = () => { clearTimeout(rT); rT = setTimeout(refresh, 500); };
function setBusy(b) { $('#busy').classList.toggle('hidden', !b); $('#busy span').textContent = b || ''; }

function renderLogs() {
  const el = $('#logs'); const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  el.innerHTML = OV.logs.map(logLine).join('');
  if (atBottom || !el._init) { el.scrollTop = el.scrollHeight; el._init = 1; }
}
const logLine = (l) => `<div class="lg ${l.level}"><span class="tm">${new Date(l.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span> <span class="ag">${esc(l.agent)}:</span> <span class="ms">${esc(l.msg)}</span></div>`;

const STATUS_TXT = { planning: 'planning', scripting: 'scripting', rendering: 'rendering', checking: 'frame check', waiting_approval: 'waiting your yes', approved: 'approved', posted: 'posted', ready_manual: 'upload by hand', rejected: 'rejected', skipped: 'skipped', failed: 'failed' };
const fileUrl = (v, f) => `/files/${v.clientId}/${v.id}/${encodeURIComponent(f)}`;
function renderVideos() {
  const f = $('#vidFilter').value;
  const vids = OV.videos.filter((v) => !f || v.status === f);
  $('#vidCount').textContent = `${vids.length} videos`;
  $('#videoGrid').innerHTML = vids.map((v) => `
    <div class="vcard">
      <div class="thumb ${OV.client.format === 'long' ? 'wide' : ''}" style="background-image:url('${v.files?.cover ? fileUrl(v, v.files.cover) : ''}')" onclick="openVideo('${v.id}')">${!v.files?.cover ? `<div style="display:grid;place-items:center;height:100%;color:#6d6496;padding:10px;text-align:center">${v.status === 'skipped' ? '⏭️ ' + esc(v.error || 'skipped') : v.status === 'failed' ? '⚠️ ' + esc(v.error || '') : '⚙️ ' + esc(STATUS_TXT[v.status] || v.status)}</div>` : ''}</div>
      <div class="b">
        <div class="ti">${esc(v.title || v.topic || 'Planning…')}</div>
        <div class="row"><span class="badge ${v.status}">${esc(STATUS_TXT[v.status] || v.status)}</span>${v.verdict ? `<span class="badge ${v.verdict}">${v.verdict}</span>` : ''}${v.style ? `<span class="badge">${v.style}</span>` : ''}${v.score ? `<span class="badge">score ${v.score}</span>` : ''}</div>
        <div class="muted" style="font-size:11.5px">${ago(v.createdAt)}${v.duration ? ' · ' + v.duration.toFixed(0) + 's' : ''}${v.stats?.views != null ? ' · ' + fmt(v.stats.views) + ' views' : ''}</div>
        ${v.status === 'waiting_approval' ? `<div class="row"><button class="btn green sm" onclick="approve('${v.id}')">✅ Approve</button><button class="btn red sm" onclick="reject('${v.id}')">❌ Reject</button></div>` : ''}
        ${v.youtubeUrl ? `<a href="${v.youtubeUrl}" target="_blank">Open on YouTube ↗</a>` : ''}
      </div>
    </div>`).join('') || '<div class="muted">Abhi koi video nahi. ⚡ Run now dabao.</div>';
}
function renderMemory() {
  const s = OV.state;
  $('#memOutliers').innerHTML = s.outliers.map((o) => `<div class="item"><b>${esc(o.title)}</b><br><small>${esc(o.channel || '')} · ${o.views ? fmt(o.views) + ' views' : 'idea'}${o.subs ? ' · ' + fmt(o.subs) + ' subs' : ''} · score ${Number(o.score || 0).toFixed(1)}</small>${o.url && o.source !== 'ai' ? ` · <a href="${o.url}" target="_blank">open</a>` : ''}</div>`).join('') || '<div class="muted">Research not run yet.</div>';
  $('#hookCount').textContent = `(${s.hookCount})`;
  $('#memHooks').innerHTML = s.hookBank.map((h) => `<div class="item"><b>${esc(h.pattern)}</b> ${h.wins ? `🔥×${h.wins}` : ''}<br>${esc(h.template)}<br><small>${h.origin === 'remake' ? 'from our hit' : 'from'}: ${esc((h.sourceTitle || '').slice(0, 60))} · used ${h.uses}×</small></div>`).join('') || '<div class="muted">Empty</div>';
  $('#memMap').innerHTML = `<div class="muted">Proven ${s.contentMap.provenCount} · Made ${s.contentMap.madeCount}</div>` + [...s.contentMap.made.slice().reverse().map((m) => `<div class="item">✅ <b>made:</b> ${esc(m.topic)} <small>${ago(m.t)}</small></div>`), ...s.contentMap.proven.slice().reverse().map((p) => `<div class="item">🔥 <b>${p.idea ? 'remake idea' : 'proven'}:</b> ${esc(p.topic)} ${p.views ? `<small>${fmt(p.views)} views</small>` : ''}</div>`)].join('');
  $('#memLessons').innerHTML = s.lessons.slice().reverse().map((l) => `<div class="item">📌 ${esc(l.text)}<br><small>from flop: ${esc((l.from || '').slice(0, 60))}</small></div>`).join('') || '<div class="muted">No flops yet — no lessons yet.</div>';
}
function renderReplies() {
  const pr = OV.state.pendingReplies || [];
  $('#replyList').innerHTML = (OV.client.replyNeedsApproval ? '' : `<div class="muted">Reply agent auto-replies ${OV.client.replyEnabled ? 'ON' : 'OFF'}. (Channel tab me "replies need approval" on karoge toh drafts yahan aayenge.)</div>`) +
    pr.map((r) => `<div class="item"><small>${esc(r.author)}:</small> ${esc(r.comment)}<textarea id="rp-${r.id}">${esc(r.reply)}</textarea><div class="row" style="margin-top:6px"><button class="btn green sm" onclick="sendReply('${r.id}')">Send</button><button class="btn sm" onclick="dropReply('${r.id}')">Skip</button></div></div>`).join('');
}

/* ================= drawer: click any agent to see its work ================= */
function openDrawer(title, html) { $('#drawerTitle').textContent = title; $('#drawerBody').innerHTML = html; $('#drawer').classList.add('open'); }
$('#drawerClose').onclick = () => $('#drawer').classList.remove('open');
const latest = (pred) => OV.videos.find(pred);
function videoBlock(v) {
  if (!v) return '<div class="muted">No video yet.</div>';
  return `${v.files?.video ? `<video src="${fileUrl(v, v.files.video)}" controls playsinline poster="${v.files.cover ? fileUrl(v, v.files.cover) : ''}"></video>` : ''}
  <div class="kv"><b>Status</b><span><span class="badge ${v.status}">${STATUS_TXT[v.status] || v.status}</span></span><b>Topic</b><span>${esc(v.topic)}</span><b>Title</b><span>${esc(v.title || '')}</span><b>Style</b><span>${esc(v.style || '')}</span><b>Voice</b><span>${esc(v.voiceEngine || '')}</span><b>Music</b><span>${esc(v.music || '')}</span>${v.youtubeUrl ? `<b>YouTube</b><span><a href="${v.youtubeUrl}" target="_blank">${v.youtubeUrl}</a></span>` : ''}${v.error ? `<b>Note</b><span>${esc(v.error)}</span>` : ''}</div>`;
}
window.openVideo = (id) => {
  const v = OV.videos.find((x) => x.id === id); if (!v) return;
  openDrawer(v.title || v.topic || 'Video', `${videoBlock(v)}
    ${v.status === 'waiting_approval' || v.status === 'rejected' || v.status === 'ready_manual' ? `<div class="row"><button class="btn green" onclick="approve('${v.id}')">✅ Approve & post</button>${v.status === 'waiting_approval' ? `<button class="btn red" onclick="reject('${v.id}')">❌ Reject</button>` : ''}</div>` : ''}
    ${v.title ? `<div class="card"><h3>✏️ Edit title / description / tags</h3><input id="ed-title" value="${esc(v.title)}"/><textarea id="ed-desc" style="margin-top:6px">${esc(v.description || '')}</textarea><input id="ed-tags" style="margin-top:6px" value="${esc((v.tags || []).join(', '))}"/><button class="btn sm" style="margin-top:6px" onclick="saveMeta('${v.id}')">Save</button></div>` : ''}
    ${v.script ? `<div class="card"><h3>📝 Script (${v.script.lines.length} lines)</h3>${v.script.lines.map((l, i) => `<div class="item">${i + 1}. ${esc(l.text)}${l.original ? `<br><small>fact-check rewrote: ${esc(l.original)}</small>` : ''}</div>`).join('')}</div>` : ''}
    ${v.factcheck ? `<div class="card"><h3>🛡️ Fact check — ${v.factcheck.flags.length} flags</h3>${v.factcheck.flags.map((f) => `<div class="item">⚠️ ${esc(f.claim)} <small>(${f.status}) ${esc(f.note || '')}</small></div>`).join('')}${v.factcheck.sources.map((s) => `<div><a href="${s.url}" target="_blank">${esc(s.title)}</a></div>`).join('')}</div>` : ''}
    ${v.files?.sheet ? `<div class="card"><h3>🔍 Frame check — contact sheet</h3><img src="${fileUrl(v, v.files.sheet)}"/>${(v.framecheck?.warnings || []).map((w) => `<div class="hint">• ${esc(w)}</div>`).join('')}</div>` : ''}
    ${v.stats ? `<div class="card"><h3>📈 Analytics</h3><div class="kv"><b>Views</b><span>${fmt(v.stats.views)}</span><b>Likes</b><span>${fmt(v.stats.likes)}</span><b>Shares</b><span>${v.stats.shares ?? '—'}</span><b>Subs gained</b><span>${v.stats.subsGained ?? '—'}</span><b>Verdict</b><span>${v.verdict}</span></div></div>` : ''}
    <button class="btn red sm" onclick="delVideo('${v.id}')">🗑 Delete</button>`);
};
function openNode(id) {
  const n = NODES.find((x) => x.id === id); const s = OV.state; const c = OV.client;
  const lv = latest((v) => v.script) || OV.videos[0];
  const runBtn = (what, label) => `<button class="btn" onclick="runIt('${what}')">${label}</button>`;
  let h = `<div class="hint">${esc(n.d)}</div><div class="item">Status: <b>${esc(s.nodes[id]?.status || 'idle')}</b> — ${esc(s.nodes[id]?.sub || '')} <small>${ago(s.nodes[id]?.t)}</small></div>`;
  if (['trigger', 'research'].includes(id)) h += runBtn('research', '🔎 Run research now') + `<div class="hint">Source: ${esc(s.researchSource || '-')}</div>` + s.outliers.map((o) => `<div class="item"><b>${esc(o.title)}</b><br><small>${o.views ? fmt(o.views) + ' views' : 'idea'} · ${esc(o.channel || '')}</small></div>`).join('');
  else if (['hook', 'hookbank'].includes(id)) h += s.hookBank.slice(0, 60).map((x) => `<div class="item"><b>${esc(x.pattern)}</b> — ${esc(x.template)}</div>`).join('');
  else if (['strategy', 'contentmap'].includes(id)) h += (lv?.candidates ? `<div class="card"><h3>Last decision</h3>${lv.candidates.map((x, i) => `<div class="item">${i === 0 ? '✅' : '•'} <b>${x.score}</b> — ${esc(x.topic)}<br><small>${esc(x.angle || '')}</small></div>`).join('')}</div>` : '') + `<div class="hint">Auto-decide: ${c.autoDecide ? `ON — skips a slot if best idea < ${c.minTopicScore}/100` : 'OFF'}</div>`;
  else if (['script', 'lessons'].includes(id)) h += (lv?.script ? lv.script.lines.map((l, i) => `<div class="item">${i + 1}. ${esc(l.text)}</div>`).join('') : '') + `<h3>Lessons</h3>` + s.lessons.map((l) => `<div class="item">📌 ${esc(l.text)}</div>`).join('');
  else if (id === 'factcheck') h += lv?.factcheck ? `<div class="item">${lv.factcheck.checked} claims, ${lv.factcheck.flags.length} flags, ${lv.factcheck.rewritten} rewritten</div>` + lv.factcheck.flags.map((f) => `<div class="item">⚠️ ${esc(f.claim)} <small>${f.status}</small></div>`).join('') + lv.factcheck.sources.map((x) => `<div><a href="${x.url}" target="_blank">${esc(x.title)}</a></div>`).join('') : '';
  else if (['style', 'video', 'framecheck', 'cover'].includes(id)) { const v = latest((x) => x.files?.video); h += videoBlock(v) + (v?.files?.sheet && id === 'framecheck' ? `<img src="${fileUrl(v, v.files.sheet)}"/>` : ''); }
  else if (id === 'approval') { const w = OV.videos.filter((v) => v.status === 'waiting_approval'); h += w.map((v) => `<div class="item"><b>${esc(v.title)}</b><div class="row" style="margin-top:6px"><button class="btn sm" onclick="openVideo('${v.id}')">▶ Watch</button><button class="btn green sm" onclick="approve('${v.id}')">✅ Approve</button><button class="btn red sm" onclick="reject('${v.id}')">❌</button></div></div>`).join('') || '<div class="muted">Nothing waiting.</div>'; }
  else if (id === 'post') h += OV.videos.filter((v) => v.youtubeUrl || v.status === 'ready_manual').slice(0, 20).map((v) => `<div class="item">${v.youtubeUrl ? `<a href="${v.youtubeUrl}" target="_blank">${esc(v.title)}</a>` : `📥 ${esc(v.title)} <small>(in upload-queue folder)</small>`}<br><small>${ago(v.postedAt)}${v.publishAt ? ' · public at ' + new Date(v.publishAt).toLocaleString() : ''}</small></div>`).join('') + (OV.state.youtube?.connected ? '' : `<a class="btn primary" href="/oauth/start?client=${CID}">Connect YouTube</a>`);
  else if (id === 'reply') h += runBtn('replies', '💬 Check comments now');
  else if (['analytics', 'remake', 'flop'].includes(id)) h += runBtn('analytics', '📈 Run analytics now') + OV.videos.filter((v) => v.verdict).map((v) => `<div class="item"><span class="badge ${v.verdict}">${v.verdict}</span> ${esc(v.title)} <small>${fmt(v.stats?.views)} views</small></div>`).join('');
  openDrawer(n.t, h);
}

/* ================= actions ================= */
window.runIt = async (what) => { await api(`/api/run/${CID}/${what}`, { method: 'POST' }); toast('Queued: ' + what); };
window.approve = async (id) => { await api(`/api/video/${CID}/${id}/approve`, { method: 'POST' }); toast('Approved — posting…'); refreshSoon(); };
window.reject = async (id) => { await api(`/api/video/${CID}/${id}/reject`, { method: 'POST' }); toast('Rejected'); refreshSoon(); };
window.delVideo = async (id) => { if (!confirm('Delete this video?')) return; await api(`/api/video/${CID}/${id}`, { method: 'DELETE' }); $('#drawer').classList.remove('open'); refreshSoon(); };
window.saveMeta = async (id) => { await api(`/api/video/${CID}/${id}/meta`, { method: 'POST', body: { title: $('#ed-title').value, description: $('#ed-desc').value, tags: $('#ed-tags').value } }); toast('Saved'); refreshSoon(); };
window.sendReply = async (rid) => { const r = await api(`/api/replies/${CID}/${rid}/send`, { method: 'POST', body: { reply: $('#rp-' + rid).value } }); toast(r.ok ? 'Reply sent' : r.error); refreshSoon(); };
window.dropReply = async (rid) => { await api(`/api/replies/${CID}/${rid}/drop`, { method: 'POST' }); refreshSoon(); };
$('#runNow').onclick = () => runIt('produce');
$('#runReplies').onclick = () => runIt('replies');
$('#runAnalytics').onclick = () => runIt('analytics');
$('#enabledToggle').onchange = async (e) => { await api('/api/clients', { method: 'POST', body: { id: CID, enabled: e.target.checked } }); toast(e.target.checked ? 'Automation ON — schedule ke hisaab se chalega' : 'Paused'); refresh(); loadClients(CID); };
$('#clientSel').onchange = (e) => { CID = e.target.value; localStorage.ytoClient = CID; $('#channelForm').dataset.cid = ''; refresh(); };
$('#vidFilter').onchange = renderVideos;
$$('#tabs button').forEach((b) => (b.onclick = () => { $$('#tabs button').forEach((x) => x.classList.toggle('active', x === b)); $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab)); if (b.dataset.tab === 'office') fitBoard(); if (b.dataset.tab === 'settings') renderSettings(); }));
$('#logoutBtn').onclick = async () => { await fetch('/api/logout'); location.reload(); };

/* ================= forms ================= */
const F = {
  text: (k, label, v, hint = '') => `<label>${label}<input name="${k}" value="${esc(v ?? '')}"/>${hint ? `<span class="hint">${hint}</span>` : ''}</label>`,
  pass: (k, label, v, hint = '') => `<label>${label}<input name="${k}" type="password" value="${esc(v ?? '')}" autocomplete="off"/>${hint ? `<span class="hint">${hint}</span>` : ''}</label>`,
  num: (k, label, v, min = 0, max = 999, hint = '') => `<label>${label}<input name="${k}" type="number" min="${min}" max="${max}" step="any" value="${esc(v)}"/>${hint ? `<span class="hint">${hint}</span>` : ''}</label>`,
  area: (k, label, v, hint = '') => `<label>${label}<textarea name="${k}">${esc(v ?? '')}</textarea>${hint ? `<span class="hint">${hint}</span>` : ''}</label>`,
  sel: (k, label, v, opts, hint = '') => `<label>${label}<select name="${k}">${opts.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(lab)}</option>`; }).join('')}</select>${hint ? `<span class="hint">${hint}</span>` : ''}</label>`,
  ck: (k, label, v) => `<label class="ck"><input type="checkbox" name="${k}" ${v ? 'checked' : ''}/>${label}</label>`,
};
function formData(form) { const o = {}; $$('input,select,textarea', form).forEach((el) => { if (!el.name) return; o[el.name] = el.type === 'checkbox' ? el.checked : el.value; }); return o; }
function renderChannelForm() {
  const c = OV.client; const f = $('#channelForm'); f.dataset.cid = CID; const admin = ME.role === 'admin';
  f.innerHTML = `
  <fieldset><legend>📺 Channel</legend>
    ${F.text('name', 'Channel / client name', c.name)}
    ${F.text('niche', 'Niche (kis topic pe videos)', c.niche, 'e.g. "amazing science facts", "personal finance India", "cricket stories"')}
    ${F.text('keywords', 'Extra search keywords (comma separated)', c.keywords)}
    ${F.text('audience', 'Audience', c.audience)}
    ${F.sel('language', 'Language', c.language, ['Hinglish', 'Hindi', 'English'])}
    ${F.sel('format', 'Format', c.format, [['short', 'Shorts (9:16, ~45s)'], ['long', 'Long video (16:9, 4-6 min)']])}
    <div>${OV.state.youtube?.connected ? `✅ Connected: <b>${esc(OV.state.youtube.channelTitle)}</b> <a href="/oauth/start?client=${CID}">reconnect</a>` : `<a class="btn primary" href="/oauth/start?client=${CID}">🔗 Connect YouTube channel</a><div class="hint">Pehle Settings me Google Client ID/Secret daalo.</div>`}</div>
  </fieldset>
  <fieldset><legend>⏱️ Schedule (kitne videos)</legend>
    ${F.sel('mode', 'Mode', c.mode, [['perDay', 'X videos per day'], ['everyHours', 'Every X hours']])}
    ${F.num('videosPerDay', 'Videos per day', c.videosPerDay, 1, 48)}
    ${F.num('everyHours', 'Every X hours (if mode = every hours)', c.everyHours, 0.25, 24, '1 = har ghante')}
    ${F.num('startHour', 'Posting window start (hour 0-23)', c.startHour, 0, 23)}
    ${F.num('endHour', 'Posting window end (hour 0-23)', c.endHour, 0, 23)}
    ${F.num('researchHour', 'Daily research hour', c.researchHour, 0, 23)}
    ${F.ck('enabled', 'Automation ON', c.enabled)}
  </fieldset>
  <fieldset><legend>🧠 Brain (auto-decide)</legend>
    ${F.ck('autoDecide', 'Strategy agent khud decide kare — weak idea ho toh slot skip', c.autoDecide)}
    ${F.num('minTopicScore', 'Minimum topic score (0-100)', c.minTopicScore, 0, 100, 'Zyada = kam lekin better videos')}
    ${F.ck('autoApprove', 'Auto-approve (bina pooche post) — 100% automatic', c.autoApprove)}
    ${F.area('voiceProfile', 'Your voice / style (script + replies isi tone me)', c.voiceProfile)}
  </fieldset>
  <fieldset><legend>🎬 Video</legend>
    ${F.sel('style', 'Style', c.style, [['auto', 'Auto (rotate)'], ['boxworld', 'Box world (bright)'], ['neon', 'Neon'], ['chapters', 'Chapters'], ['stock', 'Stock footage (Pexels key)'], ['aiimage', 'AI images (free)']])}
    ${F.sel('voice', 'Voice', c.voice, VOICES.map((v) => [v.id, v.label]))}
    ${F.text('voiceRate', 'Voice speed', c.voiceRate, 'e.g. +8%, +15%, -5%')}
    ${F.ck('music', 'Background music (music/ folder, warna soft generated pad)', c.music)}
  </fieldset>
  <fieldset><legend>🚀 Post & learn</legend>
    ${F.sel('privacy', 'Privacy', c.privacy, ['public', 'unlisted', 'private'])}
    ${F.ck('scheduleUpload', 'Exact slot time pe publish (YouTube schedule)', c.scheduleUpload)}
    ${F.ck('replyEnabled', 'Reply agent ON', c.replyEnabled)}
    ${F.ck('replyNeedsApproval', 'Replies need my approval', c.replyNeedsApproval)}
    ${F.num('maxRepliesPerRun', 'Max replies per run', c.maxRepliesPerRun, 0, 50)}
    ${F.num('analyticsAfterDays', 'Analytics after X days', c.analyticsAfterDays, 1, 30)}
  </fieldset>
  ${admin ? `<fieldset><legend>👤 Client access (for selling)</legend>
    ${F.pass('clientPassword', 'Client login password', c.clientPassword, 'Client is password se login karke sirf apna office dekhega')}
    ${F.text('telegramChatId', 'Client Telegram chat id (optional)', c.telegramChatId, 'Approvals client ke Telegram pe jayengi')}
    ${F.text('googleClientId', 'Own Google Client ID (optional)', c.googleClientId, 'Har client ka alag Google project = alag quota')}
    ${F.pass('googleClientSecret', 'Own Google Client Secret (optional)', c.googleClientSecret)}
  </fieldset>` : ''}
  <div class="actions"><button class="btn primary">💾 Save channel</button></div>`;
  f.onsubmit = async (e) => { e.preventDefault(); await api('/api/clients', { method: 'POST', body: { id: CID, ...formData(f) } }); toast('Saved ✅'); f.dataset.cid = ''; await loadClients(CID); refresh(); };
}
async function renderSettings() {
  const s = await api('/api/settings'); const f = $('#settingsForm');
  f.innerHTML = `
  <fieldset><legend>🤖 AI brain (free)</legend>
    ${F.sel('llmProvider', 'Provider', s.llmProvider, [['auto', 'Auto (Gemini → Groq → OpenRouter)'], ['gemini', 'Google Gemini'], ['groq', 'Groq'], ['openrouter', 'OpenRouter (free models)'], ['ollama', 'Ollama (local, 100% offline)'], ['demo', 'Demo (no AI)']])}
    ${F.pass('geminiKey', 'Gemini API key — FREE', s.geminiKey, 'aistudio.google.com/apikey → Create API key')}
    ${F.text('geminiModel', 'Gemini model', s.geminiModel)}
    ${F.pass('groqKey', 'Groq API key — FREE (backup)', s.groqKey, 'console.groq.com/keys')}
    ${F.pass('openrouterKey', 'OpenRouter key (backup)', s.openrouterKey)}
    ${F.text('ollamaUrl', 'Ollama URL', s.ollamaUrl)}${F.text('ollamaModel', 'Ollama model', s.ollamaModel)}
    <button type="button" class="btn sm" id="testLlm">Test AI</button>
  </fieldset>
  <fieldset><legend>▶️ YouTube (free)</legend>
    ${F.pass('youtubeApiKey', 'YouTube Data API key (research)', s.youtubeApiKey, 'Optional. Bina key ke "Browser research" chalega.')}
    ${F.text('googleClientId', 'Google OAuth Client ID (upload)', s.googleClientId)}
    ${F.pass('googleClientSecret', 'Google OAuth Client Secret', s.googleClientSecret)}
    ${F.text('baseUrl', 'Public URL of this app', s.baseUrl, 'Redirect URI = this + /oauth/callback')}
  </fieldset>
  <fieldset><legend>📲 Telegram approvals (free)</legend>
    ${F.pass('telegramToken', 'Bot token', s.telegramToken, '@BotFather → /newbot')}
    ${F.text('telegramChatId', 'Your chat id', s.telegramChatId, 'Bot ko /start bhejo — woh chat id bata dega')}
    <button type="button" class="btn sm" id="testTg">Send test message</button>
  </fieldset>
  <fieldset><legend>🎞️ Visuals & office</legend>
    ${F.pass('pexelsKey', 'Pexels API key (free stock videos)', s.pexelsKey, 'pexels.com/api — optional')}
    ${F.text('brandName', 'Your brand name (white-label)', s.brandName)}
    ${F.pass('adminPassword', 'Admin password (dashboard login)', s.adminPassword, 'Internet pe daalne se pehle zaroor set karo')}
    ${F.text('timezone', 'Timezone', s.timezone)}
  </fieldset>
  <div class="actions"><button class="btn primary">💾 Save settings</button></div>`;
  f.onsubmit = async (e) => { e.preventDefault(); await api('/api/settings', { method: 'POST', body: formData(f) }); toast('Settings saved ✅'); refresh(); };
  $('#testTg').onclick = async () => { await api('/api/settings', { method: 'POST', body: formData(f) }); const r = await api('/api/test/telegram', { method: 'POST', body: {} }); toast(r.ok ? 'Telegram ✅ message bheja' : 'Telegram: ' + r.error); };
  $('#testLlm').onclick = async () => { await api('/api/settings', { method: 'POST', body: formData(f) }); toast('Testing AI…'); const r = await api('/api/test/llm', { method: 'POST' }); toast(r.ok ? `AI ✅ ${r.provider}` : `AI ✖ ${r.provider}: ${r.error}`); };
}
function renderClients() {
  if (ME?.role !== 'admin') return;
  $('#clientGrid').innerHTML = (window._clients || []).map((c) => `<div class="card"><h3>${esc(c.name)} ${c.enabled ? '🟢' : '⏸'}</h3><div class="muted">${esc(c.niche)}</div><div style="margin:8px 0">${c.connected ? '✅ ' + esc(c.channelTitle) : '⚪ YouTube not connected'}<br>${c.videos} videos · ${c.posted} posted · ${c.waiting} waiting</div><div class="row" style="display:flex;gap:6px"><button class="btn sm" onclick="openClient('${c.id}')">Open office</button><button class="btn red sm" onclick="delClient('${c.id}')">Delete</button></div></div>`).join('');
}
window.openClient = (id) => { CID = id; $('#clientSel').value = id; localStorage.ytoClient = id; $('#channelForm').dataset.cid = ''; $('[data-tab=office]').click(); refresh(); };
window.delClient = async (id) => { if (!confirm('Delete this client and all its videos?')) return; await api('/api/clients/' + id, { method: 'DELETE' }); await loadClients(); refresh(); };
$('#addClient').onclick = async () => { const name = prompt('Client / channel name?'); if (!name) return; const niche = prompt('Niche? (e.g. "space facts", "stock market tips")') || 'interesting facts'; const c = await api('/api/clients', { method: 'POST', body: { name, niche } }); await loadClients(c.id); openClient(c.id); $('[data-tab=channel]').click(); };

/* ================= help ================= */
$('#help').innerHTML = `<h2>⚡ Setup — 10 minute, sab FREE</h2>
<h3>1. AI brain (zaroori)</h3><ol><li><a href="https://aistudio.google.com/apikey" target="_blank">aistudio.google.com/apikey</a> → Create API key → Settings me <b>Gemini key</b> paste.</li><li>Backup ke liye <a href="https://console.groq.com/keys" target="_blank">Groq key</a> bhi daal do (free).</li></ol>
<h3>2. Telegram "You tap yes"</h3><ol><li>Telegram me <b>@BotFather</b> → /newbot → token copy → Settings.</li><li>Apne bot ko <code>/start</code> bhejo → woh chat id bhejega → Settings me paste → Test.</li></ol>
<h3>3. YouTube upload (auto post)</h3><ol><li><a href="https://console.cloud.google.com" target="_blank">console.cloud.google.com</a> → New project → APIs: <b>YouTube Data API v3</b> + <b>YouTube Analytics API</b> enable.</li><li>OAuth consent screen → External → apna email "Test users" me add.</li><li>Credentials → OAuth client ID → <b>Web application</b> → Redirect URI: <code>${location.origin}/oauth/callback</code></li><li>Client ID + Secret → Settings. Phir Channel tab → <b>Connect YouTube</b>.</li><li>Research ke liye same project me API key bana ke "YouTube Data API key" me daal sakte ho (optional).</li></ol>
<h3>4. Channel set karo</h3><ul><li>Channel tab: niche, language, videos/day ya har X ghante, voice, style.</li><li><b>Automation ON</b> karo — bas. Office tab me sab live dikhega.</li></ul>
<h3>⚠️ Important (sach baat)</h3><ul><li>Naye/unverified Google project se API upload <b>private</b> lock ho jate hain jab tak YouTube API audit pass na ho (free form). Tab tak videos private upload honge — YouTube Studio se public kar sakte ho, ya audit apply karo.</li><li>Quota: 100 uploads/din per Google project. Har client ka apna project = alag quota.</li><li>Har ghante same type ki videos = YouTube "inauthentic / repetitive content" risk. 2-4 achhi shorts/din better hai. Isliye Auto-decide ON rakho.</li></ul>
<h3>👥 Client ko sell karna</h3><ul><li>Clients tab → Add client. Channel tab → client password + client ka Telegram chat id.</li><li>Client us password se login karke sirf apna office dekhega. Settings me brand name apna daalo.</li></ul>`;

/* ================= login + boot ================= */
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }
$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('#loginPass').value }) });
  if (r.ok) location.reload(); else $('#loginErr').textContent = 'Galat password';
};
function sse() {
  const es = new EventSource('/api/events');
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.clientId && e.clientId !== CID) { if (e.type === 'video' || e.type === 'busy') loadClients(CID); return; }
    if (e.type === 'log' && OV) { OV.logs.push(e); if (OV.logs.length > 300) OV.logs.shift(); const el = $('#logs'); const atB = el.scrollHeight - el.scrollTop - el.clientHeight < 40; el.insertAdjacentHTML('beforeend', logLine(e)); if (atB) el.scrollTop = el.scrollHeight; return; }
    if (e.type === 'node' && OV) { OV.state.nodes[e.node] = { status: e.status, sub: e.sub, t: e.t }; paintNodes(); return; }
    if (e.type === 'busy') { setBusy(e.busy); }
    refreshSoon();
  };
}
(async () => {
  const r = await fetch('/api/me');
  if (r.status === 401) { const s = await r.json().catch(() => ({})); showLogin(); return; }
  ME = await r.json(); VOICES = ME.voices || [];
  document.title = ME.brand; $('#brand').textContent = ME.brand;
  if (ME.role !== 'admin') $$('.admin-only').forEach((x) => x.classList.add('hidden'));
  if (!ME.needsLogin) $('#logoutBtn').classList.add('hidden');
  $('#app').classList.remove('hidden');
  buildBoard();
  await loadClients();
  await refresh();
  sse();
  if (new URLSearchParams(location.search).get('connected')) toast('YouTube connected ✅');
  setInterval(refresh, 60000);
})();
