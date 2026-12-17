@echo off
cd /d "%~dp0"
title VirtualRouter Dashboard
set "VRNODE=node.exe"
if exist "%~dp0node.exe" set "VRNODE=%~dp0node.exe"
"%VRNODE%" src/view.mjs
if errorlevel 1 pause
