@echo off
setlocal
chcp 65001 >nul
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_V8_COVERAGE="
set "NODE_COMPILE_CACHE="
set "NODE_DISABLE_COMPILE_CACHE=1"
"%~dp0runtime\node.exe" "%~dp0tools\integrated\identity-config.mjs"
set "CETVIA_EXIT=%errorlevel%"
pause
exit /b %CETVIA_EXIT%
