@echo off
start "" "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --remote-debugging-port=9222 --no-first-run --no-default-browser-check --user-data-dir="C:\Users\Administrator\AppData\Local\Temp\edge_logged_profile"
echo started
timeout /t 3 2>nul
netstat -ano | findstr ":9222"
