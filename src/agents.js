// All agents from the video (+ extras). Each agent updates its node on the Office board and logs what it did.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const llm = require('./llm');
const yt = require('./youtube');
const tg = require('./telegram');
const tts = require('./tts');
const { getVisual } = require('./visuals');
const { render } = require('./render');
const { frameCheck, makeCover } = require('./media');
const { uid, slug, median, pick, ensureDir, run } = require('./util');

const { log, setNode, getClient, getState, updateState, saveVideo, videoDir, getSettings } = store;

function langRule(c) {
  if (c.language === 'Hindi') return 'Write ALL spoken lines in natural Hindi using Devanagari script (simple spoken Hindi, not formal).';
  if (c.language === 'English') return 'Write in simple, punchy spoken English.';
  return 'Write in Hinglish: natural spoken Hindi written in Roman/English letters, mixed with common English words — the way top Indian YouTubers talk.';
}
const isDemo = () => llm.activeProvider() === 'demo';
const trunc = (s, n) => (String(s || '').length > n ? String(s).slice(0, n - 1) + '…' : String(s || ''));

/* =========================================================== 1. RESEARCH AGENT */
async function research(cid) {
  const c = getClient(cid);
  setNode(cid, 'research', 'running', 'Browsing YouTube…');
  const queries = [c.niche, ...String(c.keywords || '').split(',').map((s) => s.trim()).filter(Boolean)].slice(0, 4);
  const short = c.format !== 'long';
  let found = [], source = '';
  for (const q of queries) {
    try {
      if (yt.canUseApi(cid)) { found.push(...(await yt.searchApi(cid, q, { short, lang: c.language === 'English' ? 'en' : 'hi' }))); source = 'YouTube API'; }
      else throw new Error('no api');
    } catch (e) {
      try { found.push(...(await yt.searchBrowser(q + (short ? ' #shorts' : ''), { short }))); source = source || 'Browser research'; }
      catch (e2) { log(cid, 'Research', `"${q}" search failed: ${e2.message}`, 'warn'); }
    }
  }
  const own = getState(cid).youtube?.channelTitle;
  const seen = new Set();
  found = found.filter((v) => v.id && !seen.has(v.id) && seen.add(v.id) && v.channel !== own && v.views > 0);
  if (found.length) {
    const med = median(found.map((v) => v.views)) || 1;
    found.forEach((v) => { v.score = v.subs ? v.views / Math.max(v.subs, 1000) : v.views / med; });
    found.sort((a, b) => b.score - a.score);
  } else {
    // offline / blocked: ask the LLM for trend ideas so the pipeline can still run
    source = 'AI trend ideas';
    const ideas = await llm.ask('You are a YouTube trend researcher.', `Niche: ${c.niche}. Audience: ${c.audience}. List 15 short-video ideas that are currently performing very well in this niche. JSON {"ideas":[{"title":"...","why":"..."}]}`,
      { json: true, demo: () => ({ ideas: demoIdeas(c) }) });
    found = (ideas.ideas || []).map((x, i) => ({ id: 'idea-' + uid(6), title: x.title, channel: 'trend idea', views: 0, score: 15 - i, description: x.why || '', source: 'ai' }));
  }
  const outliers = found.slice(0, 15).map((v) => ({ ...v, fetchedAt: Date.now() }));
  updateState(cid, (st) => { st.outliers = outliers; st.researchSource = source; st.lastResearchAt = Date.now(); });
  setNode(cid, 'research', 'done', `${outliers.length} outliers`);
  log(cid, 'Research', `${source}: found ${found.length} videos, kept ${outliers.length} outliers. Top: "${trunc(outliers[0]?.title, 60)}"`);
  return outliers;
}

/* =========================================================== 2. HOOK AGENT (+ Hook bank) */
async function hooks(cid) {
  const c = getClient(cid); const st = getState(cid);
  setNode(cid, 'hook', 'running', 'Reading how each outlier starts…');
  const known = new Set(st.hookBank.map((h) => h.sourceId));
  const fresh = st.outliers.filter((o) => !known.has(o.id));
  let added = [];
  if (fresh.length) {
    const list = fresh.map((o, i) => `${i + 1}. "${o.title}" (${o.views ? o.views.toLocaleString() + ' views' : 'idea'}) ${trunc(o.description, 120)}`).join('\n');
    const res = await llm.ask('You study viral YouTube Shorts openings. You extract the HOOK (first spoken 1-2 seconds) and turn it into a reusable template.',
      `Niche: ${c.niche}. For each video below, guess its opening spoken hook line and name the hook pattern, and write a reusable template with {topic} placeholder.\n${list}\n\n${langRule(c)} (for "line" and "template").\nJSON {"hooks":[{"n":1,"line":"...","pattern":"Myth bust|Shocking number|Did you know|You're doing it wrong|Secret|Challenge|Story|Question|Comparison|Warning","template":"..."}]}`,
      { json: true, temperature: 0.6, demo: () => ({ hooks: fresh.map((o, i) => demoHook(c, o, i)) }) });
    added = (res.hooks || []).map((h) => { const o = fresh[(h.n || 1) - 1] || fresh[0]; return { id: uid(6), line: h.line, pattern: h.pattern || 'Hook', template: h.template || h.line, sourceId: o.id, sourceTitle: o.title, views: o.views || 0, wins: 0, uses: 0, origin: 'outlier', t: Date.now() }; });
  }
  const bank = updateState(cid, (s) => { s.hookBank = [...added, ...s.hookBank].slice(0, 300); return s.hookBank.length; });
  setNode(cid, 'hook', 'done', `${bank} in bank`);
  setNode(cid, 'hookbank', 'done', `${bank} hooks`);
  log(cid, 'Hook', `Saved ${added.length} new hooks. Hook bank: ${bank}.`);
}

/* =========================================================== 3. STRATEGY AGENT (+ Content map) — decides IF and WHAT to post */
async function strategy(cid, video) {
  const c = getClient(cid); const st = getState(cid);
  setNode(cid, 'strategy', 'running', 'Picking today’s topic…');
  const made = st.contentMap.made.slice(-80).map((m) => m.topic);
  const proven = [...st.contentMap.proven.slice(-40).map((p) => p.topic), ...st.outliers.map((o) => o.title)];
  const topHooks = [...st.hookBank].sort((a, b) => (b.wins * 1e6 + b.views) - (a.wins * 1e6 + a.views)).slice(0, 25);
  const res = await llm.ask('You are the content strategist of a fast-growing YouTube channel. You only greenlight videos with a real chance to beat the channel average. You avoid repeating topics already made.',
    `Channel niche: ${c.niche}\nAudience: ${c.audience}\nFormat: ${c.format === 'long' ? 'long video 4-6 min' : 'YouTube Short ~45s'}\n\nPROVEN (outliers + our hits):\n${proven.slice(0, 45).map((p) => '- ' + p).join('\n')}\n\nALREADY MADE (do not repeat):\n${made.map((m) => '- ' + m).join('\n') || '- none'}\n\nLESSONS:\n${st.lessons.slice(-10).map((l) => '- ' + l.text).join('\n') || '- none'}\n\nHOOK BANK (id: pattern — template):\n${topHooks.map((h) => `${h.id}: ${h.pattern} — ${h.template}`).join('\n')}\n\nPropose 5 candidate topics, each a specific angle (not generic). Score each 0-100 for (viral potential × fit × novelty). Pick the best hook id for each.\nJSON {"candidates":[{"topic":"...","angle":"why this works in one line","score":0,"hookId":"...","basedOn":"which proven video/idea"}]}`,
    { json: true, temperature: 0.7, demo: () => ({ candidates: demoCandidates(c, st, topHooks) }) });
  const cands = (res.candidates || []).filter((x) => x.topic && !made.includes(x.topic)).sort((a, b) => (b.score || 0) - (a.score || 0));
  const best = cands[0];
  const pm = `${st.contentMap.proven.length + st.outliers.length} proven · ${st.contentMap.made.length} made`;
  setNode(cid, 'contentmap', 'done', pm);
  if (!best || (c.autoDecide && (best.score || 0) < c.minTopicScore)) {
    setNode(cid, 'strategy', 'skipped', `Skipped — best idea scored ${best?.score ?? 0} < ${c.minTopicScore}`);
    log(cid, 'Strategy', `No topic strong enough (best: "${trunc(best?.topic, 50)}" ${best?.score ?? 0}/100). Slot skipped — quality over quantity.`, 'warn');
    return null;
  }
  const hook = st.hookBank.find((h) => h.id === best.hookId) || topHooks[0] || null;
  if (hook) updateState(cid, (s) => { const h = s.hookBank.find((x) => x.id === hook.id); if (h) h.uses++; });
  Object.assign(video, { topic: best.topic, angle: best.angle, score: best.score, hook: hook ? { id: hook.id, template: hook.template, pattern: hook.pattern } : null, candidates: cands.slice(0, 5) });
  saveVideo(video);
  setNode(cid, 'strategy', 'done', trunc(best.topic, 48));
  log(cid, 'Strategy', `Picked "${best.topic}" (score ${best.score}). Hook: ${hook ? hook.pattern : 'none'}.`);
  return best;
}

/* =========================================================== 4. SCRIPT AGENT (+ Lessons) */
async function script(cid, video) {
  const c = getClient(cid); const st = getState(cid);
  setNode(cid, 'script', 'running', 'Writing with a hook that already won…');
  const long = c.format === 'long';
  const nLines = long ? '40-55' : '12-15';
  const words = long ? '650-850' : '100-135';
  const lessons = st.lessons.slice(-12).map((l) => '- ' + l.text).join('\n');
  setNode(cid, 'lessons', 'done', `${st.lessons.length} lessons`);
  const res = await llm.ask(`You write viral YouTube ${long ? 'videos' : 'Shorts'} scripts. Voice of the creator: ${c.voiceProfile}. Style: personal claim — talk like you personally found this out ("Maine dekha…", "I tested…") but never invent fake personal experiences that matter for facts. Every line must earn the next line. No fluff, no greetings.`,
    `Topic: ${video.topic}\nAngle: ${video.angle || ''}\nOpen with this proven hook pattern: ${video.hook ? `${video.hook.pattern} — ${video.hook.template}` : 'a bold surprising first line'}\n${langRule(c)}\nLength: ${nLines} lines, total ${words} words. Line 1 = hook (max 12 words). Build curiosity, pay it off, last line = short call to follow/subscribe.\n${lessons ? 'APPLY THESE LESSONS FROM PAST VIDEOS:\n' + lessons : ''}\n\nFor each line also give: "keyword" (1-3 words shown big on screen, same language), "visual" (English prompt describing an image for this line), "search" (2-3 English words for stock footage), "emphasis" (1-2 words from the line to highlight).\nList factual claims separately in English.\nJSON {"title_hook":"max 6 words on-screen hook","lines":[{"text":"...","keyword":"...","visual":"...","search":"...","emphasis":["..."]}],"claims":[{"line":1,"claim_en":"..."}]}`,
    { json: true, temperature: 0.85, demo: () => demoScript(c, video) });
  const lines = (res.lines || []).filter((l) => l.text && l.text.trim()).map((l) => ({ ...l, text: l.text.trim() }));
  if (lines.length < 3) throw new Error('Script agent returned too few lines');
  video.script = { titleHook: res.title_hook || video.topic, lines, claims: res.claims || [] };
  video.status = 'scripting'; saveVideo(video);
  setNode(cid, 'script', 'done', `${lines.length} lines · Personal-claim`);
  log(cid, 'Script', `Wrote ${lines.length} lines. Hook: "${trunc(lines[0].text, 70)}"`);
}

/* =========================================================== 5. FACT CHECK */
async function wiki(q) {
  const h = { 'user-agent': 'YTAutomationOffice/1.0 (self-hosted)' };
  const r = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&srlimit=2&utf8=1`, { headers: h });
  const d = await r.json();
  return (d.query?.search || []).map((x) => ({ title: x.title, snippet: x.snippet.replace(/<[^>]+>/g, ''), url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(x.title.replace(/ /g, '_')) }));
}
async function factCheck(cid, video) {
  const c = getClient(cid);
  setNode(cid, 'factcheck', 'running', 'Checking claims…');
  const claims = (video.script.claims || []).slice(0, 6);
  const sources = [];
  for (const cl of claims) { try { const s = await wiki(cl.claim_en); cl.sources = s; sources.push(...s); } catch { cl.sources = []; } }
  let verdict = { results: claims.map((cl, i) => ({ i, status: 'uncertain' })) };
  if (claims.length && !isDemo()) {
    verdict = await llm.ask('You are a careful fact-checker. Use the evidence snippets plus well-established knowledge. Mark "unsupported" only when the claim is likely false or exaggerated; "uncertain" when it cannot be backed.',
      claims.map((cl, i) => `Claim ${i}: ${cl.claim_en}\nEvidence:\n${(cl.sources || []).map((s) => `- [${s.title}] ${s.snippet}`).join('\n') || '- none found'}`).join('\n\n') + '\n\nJSON {"results":[{"i":0,"status":"supported|uncertain|unsupported","note":"..."}]}',
      { json: true, temperature: 0.1, demo: () => verdict }).catch(() => verdict);
  }
  const flags = (verdict.results || []).filter((r) => r.status !== 'supported').map((r) => ({ ...claims[r.i], status: r.status, note: r.note }));
  // rewrite flagged lines so the video never states what it can't back up
  const bad = flags.filter((f) => f.status === 'unsupported' || f.status === 'uncertain');
  if (bad.length && !isDemo()) {
    const fix = await llm.ask('You edit video scripts to remove or soften claims that cannot be verified, keeping the line short and punchy.',
      `${langRule(c)}\nRewrite these lines so they are accurate (hedge with "maana jaata hai"/"reportedly" or replace with a verifiable fact):\n${bad.map((f) => `Line ${f.line}: "${video.script.lines[(f.line || 1) - 1]?.text}" — problem: ${f.note || f.status}`).join('\n')}\nJSON {"fixes":[{"line":1,"text":"..."}]}`,
      { json: true, temperature: 0.3, demo: () => ({ fixes: [] }) }).catch(() => ({ fixes: [] }));
    (fix.fixes || []).forEach((f) => { const l = video.script.lines[(f.line || 1) - 1]; if (l && f.text) { l.original = l.text; l.text = f.text; } });
  }
  video.factcheck = { checked: claims.length, flags: flags.map((f) => ({ claim: f.claim_en, status: f.status, note: f.note })), sources: [...new Map(sources.map((s) => [s.url, s])).values()].slice(0, 12), rewritten: bad.length };
  saveVideo(video);
  const unsupported = flags.filter((f) => f.status === 'unsupported').length;
  setNode(cid, 'factcheck', 'done', `${flags.length} flags · ${video.factcheck.sources.length} sources`);
  log(cid, 'Fact check', `${claims.length} claims checked, ${flags.length} flagged${bad.length ? `, ${bad.length} lines rewritten` : ''}.`);
  return { risky: claims.length > 0 && unsupported / claims.length > 0.5 };
}

/* =========================================================== 6. PICK A STYLE */
function pickStyle(cid, video) {
  const c = getClient(cid); const s = getSettings();
  let style = c.style;
  if (style === 'auto') {
    const pool = ['boxworld', 'neon', 'chapters', 'aiimage'];
    if (s.pexelsKey) pool.push('stock', 'stock');
    const recent = store.listVideos(cid).slice(0, 3).map((v) => v.style);
    style = pick(pool.filter((p) => !recent.slice(0, 1).includes(p)));
  }
  video.style = style; saveVideo(video);
  setNode(cid, 'style', 'done', { boxworld: 'box world', neon: 'neon', chapters: 'chapters', stock: 'stock footage', aiimage: 'AI images' }[style] || style);
  log(cid, 'Style', `Style for this video: ${style}.`);
  return style;
}

/* =========================================================== 7. VIDEO AGENT (voice, music, scenes, captions) */
function pickMusic(c) {
  if (!c.music) return null;
  const dir = path.join(__dirname, '..', 'music');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(mp3|wav|m4a|ogg)$/i.test(f)) : [];
  return files.length ? path.join(dir, pick(files)) : 'generated';
}
async function makeVideo(cid, video, { forceGenerated = false } = {}) {
  const c = getClient(cid); const dir = videoDir(cid, video.id);
  setNode(cid, 'video', 'running', 'Voice…');
  video.status = 'rendering'; saveVideo(video);
  const work = ensureDir(path.join(dir, 'work'));
  const scenes = []; let engine = '';
  for (let i = 0; i < video.script.lines.length; i++) {
    const l = video.script.lines[i];
    const a = await tts.synth(l.text, path.join(work, `voice${String(i).padStart(3, '0')}.wav`), { voice: c.voice, rate: c.voiceRate });
    engine = a.engine;
    let vis = { type: 'generated' };
    if (!forceGenerated && (video.style === 'stock' || video.style === 'aiimage')) {
      setNode(cid, 'video', 'running', `Scene ${i + 1}/${video.script.lines.length} visuals…`);
      vis = await getVisual(video.style, l, path.join(work, `vis${String(i).padStart(3, '0')}`), { portrait: c.format !== 'long' });
    }
    scenes.push({ text: l.text, keyword: l.keyword, emphasis: l.emphasis || [], audio: a.file, visualFile: vis });
  }
  if (engine === 'silent') log(cid, 'Video', 'No TTS engine reachable — rendered with silent voice. Install edge-tts (pip install edge-tts).', 'warn');
  const music = pickMusic(c);
  const name = slug(video.topic) + '.mp4';
  const out = path.join(dir, name);
  const res = await render(scenes, { dir, format: c.format, style: video.style, title: video.script.titleHook, musicFile: music, out, onProgress: (p) => setNode(cid, 'video', 'running', p) });
  video.files.video = name; video.duration = res.duration; video.voiceEngine = engine; video.music = music === 'generated' ? 'generated pad' : music ? path.basename(music) : 'none';
  video.render = { W: res.W, H: res.H, scenes: res.scenes.length };
  saveVideo(video);
  setNode(cid, 'video', 'done', `${name} · ${res.duration.toFixed(0)}s`);
  log(cid, 'Video', `Rendered ${name} (${res.duration.toFixed(1)}s, ${res.scenes.length} scenes, voice: ${engine}, music: ${video.music}).`);
  return res;
}

/* =========================================================== 8. FRAME CHECK */
async function checkFrames(cid, video) {
  const dir = videoDir(cid, video.id);
  setNode(cid, 'framecheck', 'running', 'Inspecting frames…');
  video.status = 'checking'; saveVideo(video);
  const opts = () => ({ expectedDur: video.duration, W: video.render.W, H: video.render.H, script: video.script.lines.map((l) => l.text).join(' '), silentVoiceOk: video.voiceEngine === 'silent', dir });
  let r = await frameCheck(path.join(dir, video.files.video), opts());
  for (let round = 1; !r.ok && round <= 2; round++) {
    log(cid, 'Frame check', `Round ${round}: problems found (${r.issues.join('; ')}). Fixing and re-rendering…`, 'warn');
    await makeVideo(cid, video, { forceGenerated: true });
    r = await frameCheck(path.join(dir, video.files.video), opts());
  }
  video.framecheck = { ok: r.ok, issues: r.issues, warnings: r.warnings, frames: r.framesChecked };
  if (r.sheet) video.files.sheet = path.basename(r.sheet);
  saveVideo(video);
  // clean heavy temp files
  fs.rmSync(path.join(dir, 'work'), { recursive: true, force: true });
  setNode(cid, 'framecheck', r.ok ? 'done' : 'error', r.ok ? `CLEAN · ${r.framesChecked} frames${r.warnings.length ? ` · ${r.warnings.length} notes` : ''}` : r.issues[0]);
  log(cid, 'Frame check', r.ok ? `CLEAN: checked all ${r.framesChecked} frames on the contact sheet${r.warnings.length ? ' (notes: ' + r.warnings.join('; ') + ')' : ''}.` : `FAILED: ${r.issues.join('; ')}`, r.ok ? 'info' : 'error');
  return r.ok;
}

/* =========================================================== 9. COVER + CAPTION (title, description, tags) */
async function cover(cid, video) {
  const c = getClient(cid); const dir = videoDir(cid, video.id);
  setNode(cid, 'cover', 'running', 'Best frame, title, tags…');
  const long = c.format === 'long';
  const meta = await llm.ask('You are a YouTube SEO + packaging expert. Titles are curiosity-driven, honest, under 70 characters.',
    `Video topic: ${video.topic}\nScript:\n${video.script.lines.map((l) => l.text).join('\n')}\n${langRule(c)} (title & description). Audience: ${c.audience}.\nJSON {"title":"...","description":"2-4 short lines + 3-5 hashtags${long ? '' : ' incl #shorts'}","tags":["10-15 tags"],"cover_text":"max 5 words for thumbnail"}`,
    { json: true, temperature: 0.7, demo: () => ({ title: trunc(video.script.titleHook + (long ? '' : ' #shorts'), 90), description: `${video.topic}\n\n${long ? '' : '#shorts '}#facts #${slug(c.niche).replace(/-/g, '')}`, tags: [c.niche, video.topic, 'facts', 'shorts', 'hindi'], cover_text: video.script.titleHook }) });
  video.title = trunc(meta.title || video.topic, 100);
  if (!long && !/#shorts/i.test(video.title + ' ' + (meta.description || ''))) meta.description = (meta.description || '') + '\n#shorts';
  video.description = meta.description || '';
  if (video.factcheck?.sources?.length) video.description += '\n\nSources:\n' + video.factcheck.sources.slice(0, 4).map((s) => s.url).join('\n');
  video.tags = (meta.tags || []).map(String).slice(0, 20);
  const coverFile = await makeCover(path.join(dir, video.files.video), { title: meta.cover_text || video.script.titleHook, at: 0.7, W: video.render.W, H: video.render.H, dir });
  if (coverFile) video.files.cover = 'cover.jpg';
  saveVideo(video);
  setNode(cid, 'cover', 'done', trunc(video.title, 44));
  log(cid, 'Cover + caption', `Title: "${video.title}" · ${video.tags.length} tags.`);
}

/* =========================================================== 10. YOU TAP YES (approval) */
function chatFor(c) { return c.telegramChatId || getSettings().telegramChatId; }
async function requestApproval(cid, video) {
  const c = getClient(cid);
  if (c.autoApprove) {
    video.status = 'approved'; video.approvedBy = 'auto'; saveVideo(video);
    setNode(cid, 'approval', 'done', 'auto-approved');
    log(cid, 'Approval', 'Auto-approve is ON — going straight to Post.');
    return true;
  }
  video.status = 'waiting_approval'; saveVideo(video);
  setNode(cid, 'approval', 'waiting', 'Waiting for your tap…');
  const chat = chatFor(c);
  const cap = `<b>${c.name}</b> — new ${c.format === 'long' ? 'video' : 'short'} ready\n\n<b>${escapeHtml(video.title)}</b>\nTopic: ${escapeHtml(video.topic)}\nScore ${video.score}/100 · ${video.duration?.toFixed(0)}s · style ${video.style}\nFact check: ${video.factcheck?.flags?.length || 0} flags`;
  const buttons = [[{ text: '✅ Approve', callback_data: `ok|${cid}|${video.id}` }, { text: '✏️ Edit title', callback_data: `ed|${cid}|${video.id}` }, { text: '❌ Reject', callback_data: `no|${cid}|${video.id}` }]];
  try {
    if (chat) { await tg.sendVideo(chat, path.join(videoDir(cid, video.id), video.files.video), cap, buttons); log(cid, 'Approval', 'Sent to Telegram — tap Approve / Edit / Reject (or use the dashboard).'); }
    else log(cid, 'Approval', 'Waiting for approval on the dashboard (add Telegram in Settings to approve from your phone).');
  } catch (e) { log(cid, 'Approval', 'Telegram send failed: ' + e.message + ' — approve from dashboard.', 'warn'); }
  return false;
}
const escapeHtml = (s) => String(s || '').replace(/[<>&]/g, (m) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[m]));

/* =========================================================== 11. POST (scheduled YouTube upload) */
async function post(cid, video) {
  const c = getClient(cid); const dir = videoDir(cid, video.id);
  setNode(cid, 'post', 'running', 'Uploading…');
  const file = path.join(dir, video.files.video);
  let publishAt = null;
  if (c.scheduleUpload && video.slotAt && video.slotAt - Date.now() > 15 * 60000) publishAt = new Date(video.slotAt).toISOString();
  if (yt.isConnected(cid)) {
    try {
      const d = await yt.upload(cid, file, { title: video.title, description: video.description, tags: video.tags, privacy: c.privacy, publishAt, language: c.language === 'English' ? 'en' : 'hi' });
      video.youtubeId = d.id; video.youtubeUrl = c.format === 'long' ? `https://youtu.be/${d.id}` : `https://youtube.com/shorts/${d.id}`;
      video.postedAt = Date.now(); video.publishAt = publishAt; video.status = 'posted';
      if (c.format === 'long' && video.files.cover) await yt.setThumbnail(cid, d.id, path.join(dir, video.files.cover)).catch((e) => log(cid, 'Post', 'Thumbnail not set: ' + e.message, 'warn'));
      saveVideo(video);
      updateState(cid, (s) => { s.counters.posted++; s.contentMap.made.push({ topic: video.topic, videoId: video.id, t: Date.now() }); });
      setNode(cid, 'post', 'done', publishAt ? `Scheduled ${new Date(publishAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Uploaded');
      log(cid, 'Post', `Uploaded to YouTube: ${video.youtubeUrl}${publishAt ? ' (goes public at ' + new Date(publishAt).toLocaleString() + ')' : ''}`);
      const chat = chatFor(c); if (chat) tg.send(chat, `🚀 Posted: <b>${escapeHtml(video.title)}</b>\n${video.youtubeUrl}`).catch(() => {});
      return true;
    } catch (e) {
      log(cid, 'Post', 'Upload failed: ' + e.message, 'error');
      video.uploadError = e.message;
    }
  }
  // no YouTube login → upload queue (upload by hand), like in the video
  const q = ensureDir(path.join(store.clientDir(cid), 'upload-queue'));
  fs.copyFileSync(file, path.join(q, video.files.video));
  fs.writeFileSync(path.join(q, video.files.video.replace(/\.mp4$/, '.txt')), `TITLE:\n${video.title}\n\nDESCRIPTION:\n${video.description}\n\nTAGS:\n${(video.tags || []).join(', ')}\n`);
  video.status = 'ready_manual'; video.postedAt = Date.now(); saveVideo(video);
  updateState(cid, (s) => { s.contentMap.made.push({ topic: video.topic, videoId: video.id, t: Date.now() }); });
  setNode(cid, 'post', 'waiting', 'No YouTube login — in upload queue');
  log(cid, 'Post', `No YouTube login, so upload by hand: upload-queue/${video.files.video} (title, description and tags in the .txt).`, 'warn');
  return false;
}

/* =========================================================== 12. REPLY AGENT */
async function replies(cid) {
  const c = getClient(cid);
  if (!c.replyEnabled) return;
  if (!yt.isConnected(cid)) { setNode(cid, 'reply', 'idle', 'Connect YouTube to reply'); return; }
  setNode(cid, 'reply', 'running', 'Reading comments…');
  const st = getState(cid);
  let list;
  try { list = await yt.recentComments(cid, 60); } catch (e) { setNode(cid, 'reply', 'error', 'comments failed'); log(cid, 'Reply', e.message, 'error'); return; }
  const todo = list.filter((x) => !x.ownerReplied && !st.replied.includes(x.id) && x.authorChannel !== st.youtube?.channelId).slice(0, c.maxRepliesPerRun);
  if (!todo.length) { setNode(cid, 'reply', 'done', 'All comments answered'); return; }
  const res = await llm.ask(`You reply to YouTube comments AS the creator. Creator voice: ${c.voiceProfile}. Keep replies short (max 25 words), warm, human, no hashtags, no links. Match the commenter's language. If a comment is spam, hateful, or needs no reply, return null for it.`,
    todo.map((x, i) => `${i}. ${x.author}: ${x.text}`).join('\n') + '\n\nJSON {"replies":[{"i":0,"reply":"... or null"}]}',
    { json: true, temperature: 0.8, demo: () => ({ replies: todo.map((x, i) => ({ i, reply: 'Thank you! Aise hi support karte raho 🙌' })) }) });
  let sent = 0;
  for (const r of res.replies || []) {
    const cm = todo[r.i]; if (!cm) continue;
    updateState(cid, (s) => { s.replied.push(cm.id); s.replied = s.replied.slice(-3000); });
    if (!r.reply) continue;
    if (c.replyNeedsApproval) { updateState(cid, (s) => { s.pendingReplies.push({ id: uid(6), parentId: cm.id, comment: cm.text, author: cm.author, reply: r.reply, t: Date.now() }); }); continue; }
    try { await yt.reply(cid, cm.id, r.reply); sent++; } catch (e) { log(cid, 'Reply', 'reply failed: ' + e.message, 'warn'); }
  }
  setNode(cid, 'reply', 'done', c.replyNeedsApproval ? `${getState(cid).pendingReplies.length} replies to approve` : `${sent} replies sent`);
  log(cid, 'Reply', c.replyNeedsApproval ? 'Drafted replies — approve them in the dashboard.' : `Answered ${sent} comments in your voice.`);
}

/* =========================================================== 13. ANALYTICS AGENT → 14. HIT→REMAKE / 15. FLOP→LESSON */
async function analytics(cid) {
  const c = getClient(cid);
  if (!yt.isConnected(cid)) { setNode(cid, 'analytics', 'idle', 'Connect YouTube'); return; }
  const vids = store.listVideos(cid).filter((v) => v.youtubeId);
  const due = vids.filter((v) => !v.verdict && Date.now() - (v.publishAt ? Date.parse(v.publishAt) : v.postedAt) > c.analyticsAfterDays * 864e5);
  setNode(cid, 'analytics', 'running', `After ${c.analyticsAfterDays} days: views, shares, subs`);
  if (!due.length) { setNode(cid, 'analytics', 'done', `${vids.filter((v) => v.verdict).length} checked`); return; }
  const stats = await yt.videoStats(cid, due.map((v) => v.youtubeId)).catch(() => ({}));
  const baseline = vids.filter((v) => v.stats?.views).map((v) => v.stats.views);
  for (const v of due) {
    const s = stats[v.youtubeId] || {};
    const start = new Date((v.publishAt ? Date.parse(v.publishAt) : v.postedAt) - 864e5).toISOString().slice(0, 10);
    const an = await yt.videoAnalytics(cid, v.youtubeId, start).catch(() => null);
    v.stats = { ...s, ...(an || {}) };
    const med = median(baseline) || 0;
    const views = v.stats.views || 0;
    v.verdict = med ? (views >= med * 1.5 ? 'hit' : views <= med * 0.5 ? 'flop' : 'normal') : (views >= 1000 ? 'hit' : views < 200 ? 'flop' : 'normal');
    v.analyzedAt = Date.now(); store.saveVideo(v); baseline.push(views);
    log(cid, 'Analytics', `"${trunc(v.title, 50)}": ${views} views, ${v.stats.shares ?? '?'} shares, +${v.stats.subsGained ?? '?'} subs → ${v.verdict.toUpperCase()}`);
    if (v.verdict === 'hit') await hitRemake(cid, v);
    if (v.verdict === 'flop') await flopLesson(cid, v);
  }
  setNode(cid, 'analytics', 'done', `${vids.filter((v) => v.verdict).length + 0} checked`);
}
async function hitRemake(cid, v) {
  const c = getClient(cid);
  setNode(cid, 'remake', 'running', 'Writing 3 new hooks…');
  const res = await llm.ask('You turn a winning YouTube Short into new winning variations.',
    `This video was a HIT (${v.stats.views} views): "${v.title}"\nHook used: ${v.script?.lines?.[0]?.text}\nTopic: ${v.topic}\n${langRule(c)}\nWrite 3 new hook templates (with {topic}) using the same psychology, and 3 follow-up topics.\nJSON {"hooks":[{"pattern":"...","template":"..."}],"topics":["..."]}`,
    { json: true, demo: () => ({ hooks: [1, 2, 3].map((i) => ({ pattern: 'Remake', template: `Part ${i + 1}: {topic} ka sabse bada raaz` })), topics: [`${v.topic} part 2`] }) });
  updateState(cid, (s) => {
    (res.hooks || []).slice(0, 3).forEach((h) => s.hookBank.unshift({ id: uid(6), line: h.template, pattern: h.pattern, template: h.template, sourceId: v.id, sourceTitle: v.title, views: v.stats.views, wins: 1, uses: 0, origin: 'remake', t: Date.now() }));
    const used = s.hookBank.find((h) => h.id === v.hook?.id); if (used) used.wins++;
    s.contentMap.proven.push({ topic: v.topic, views: v.stats.views, t: Date.now() }, ...(res.topics || []).map((t) => ({ topic: t, views: 0, idea: true, t: Date.now() })));
    s.counters.hits++;
  });
  const st = getState(cid);
  setNode(cid, 'remake', 'done', `${st.counters.hits} hits`);
  setNode(cid, 'hookbank', 'done', `${st.hookBank.length} hooks`);
  log(cid, 'Hit → remake', `3 new hooks → hook bank + content map (from "${trunc(v.title, 40)}").`);
}
async function flopLesson(cid, v) {
  setNode(cid, 'flop', 'running', 'Finding the lesson…');
  const st0 = getState(cid);
  const res = await llm.ask('You are a brutally honest YouTube coach. You find the single most likely reason a Short underperformed.',
    `FLOP: "${v.title}" got ${v.stats.views} views (avg view % ${v.stats.avgViewPct ?? '?'}).\nScript:\n${(v.script?.lines || []).map((l) => l.text).join('\n')}\nExisting lessons:\n${st0.lessons.map((l) => '- ' + l.text).join('\n')}\nGive ONE new, specific, actionable lesson (max 20 words) that every future script must follow.\nJSON {"lesson":"..."}`,
    { json: true, demo: () => ({ lesson: 'Pehli line mein hi number ya shocking fact do — intro mat banao.' }) });
  updateState(cid, (s) => { if (res.lesson) s.lessons.push({ text: res.lesson, from: v.title, t: Date.now() }); s.lessons = s.lessons.slice(-30); s.counters.flops++; });
  const st = getState(cid);
  setNode(cid, 'flop', 'done', `${st.counters.flops} flops`);
  setNode(cid, 'lessons', 'done', `${st.lessons.length} lessons`);
  log(cid, 'Flop → lesson', `New lesson for every future script: "${res.lesson}"`);
}

/* =========================================================== demo (offline) content */
function demoIdeas(c) {
  const n = c.niche;
  return ['Ye 1 cheez sab galat karte hain', 'Iske peeche ka asli science', '99% log ye nahi jaante', 'Isko try mat karna', 'Ye design defect nahi hai', 'Sabse sasta vs sabse mehenga', 'Ye number aapko shock kar dega', 'Duniya ka sabse ajeeb', 'Pehle aur ab', 'Ye myth hai', 'Ek din mein kya hota hai', 'Hidden feature', 'Ye kyun banaya gaya', 'Dimag hila dene wala fact', 'Kabhi socha hai?']
    .map((t) => ({ title: `${n}: ${t}`, why: 'curiosity gap' }));
}
function demoHook(c, o, i) {
  const pats = [['Myth bust', 'Sab sochte hain {topic} aisa hai — galat!'], ['Shocking number', 'Sirf 1 second mein {topic} ke saath ye hota hai'], ['Did you know', 'Kya aap jaante ho {topic} ka ye raaz?'], ["You're doing it wrong", 'Aap {topic} galat use kar rahe ho'], ['Secret', '{topic} ka hidden feature koi nahi batata']];
  const p = pats[i % pats.length];
  return { n: i + 1, line: p[1].replace('{topic}', o.title.split(':').pop().trim()), pattern: p[0], template: p[1] };
}
function demoCandidates(c, st, hooksArr) {
  const made = new Set(st.contentMap.made.map((m) => m.topic));
  const base = st.outliers.length ? st.outliers.map((o) => o.title) : demoIdeas(c).map((x) => x.title);
  return base.filter((t) => !made.has(t)).slice(0, 5).map((t, i) => ({ topic: t, angle: 'proven curiosity gap', score: 82 - i * 6, hookId: hooksArr[i % Math.max(1, hooksArr.length)]?.id }));
}
function demoScript(c, v) {
  const t = v.topic.split(':').pop().trim();
  const L = [
    [(v.hook?.template || 'Kya aap jaante ho {topic} ka ye raaz?').replace('{topic}', t), t.split(' ').slice(0, 2).join(' ')],
    ['Maine iske baare mein research ki, aur jo mila woh shocking tha', 'Shocking'],
    ['Zyada tar log isko bilkul ignore kar dete hain', 'Ignore'],
    ['Lekin asli kahani yahan se shuru hoti hai', 'Asli kahani'],
    ['Pehli baat — ye accident nahi, design hai', 'Design'],
    ['Doosri baat — iska fayda aap roz uthate ho', 'Roz'],
    ['Teesri baat sabse interesting hai', '#3'],
    ['Isko dhyan se dekhoge toh pattern samajh aayega', 'Pattern'],
    ['Aur ek baar samajh gaye, toh kabhi bhoologe nahi', 'Yaad rakho'],
    ['Ab aap apne doston ko bhi ye bata sakte ho', 'Share'],
    ['Aise hi aur facts ke liye follow karo', 'Follow'],
  ];
  return { title_hook: trunc(t, 32), lines: L.map(([text, keyword]) => ({ text, keyword, visual: t, search: t, emphasis: [keyword.toLowerCase()] })), claims: [] };
}

module.exports = { research, hooks, strategy, script, factCheck, pickStyle, makeVideo, checkFrames, cover, requestApproval, post, replies, analytics, hitRemake, flopLesson, chatFor, escapeHtml };
