@echo off
REM Inicia o servidor webhook em ambiente limpo do Windows.
REM Limpa vars de auth herdadas (no-op num terminal normal) para o Claude Code
REM cair no login OAuth salvo da sua conta.
cd /d "%~dp0"
if not exist "logs" mkdir "logs"
set "ANTHROPIC_BASE_URL="
set "ANTHROPIC_API_KEY="
set "CLAUDE_CODE_ENTRYPOINT="
set "CLAUDECODE="
node "dist\apps\webhook\server.js" >> "logs\webhook-stdout.log" 2>&1
