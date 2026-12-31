@echo off
rem Runs scripts\dev.ps1 with Windows PowerShell, whatever the script execution policy is.
rem   scripts\dev.cmd up | down | reset | logs [service]
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0dev.ps1" %*
exit /b %ERRORLEVEL%
