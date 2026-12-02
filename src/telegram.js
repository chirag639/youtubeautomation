// Telegram bot (free): approvals with buttons, status commands. Long-polling, no webhook needed.
const fs = require('fs');
const path = require('path');
const { getSettings } = require('./store');
const { sleep } = require('./util');

const handlers = { callback: null, text: null };
let running = false, offset = 0, lastOk = 0, lastErr = '';

const base = () => `https://api.telegram.org/bot${getSettings().telegramToken}/`;
const enabled = () => !!getSettings().telegramToken;

async function call(method, body) {
  const r = await fetch(base() + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json();
  if (!d.ok) throw new Error(`Telegram ${method}: ${d.description}`);
  return d.result;
}
async function upload(method, field, file, fields) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  fd.append(field, new Blob([fs.readFileSync(file)]), path.basename(file));
  const r = await fetch(base() + method, { method: 'POST', body: fd });
  const d = await r.json();
  if (!d.ok) throw new Error(`Telegram ${method}: ${d.description}`);
  return d.result;
}

async function send(chatId, text, buttons) {
  if (!enabled() || !chatId) return null;
  return call('sendMessage', { chat_id: chatId, text: text.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}) });
}
async function sendVideo(chatId, file, caption, buttons) {
  if (!enabled() || !chatId) return null;
  const size = fs.statSync(file).size;
  if (size > 49 * 1024 * 1024) return send(chatId, caption + '\n\n(Video >50MB — dashboard pe dekho)', buttons);
  return upload('sendVideo', 'video', file, { chat_id: chatId, caption: caption.slice(0, 1000), parse_mode: 'HTML', supports_streaming: true, reply_markup: buttons ? { inline_keyboard: buttons } : undefined });
}
async function sendPhoto(chatId, file, caption, buttons) {
  if (!enabled() || !chatId) return null;
  return upload('sendPhoto', 'photo', file, { chat_id: chatId, caption: caption.slice(0, 1000), parse_mode: 'HTML', reply_markup: buttons ? { inline_keyboard: buttons } : undefined });
}

async function loop() {
  if (running) return; running = true;
  while (running) {
    if (!enabled()) { await sleep(5000); continue; }
    try {
      const ups = await call('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] });
      lastOk = Date.now(); lastErr = '';
      for (const u of ups) {
        offset = u.update_id + 1;
        try {
          if (u.callback_query && handlers.callback) {
            const q = u.callback_query;
            const answer = await handlers.callback(q.data, q.message?.chat?.id, q.from);
            await call('answerCallbackQuery', { callback_query_id: q.id, text: answer || 'OK' }).catch(() => {});
          } else if (u.message?.text && handlers.text) {
            await handlers.text(u.message.text, u.message.chat.id, u.message.from);
          }
        } catch (e) { console.error('telegram handler', e.message); }
      }
    } catch (e) { lastErr = e.message; await sleep(8000); }
  }
}
const status = () => ({ enabled: enabled(), ok: enabled() && Date.now() - lastOk < 90000, error: lastErr });

module.exports = { send, sendVideo, sendPhoto, loop, status, on: (type, fn) => { handlers[type] = fn; }, stop: () => { running = false; } };
