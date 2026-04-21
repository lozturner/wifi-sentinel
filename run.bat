@echo off
echo ========================================
echo   WiFi Sentinel - Starting Up
echo ========================================

cd /d "%~dp0"

if not exist "venv" (
    echo Creating virtual environment...
    python -m venv venv
)

echo Activating virtual environment...
call venv\Scripts\activate.bat

echo Installing dependencies...
pip install -r requirements.txt --quiet

echo Starting WiFi Sentinel...
start "" http://localhost:5000
python run.py

pause
