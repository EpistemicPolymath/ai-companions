@echo off
cd /d "E:\Projects\ai-companions"
start "AI Companions (Node)" cmd /c ""C:\Program Files\nodejs\node.exe" index.js"
timeout /t 2 /nobreak >nul
start "AI Companions (Mic)" cmd /c ""E:\Projects\ai-companions\.venv\Scripts\python.exe" mic_listener.py"