// Orquestra o trabalho do webhook em modo PR: cria um worktree isolado a partir
// da branch base do repo roteado, entrega o contexto do card ao Claude (que só
// edita), o bot commita, faz push da branch nova e abre um PR via gh. Worktree
// isolado => nunca suja a branch base e permite cards simultâneos.

import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import type { RepoRoute, WebhookConfig } from "../../core/config.js";
import { runClaude, summarizeClaudeFailure } from "../../core/claude/runner.js";
import { buildWebhookPrompt } from "../../core/claude/prompt.js";
import { slugify, downloadImage } from "../../core/trello/cards.js";
import { addWorktree, removeWorktree, hasChanges, commitAll, pushBranch } from "../../core/git/worktree.js";
import { assertGitRepo, configureIdentity } from "../../core/git/direct.js";
import { createPR } from "../../core/git/pr.js";
import { log } from "../../core/logger.js";
import { logHub } from "./log-hub.js";
import type { CardContext } from "../../core/trello/types.js";

const LOG_DIR = path.resolve(process.cwd(), "logs");

export async function runClaudeOnRepo(cfg: WebhookConfig, route: RepoRoute, card: CardContext): Promise<void> {
  const slug = slugify(card.title);
  const branch = `${route.name}/${slug}`;
  const runId = `${card.cardId}-${Date.now()}`;
  const worktreePath = path.join(os.tmpdir(), "trello-webhook", `${card.cardId}-${slug}`);
  const claudeLog = openLogPath(route.name, slug);

  const note = (msg: string): void => {
    log.step(msg);
    logHub.append(runId, msg);
  };

  logHub.startRun({ id: runId, cardName: card.title, repo: route.name, branch });

  try {
    assertGitRepo(route.path);
  } catch (err) {
    const msg = (err as Error).message;
    log.error(msg);
    logHub.endRun(runId, "error", msg);
    return;
  }

  try {
    note(`Repo ${route.name} (${route.path}) · base ${route.baseBranch}`);
    note(`Criando worktree em ${worktreePath} → branch ${branch}`);
    await addWorktree(route.path, worktreePath, branch, route.baseBranch);

    const imagePaths = await saveImagesToWorktree(card, worktreePath, note);

    const instructions = readRepoInstructions(worktreePath, note);
    const prompt = buildWebhookPrompt(card, imagePaths, instructions);
    note(`Executando Claude (${cfg.claude.model}). Log: ${claudeLog}`);
    const result = await runClaude(worktreePath, prompt, claudeLog, {
      model: cfg.claude.model,
      onOutput: (text) => logHub.append(runId, text),
    });

    if (result.exitCode !== 0) {
      const reason = summarizeClaudeFailure(result);
      log.error(`Claude falhou (exit ${result.exitCode}): ${reason}`);
      logHub.endRun(runId, "error", `claude exit ${result.exitCode}: ${reason}`);
      return; // worktree preservado para inspeção
    }

    note("Claude terminou. Checando mudanças...");
    configureIdentity(worktreePath, { name: cfg.git.userName, email: cfg.git.userEmail });

    if (!(await hasChanges(worktreePath))) {
      log.info("Nenhuma mudança produzida.");
      logHub.endRun(runId, "no-changes", "sem alterações");
      await removeWorktree(route.path, worktreePath);
      return;
    }

    note("Commitando...");
    await commitAll(worktreePath, `${card.title}\n\nCard: ${card.cardUrl}`);
    note(`Push da branch ${branch}...`);
    await pushBranch(worktreePath, branch);

    note("Abrindo pull request...");
    let prUrl: string;
    try {
      prUrl = await createPR(worktreePath, route.baseBranch, branch, card.title, `Card: ${card.cardUrl}\n\n${card.description}`);
      log.success(`PR aberto: ${prUrl}`);
    } catch (err: any) {
      const reason = err?.code === "ENOENT" ? "gh CLI não encontrado (instale o GitHub CLI e rode `gh auth login`)" : err.message;
      prUrl = `(PR não criado: ${reason}) — branch ${branch} commitada e enviada`;
      log.warn(prUrl);
    }

    await removeWorktree(route.path, worktreePath);
    logHub.endRun(runId, "success", prUrl);
    log.success(`Concluído: ${branch}`);
  } catch (err) {
    const error = err as Error & { stderr?: Buffer };
    const msg = error.stderr?.toString().trim() || error.message;
    log.error(`Erro: ${msg} (worktree preservado: ${worktreePath})`);
    logHub.endRun(runId, "error", msg);
  }
}

/** Lê o `.trello-bot.md` da raiz do repo alvo (worktree), se existir. É o ponto de
 *  customização por repositório — o usuário cria esse arquivo no SEU repo. Ausente
 *  => o bot usa as instruções padrão embutidas. */
function readRepoInstructions(worktreePath: string, note: (msg: string) => void): string | undefined {
  const file = path.join(worktreePath, ".trello-bot.md");
  try {
    const content = fs.readFileSync(file, "utf8").trim();
    if (content) {
      note("Usando instruções de .trello-bot.md do repo");
      return content;
    }
  } catch {
    // sem arquivo — usa o padrão embutido
  }
  return undefined;
}

function openLogPath(repoName: string, slug: string): string {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.join(LOG_DIR, `${stamp}-${repoName}-${slug || "card"}.log`);
}

async function saveImagesToWorktree(
  card: CardContext,
  worktreePath: string,
  note: (msg: string) => void,
): Promise<string[]> {
  const paths: string[] = [];
  const images = card.attachments.filter((a) => a.base64);
  for (let i = 0; i < images.length; i++) {
    const att = images[i];
    try {
      const ext = att.mimeType.split("/")[1] ?? "png";
      const dest = path.join(worktreePath, ".trello-images", `${i}.${ext}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, Buffer.from(att.base64!, "base64"));
      paths.push(dest);
      note(`Imagem salva: ${att.name}`);
    } catch (err) {
      log.error(`Falha ao salvar imagem ${att.name}:`, err);
    }
  }
  return paths;
}
