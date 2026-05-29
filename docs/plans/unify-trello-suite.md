# Plano: Unificar os 3 serviços Trello em `trello-suite`

Consolidar `bot/` (webhook bot), `ai-trello-agent/` (CLI agent) e `bot/trello-mcp/` (MCP server)
num único pacote com core compartilhado + 3 entry points (bins).

## Decisões

- Pacote único (1 package.json / tsconfig / node_modules), `type: module`, NodeNext + extensões `.js` nos imports.
- Cliente Trello: adotar o do MCP (retry + semáforo + backoff). Eliminar `axios`.
- Runner Claude: base do agent (stream-json, roteamento por complexidade, classify, budget) + modo sessão-fixa/resume do webhook.
- Git: duas estratégias no core — `direct` (push em repo/branch fixo, rebase-retry) e `worktree` (isolado + PR via `gh`).
- Config: única, fail-fast, env consistente. `TRELLO_KEY`→`TRELLO_API_KEY`, `CLIENT_REPO_PATH`→`AGENT_REPO_PATH`.

## Estrutura-alvo

```
src/core/{config.ts, logger.ts}
src/core/trello/{client.ts, cards.ts, types.ts}
src/core/claude/{runner.ts, classify.ts, prompt.ts}
src/core/git/{direct.ts, worktree.ts}
src/apps/mcp/{index.ts, tools.ts}
src/apps/webhook/{server.ts, handler.ts}
src/apps/agent/{index.ts, card-runner.ts}
scripts/setup-webhook.ts
test/pure.test.ts
```

## Checklist

### Fase 1 — Scaffold
- [x] Criar árvore de diretórios `trello-suite/`
- [x] `git init`
- [x] `package.json` (3 bins, scripts)
- [x] `tsconfig.json` (NodeNext)
- [x] `.gitignore`, `vitest.config.ts`
- [x] Este plano

### Fase 2 — core/trello
- [ ] `core/trello/client.ts` — TrelloClient robusto (do MCP)
- [ ] `core/trello/types.ts` — tipos unificados
- [ ] `core/trello/cards.ts` — getCard+comments+attachments, downloadImage, slugify, extractCardId, webhook mgmt

### Fase 3 — core/claude
- [ ] `core/claude/runner.ts` — runner stream-json + sessão-fixa/resume
- [ ] `core/claude/classify.ts` — classificação + roteamento de modelo
- [ ] `core/claude/prompt.ts` — builders (agent + webhook)

### Fase 4 — core/git + config + logger
- [ ] `core/git/direct.ts` — sync/pull/push + rebase-retry
- [ ] `core/git/worktree.ts` — worktree + force-with-lease
- [ ] `core/config.ts` — config unificada fail-fast
- [ ] `core/logger.ts` — logger

### Fase 5 — app mcp
- [ ] `apps/mcp/tools.ts`
- [ ] `apps/mcp/index.ts`

### Fase 6 — app webhook
- [ ] `apps/webhook/handler.ts`
- [ ] `apps/webhook/server.ts`
- [ ] `scripts/setup-webhook.ts`

### Fase 7 — app agent
- [ ] `apps/agent/card-runner.ts`
- [ ] `apps/agent/index.ts`

### Fase 8 — docs
- [ ] `CLAUDE.md`
- [ ] `README.md`
- [ ] `.env.example`
- [ ] `prompt.md`

### Fase 9 — validação
- [ ] `npm install`
- [ ] `tsc --noEmit` limpo
- [ ] `vitest run` verde (port de `test/pure.test.ts`)

### Fase 10 — limpeza
- [ ] Confirmar com usuário antes de remover `bot/` e `ai-trello-agent/`
