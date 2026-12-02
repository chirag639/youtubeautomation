@echo off
title YT Automation Office
cd /d "%~dp0"
echo ==============================================
echo    YT Automation Office - starting...
echo ==============================================
where node >nul 2>nul || (echo [X] Node.js nahi mila. https://nodejs.org se LTS install karo. & pause & exit /b)
where ffmpeg >nul 2>nul || (echo [!] FFmpeg nahi mila. Command chalao:  winget install Gyan.FFmpeg   phir ye file dobara kholo. & pause & exit /b)
python -m edge_tts --help >nul 2>nul || (echo Installing free neural voice [edge-tts]... & python -m pip install edge-tts)
start "" http://localhost:3000
node server.js
pause
