@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==========================================
echo   Jibiaotong - Metrology Tender Platform
echo   Starting backend server on port 3000...
echo ==========================================
set PORT=3000
node server.js
pause
