// Entry point do webhook: valida o evento do Trello, resolve em qual repo o card
// deve ser trabalhado, puxa o contexto da API REST e delega ao runner.
//
// Roteamento (gatilho = label adicionado a um card, por mim):
//   1. Se o label adicionado bate com o `label` de uma rota → usa essa rota.
//   2. Senão, se o label adicionado === label-gatilho genérico → escolhe a rota
//      cujo `boardId` é o board do card.
//   3. Senão → ignora.

import type { Request, Response, NextFunction } from "express";
import type { RepoRoute, WebhookConfig } from "../../core/config.js";
import type { TrelloClient } from "../../core/trello/client.js";
import { TRELLO_EVENT_ADD_LABEL } from "../../core/constants.js";
import { log } from "../../core/logger.js";
import { fetchAttachments, fetchCard, fetchComments } from "../../core/trello/cards.js";
import { runClaudeOnRepo } from "./runner.js";
import type { CardContext, TrelloAction, TrelloWebhookPayload } from "../../core/trello/types.js";

export function verifyWebhook(_req: Request, _res: Response, next: NextFunction): void {
  next();
}

/** Resolve a rota de repo para um evento de label, ou undefined se não dispara.
 *  Só labels adicionados por mim (memberId) contam, evitando que terceiros disparem. */
export function resolveRoute(action: TrelloAction | undefined, cfg: WebhookConfig): RepoRoute | undefined {
  if (!action) return undefined;
  if (action.type !== TRELLO_EVENT_ADD_LABEL) return undefined;
  if (action.memberCreator?.id !== cfg.trello.memberId) return undefined;

  const labelName = action.data.label?.name?.trim().toLowerCase();
  if (!labelName) return undefined;

  // 1. Label específico de um repo.
  const byLabel = cfg.repos.find((r) => r.label && r.label === labelName);
  if (byLabel) return byLabel;

  // 2. Label-gatilho genérico + board do card.
  if (cfg.triggerLabel && labelName === cfg.triggerLabel) {
    const boardId = action.data.board?.id ?? action.data.card?.idBoard;
    return cfg.repos.find((r) => r.boardId && r.boardId === boardId);
  }

  return undefined;
}

export function createWebhookHandler(client: TrelloClient, cfg: WebhookConfig) {
  return async function handleTrelloWebhook(req: Request, res: Response): Promise<void> {
    // Responde imediato — Trello impõe timeout de 30s e retenta em non-2xx.
    res.sendStatus(200);

    const payload = req.body as TrelloWebhookPayload;
    const action = payload?.action;

    const route = resolveRoute(action, cfg);
    if (!route) {
      if (action) log.info(`Evento ignorado: ${action.type}`);
      return;
    }

    const cardStub = action.data.card;
    if (!cardStub?.id) {
      log.warn("Payload sem card id, ignorando.");
      return;
    }

    log.step(`Disparo em "${cardStub.name}" → repo ${route.name}`);
    log.info("Buscando detalhes do card...");

    const [card, comments, attachments] = await Promise.all([
      fetchCard(client, cardStub.id),
      fetchComments(client, cardStub.id),
      fetchAttachments(client, cardStub.id),
    ]);

    if (!card) return;

    const context: CardContext = {
      cardId: card.id,
      title: card.name,
      description: card.desc ?? "",
      comments,
      attachments,
      cardUrl: card.shortUrl,
    };

    logContextSummary(context);

    await runClaudeOnRepo(cfg, route, context);
  };
}

function logContextSummary(ctx: CardContext): void {
  const successfulImages = ctx.attachments.filter((a) => a.base64).length;
  log.info(`Título: ${ctx.title}`);
  log.info(`Descrição: ${ctx.description.slice(0, 100) || "(vazia)"}`);
  log.info(`Comentários: ${ctx.comments.length}`);
  log.info(`Imagens: ${successfulImages}`);
}
