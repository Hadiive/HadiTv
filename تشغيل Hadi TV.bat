@echo off
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul && (python hadi_tv.py) || (py hadi_tv.py)
pause
