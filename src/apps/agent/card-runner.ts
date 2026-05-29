// Processa um card de ponta a ponta (modo agent): busca → classifica → cria worktree
// → roda Claude → commita → push → abre PR. Isolado por worktree para rodar vários
// cards em paralelo.

import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentConfig } from "../../core/config.js";
import type { TrelloClient } from "../../core/trello/client.js";
import { getAgentCard, downloadImage, slugify } from "../../core/trello/cards.js";
import type { AgentCard } from "../../core/trello/types.js";
import { addWorktree, removeWorktree, hasChanges, commitAll, pushBranch } from "../../core/git/worktree.js";
import { createPR } from "../../core/git/pr.js";
import { buildAgentPrompt } from "../../core/claude/prompt.js";
import { runClaude, summarizeClaudeFailure } from "../../core/claude/runner.js";
import {
  classifyCard,
  fixProfileForComplexity,
  describeClaudeProfile,
} from "../../core/claude/classify.js";

export interface CardResult {
  cardName: string;
  branch: string;
  status: "success" | "no-changes" | "error";
  prUrl?: string;
  worktreePath?: string;
  error?: string;
}

export interface CardRunOptions {
  customPrompt?: string;
}

function log(label: string, msg: string): void {
  const ts = new Date().toISOString().slice(11, 19);
  console.error(`[${ts}] [${label}] ${msg}`);
}

export async function runCard(
  cfg: AgentConfig,
  client: TrelloClient,
  idOrUrl: string,
  options: CardRunOptions = {},
): Promise<CardResult> {
  log(idOrUrl, "fetching card from Trello...");
  let card: AgentCard;
  try {
    card = await getAgentCard(client, idOrUrl);
  } catch (err: any) {
    log(idOrUrl, `getCard failed: ${err.message}`);
    return { cardName: idOrUrl, branch: "-", status: "error", error: `getCard: ${err.message}` };
  }

  const label = card.name;
  const logDir = join(process.cwd(), "claude-logs");
  const imgCount = card.attachments.filter((a) => a.isImage).length;
  log(label, `fetched "${card.name}" (${imgCount} image attachment(s)). Classifying with ${describeClaudeProfile(cfg.claude.classify)}...`);

  const { type, subject, complexity } = await classifyCard(card, cfg.clientRepoPath, cfg.claude, join(logDir, `${card.id}-classify.log`));
  const headline = subject || card.name;
  const slug = slugify(headline);
  const branch = `${type}/${slug}`;
  const commitTitle = `${type}: ${headline}`;
  const worktreePath = join(tmpdir(), "trello-agent", `${card.id}-${slug}`);
  const claudeLog = join(logDir, `${type}-${slug}-${card.id}.log`);
  const fixProfile = fixProfileForComplexity(cfg.claude, complexity);
  log(label, `classified as "${type}" / ${complexity} -> branch ${branch}; fix model ${describeClaudeProfile(fixProfile)}`);

  try {
    log(label, `creating worktree at ${worktreePath} (base ${cfg.baseBranch})...`);
    await addWorktree(cfg.clientRepoPath, worktreePath, branch, cfg.baseBranch);

    const imagePaths: string[] = [];
    const imgAtts = card.attachments.filter((a) => a.isImage);
    for (let i = 0; i < imgAtts.length; i++) {
      const att = imgAtts[i];
      const ext = att.url.split(".").pop()?.split("?")[0] ?? "png";
      const dest = join(worktreePath, ".trello-images", `${i}.${ext}`);
      log(label, `downloading image ${i + 1}/${imgAtts.length}: ${att.name}`);
      await downloadImage(client, att, dest);
      imagePaths.push(dest);
    }

    const prompt = await buildAgentPrompt(card, imagePaths, { customPrompt: options.customPrompt });
    log(label, `running claude to fix the bug with ${describeClaudeProfile(fixProfile)}. Live log: ${claudeLog}`);
    const result = await runClaude(worktreePath, prompt, claudeLog, {
      ...fixProfile,
      fallbackModel: cfg.claude.fallbackModel,
      maxBudgetUsd: cfg.claude.maxBudgetUsd,
    });
    if (result.exitCode !== 0) {
      log(label, `claude exited ${result.exitCode}`);
      return { cardName: card.name, branch, status: "error", worktreePath, error: `claude exited ${result.exitCode}: ${summarizeClaudeFailure(result)}` };
    }
    log(label, "claude finished. Checking for changes...");

    if (!(await hasChanges(worktreePath))) {
      log(label, "no changes produced.");
      return { cardName: card.name, branch, status: "no-changes", worktreePath };
    }

    log(label, "committing changes...");
    await commitAll(worktreePath, `${commitTitle}\n\nCard: ${card.url}`);
    log(label, `pushing branch ${branch}...`);
    await pushBranch(worktreePath, branch);
    log(label, "opening pull request...");
    let prUrl: string;
    try {
      prUrl = await createPR(worktreePath, cfg.baseBranch, branch, commitTitle, `Card: ${card.url}\n\n${card.desc}`);
      log(label, `PR opened: ${prUrl}`);
    } catch (err: any) {
      const reason = err?.code === "ENOENT" ? "gh CLI not found (install GitHub CLI and run `gh auth login`)" : err.message;
      prUrl = `(PR not created: ${reason})`;
      log(label, `PR step failed but changes are committed and pushed to ${branch}: ${reason}`);
    }

    await removeWorktree(cfg.clientRepoPath, worktreePath);
    log(label, "worktree removed. Done.");
    return { cardName: card.name, branch, status: "success", prUrl };
  } catch (err: any) {
    log(label, `error: ${err.message} (worktree preserved: ${worktreePath})`);
    return { cardName: card.name, branch, status: "error", worktreePath, error: err.message };
  }
}
