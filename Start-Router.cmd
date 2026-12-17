@echo off
cd /d "%~dp0"
title VirtualRouter
set "VRNODE=node.exe"
if exist "%~dp0node.exe" set "VRNODE=%~dp0node.exe"
"%VRNODE%" src/console.mjs --tun
if errorlevel 1 pause
