@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
"%~dp0runtime\node.exe" "%~dp0personal\launcher.mjs" start --demo %*
if errorlevel 1 exit /b 1
