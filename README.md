# Trello Suite

Suite unificada de integração entre **Trello** e **[Claude Code](https://claude.com/claude-code)**.
Três serviços num único pacote Node/TypeScript, compartilhando um core comum:

| Bin | Tipo | Disparo | O que faz |
|-----|------|---------|-----------|
| `trello-mcp` | Servidor MCP (stdio) | Claude Code / Desktop / Cowork | Expõe a API do Trello como ferramentas (tools) |
| `trello-webhook` | Bot reativo (Express) | Label adicionado a um card pelo app | Resolve o repo → worktree isolado → roda o Claude → **abre um PR**. Inclui página web de logs ao vivo. |
| `trello-agent` | CLI ativo | `run <cards>` | Classifica → worktree → Claude → PR. Vários cards em paralelo. |

O **core** (`src/core`) é a base compartilhada pelos três: cliente Trello robusto
(retry + semáforo + backoff de rate-limit), runner do Claude Code, estratégias de git
(push direto e worktree) e configuração unificada com validação fail-fast.

## Recursos

- **Multi-repo**: um card é roteado para o repositório certo por **label** (ex: `arcadia`)
  ou por **board** + label-gatilho genérico (ex: `run`). Tudo configurável por `.env`.
- **Abre PR** (não faz push direto): cada card vira uma branch nova num worktree isolado,
  o Claude trabalha, o bot commita, faz push e abre o PR via `gh`. A branch base nunca é tocada.
- **Página web de logs**: o servidor do webhook serve um dashboard (`/`) que transmite a
  saída do Claude ao vivo via SSE — acompanhe do celular pelo túnel do ngrok.
- **MCP completo**: ~25 tools de Trello (boards, listas, cards, checklists, comentários,
  labels, membros, anexos), com lock opcional de board.

## Pré-requisitos

- Node.js 20+
- [Claude Code CLI](https://claude.com/claude-code) instalado e **autenticado** (`claude`)
- `gh` CLI autenticado (usado pelo agent/webhook para abrir PRs)
- ngrok (usado pelo webhook para expor o servidor local à internet)
- Credenciais do Trello: https://trello.com/power-ups/admin

## Setup

```bash
npm install
cp .env.example .env    # preencha as credenciais (veja o arquivo)
npm run build           # compila para dist/ (ou rode em dev via tsx)
npm test                # roda os testes (vitest)
```

## Uso

```bash
# MCP server (stdio)
npm run mcp

# Webhook bot — 3 terminais:
npm run webhook                                    # 1) servidor
ngrok http 3000                                    # 2) túnel (use --domain=... se tiver domínio fixo)
npm run setup-webhook                              # 3) registra o webhook nos boards configurados

# Agent CLI
npm run agent -- run https://trello.com/c/AbC123 --custom-prompt="foco no render"
```

Com o webhook no ar, **adicione um label** a um card pelo app do Trello para disparar o bot,
e acompanhe em `http://<sua-url-ngrok>/`.

## Configuração

Toda a configuração é por variáveis de ambiente (veja [`.env.example`](.env.example)).
Cada serviço usa apenas o seu bloco + o bloco comum do Trello:

- **Comum**: `TRELLO_API_KEY`, `TRELLO_TOKEN`, `TRELLO_BOARD_ID` (opcional)
- **Webhook**: `TRELLO_MEMBER_ID`, `NGROK_URL`, `PORT`, rotas `WEBHOOK_REPO_<n>_{NAME,PATH,BASE,BOARD,LABEL}`,
  `WEBHOOK_TRIGGER_LABEL`, `WEBHOOK_CLAUDE_MODEL`, `GIT_USER_*`, `LOG_VIEW_TOKEN` (opcional)
- **Agent**: `AGENT_REPO_PATH`, `AGENT_BASE_BRANCH`, roteamento de modelo `CLAUDE_*`

### MCP no Claude Code

Aponte o servidor MCP para o bin compilado (ajuste o caminho absoluto):

```json
{
  "mcpServers": {
    "trello": {
      "command": "node",
      "args": ["/caminho/absoluto/para/trello-suite/dist/apps/mcp/index.js"],
      "env": {
        "TRELLO_API_KEY": "<sua-key>",
        "TRELLO_TOKEN": "<seu-token>",
        "TRELLO_BOARD_ID": "<opcional: trava em um board>"
      }
    }
  }
}
```

> O prompt do agent fica em [`prompt.md`](prompt.md) — edite-o para descrever o seu projeto
> e as suas convenções.

### Instruções do webhook por repositório (`.trello-bot.md`)

O webhook usa instruções mínimas embutidas por padrão (funciona em qualquer repo sem config).
Para customizar **por repositório**, crie um arquivo `.trello-bot.md` na **raiz do repo alvo**
(o que o bot edita) e faça commit dele na branch base. Quando presente, o conteúdo dele entra
no prompt do Claude no lugar do texto padrão. Veja [`.trello-bot.example.md`](.trello-bot.example.md).

O Claude também carrega automaticamente o `CLAUDE.md` do repo — então a eficácia específica do
seu projeto vem do CLAUDE.md + (opcionalmente) do `.trello-bot.md`. A regra de commit/push é sempre
do bot (não coloque isso no `.trello-bot.md`).

## Arquitetura e convenções

Veja [`CLAUDE.md`](CLAUDE.md) para a estrutura do projeto, convenções de código e o protocolo
de trabalho, e [`docs/plans/`](docs/plans/) para o histórico de design.

## Licença

[MIT](LICENSE).
