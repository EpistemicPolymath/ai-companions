@echo off
cd /d "E:\Projects\ai-companions"
start "AI Companions (TTS Server)" cmd /k ""E:\Projects\ai-companions\.tts_venv\Scripts\python.exe" tts_server.py"

:: Wait until port 8880 is actually listening before starting Node, no more guessing with timeouts
powershell -NoProfile -Command "while ($true) { try { Invoke-WebRequest -Uri 'http://127.0.0.1:8880/openapi.json' -UseBasicParsing -TimeoutSec 1 | Out-Null; break } catch { Start-Sleep -Milliseconds 500 } }"

start "AI Companions (Node)" cmd /k ""C:\Program Files\nodejs\node.exe" index.js"
timeout /t 2 /nobreak >nul
start "AI Companions (Mic)" cmd /k ""E:\Projects\ai-companions\.venv\Scripts\python.exe" mic_listener.py"