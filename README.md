# 🎬 YT Automation Office

Autonomous YouTube Shorts / Videos factory — video wale "Content Agent" jaisa pura pipeline, ek **Office dashboard** ke saath jahan har agent live dikhta hai. Sab **free** tools pe chalta hai, aur **multi-client** hai (clients ko sell kar sakte ho).

## Agents (video ke sab + extra)

| Lane | Agent | Kya karta hai |
|---|---|---|
| Research & Write | ⏰ Every day 6 AM | Roz research trigger |
| | 🔎 Research agent | YouTube browse karke views padhta hai, **outliers** dhoondta hai (API key ho toh API, warna browser research) |
| | 🪝 Hook agent → 🏦 Hook bank | Har outlier ka opening hook save karta hai (template bana ke) |
| | 🎯 Strategy agent → 🗺️ Content map | Aaj ka topic chunta hai, repeat avoid karta hai, **weak idea ho toh slot skip** (auto-decide) |
| | ✍️ Script agent ← 📚 Lessons | Jeeta hua hook use karke script likhta hai, past flops ke lessons follow karta hai |
| | 🛡️ Fact check | Claims Wikipedia se check, jo back nahi ho sakta use rewrite |
| Make the Video | 🎨 Pick a style | box world · neon · chapters · stock footage · AI images |
| | 🎬 Video agent | Neural voice (edge-tts), music, scenes, word-pop captions, FFmpeg render |
| | 🔍 Frame check | Black/frozen frames, silent audio, size, duration check + 36-frame contact sheet (+ Gemini vision), problem ho toh re-render |
| | 🖼️ Cover + caption | Best frame thumbnail, SEO title, description, tags |
| | 👍 You tap yes | Telegram pe video + Approve / Edit title / Reject buttons (ya auto-approve) |
| Post & Learn | 🚀 Post | YouTube pe scheduled upload (exact slot time pe public). Login nahi → `upload-queue/` folder |
| | 💬 Reply agent | Comments ka reply aapki voice me (ya approval ke baad) |
| | 📈 Analytics agent | 3 din baad views, shares, subs → hit / flop |
| | 🔥 Hit → remake | 3 naye hooks → hook bank + content map |
| | 🧊 Flop → lesson | 1 lesson → har future script |

## Chalana (Windows)
1. **Node.js** (LTS) install: https://nodejs.org
2. **FFmpeg**: PowerShell me `winget install Gyan.FFmpeg`
3. **Python** (voice ke liye): https://python.org (install karte waqt "Add to PATH" tick)
4. Folder me `START-WINDOWS.bat` double-click → browser me `http://localhost:3000` khulega.

Mac/Linux: `./start.sh`  ·  VPS: `Dockerfile` (upar comment me command).

**Koi npm install nahi** — zero dependencies.

## Free keys (Settings tab)
- **Gemini** (AI brain): https://aistudio.google.com/apikey  · backup **Groq**: https://console.groq.com/keys · ya **Ollama** local
- **Telegram**: @BotFather → /newbot → token; bot ko `/start` bhejo → chat id milega
- **YouTube upload**: Google Cloud Console → project → *YouTube Data API v3* + *YouTube Analytics API* enable → OAuth consent (External, khud ko test user) → OAuth Client ID (*Web application*), redirect URI = `http://localhost:3000/oauth/callback` → Channel tab → **Connect YouTube**
- **Pexels** (optional stock footage): https://www.pexels.com/api/

## Schedule
Channel tab: **X videos per day** ya **every X hours** (1 = har ghante), posting window (start/end hour), daily research hour. Automation ON karo — production slot se ~40 min pehle shuru hota hai aur YouTube pe exact slot time ke liye schedule hota hai.

## Telegram commands
`/status` · `/run 1` (channel 1 ke liye abhi video) · `/pause 1` · `/resume 1` · `/chatid`

## Phone se office dekhna
PC pe app chalu rakho, phir free tunnel: `cloudflared tunnel --url http://localhost:3000` → jo `trycloudflare.com` link mile woh phone pe kholo. **Pehle Settings me Admin password set karo.** (YouTube connect ek baar localhost se kar lo — token save rehta hai.)

## Clients ko sell karna
- Clients tab → Add client → Channel tab me client password + client ka Telegram chat id.
- Client us password se login → sirf apna office/videos dikhega.
- Settings → Brand name = aapka brand (white-label).
- Har client ka apna Google Cloud project (Channel tab → own Client ID/Secret) = alag upload quota.

## ⚠️ Sach baatein (zaroor padho)
- **Unverified Google project** se API upload hui videos **private lock** rehti hain jab tak project YouTube API compliance audit pass na kare (free form). Tab tak Studio se manually public karo, ya `upload-queue` + Telegram flow use karo.
- Quota: default 100 uploads/din per project; comments reply 50 units each (10,000 units/din).
- Har ghante same-template shorts = YouTube "inauthentic/repetitive content" (monetization) risk. **Auto-decide ON**, 2–6 quality shorts/din recommended.
- Free AI tiers ki rate limits hoti hain — 2 providers (Gemini + Groq) daal do toh fallback automatic hai.

## Data
Sab kuch `data/` folder me (JSON + videos). Backup = folder copy.
