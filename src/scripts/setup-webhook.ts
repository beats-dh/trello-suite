#!/usr/bin/env node
// Registra (ou re-registra) o webhook do Trello apontando para <NGROK_URL>/webhook.
// Roda uma vez após configurar o .env, e novamente sempre que a URL do ngrok mudar.

import { loadWebhookConfig } from "../core/config.js";
import { TrelloClient } from "../core/trello/client.js";
import { log } from "../core/logger.js";
import { createWebhook, deleteWebhook, listWebhooks } from "../core/trello/cards.js";

async function main(): Promise<void> {
  const cfg = loadWebhookConfig();
  const client = new TrelloClient({ key: cfg.trello.apiKey, token: cfg.trello.token });
  const callbackUrl = `${cfg.server.ngrokUrl}/webhook`;
  const idModel = cfg.trello.boardId;

  log.step("Listando webhooks existentes...");
  const existing = await listWebhooks(client, cfg.trello.token);

  for (const wh of existing.filter((w) => w.idModel === idModel)) {
    log.info(`Removendo webhook antigo para o board (${wh.id})...`);
    await deleteWebhook(client, wh.id);
  }

  log.step(`Criando webhook → ${callbackUrl}`);
  const created = await createWebhook(client, {
    callbackUrl,
    idModel,
    description: "Trello Claude Webhook Bot",
  });

  log.success(`Webhook registrado com sucesso! id=${created.id}`);
}

main().catch((err) => {
  log.error("Falha ao registrar webhook:", err?.message ?? err);
  process.exit(1);
});
