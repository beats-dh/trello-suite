// Classificação de card (tipo / subject / complexidade) e roteamento de modelo.
// Roda um claude -p curto (modo "plan", sem tools) para classificar; nunca lança:
// em falha cai num "fix" medium e o caller usa o título do card.

import { runClaudePrint } from "./runner.js";
import type { AgentCard } from "../trello/types.js";
import type { ClaudeModelProfile, ClaudeRoutingConfig, TaskComplexity } from "./types.js";

// Tipos de Conventional Commits aceitos. Qualquer outro cai em "fix".
export const COMMIT_TYPES = [
  "feat",
  "fix",
  "chore",
  "build",
  "deps",
  "docs",
  "refactor",
  "perf",
  "test",
  "style",
  "ci",
  "revert",
] as const;

export type CommitType = (typeof COMMIT_TYPES)[number];

export const TASK_COMPLEXITIES = ["simple", "medium", "complex"] as const;

export interface Classification {
  type: CommitType;
  subject: string;
  complexity: TaskComplexity;
}

// Extrai o primeiro objeto JSON da saída do classificador e normaliza.
// Tipo desconhecido cai em "fix"; complexidade desconhecida cai em "medium".
export function parseClassification(raw: string): Classification {
  const fallback: Classification = { type: "fix", subject: "", complexity: "medium" };
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return fallback;

  let data: any;
  try {
    data = JSON.parse(match[0]);
  } catch {
    return fallback;
  }

  const rawType = String(data?.type ?? "").trim().toLowerCase();
  const type = (COMMIT_TYPES as readonly string[]).includes(rawType)
    ? (rawType as CommitType)
    : "fix";

  const subject = String(data?.subject ?? "")
    .trim()
    .replace(/[.\s]+$/, "")
    .slice(0, 60)
    .toLowerCase();

  const rawComplexity = String(data?.complexity ?? "").trim().toLowerCase();
  const complexity = (TASK_COMPLEXITIES as readonly string[]).includes(rawComplexity)
    ? (rawComplexity as TaskComplexity)
    : "medium";

  return { type, subject, complexity };
}

function compactText(value: string | undefined, maxChars: number): string {
  const compacted = value?.trim().replace(/\s+/g, " ") || "(no description)";
  if (compacted.length <= maxChars) return compacted;
  return `${compacted.slice(0, maxChars).trimEnd()}...`;
}

const CLASSIFY_PROMPT = (card: AgentCard, maxDescriptionChars: number): string =>
  [
    "Classify this Trello card for a coding agent. Reply ONLY with one JSON line:",
    `{"type":"...","subject":"...","complexity":"simple|medium|complex"}`,
    `type must be one of: ${COMMIT_TYPES.join(", ")}.`,
    "subject: short imperative English, lowercase, no trailing period, max 60 chars.",
    "complexity: simple=obvious/local/docs/small UI; medium=normal bug/feature/several files/images; complex=vague/risky/multi-system/rendering/protocol.",
    "Prefer the cheapest valid complexity; use medium when unsure.",
    "",
    `Title: ${card.name}`,
    `Images: ${card.attachments.filter((a) => a.isImage).length}`,
    `Description: ${compactText(card.desc, maxDescriptionChars)}`,
  ].join("\n");

export async function classifyCard(
  card: AgentCard,
  cwd: string,
  routing: ClaudeRoutingConfig,
  logFile?: string,
): Promise<Classification> {
  try {
    const result = await runClaudePrint(
      cwd,
      CLASSIFY_PROMPT(card, routing.classifyDescriptionChars),
      "plan",
      {
        ...routing.classify,
        fallbackModel: routing.fallbackModel,
        maxBudgetUsd: routing.maxBudgetUsd,
        disableTools: true,
        noSessionPersistence: true,
      },
      logFile,
      "classify run",
    );
    return result.exitCode === 0 ? parseClassification(result.stdout) : { type: "fix", subject: "", complexity: "medium" };
  } catch {
    return { type: "fix", subject: "", complexity: "medium" };
  }
}

export function fixProfileForComplexity(routing: ClaudeRoutingConfig, complexity: TaskComplexity): ClaudeModelProfile {
  return routing[complexity];
}

export function describeClaudeProfile(profile: ClaudeModelProfile): string {
  return `${profile.model} (effort ${profile.effort})`;
}
