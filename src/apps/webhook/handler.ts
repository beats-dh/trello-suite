// Entry point do webhook: valida o evento do Trello, puxa contexto extra da API
// REST e delega a execução ao runner. I/O fica aqui — a orquestração é linear para
// o fluxo ser óbvio à primeira vista.

import type { Request, Response, NextFunction } from "express";
import type { WebhookConfig } from "../../core/config.js";
import type { TrelloClient } from "../../core/trello/client.js";
import { TRELLO_EVENT_COMMENT_CARD } from "../../core/constants.js";
import { log } from "../../core/logger.js";
import { fetchAttachments, fetchCard, fetchComments } from "../../core/trello/cards.js";
import { runClaudeOnRepo } from "./runner.js";
import type { CardContext, TrelloAction, TrelloWebhookPayload } from "../../core/trello/types.js";

/** Placeholder para futura validação HMAC. */
export function verifyWebhook(_req: Request, _res: Response, next: NextFunction): void {
  next();
}

/** True quando a action é um comentário "ok" (sinal de aprovação) que EU autorei.
 *  Se o card está atribuído a mim é verificado depois, ao buscar o card completo.
 *  Apenas a palavra exata "ok" (case-insensitive, trim) conta como sinal — qualquer
 *  outro comentário é ignorado para discussão no card não disparar o bot. */
function isStartSignalFromMe(action: TrelloAction | undefined, memberId: string): boolean {
  if (!action) return false;
  if (action.type !== TRELLO_EVENT_COMMENT_CARD) return false;
  if (action.memberCreator?.id !== memberId) return false;
  return action.data.text?.trim().toLowerCase() === "ok";
}

/** Cria o handler do POST /webhook fechado sobre client + config. */
export function createWebhookHandler(client: TrelloClient, cfg: WebhookConfig) {
  return async function handleTrelloWebhook(req: Request, res: Response): Promise<void> {
    // Responde imediato — Trello impõe timeout de 30s e retenta em non-2xx.
    res.sendStatus(200);

    const payload = req.body as TrelloWebhookPayload;
    const action = payload?.action;

    if (!isStartSignalFromMe(action, cfg.trello.memberId)) {
      if (action) log.info(`Evento ignorado: ${action.type}`);
      return;
    }

    const cardStub = action.data.card;
    if (!cardStub?.id) {
      log.warn("Payload sem card id, ignorando.");
      return;
    }

    log.step(`Comentário recebido em "${cardStub.name}"`);
    log.info("Buscando detalhes do card...");

    // Fan-out das três GETs independentes em paralelo para minimizar latência.
    const [card, comments, attachments] = await Promise.all([
      fetchCard(client, cardStub.id),
      fetchComments(client, cardStub.id),
      fetchAttachments(client, cardStub.id),
    ]);

    if (!card) return;

    // Segundo gate: só prossegue quando o card está atribuído a mim.
    if (!card.idMembers.includes(cfg.trello.memberId)) {
      log.info("Card não está atribuído a mim — ignorando.");
      return;
    }

    const context: CardContext = {
      title: card.name,
      description: card.desc ?? "",
      comments,
      attachments,
      cardUrl: card.shortUrl,
    };

    logContextSummary(context);

    await runClaudeOnRepo(cfg, context);
  };
}

function logContextSummary(ctx: CardContext): void {
  const successfulImages = ctx.attachments.filter((a) => a.base64).length;
  log.info(`Título: ${ctx.title}`);
  log.info(`Descrição: ${ctx.description.slice(0, 100) || "(vazia)"}`);
  log.info(`Comentários: ${ctx.comments.length}`);
  log.info(`Imagens: ${successfulImages}`);
}
