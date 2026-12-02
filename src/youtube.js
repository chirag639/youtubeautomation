// YouTube: browser-style research (no key), Data API v3, OAuth upload, comments, analytics. Pure fetch.
const fs = require('fs');
const { getSettings, getClient, getState, updateState } = require('./store');
const { parseCount } = require('./util');

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
];

function creds(cid) {
  const s = getSettings(); const c = getClient(cid) || {};
  return { id: c.googleClientId || s.googleClientId, secret: c.googleClientSecret || s.googleClientSecret, redirect: s.baseUrl.replace(/\/$/, '') + '/oauth/callback' };
}
function authUrl(cid) {
  const c = creds(cid);
  if (!c.id) throw new Error('Google Client ID missing (Settings)');
  const q = new URLSearchParams({ client_id: c.id, redirect_uri: c.redirect, response_type: 'code', access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', scope: SCOPES.join(' '), state: cid });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + q;
}
async function exchangeCode(cid, code) {
  const c = creds(cid);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: c.id, client_secret: c.secret, redirect_uri: c.redirect, grant_type: 'authorization_code' }) });
  const d = await r.json();
  if (!d.refresh_token && !d.access_token) throw new Error('OAuth failed: ' + JSON.stringify(d));
  const tok = { refresh_token: d.refresh_token, access_token: d.access_token, expires: Date.now() + (d.expires_in || 3500) * 1000 };
  updateState(cid, (st) => { st.youtube = { ...(st.youtube || {}), ...tok, refresh_token: tok.refresh_token || st.youtube?.refresh_token }; });
  const ch = await api(cid, 'GET', 'channels', { part: 'snippet,statistics', mine: 'true' });
  const item = ch.items?.[0];
  if (item) updateState(cid, (st) => { st.youtube.channelId = item.id; st.youtube.channelTitle = item.snippet.title; st.youtube.subs = Number(item.statistics.subscriberCount || 0); st.youtube.thumb = item.snippet.thumbnails?.default?.url; });
  return item;
}
async function accessToken(cid) {
  const st = getState(cid); const y = st.youtube;
  if (!y?.refresh_token) return null;
  if (y.access_token && y.expires > Date.now() + 60000) return y.access_token;
  const c = creds(cid);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, refresh_token: y.refresh_token, grant_type: 'refresh_token' }) });
  const d = await r.json();
  if (!d.access_token) throw new Error('Token refresh failed: ' + JSON.stringify(d).slice(0, 200));
  updateState(cid, (s) => { s.youtube.access_token = d.access_token; s.youtube.expires = Date.now() + d.expires_in * 1000; });
  return d.access_token;
}
const isConnected = (cid) => !!getState(cid).youtube?.refresh_token;

async function api(cid, method, resource, params = {}, body, base = 'https://www.googleapis.com/youtube/v3/') {
  const s = getSettings();
  const tok = cid ? await accessToken(cid).catch(() => null) : null;
  const q = new URLSearchParams(params);
  if (!tok) { if (!s.youtubeApiKey) throw new Error('No YouTube API key / login'); q.set('key', s.youtubeApiKey); }
  const r = await fetch(base + resource + '?' + q, { method, headers: { ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text();
  if (!r.ok) throw new Error(`YouTube ${resource} ${r.status}: ${txt.slice(0, 300)}`);
  return txt ? JSON.parse(txt) : {};
}
const canUseApi = (cid) => !!getSettings().youtubeApiKey || isConnected(cid);

/* -------- research: Data API (outlier = views vs channel subs) -------- */
async function searchApi(cid, query, { days = 21, max = 25, short = true, lang } = {}) {
  const after = new Date(Date.now() - days * 864e5).toISOString();
  const sr = await api(cid, 'GET', 'search', { part: 'snippet', q: query, type: 'video', order: 'viewCount', publishedAfter: after, maxResults: String(max), ...(short ? { videoDuration: 'short' } : {}), ...(lang ? { relevanceLanguage: lang } : {}) });
  const ids = (sr.items || []).map((i) => i.id.videoId).filter(Boolean);
  if (!ids.length) return [];
  const vs = await api(cid, 'GET', 'videos', { part: 'snippet,statistics,contentDetails', id: ids.join(',') });
  const chIds = [...new Set(vs.items.map((v) => v.snippet.channelId))];
  const cs = await api(cid, 'GET', 'channels', { part: 'statistics', id: chIds.join(',') });
  const subs = Object.fromEntries(cs.items.map((c) => [c.id, Number(c.statistics.subscriberCount || 0)]));
  return vs.items.map((v) => ({
    id: v.id, title: v.snippet.title, channel: v.snippet.channelTitle, description: (v.snippet.description || '').slice(0, 300),
    views: Number(v.statistics.viewCount || 0), likes: Number(v.statistics.likeCount || 0), comments: Number(v.statistics.commentCount || 0),
    subs: subs[v.snippet.channelId] || 0, published: v.snippet.publishedAt, url: `https://youtube.com/shorts/${v.id}`, source: 'api',
  }));
}

/* -------- research: "Browser research" — reads the public YouTube search page, no key -------- */
async function searchBrowser(query, { short = true } = {}) {
  const sp = short ? '&sp=EgQQARgB' : '';
  const r = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${sp}&hl=en&gl=IN`, {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' },
  });
  const html = await r.text();
  const m = html.match(/var ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s) || html.match(/ytInitialData"\]\s*=\s*(\{.+?\});/s);
  if (!m) throw new Error('Could not read YouTube page');
  const data = JSON.parse(m[1]);
  const out = []; const seen = new Set();
  const txt = (o) => (o ? o.simpleText || (o.runs || []).map((x) => x.text).join('') || o.content || '' : '');
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (o.videoRenderer) {
      const v = o.videoRenderer;
      if (v.videoId && !seen.has(v.videoId)) { seen.add(v.videoId); out.push({ id: v.videoId, title: txt(v.title), channel: txt(v.ownerText), views: parseCount(txt(v.viewCountText)), published: txt(v.publishedTimeText), length: txt(v.lengthText), url: `https://youtube.com/watch?v=${v.videoId}`, source: 'browser' }); }
    }
    if (o.shortsLockupViewModel) {
      const v = o.shortsLockupViewModel;
      const id = v.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId;
      if (id && !seen.has(id)) { seen.add(id); out.push({ id, title: v.overlayMetadata?.primaryText?.content || '', channel: '', views: parseCount(v.overlayMetadata?.secondaryText?.content), url: `https://youtube.com/shorts/${id}`, source: 'browser' }); }
    }
    if (o.reelItemRenderer) {
      const v = o.reelItemRenderer;
      if (v.videoId && !seen.has(v.videoId)) { seen.add(v.videoId); out.push({ id: v.videoId, title: txt(v.headline), channel: '', views: parseCount(txt(v.viewCountText)), url: `https://youtube.com/shorts/${v.videoId}`, source: 'browser' }); }
    }
    for (const k in o) walk(o[k]);
  })(data);
  return out;
}

/* -------- upload (resumable, Shorts-friendly) -------- */
async function upload(cid, file, { title, description, tags, privacy = 'public', publishAt, categoryId = '22', madeForKids = false, language }) {
  const tok = await accessToken(cid);
  if (!tok) throw new Error('YouTube not connected');
  const size = fs.statSync(file).size;
  const status = { privacyStatus: publishAt ? 'private' : privacy, selfDeclaredMadeForKids: madeForKids, ...(publishAt ? { publishAt } : {}) };
  const meta = { snippet: { title: title.slice(0, 100), description: description.slice(0, 4900), tags: (tags || []).slice(0, 30), categoryId, ...(language ? { defaultLanguage: language, defaultAudioLanguage: language } : {}) }, status };
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size), 'x-upload-content-type': 'video/mp4' }, body: JSON.stringify(meta),
  });
  if (!init.ok) throw new Error('Upload init failed: ' + (await init.text()).slice(0, 300));
  const loc = init.headers.get('location');
  const put = await fetch(loc, { method: 'PUT', headers: { 'content-type': 'video/mp4', 'content-length': String(size) }, body: fs.readFileSync(file) });
  const d = await put.json().catch(() => ({}));
  if (!put.ok || !d.id) throw new Error('Upload failed: ' + JSON.stringify(d).slice(0, 300));
  return d;
}
async function setThumbnail(cid, videoId, jpg) {
  const tok = await accessToken(cid);
  const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${videoId}`, { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': 'image/jpeg' }, body: fs.readFileSync(jpg) });
  if (!r.ok) throw new Error('Thumbnail: ' + (await r.text()).slice(0, 200));
}

/* -------- comments -------- */
async function recentComments(cid, max = 50) {
  const ch = getState(cid).youtube?.channelId;
  const d = await api(cid, 'GET', 'commentThreads', { part: 'snippet,replies', allThreadsRelatedToChannelId: ch, maxResults: String(max), order: 'time', textFormat: 'plainText' });
  return (d.items || []).map((t) => ({
    id: t.id, videoId: t.snippet.videoId, author: t.snippet.topLevelComment.snippet.authorDisplayName,
    authorChannel: t.snippet.topLevelComment.snippet.authorChannelId?.value, text: t.snippet.topLevelComment.snippet.textDisplay,
    replies: t.snippet.totalReplyCount, ownerReplied: (t.replies?.comments || []).some((c) => c.snippet.authorChannelId?.value === ch),
  }));
}
async function reply(cid, parentId, text) {
  return api(cid, 'POST', 'comments', { part: 'snippet' }, { snippet: { parentId, textOriginal: text } });
}

/* -------- analytics -------- */
async function videoStats(cid, ids) {
  const d = await api(cid, 'GET', 'videos', { part: 'statistics', id: ids.join(',') });
  return Object.fromEntries((d.items || []).map((v) => [v.id, { views: +v.statistics.viewCount || 0, likes: +v.statistics.likeCount || 0, comments: +v.statistics.commentCount || 0 }]));
}
async function videoAnalytics(cid, videoId, startDate) {
  const end = new Date().toISOString().slice(0, 10);
  const d = await api(cid, 'GET', 'reports', { ids: 'channel==MINE', startDate, endDate: end, metrics: 'views,shares,subscribersGained,averageViewPercentage,likes', filters: 'video==' + videoId }, null, 'https://youtubeanalytics.googleapis.com/v2/');
  const row = d.rows?.[0] || [];
  return { views: row[0] || 0, shares: row[1] || 0, subsGained: row[2] || 0, avgViewPct: row[3] || 0, likes: row[4] || 0 };
}

module.exports = { authUrl, exchangeCode, accessToken, isConnected, canUseApi, searchApi, searchBrowser, upload, setThumbnail, recentComments, reply, videoStats, videoAnalytics, api };
