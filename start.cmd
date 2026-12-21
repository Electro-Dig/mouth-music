@echo off
rem Keep this file in plain ASCII. cmd misreads any other text on a Chinese Windows and then nothing starts.
title Mouth Music
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
node server\start.mjs --open
pause
exit /b

:nonode
echo Node.js is not installed. Its download page opens now.
echo Install the LTS version, then double-click start.cmd again.
start "" https://nodejs.org/
pause
