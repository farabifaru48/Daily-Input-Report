@echo off
title DSF Daily Input Report Server
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Download it from https://nodejs.org and install, then run this again. & pause & exit /b)
node server.js
pause
