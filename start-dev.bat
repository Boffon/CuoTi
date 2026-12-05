@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ================================================
echo  CuoTi dev mode  ^|  hot reload enabled
echo  Close this window to stop the app
echo ================================================
if not exist node_modules (
  echo [1/2] Installing dependencies...
  call npm install || goto :error
)
echo [2/2] Starting tauri dev...
call npm run tauri dev
goto :eof

:error
echo.
echo Setup failed. Check the messages above.
pause
