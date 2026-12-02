// Free LLM router: Gemini (free tier) -> Groq (free) -> OpenRouter (:free models) -> Ollama (local) -> Demo templates.
const { getSettings } = require('./store');
const { parseJSONLoose, sleep } = require('./util');

let DEMO_FORCED = process.argv.includes('--demo');

function providers() {
  const s = getSettings();
  const all = [];
  if (s.geminiKey) all.push('gemini');
  if (s.groqKey) all.push('groq');
  if (s.openrouterKey) all.push('openrouter');
  if (s.ollamaUrl && s.llmProvider === 'ollama') all.push('ollama');
  if (DEMO_FORCED || s.llmProvider === 'demo') return ['demo'];
  if (s.llmProvider && s.llmProvider !== 'auto') {
    const i = all.indexOf(s.llmProvider);
    if (i > 0) { all.splice(i, 1); all.unshift(s.llmProvider); }
    if (i < 0 && s.llmProvider === 'ollama') all.unshift('ollama');
  }
  return all.length ? all : ['demo'];
}
function activeProvider() { return providers()[0]; }

async function post(url, body, headers = {}, timeoutMs = 90000) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const txt = await r.text();
    if (!r.ok) { const e = new Error(`${r.status} ${txt.slice(0, 300)}`); e.status = r.status; throw e; }
    return JSON.parse(txt);
  } finally { clearTimeout(tm); }
}

async function callProvider(p, system, prompt, { json, temperature = 0.8, images = [] }) {
  const s = getSettings();
  if (p === 'gemini') {
    const parts = [{ text: prompt }, ...images.map((im) => ({ inline_data: { mime_type: im.mime || 'image/jpeg', data: im.base64 } }))];
    const body = {
      contents: [{ role: 'user', parts }],
      systemInstruction: { parts: [{ text: system }] },
      generationConfig: { temperature, ...(json ? { responseMimeType: 'application/json' } : {}) },
    };
    const d = await post(`https://generativelanguage.googleapis.com/v1beta/models/${s.geminiModel}:generateContent?key=${encodeURIComponent(s.geminiKey)}`, body);
    return (d.candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join('');
  }
  if (p === 'groq' || p === 'openrouter') {
    const url = p === 'groq' ? 'https://api.groq.com/openai/v1/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions';
    const key = p === 'groq' ? s.groqKey : s.openrouterKey;
    const model = p === 'groq' ? s.groqModel : s.openrouterModel;
    const body = { model, temperature, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }], ...(json ? { response_format: { type: 'json_object' } } : {}) };
    const d = await post(url, body, { authorization: `Bearer ${key}` });
    return d.choices?.[0]?.message?.content || '';
  }
  if (p === 'ollama') {
    const d = await post(`${s.ollamaUrl.replace(/\/$/, '')}/api/chat`, { model: s.ollamaModel, stream: false, ...(json ? { format: 'json' } : {}), options: { temperature }, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] }, {}, 300000);
    return d.message?.content || '';
  }
  throw new Error('demo');
}

// ask(): returns text (or parsed JSON when json=true). `demo` = function giving offline fallback output.
async function ask(system, prompt, opts = {}) {
  const list = providers();
  let lastErr;
  for (const p of list) {
    if (p === 'demo') break;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const out = await callProvider(p, system, prompt + (opts.json ? '\n\nReturn ONLY valid JSON.' : ''), opts);
        if (!opts.json) return out.trim();
        const parsed = parseJSONLoose(out);
        if (parsed) return parsed;
        throw new Error('LLM did not return JSON');
      } catch (e) {
        lastErr = e;
        if (e.status === 429 || e.status === 503 || e.status === 500) { await sleep(4000 * (attempt + 1)); continue; }
        if (e.message === 'LLM did not return JSON' && attempt < 2) continue;
        break; // try next provider
      }
    }
  }
  if (opts.demo) return opts.demo();
  throw lastErr || new Error('No LLM configured');
}

module.exports = { ask, activeProvider, providers, setDemo: (v) => { DEMO_FORCED = v; } };
