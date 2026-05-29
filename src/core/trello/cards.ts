// Helpers de alto nível sobre a API de cards, construídos em cima do TrelloClient
// robusto. Centraliza o que webhook e agent precisam: buscar card + comentários +
// anexos, baixar imagens, e os utilitários puros (slugify / extractCardId).

import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { SUPPORTED_IMAGE_MIMES, IMAGE_URL_RE } from "../constants.js";
import { log } from "../logger.js";
import type { TrelloClient } from "./client.js";
import type {
  AgentCard,
  AgentAttachment,
  TrelloAttachment,
  TrelloCard,
  TrelloComment,
} from "./types.js";

// ── Utilitários puros ───────────────────────────────────────────────────────

/** Extrai o shortLink de uma URL de card do Trello, ou devolve a entrada como id. */
export function extractCardId(input: string): string {
  const trimmed = input.trim();
  const urlMatch = trimmed.match(/trello\.com\/c\/([A-Za-z0-9]+)/);
  if (urlMatch) return urlMatch[1];
  return trimmed;
}

/** Converte um título em slug ascii kebab-case (máx 50 chars), com fallback "card". */
export function slugify(title: string): string {
  const ascii = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const truncated = ascii.slice(0, 50).replace(/-+$/g, "");
  return truncated.length > 0 ? truncated : "card";
}

// ── Webhook: card completo + comentários + anexos (base64 inline) ────────────

interface TrelloCommentAction {
  id: string;
  date: string;
  memberCreator: { id: string; username: string; fullName: string };
  data: { text: string };
}

interface TrelloAttachmentRaw {
  id: string;
  name: string;
  url: string;
  mimeType: string;
}

/** Busca os metadados de um único card. Retorna null em falha (já logado). */
export async function fetchCard(client: TrelloClient, cardId: string): Promise<TrelloCard | null> {
  try {
    return await client.request<TrelloCard>("GET", `/cards/${cardId}`, {
      fields: "id,name,desc,idList,idBoard,idMembers,shortUrl",
    });
  } catch (err) {
    log.error("Falha ao buscar card:", err);
    return null;
  }
}

/** Busca comentários em ordem cronológica (mais antigos primeiro). */
export async function fetchComments(client: TrelloClient, cardId: string): Promise<TrelloComment[]> {
  try {
    const data = await client.request<TrelloCommentAction[]>("GET", `/cards/${cardId}/actions`, {
      filter: "commentCard",
    });
    // Trello retorna mais novos primeiro; invertemos para o LLM ler em ordem.
    return data.reverse().map<TrelloComment>((a) => ({
      id: a.id,
      text: a.data.text,
      date: a.date,
      memberCreator: a.memberCreator,
    }));
  } catch (err) {
    log.error("Falha ao buscar comentários:", err);
    return [];
  }
}

/** Busca anexos de imagem e os inlineia como base64 para uso downstream. */
export async function fetchAttachments(client: TrelloClient, cardId: string): Promise<TrelloAttachment[]> {
  try {
    const data = await client.request<TrelloAttachmentRaw[]>("GET", `/cards/${cardId}/attachments`);
    const images = data.filter((a) => SUPPORTED_IMAGE_MIMES.has(a.mimeType));
    if (images.length === 0) return [];

    log.step(`${images.length} imagem(ns) encontrada(s), baixando...`);
    // Download em paralelo; uma falha não envenena o lote.
    return await Promise.all(images.map((img) => downloadAttachmentInline(client, img)));
  } catch (err) {
    log.error("Falha ao buscar anexos:", err);
    return [];
  }
}

/** Baixa um anexo e anexa o payload base64. Falha mantém só os metadados. */
async function downloadAttachmentInline(
  client: TrelloClient,
  img: TrelloAttachmentRaw,
): Promise<TrelloAttachment> {
  try {
    const dl = await client.downloadAttachment(img.url);
    const base64 = dl.buffer.toString("base64");
    log.success(`  ${img.name} (${Math.round(base64.length / 1024)}KB)`);
    return { ...img, base64 };
  } catch (err) {
    log.error(`  Falha ao baixar ${img.name}:`, err);
    return img;
  }
}

// ── Agent: card "leve" + download de imagem para disco ───────────────────────

/** Busca um card na visão do agent (metadados + anexos com flag de imagem). Lança em falha. */
export async function getAgentCard(client: TrelloClient, idOrUrl: string): Promise<AgentCard> {
  const id = extractCardId(idOrUrl);
  const data = await client.request<any>("GET", `/cards/${id}`, { attachments: "true" });
  const attachments: AgentAttachment[] = (data.attachments ?? []).map((a: any) => ({
    id: a.id,
    name: a.name ?? a.id,
    url: a.url,
    isImage: Boolean(a.url) && IMAGE_URL_RE.test(a.url),
  }));
  return { id: data.id, name: data.name, desc: data.desc ?? "", url: data.url, attachments };
}

/** Baixa um anexo de imagem para `destPath` (criando diretórios). Lança em falha. */
export async function downloadImage(
  client: TrelloClient,
  att: AgentAttachment,
  destPath: string,
): Promise<void> {
  const dl = await client.downloadAttachment(att.url);
  await mkdir(dirname(destPath), { recursive: true });
  await writeFile(destPath, dl.buffer);
}

// ── Gerenciamento de webhook (usado por scripts/setup-webhook.ts) ────────────

export interface TrelloWebhook {
  id: string;
  idModel: string;
  callbackURL: string;
}

export async function listWebhooks(client: TrelloClient, token: string): Promise<TrelloWebhook[]> {
  return client.request<TrelloWebhook[]>("GET", `/tokens/${token}/webhooks`);
}

export async function deleteWebhook(client: TrelloClient, id: string): Promise<void> {
  await client.request("DELETE", `/webhooks/${id}`);
}

export async function createWebhook(
  client: TrelloClient,
  params: { callbackUrl: string; idModel: string; description: string },
): Promise<{ id: string }> {
  return client.request<{ id: string }>("POST", "/webhooks", {}, {
    callbackURL: params.callbackUrl,
    idModel: params.idModel,
    description: params.description,
    active: true,
  });
}
