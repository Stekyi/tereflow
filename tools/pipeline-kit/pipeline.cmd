@echo off
REM Tereflow pipeline: the same steps the app owner runs, on any Windows PC with Python 3.9+ and the Oracle wallet.
REM Nothing here calls an AI model. Every step is a fixed rule over the data.
setlocal
cd /d "%~dp0"
if not exist .env (
  echo No .env file. Copy env.example to .env and fill in your Oracle details first. See README.txt.
  exit /b 1
)
if not exist .venv\Scripts\python.exe (
  echo First run: creating a private Python environment...
  python -m venv .venv || (echo Python 3.9 or newer is needed. & exit /b 1)
  .venv\Scripts\python.exe -m pip install -q -r oracle\requirements.txt openpyxl || exit /b 1
)
set PYTHONPATH=%~dp0oracle
set PY=.venv\Scripts\python.exe
if "%~1"=="" goto help
if /i "%~1"=="status"       %PY% -m tereflow_oracle status & goto :eof
if /i "%~1"=="check"        %PY% -m tereflow_oracle check & goto :eof
if /i "%~1"=="load-inbox"   %PY% -u -m tereflow_oracle ingest-inbox %2 %3 & goto :eof
if /i "%~1"=="load-folder"  %PY% -u -m tereflow_oracle ingest-folder %2 %3 %4 & goto :eof
if /i "%~1"=="analytics"    %PY% -u -m tereflow_oracle analytics %2 %3 %4 %5 %6 & goto :eof
if /i "%~1"=="comtrade"     %PY% -u -m tereflow_oracle ingest %2 %3 %4 %5 %6 %7 %8 %9 & goto :eof
if /i "%~1"=="credit"       %PY% -u -m tereflow_oracle ingest-credit %2 %3 %4 %5 %6 %7 %8 %9 & goto :eof
if /i "%~1"=="credit-init"  %PY% -m tereflow_oracle credit-init %2 & goto :eof
if /i "%~1"=="credit-template" %PY% -m tereflow_oracle credit-template %2 %3 & goto :eof
if /i "%~1"=="credit-check" %PY% -m tereflow_oracle credit-check %2 %3 %4 %5 %6 %7 %8 %9 & goto :eof
if /i "%~1"=="intel"        %PY% -u -m tereflow_oracle product-intel %2 %3 %4 %5 %6 & goto :eof
if /i "%~1"=="intel-io"     %PY% -u -m tereflow_oracle intel-io %2 %3 %4 %5 %6 & goto :eof
if /i "%~1"=="intel-gravity" %PY% -u -m tereflow_oracle intel-gravity %2 %3 %4 %5 %6 & goto :eof
if /i "%~1"=="agent"        %PY% -u -m tereflow_oracle agent %2 %3 %4 %5 %6 & goto :eof
if /i "%~1"=="worldbank"    %PY% -u -m tereflow_oracle worldbank %2 %3 %4 & goto :eof
if /i "%~1"=="finance"      %PY% scripts\finance\bank_load.py %2 %3 %4 %5 %6 & goto :eof
if /i "%~1"=="finance-check" %PY% scripts\finance\bank_template.py check %2 %3 %4 & goto :eof
if /i "%~1"=="national"     %PY% scripts\national\national_load.py %2 %3 %4 %5 %6 & goto :eof
:help
echo Usage: pipeline.cmd COMMAND [options]
echo.
echo   status                      what the database holds
echo   check                       test the Oracle connection
echo   load-folder FOLDER          load collector CSVs from a local folder (e.g. tereflow-data\data), then recalculate
echo                               add --dry-run to check the files without loading
echo   load-inbox                  load the files uploaded in the admin "Send collected data" box
echo   analytics [--country ISO3]  recalculate the analysis for countries already loaded
echo   comtrade --country ISO3 --years 2023 2024   fetch from UN Comtrade straight into Oracle (needs COMTRADE_API_KEY)
echo   credit [--country GHA SLE] [--backfill]   sectoral credit: fetch Bank of Ghana and IMF data, calculate, and finish any run requested in the admin
echo   credit --file FILE.xlsx     load a country's sector credit from a filled workbook (add --dry-run to only check it)
echo   credit-template [--out F]   write the empty Excel workbook for a new country
echo   credit-check FILE.xlsx      check a filled workbook, no database needed
echo   credit-init                 create the credit tables and register the configured series (once)
echo   intel [--hs 090111] [--dry-run]   product intelligence: demand, supply, concentration, competitiveness, pressure and market screening for every HS6 product (about 6 minutes)
echo   intel-io --icio             check and load OECD ICIO files uploaded in Admin; or --icio-file FILE.zip [--dry-run] to check one from this PC
echo   intel-io --init --concordance --mrio   HS to industry bridge (UN tables) and the FIGARO production network (about 3 minutes plus downloads); run when Eurostat publishes a new year
echo   intel-gravity [--geo dist_cepii.xls]   gravity model per HS chapter (slow: tens of minutes); run after a new trade year
echo   agent --corridors   assistant: rebuild the country-pair and country briefs from stored trade (about 4 minutes); agent --index embeds new knowledge passages (needs the website up); agent --init creates its tables
echo   worldbank                   refresh World Bank indicators
echo   finance-check FILE.xlsx     check a bank workbook;  finance load FILE.xlsx [--dry-run] [--replace] loads it
echo   national load FILE.xlsx     load national statistics (see README)
exit /b 0
