@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 22.16+ from https://nodejs.org, then run npm ci. & pause & exit /b)
if not exist node_modules\google-auth-library (echo Run npm ci in this folder first. & pause & exit /b)
start "" http://localhost:4000
node --env-file-if-exists=.env dashboard\server.js
pause
