// Construção dos prompts entregues ao Claude. Dois formatos:
//   • buildAgentPrompt   — lê o template prompt.md (raiz do projeto) e anexa
//     título/descrição/imagens/custom prompt. Usado pelo agent.
//   • buildWebhookPrompt — monta um prompt PT-BR com card+comentários+imagens e
//     instrui o Claude a executar a tarefa E commitar. Usado pelo webhook.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { AgentCard } from "../trello/types.js";
import type { CardContext } from "../trello/types.js";

// Template fica na raiz do projeto. A partir de (src|dist)/core/claude/prompt.* sobe 3 níveis.
const MODULE_PROMPT_TEMPLATE_PATH = fileURLToPath(new URL("../../../prompt.md", import.meta.url));

export interface BuildPromptOptions {
  customPrompt?: string;
  promptTemplatePath?: string;
}

function promptTemplateCandidates(promptTemplatePath?: string): string[] {
  if (promptTemplatePath) return [promptTemplatePath];

  const cwdPrompt = join(process.cwd(), "prompt.md");
  return cwdPrompt === MODULE_PROMPT_TEMPLATE_PATH ? [cwdPrompt] : [cwdPrompt, MODULE_PROMPT_TEMPLATE_PATH];
}

async function readPromptTemplate(promptTemplatePath?: string): Promise<string> {
  const candidates = promptTemplateCandidates(promptTemplatePath);
  for (const candidate of candidates) {
    try {
      const prompt = (await readFile(candidate, "utf8")).trim();
      if (!prompt) throw new Error(`Prompt template is empty: ${candidate}`);
      return prompt;
    } catch (err: any) {
      if (err?.code !== "ENOENT") throw err;
    }
  }

  throw new Error(`Prompt template not found. Create prompt.md at ${candidates[0]}`);
}

function buildAttachedImagesSection(imagePaths: string[]): string {
  if (imagePaths.length === 0) return "";

  return [
    "## Attached Images",
    "Use the Read tool to inspect all attached images carefully before making changes.",
    "",
    imagePaths.map((p) => `- ${p}`).join("\n"),
  ].join("\n");
}

function buildCustomPromptSection(customPrompt?: string): string {
  const trimmed = customPrompt?.trim();
  if (!trimmed) return "";

  return ["## Custom User Prompt", trimmed].join("\n");
}

export async function buildAgentPrompt(
  card: AgentCard,
  imagePaths: string[],
  options: BuildPromptOptions = {},
): Promise<string> {
  const promptTemplate = await readPromptTemplate(options.promptTemplatePath);
  return [
    promptTemplate,
    "",
    `# Trello Card`,
    `Title: ${card.name}`,
    "",
    "## Description",
    card.desc?.trim() || "(No description provided)",
    "",
    buildAttachedImagesSection(imagePaths),
    "",
    buildCustomPromptSection(options.customPrompt),
  ].filter((section) => section !== "").join("\n");
}

// ── Webhook ──────────────────────────────────────────────────────────────────

// Instruções MÍNIMAS embutidas. Toda a guidance específica do projeto vem do
// CLAUDE.md do repo alvo, carregado automaticamente pelo Claude Code — por isso
// o repo DEVE ter um CLAUDE.md para máxima eficácia.
const WEBHOOK_INSTRUCTIONS = [
  "You are an experienced software engineer working in this repository.",
  "A task has been assigned to you via the Trello card below, and you OWN the entire workflow.",
  "Follow this repository's own conventions and guidelines (see CLAUDE.md).",
  "Investigate the relevant code before changing it, and keep changes minimal and focused on the task.",
].join("\n");

export interface WebhookPromptContext {
  /** Branch já criada (você está nela neste worktree). */
  branch: string;
  /** Branch base para o PR. */
  baseBranch: string;
  /** Id da lista do Trello para mover o card ao concluir (opcional). */
  doneListId?: string;
}

/**
 * Prompt do webhook (modo "modelo dono de tudo"): contexto do card + o fluxo
 * completo que o Claude executa sozinho — fix, commit, push, PR e atualização do
 * card no Trello via MCP. A guidance específica do projeto vem do CLAUDE.md do repo.
 */
export function buildWebhookPrompt(
  card: CardContext,
  imagePaths: readonly string[],
  ctx: WebhookPromptContext,
): string {
  const lines: string[] = [
    WEBHOOK_INSTRUCTIONS,
    "",
    "== TRELLO CARD ==",
    `Card ID: ${card.cardId}`,
    `Title: ${card.title}`,
    `URL: ${card.cardUrl}`,
  ];

  if (card.description.trim()) {
    lines.push("", "== DESCRIPTION ==", card.description.trim());
  }

  if (card.comments.length > 0) {
    lines.push("", "== COMMENTS ==");
    for (const c of card.comments) {
      lines.push(`[${c.memberCreator.fullName} - ${c.date}]`, c.text, "");
    }
  }

  if (imagePaths.length > 0) {
    lines.push(
      "",
      "== ATTACHED IMAGES ==",
      "Use the Read tool to inspect each image before starting:",
      ...imagePaths.map((p, i) => `  Image ${i + 1}: ${p}`),
    );
  }

  const moveStep = ctx.doneListId
    ? `move the card to the "done" list by calling update_card with idCard "${card.cardId}" and idList "${ctx.doneListId}".`
    : `(no done-list configured — do not move the card, just comment).`;

  lines.push(
    "",
    "== YOUR WORKFLOW ==",
    `You are on a fresh branch \`${ctx.branch}\`, created from \`${ctx.baseBranch}\`, in this worktree.`,
    "Trello updates use the MCP server named \"trello\" (tools: add_comment, update_card).",
    "",
    "1. Investigate the card and the code. Decide if there is a real, actionable change to make.",
    "",
    "2. IF you make changes:",
    "   a. Commit with a clear Conventional Commits message — a concise title plus a body explaining the WHY — following CLAUDE.md.",
    `   b. Push the branch: \`git push -u origin ${ctx.branch}\`.`,
    `   c. Open a pull request: \`gh pr create --base ${ctx.baseBranch} --head ${ctx.branch} --title "<coherent title>" --body "<coherent description>"\`. The body should summarize the change and reference the card (${card.cardUrl}). Capture the PR URL it prints.`,
    `   d. Comment on the card: call add_comment with idCard "${card.cardId}" and a short, clear text explaining what you did, including the PR link.`,
    `   e. Mark the card done: ${moveStep}`,
    "",
    "3. IF there is NOTHING actionable (cannot reproduce, not enough info, already correct, or out of scope):",
    "   - Do NOT commit and do NOT open a PR.",
    `   - Call add_comment with idCard "${card.cardId}" briefly explaining why no change was made.`,
    "",
    "Do everything yourself — nothing else runs after you finish. Keep Trello comments minimal but informative.",
  );

  return lines.join("\n");
}
