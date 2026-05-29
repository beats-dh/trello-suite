#!/usr/bin/env node
// Bootstrap do Express do webhook bot. Carrega config, cria o client Trello e
// monta as rotas. O handler faz o trabalho de verdade.

import express from "express";
import { loadWebhookConfig } from "../../core/config.js";
import { TrelloClient } from "../../core/trello/client.js";
import { log } from "../../core/logger.js";
import { createWebhookHandler, verifyWebhook } from "./handler.js";

const cfg = loadWebhookConfig();
const client = new TrelloClient({ key: cfg.trello.apiKey, token: cfg.trello.token });

const app = express();
app.use(express.json());

app.get("/", (_req, res) => {
  res.json({ status: "ok", message: "Trello Claude Webhook Bot rodando!" });
});

// Trello sonda o webhook com HEAD antes de ativá-lo.
app.head("/webhook", (_req, res) => {
  res.sendStatus(200);
});

app.post("/webhook", verifyWebhook, createWebhookHandler(client, cfg));

app.listen(cfg.server.port, () => {
  log.success("Trello Claude Webhook Bot iniciado!");
  log.info(`Servidor rodando em http://localhost:${cfg.server.port}`);
  log.info(`Webhook endpoint: ${cfg.server.ngrokUrl}/webhook`);
});
