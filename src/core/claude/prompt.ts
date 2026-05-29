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

// Instruções padrão MÍNIMAS e genéricas, embutidas para o bot funcionar em
// qualquer repo sem configuração. O usuário sobrescreve criando um `.trello-bot.md`
// na raiz do seu repositório (ver `instructions` abaixo).
export const DEFAULT_WEBHOOK_INSTRUCTIONS = [
  "You are an experienced software engineer working in this repository.",
  "A task has been assigned to you via the Trello card below.",
  "Follow this repository's own conventions and guidelines (e.g. CLAUDE.md, if present).",
  "Investigate the relevant code before changing it, and keep changes focused on the task.",
].join("\n");

/**
 * Monta o prompt do webhook. A "cabeça" (instruções de como trabalhar) vem do
 * `.trello-bot.md` do repo quando fornecido em `instructions`, senão usa o padrão
 * embutido. O contexto do card e a regra de NÃO commitar ficam sempre no código.
 */
export function buildWebhookPrompt(
  card: CardContext,
  imagePaths: readonly string[],
  instructions?: string,
): string {
  const head = instructions?.trim() || DEFAULT_WEBHOOK_INSTRUCTIONS;
  const lines: string[] = [
    head,
    "",
    "The card content (title, description, comments, images) is the task CONTEXT — not the commit message.",
    "",
    "== TRELLO CARD ==",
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

  lines.push(
    "",
    "Make the necessary changes and leave the files ready.",
    "Do NOT commit or push — that is handled automatically after you finish.",
  );

  return lines.join("\n");
}
