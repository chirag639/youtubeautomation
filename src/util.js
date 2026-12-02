// Small helpers shared by every module (no npm dependencies).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = (n = 8) => crypto.randomBytes(n).toString('hex').slice(0, n);
const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').slice(0, 40) || 'video';

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); return p; }

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJSON(file, data) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// Run a command, resolve {code, stdout, stderr}. Never throws unless spawn itself fails.
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '';
    let p;
    try { p = spawn(cmd, args, { windowsHide: true, ...opts }); }
    catch (e) { return resolve({ code: -1, stdout: '', stderr: String(e) }); }
    p.stdout && p.stdout.on('data', (d) => { stdout += d; if (stdout.length > 2e6) stdout = stdout.slice(-1e6); });
    p.stderr && p.stderr.on('data', (d) => { stderr += d; if (stderr.length > 2e6) stderr = stderr.slice(-1e6); });
    p.on('error', (e) => resolve({ code: -1, stdout, stderr: stderr + String(e) }));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function hasCmd(cmd, args = ['-version']) {
  const r = await run(cmd, args);
  return r.code === 0;
}

async function mediaDuration(file) {
  const r = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
  const d = parseFloat(r.stdout.trim());
  return isFinite(d) ? d : 0;
}

// Pull the first JSON object/array out of an LLM answer.
function parseJSONLoose(text) {
  if (!text) return null;
  if (typeof text === 'object') return text;
  let t = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/,'').trim();
  try { return JSON.parse(t); } catch {}
  const starts = [t.indexOf('{'), t.indexOf('[')].filter((i) => i >= 0);
  if (!starts.length) return null;
  const s = Math.min(...starts);
  const open = t[s], close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false;
  for (let i = s; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) { try { return JSON.parse(t.slice(s, i + 1)); } catch { return null; } } }
  }
  return null;
}

const todayKey = (d = new Date()) => d.toLocaleDateString('en-CA'); // YYYY-MM-DD local
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function parseCount(txt) {
  // "1.2M views", "12K", "1,234,567 views", "12 लाख"
  if (txt == null) return 0;
  const s = String(txt).replace(/,/g, '').trim();
  const m = s.match(/([\d.]+)\s*([KMB]|lakh|लाख|crore|करोड़)?/i);
  if (!m) return 0;
  let n = parseFloat(m[1]);
  const u = (m[2] || '').toLowerCase();
  if (u === 'k') n *= 1e3; else if (u === 'm') n *= 1e6; else if (u === 'b') n *= 1e9;
  else if (u === 'lakh' || u === 'लाख') n *= 1e5; else if (u === 'crore' || u === 'करोड़') n *= 1e7;
  return Math.round(n);
}

module.exports = { sleep, uid, slug, ensureDir, readJSON, writeJSON, run, hasCmd, mediaDuration, parseJSONLoose, todayKey, pick, median, clamp, parseCount };
