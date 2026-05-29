# Trello Suite

Três serviços de integração com Trello num único pacote, compartilhando um core comum:

| Bin | Tipo | Disparo | O que faz |
|-----|------|---------|-----------|
| `trello-mcp` | MCP server (stdio) | Claude Code/Desktop/Cowork | Expõe a API do Trello como tools |
| `trello-webhook` | Bot reativo (Express) | Label adicionado a um card (pelo app) | Resolve o repo → worktree → Claude → **abre PR** (+ página web de logs) |
| `trello-agent` | CLI ativo | `run <cards>` | Classifica → worktree → Claude → PR (paralelo) |

O **core** (`src/core`) é o "MCP que serve os 2 bots": cliente Trello robusto (retry +
semáforo + backoff), runner do Claude, estratégias de git e config unificada.

## Setup

```bash
npm install
cp .env.example .env   # preencha as credenciais (veja .env.example)
npm run build          # ou rode em dev com tsx (abaixo)
```

## Uso

```bash
# MCP server
npm run mcp

# Webhook bot (terminal 1) + ngrok (terminal 2) + registrar webhook (terminal 3)
npm run webhook
ngrok http 3000
npm run setup-webhook

# Agent CLI
npm run agent -- run https://trello.com/c/AbC123 --custom-prompt="foque no render"
```

## Pré-requisitos

- Node.js 20+
- [Claude Code CLI](https://claude.com/claude-code) instalado e autenticado
- `gh` CLI autenticado (usado pelo agent para abrir PRs)
- ngrok (usado pelo webhook para expor o servidor local)

## Configuração no Claude Code (MCP)

Aponte o MCP server para o bin compilado (ou via `tsx`):

```json
{
  "mcpServers": {
    "trello": {
      "command": "node",
      "args": ["C:/Users/danie/Documents/trello-suite/dist/apps/mcp/index.js"],
      "env": {
        "TRELLO_API_KEY": "...",
        "TRELLO_TOKEN": "...",
        "TRELLO_BOARD_ID": "..."
      }
    }
  }
}
```

Veja [`CLAUDE.md`](CLAUDE.md) para arquitetura e convenções, e
[`docs/plans/`](docs/plans/) para o histórico da unificação.
