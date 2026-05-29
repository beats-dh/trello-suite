// Tipos compartilhados de Trello para toda a suite (MCP, webhook, agent).

export interface TrelloMember {
  id: string;
  username: string;
  fullName: string;
}

/** Card como retornado pela API REST (campos pedidos via `fields`). */
export interface TrelloCard {
  id: string;
  name: string;
  desc: string;
  idList: string;
  idBoard: string;
  idMembers: string[];
  shortUrl: string;
}

export interface TrelloComment {
  id: string;
  text: string;
  date: string;
  memberCreator: TrelloMember;
}

/** Anexo com base64 inline (usado pelo webhook ao montar o contexto do card). */
export interface TrelloAttachment {
  id: string;
  name: string;
  url: string;
  mimeType: string;
  /** Corpo da imagem em base64. Indefinido quando o download falhou. */
  base64?: string;
}

export interface TrelloBoard {
  id: string;
  name: string;
  shortLink: string;
}

export interface TrelloList {
  id: string;
  name: string;
}

// ── Card "leve" usado pelo agent (CLI) ──────────────────────────────────────

/** Anexo na visão do agent: só metadados + flag de imagem (download é sob demanda em disco). */
export interface AgentAttachment {
  id: string;
  name: string;
  url: string;
  isImage: boolean;
}

/** Card na visão do agent: metadados + anexos resolvidos. */
export interface AgentCard {
  id: string;
  name: string;
  desc: string;
  url: string;
  attachments: AgentAttachment[];
}

// ── Payload de webhook ──────────────────────────────────────────────────────

/**
 * Stub de card embarcado nas actions do webhook. NÃO inclui desc/comments/attachments —
 * busque via /cards/:id.
 */
export interface TrelloCardStub {
  id: string;
  name: string;
  idList?: string;
  idBoard?: string;
  shortLink?: string;
}

/** O campo discriminante é `type`. Estreite via `action.type === "commentCard"`. */
export interface TrelloAction {
  id: string;
  type: string;
  memberCreator: TrelloMember;
  data: {
    card?: TrelloCardStub;
    board?: TrelloBoard;
    list?: TrelloList;
    label?: { id: string; name: string; color: string | null };
    idMember?: string;
    member?: TrelloMember;
    text?: string;
    old?: Record<string, unknown>;
  };
  date: string;
}

export interface TrelloWebhookPayload {
  action: TrelloAction;
  model: TrelloBoard;
}

// ── Domínio interno (webhook) ───────────────────────────────────────────────

/** Snapshot de tudo que o runner precisa para produzir um commit. */
export interface CardContext {
  cardId: string;
  title: string;
  description: string;
  comments: TrelloComment[];
  attachments: TrelloAttachment[];
  cardUrl: string;
}

export interface RepoConfig {
  repoPath: string;
  branch: string;
}
