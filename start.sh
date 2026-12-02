#!/usr/bin/env bash
# Mac / Linux launcher
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Install Node.js 20+ from https://nodejs.org"; exit 1; }
command -v ffmpeg >/dev/null || { echo "Install ffmpeg (mac: brew install ffmpeg | ubuntu: sudo apt install ffmpeg)"; exit 1; }
python3 -m edge_tts --help >/dev/null 2>&1 || python3 -m pip install --user edge-tts || python3 -m pip install --break-system-packages edge-tts
node server.js
