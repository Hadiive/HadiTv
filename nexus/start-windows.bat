@echo off
chcp 65001 >nul
title NEXUS+
cd /d "%~dp0"
echo.
echo  NEXUS+  -  starting on this computer
echo.
docker version >nul 2>&1
if errorlevel 1 (
  echo  Docker Desktop is not running or not installed.
  echo  Install it from https://www.docker.com/products/docker-desktop/ then open it and run this file again.
  pause
  exit /b 1
)
if not exist .env (
  docker run --rm -it -e NEXUS_DEFAULT_MODE=2 -v "%cd%:/w" -w /w node:22-slim node scripts/setup.mjs
  if not exist .env ( pause & exit /b 1 )
)
echo  Building and starting (first time: 5-15 minutes)...
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
if errorlevel 1 ( pause & exit /b 1 )
echo.
echo  Ready: http://localhost:8080
start "" http://localhost:8080
echo  To stop:  docker compose -f docker-compose.yml -f docker-compose.local.yml stop
pause
