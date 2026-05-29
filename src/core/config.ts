// Configuração centralizada com validação fail-fast.
//
// Cada app (mcp, webhook, agent) chama APENAS o loader de que precisa, então
// rodar o MCP não exige as env vars do webhook nem do agent, e vice-versa.
// Todo acesso a process.env deve passar por aqui.

import "dotenv/config";
import type { ClaudeEffort, ClaudeRoutingConfig } from "./claude/types.js";

// ── Helpers ─────────────────────────────────────────────────────────────────

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  }
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value || fallback;
}

function optionalRaw(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

function parsePort(raw: string): number {
  const port = Number.parseInt(raw, 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`PORT inválido: "${raw}"`);
  }
  return port;
}

const EFFORTS: readonly ClaudeEffort[] = ["low", "medium", "high", "xhigh", "max"];

function effort(name: string, fallback: ClaudeEffort): ClaudeEffort {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) return fallback;
  if ((EFFORTS as readonly string[]).includes(value)) return value as ClaudeEffort;
  throw new Error(`${name} inválido: ${value}. Esperado um de: ${EFFORTS.join(", ")}`);
}

function optionalPositiveInt(name: string, fallback: number): number {
  const value = process.env[name]?.trim();
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} inválido: ${value}. Esperado inteiro positivo.`);
  }
  return parsed;
}

function optionalPositiveDecimal(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} inválido: ${value}. Esperado número positivo.`);
  }
  return value;
}

// ── Trello (compartilhado pelos 3 apps) ──────────────────────────────────────

export interface TrelloConfig {
  apiKey: string;
  token: string;
  /** Opcional: trava o serviço a um único board (MCP, busca escopada). */
  boardId?: string;
}

export function loadTrelloConfig(requireBoard = false): TrelloConfig {
  return {
    apiKey: required("TRELLO_API_KEY"),
    token: required("TRELLO_TOKEN"),
    boardId: requireBoard ? required("TRELLO_BOARD_ID") : optionalRaw("TRELLO_BOARD_ID"),
  };
}

// ── Webhook bot ───────────────────────────────────────────────────────────--

/**
 * Uma rota de repositório: como um card vira trabalho num repo específico.
 * Um card é roteado a esta rota quando o label adicionado === `label`, OU quando
 * o label adicionado === o label-gatilho genérico E o card está no board `boardId`.
 */
export interface RepoRoute {
  /** Nome curto identificador (ex: "arcadia"). Usado em branch/logs. */
  name: string;
  path: string;
  baseBranch: string;
  /** Board do Trello que mapeia para este repo (usado com o label-gatilho genérico). */
  boardId?: string;
  /** Label que, sozinho, dispara E seleciona este repo (ex: "arcadia"). */
  label?: string;
  /** Lista do Trello para onde o card é movido ao concluir (id). Opcional. */
  doneListId?: string;
}

export interface WebhookConfig {
  trello: Omit<TrelloConfig, "boardId"> & { memberId: string };
  /** Label-gatilho genérico: dispara e resolve o repo pelo board do card. Opcional. */
  triggerLabel?: string;
  repos: RepoRoute[];
  server: { port: number; ngrokUrl: string };
  claude: { model: string };
  git: { userName: string; userEmail: string };
  /** Se setado, a página de logs exige ?token=<este valor>. Vazio = pública. */
  logViewToken?: string;
}

/** Lê rotas de repo indexadas: WEBHOOK_REPO_<n>_{NAME,PATH,BASE,BOARD,LABEL}.
 *  Varre a partir de n=1 até faltar PATH. Falha se nenhuma rota for definida. */
function loadRepoRoutes(): RepoRoute[] {
  const routes: RepoRoute[] = [];
  for (let n = 1; ; n++) {
    const path = process.env[`WEBHOOK_REPO_${n}_PATH`]?.trim();
    if (!path) break;
    routes.push({
      name: optional(`WEBHOOK_REPO_${n}_NAME`, `repo${n}`),
      path,
      baseBranch: optional(`WEBHOOK_REPO_${n}_BASE`, "main"),
      boardId: process.env[`WEBHOOK_REPO_${n}_BOARD`]?.trim() || undefined,
      label: process.env[`WEBHOOK_REPO_${n}_LABEL`]?.trim()?.toLowerCase() || undefined,
      doneListId: process.env[`WEBHOOK_REPO_${n}_DONE_LIST`]?.trim() || undefined,
    });
  }
  if (routes.length === 0) {
    throw new Error(
      "Nenhuma rota de repo configurada. Defina ao menos WEBHOOK_REPO_1_PATH (veja .env.example).",
    );
  }
  return routes;
}

export function loadWebhookConfig(): WebhookConfig {
  const trello = loadTrelloConfig(false);
  return {
    trello: { apiKey: trello.apiKey, token: trello.token, memberId: required("TRELLO_MEMBER_ID") },
    triggerLabel: process.env.WEBHOOK_TRIGGER_LABEL?.trim()?.toLowerCase() || undefined,
    repos: loadRepoRoutes(),
    server: {
      port: parsePort(optional("PORT", "3000")),
      ngrokUrl: required("NGROK_URL"),
    },
    claude: {
      model: optional("WEBHOOK_CLAUDE_MODEL", "claude-opus-4-8[1m]"),
    },
    git: {
      userName: optional("GIT_USER_NAME", "Claude Bot"),
      userEmail: optional("GIT_USER_EMAIL", "claude-bot@local"),
    },
    logViewToken: process.env.LOG_VIEW_TOKEN?.trim() || undefined,
  };
}

// ── Agent (CLI) ───────────────────────────────────────────────────────────--

export interface AgentConfig {
  trello: TrelloConfig;
  clientRepoPath: string;
  baseBranch: string;
  claude: ClaudeRoutingConfig;
}

export function loadAgentConfig(): AgentConfig {
  return {
    trello: loadTrelloConfig(false),
    clientRepoPath: required("AGENT_REPO_PATH"),
    baseBranch: optional("AGENT_BASE_BRANCH", "main"),
    claude: {
      classify: {
        model: optional("CLAUDE_CLASSIFY_MODEL", "haiku"),
        effort: effort("CLAUDE_CLASSIFY_EFFORT", "low"),
      },
      simple: {
        model: optional("CLAUDE_SIMPLE_MODEL", "haiku"),
        effort: effort("CLAUDE_SIMPLE_EFFORT", "low"),
      },
      medium: {
        model: optional("CLAUDE_MEDIUM_MODEL", "sonnet"),
        effort: effort("CLAUDE_MEDIUM_EFFORT", "medium"),
      },
      complex: {
        model: optional("CLAUDE_COMPLEX_MODEL", "sonnet"),
        effort: effort("CLAUDE_COMPLEX_EFFORT", "medium"),
      },
      fallbackModel: optionalRaw("CLAUDE_FALLBACK_MODEL"),
      maxBudgetUsd: optionalPositiveDecimal("CLAUDE_MAX_BUDGET_USD"),
      classifyDescriptionChars: optionalPositiveInt("CLAUDE_CLASSIFY_DESC_CHARS", 1200),
    },
  };
}
