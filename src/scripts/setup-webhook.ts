#!/usr/bin/env node
// Registra (ou re-registra) um webhook do Trello por board configurado, todos
// apontando para <NGROK_URL>/webhook. Rode após configurar o .env, e novamente
// sempre que a URL do ngrok mudar.
//
// Os boards vêm das rotas de repo (WEBHOOK_REPO_<n>_BOARD). Boards repetidos são
// deduplicados. Rotas sem board (só por label) não precisam de webhook próprio,
// desde que algum board do mesmo Trello já esteja registrado — mas o ideal é que
// toda rota usada por label também tenha um board para garantir a entrega.

import { loadWebhookConfig } from "../core/config.js";
import { TrelloClient } from "../core/trello/client.js";
import { log } from "../core/logger.js";
import { createWebhook, deleteWebhook, listWebhooks } from "../core/trello/cards.js";

async function main(): Promise<void> {
  const cfg = loadWebhookConfig();
  const client = new TrelloClient({ key: cfg.trello.apiKey, token: cfg.trello.token });
  const callbackUrl = `${cfg.server.ngrokUrl}/webhook`;

  const boards = [...new Set(cfg.repos.map((r) => r.boardId).filter((b): b is string => Boolean(b)))];
  if (boards.length === 0) {
    log.error("Nenhum board configurado nas rotas (WEBHOOK_REPO_<n>_BOARD). Nada a registrar.");
    process.exit(1);
  }

  log.step("Listando webhooks existentes...");
  const existing = await listWebhooks(client, cfg.trello.token);

  for (const boardId of boards) {
    for (const wh of existing.filter((w) => w.idModel === boardId)) {
      log.info(`Removendo webhook antigo do board ${boardId} (${wh.id})...`);
      await deleteWebhook(client, wh.id);
    }
    log.step(`Criando webhook board ${boardId} → ${callbackUrl}`);
    const created = await createWebhook(client, {
      callbackUrl,
      idModel: boardId,
      description: `Trello Webhook Bot (board ${boardId})`,
    });
    log.success(`Registrado: board ${boardId} id=${created.id}`);
  }

  log.success(`Pronto. ${boards.length} board(s) registrado(s).`);
}

main().catch((err) => {
  log.error("Falha ao registrar webhook:", err?.message ?? err);
  process.exit(1);
});
