@echo off
setlocal
set "ROOT=%~dp0"

echo Starting SSO system...

if exist "%ROOT%redis\redis-server.exe" (
  tasklist /FI "IMAGENAME eq redis-server.exe" | find /I "redis-server.exe" >nul
  if errorlevel 1 (
    start "SSO Redis" cmd /k ""%ROOT%redis\redis-server.exe" --port 6379"
    ping -n 2 127.0.0.1 >nul
  ) else (
    echo Redis is already running.
  )
) else (
  echo Redis executable not found: %ROOT%redis\redis-server.exe
)

start "SSO Server" cmd /k "cd /d ""%ROOT%server"" && npm.cmd start"
ping -n 3 127.0.0.1 >nul
start "SSO Client" cmd /k "cd /d ""%ROOT%client"" && npm.cmd run dev -- --host 127.0.0.1"

echo.
echo System started:
echo   Frontend: http://127.0.0.1:5173
echo   Backend API: http://127.0.0.1:3001
echo   SAML metadata: http://127.0.0.1:3001/saml/metadata
echo.
echo Demo account:
echo   Admin: admin / Admin@123
echo.
echo If the browser still shows old errors, press Ctrl+F5 to refresh.
pause
