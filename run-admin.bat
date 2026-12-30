@echo off
title PC Care v2 - Node.js Cleaner
cd /d "%~dp0"

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo Meminta hak akses Administrator...
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

where node >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERROR] Node.js belum terpasang atau belum ada di PATH.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo Memasang dependency npm...
    call npm install
    if %errorlevel% neq 0 (
        echo [ERROR] Gagal menjalankan npm install.
        pause
        exit /b 1
    )
)

echo Menjalankan PC Care v2 di http://127.0.0.1:3845 ...
start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:3845"
node server.js
pause
