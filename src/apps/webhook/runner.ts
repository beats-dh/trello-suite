// Orquestra o trabalho do webhook: sincroniza a branch, entrega o contexto do card
// ao Claude (que faz o trabalho + commita com mensagem autoral), e empurra o
// resultado. O Claude é dono do COMMIT; o bot é dono do plumbing (pull/push).

import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import type { WebhookConfig } from "../../core/config.js";
import { runClaudeSession } from "../../core/claude/runner.js";
import { buildWebhookPrompt } from "../../core/claude/prompt.js";
import {
  abortRebase,
  assertGitRepo,
  configureIdentity,
  headSha,
  pullRebase,
  pushBranch,
  syncBranch,
} from "../../core/git/direct.js";
import { log } from "../../core/logger.js";
import type { CardContext } from "../../core/trello/types.js";

const LOG_DIR = path.resolve(process.cwd(), "logs");

export async function runClaudeOnRepo(cfg: WebhookConfig, card: CardContext): Promise<void> {
  const { path: repoPath, branch } = cfg.repo;

  log.step(`Repositório: ${repoPath}`);
  log.step(`Branch: ${branch}`);

  try {
    assertGitRepo(repoPath);
  } catch (err) {
    log.error((err as Error).message);
    return;
  }

  const tempImagePaths = saveImagesToTemp(card);

  try {
    log.step(`Sincronizando branch ${branch}...`);
    syncBranch(repoPath, branch);

    configureIdentity(repoPath, { name: cfg.git.userName, email: cfg.git.userEmail });

    const headBefore = headSha(repoPath);

    log.step("Executando Claude Code...");
    const ok = await invokeClaude(cfg, card, tempImagePaths);
    if (!ok) return;

    const headAfter = headSha(repoPath);
    if (headAfter === headBefore) {
      log.info("Nenhum commit feito pelo Claude. Nada a empurrar.");
      return;
    }

    pushWithRebaseRetry(repoPath, branch);
    log.success(`Concluído! Commit(s) enviado(s) para ${branch}.`);
  } catch (err) {
    const error = err as Error & { stderr?: Buffer };
    log.error(`Erro: ${error.message}`);
    if (error.stderr) log.error(error.stderr.toString());
  } finally {
    cleanupTempImages(tempImagePaths);
  }
}

/**
 * Empurra, tratando a corrida comum onde o origin moveu entre `syncBranch` e o
 * commit do Claude. Em rejeição non-fast-forward, rebasa o commit novo em cima do
 * head remoto e retenta — nunca force-push, nunca descarta histórico.
 */
function pushWithRebaseRetry(repoPath: string, branch: string): void {
  try {
    log.step(`Empurrando para origin/${branch}...`);
    pushBranch(repoPath, branch);
    return;
  } catch (err) {
    const msg = (err as Error & { stderr?: Buffer }).stderr?.toString() ?? (err as Error).message;
    if (!/non-fast-forward|rejected|fetch first/i.test(msg)) {
      throw err;
    }
    log.warn("Push rejeitado: remote moveu durante a execução. Rebasando em cima do origin...");
  }

  try {
    pullRebase(repoPath, branch);
  } catch (rebaseErr) {
    abortRebase(repoPath);
    const stderr = (rebaseErr as Error & { stderr?: Buffer }).stderr?.toString().trim();
    throw new Error(
      `Rebase em cima de origin/${branch} conflitou — aborted. Resolva manualmente e faça push.\n${stderr ?? ""}`,
    );
  }

  log.step(`Retentando push para origin/${branch}...`);
  pushBranch(repoPath, branch);
}

async function invokeClaude(cfg: WebhookConfig, card: CardContext, imagePaths: string[]): Promise<boolean> {
  const prompt = buildWebhookPrompt(card, imagePaths);
  const logStream = openLogStream(card.title);
  logStream.write(`=== PROMPT ===\n${prompt}\n=== OUTPUT ===\n`);

  const ok = await runClaudeSession({
    repoPath: cfg.repo.path,
    prompt,
    model: cfg.claude.model,
    sessionId: cfg.claude.sessionId,
    onChunk: (chunk) => logStream.write(chunk),
  });

  logStream.end();
  if (ok) {
    log.success(`Claude Code executado! Log: ${logStream.path}`);
  } else {
    log.error(`Claude Code falhou. Log: ${logStream.path}`);
  }
  return ok;
}

/** Abre um arquivo de log por card sob `logs/`. Path guardado no stream para logging. */
function openLogStream(cardTitle: string): fs.WriteStream & { path: string } {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const slug = cardTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);
  const file = path.join(LOG_DIR, `${stamp}-${slug || "card"}.log`);
  const stream = fs.createWriteStream(file, { flags: "w" }) as fs.WriteStream & { path: string };
  stream.path = file;
  return stream;
}

function saveImagesToTemp(card: CardContext): string[] {
  const paths: string[] = [];

  for (const attachment of card.attachments) {
    if (!attachment.base64) continue;

    try {
      const ext = attachment.mimeType.split("/")[1] ?? "png";
      const tmpPath = path.join(os.tmpdir(), `trello-img-${attachment.id}.${ext}`);
      fs.writeFileSync(tmpPath, Buffer.from(attachment.base64, "base64"));
      paths.push(tmpPath);
      log.info(`Imagem salva em: ${tmpPath}`);
    } catch (err) {
      log.error(`Falha ao salvar imagem ${attachment.name}:`, err);
    }
  }

  return paths;
}

function cleanupTempImages(paths: readonly string[]): void {
  for (const p of paths) {
    try {
      fs.unlinkSync(p);
    } catch {
      // Best-effort; o OS recupera o tmp eventualmente.
    }
  }
}
