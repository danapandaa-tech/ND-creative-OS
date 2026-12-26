@echo off
cd /d "%~dp0"
echo Creator OS test copy. Keep this window open while you look around.
start "" /min cmd /c "timeout /t 6 >nul & start http://127.0.0.1:3100"
node scripts\private-local.mjs
pause
