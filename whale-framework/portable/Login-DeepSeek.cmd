@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_V8_COVERAGE="
set "NODE_COMPILE_CACHE="
set "NODE_DISABLE_COMPILE_CACHE=1"
"%~dp0runtime\node.exe" "%~dp0tools\control.mjs" login
if not errorlevel 1 exit /b 0
echo Start Cetvia.cmd first, then open http://127.0.0.1:3335/chat/login in your browser.
pause
exit /b 1
