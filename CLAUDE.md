# CLAUDE.md

Guia para o Claude Code (claude.ai/code) ao trabalhar neste repositório.

## Regras obrigatórias

- Sempre responder em **PT-BR**, independentemente do idioma da pergunta ou comando.
- Nunca compilar ou rodar comandos do projeto sem pedido explícito do usuário.
- **Tarefas multi-arquivo: não pare no meio.** Antes da primeira edição, levante a lista
  completa de arquivos (grep exaustivo) e registre num `docs/plans/<nome>.md` com checklist
  `- [ ]` e em tasks. Tamanho do escopo NUNCA é motivo válido para parar. Frases-fuga
  proibidas ("o resto segue o mesmo padrão", "stub pra você", "apliquei nos principais").
- **NUNCA use `git reset --hard` para desfazer commits.** É destrutivo. Para desfazer,
  use `git revert <sha>`. Se um reset destrutivo for realmente necessário, peça confirmação.

## O que é este projeto

Suite unificada de integração com Trello. Um único pacote, três entry points (bins) que
compartilham um **core** comum:

- **`trello-mcp`** — servidor MCP (stdio) que expõe a API do Trello como tools para
  Claude Code / Desktop / Cowork.
- **`trello-webhook`** — bot reativo: você adiciona um label a um card pelo app do Trello →
  o bot resolve o **repo** (por label-do-repo ou por board), cria um **worktree isolado** numa
  branch nova, e entrega TODO o fluxo ao Claude: ele corrige, faz commit (Conventional Commits),
  push, abre o PR via `gh`, e atualiza o card no Trello (comenta com o link do PR + move para a
  lista de concluído) usando a MCP `trello`. O bot só faz setup do worktree e limpeza; o Claude
  roda com `--dangerously-skip-permissions` para poder usar git/gh/MCP. Multi-repo. Só labels
  adicionados por você (`TRELLO_MEMBER_ID`) disparam. Serve também uma **página web de logs**
  (`/`) com a saída do Claude ao vivo via SSE. Para máxima eficácia o repo alvo deve ter um `CLAUDE.md`.
- **`trello-agent`** — CLI ativo: `run <cards>` → classifica → worktree isolado → Claude →
  commit → push → abre PR via `gh`. Roda vários cards em paralelo.

## Comandos

```bash
npm install
npm run build          # tsc → dist/
npm run typecheck      # tsc --noEmit
npm test               # vitest run

# Rodar em dev (tsx, sem build):
npm run mcp            # servidor MCP (stdio)
npm run webhook       # bot webhook (Express)
npm run agent -- run <cardUrl|id> [<card2> ...] [--custom-prompt="..."]
npm run setup-webhook # registra o webhook no Trello (rode após configurar .env e ngrok)
```

> Não compile/rode sem pedido do usuário. `npm run typecheck` e `npm test` são permitidos
> para validar mudanças.

## Estrutura

```
src/
  core/                       # compartilhado pelos 3 apps
    config.ts                 # loaders por app, fail-fast (loadTrelloConfig/Webhook/Agent)
    constants.ts logger.ts
    trello/
      client.ts               # TrelloClient robusto (retry + semáforo + backoff)
      cards.ts                # getAgentCard, fetch{Card,Comments,Attachments}, downloadImage, slugify, webhooks
      types.ts
    claude/
      runner.ts               # runClaude (stream-json, agent) + runClaudeSession (webhook)
      classify.ts             # classificação + roteamento de modelo por complexidade
      prompt.ts               # buildAgentPrompt (template) + buildWebhookPrompt (PT-BR)
      types.ts                # ClaudeEffort, ClaudeRoutingConfig, TaskComplexity, ...
    git/
      direct.ts               # webhook: checkout/pull/push + rebase-retry (repo/branch fixo)
      worktree.ts             # agent: worktree isolado + push --force-with-lease
      pr.ts                   # abertura de PR via gh
  apps/
    mcp/{index.ts, tools.ts}
    webhook/{server.ts, handler.ts, runner.ts, log-hub.ts, dashboard.ts}
    agent/{index.ts, card-runner.ts}
scripts/setup-webhook.ts
test/pure.test.ts
prompt.md                     # template de prompt lido pelo agent
docs/plans/                   # planos com checklist (protocolo de tarefas multi-arquivo)
```

## Convenções de código

- TypeScript estrito, ESM (`type: module`), `moduleResolution: NodeNext`.
- **Imports relativos sempre com extensão `.js`** (exigência do NodeNext), inclusive `import type`.
- Todo acesso a `process.env` passa por `src/core/config.ts`. Nunca leia `process.env` em outro lugar.
- Todo HTTP do Trello passa pelo `TrelloClient` (`src/core/trello/client.ts`). Sem `axios`, só `fetch`.
- Cada app só importa do `core` (e do próprio app). Apps não importam uns dos outros.

## Git

- Commits e PRs em **inglês**, seguindo Conventional Commits:
  `<type>(<scope>): <título imperativo, minúsculo, sem ponto, ≤ 72 chars>`
- Tipos: `feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `build`, `ci`, `chore`, `style`, `revert`.
- Corpo explica o PORQUÊ, não o O QUÊ. Pule em commits triviais.

## Configuração

- `.env.example` → copie para `.env`. Cada app exige apenas o seu bloco + o bloco comum (Trello).
- Credenciais do Trello: https://trello.com/power-ups/admin
- Pré-requisitos: Node 20+, Claude Code CLI autenticado, `gh` CLI (agent), ngrok (webhook).
