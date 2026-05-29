#!/usr/bin/env node
// Bootstrap do Express do webhook bot. Serve:
//   POST /webhook   — recebe eventos do Trello (gatilho)
//   GET  /          — dashboard de logs (HTML)
//   GET  /events    — stream SSE dos logs ao vivo
//   GET  /runs      — lista de runs recentes (JSON)
//   GET  /runs/:id  — run completo com linhas (JSON)
//   GET  /health    — health check
//
// Se LOG_VIEW_TOKEN estiver setado, as rotas de log exigem ?token=<valor>.

import express, { type Request, type Response, type NextFunction } from "express";
import { loadWebhookConfig } from "../../core/config.js";
import { TrelloClient } from "../../core/trello/client.js";
import { log } from "../../core/logger.js";
import { createWebhookHandler, verifyWebhook } from "./handler.js";
import { logHub } from "./log-hub.js";
import { DASHBOARD_HTML } from "./dashboard.js";

const cfg = loadWebhookConfig();
const client = new TrelloClient({ key: cfg.trello.apiKey, token: cfg.trello.token });

const app = express();
app.use(express.json());

// Gate de token (no-op quando LOG_VIEW_TOKEN não está setado).
function requireLogToken(req: Request, res: Response, next: NextFunction): void {
  if (!cfg.logViewToken) return next();
  if (req.query.token === cfg.logViewToken) return next();
  res.status(401).send("token inválido ou ausente (?token=...)");
}

app.get("/health", (_req, res) => {
  res.json({ status: "ok", repos: cfg.repos.map((r) => r.name) });
});

app.get("/", requireLogToken, (_req, res) => {
  res.type("html").send(DASHBOARD_HTML);
});

app.get("/runs", requireLogToken, (_req, res) => {
  res.json(logHub.listRuns());
});

app.get("/runs/:id", requireLogToken, (req, res) => {
  const run = logHub.getRun(req.params.id);
  if (!run) {
    res.status(404).json({ error: "run não encontrado" });
    return;
  }
  res.json(run);
});

app.get("/events", requireLogToken, (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();
  res.write(": connected\n\n");

  const unsubscribe = logHub.subscribe((event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  });

  const keepAlive = setInterval(() => res.write(": ping\n\n"), 25000);

  req.on("close", () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

// Trello sonda o webhook com HEAD antes de ativá-lo.
app.head("/webhook", (_req, res) => res.sendStatus(200));
app.post("/webhook", verifyWebhook, createWebhookHandler(client, cfg));

app.listen(cfg.server.port, () => {
  log.success("Trello Webhook Bot iniciado!");
  log.info(`Servidor: http://localhost:${cfg.server.port}`);
  log.info(`Webhook: ${cfg.server.ngrokUrl}/webhook`);
  const tokenSuffix = cfg.logViewToken ? `?token=${cfg.logViewToken}` : "";
  log.info(`Logs (web): ${cfg.server.ngrokUrl}/${tokenSuffix}`);
  log.info(`Repos: ${cfg.repos.map((r) => `${r.name}${r.label ? ` [label:${r.label}]` : ""}${r.boardId ? ` [board:${r.boardId}]` : ""}`).join(" | ")}`);
});
