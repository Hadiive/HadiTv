@echo off
chcp 65001 >nul
cd /d "%~dp0"
where python >/dev/null 2>/dev/null && (python hadi_tv.py --lan) || (py hadi_tv.py --lan)
pause
