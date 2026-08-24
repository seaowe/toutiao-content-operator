@echo off
echo Step 1: Killing existing Edge...
taskkill /F /IM msedge.exe /T 2>nul
timeout /t 2 2>nul

echo Step 2: Cleaning temp profile directory...
rd /s /q "C:\Users\Administrator\AppData\Local\Temp\edge_real_profile" 2>nul
mkdir "C:\Users\Administrator\AppData\Local\Temp\edge_real_profile" 2>nul

echo Step 3: Copying your Edge profile (this preserves login cookies)...
xcopy /E /I /H /Y "C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default" "C:\Users\Administrator\AppData\Local\Temp\edge_real_profile\"

echo Step 4: Launching Edge with copied profile...
start "" "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --remote-debugging-port=9222 --no-first-run --no-default-browser-check --user-data-dir="C:\Users\Administrator\AppData\Local\Temp\edge_real_profile"

echo Waiting for CDP port 9222...
timeout /t 5 2>nul
netstat -ano | findstr ":9222"
echo Done. Edge should be open now.
