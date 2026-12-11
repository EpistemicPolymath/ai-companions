@echo off
powershell -NoProfile -Command "try { Invoke-RestMethod -Uri 'http://127.0.0.1:8880/shutdown' -Method Post -TimeoutSec 5 | Out-Null } catch {}"
timeout /t 2 /nobreak >nul
powershell -NoProfile -Command "try { Invoke-RestMethod -Uri 'http://127.0.0.1:3777/shutdown' -TimeoutSec 10 | Out-Null } catch {}"
timeout /t 2 /nobreak >nul
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*tts_server.py*' -or $_.CommandLine -like '*mic_listener.py*' -or $_.CommandLine -like '*ai-companions*index.js*' -or $_.CommandLine -like '*AI Companions (*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"