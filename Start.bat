@echo off
setlocal
cd /d "%~dp0" || exit /b 1
title Trading Chart
where node >nul 2>nul || goto :neednode
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" || goto :neednode
node scripts\start.mjs %*
if not errorlevel 1 exit /b 0
pause
exit /b 1
:neednode
echo Install Node.js 22 or newer from https://nodejs.org
pause
exit /b 1
