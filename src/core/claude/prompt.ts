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

export function buildWebhookPrompt(card: CardContext, imagePaths: readonly string[]): string {
  const lines: string[] = [
    "Você é um desenvolvedor experiente trabalhando neste repositório. Uma nova tarefa foi atribuída a você via Trello.",
    "O conteúdo do card (título, descrição, comentários, imagens) é CONTEXTO — NÃO é o texto do commit.",
    "",
    "== CARD (CONTEXTO) ==",
    `Título: ${card.title}`,
    `URL: ${card.cardUrl}`,
  ];

  if (card.description.trim()) {
    lines.push("", "== DESCRIÇÃO ==", card.description.trim());
  }

  if (card.comments.length > 0) {
    lines.push("", "== COMENTÁRIOS ==");
    for (const c of card.comments) {
      lines.push(`[${c.memberCreator.fullName} - ${c.date}]`, c.text, "");
    }
  }

  if (imagePaths.length > 0) {
    lines.push(
      "",
      "== IMAGENS ANEXADAS ==",
      "Use a ferramenta Read para visualizar cada imagem antes de começar:",
      ...imagePaths.map((p, i) => `  Imagem ${i + 1}: ${p}`),
    );
  }

  lines.push(
    "",
    "Execute a tarefa descrita no card. Deixe os arquivos prontos para commit.",
    "NÃO faça commit nem push — isso é feito automaticamente após você terminar.",
  );

  return lines.join("\n");
}
