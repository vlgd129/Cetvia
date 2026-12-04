@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_V8_COVERAGE="
set "NODE_COMPILE_CACHE="
set "NODE_DISABLE_COMPILE_CACHE=1"
set "CETVIA_OPEN_BROWSER=1"
"%~dp0runtime\node.exe" "%~dp0tools\control.mjs" start cetvia
if not errorlevel 1 exit /b 0
pause
exit /b 1
