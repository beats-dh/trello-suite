// Estratégia de git "direta" usada pelo webhook bot: trabalha num repo + branch
// FIXOS, sincroniza, deixa o Claude commitar, e empurra (com rebase-retry se o
// remote moveu durante a execução). Nunca usa force-push.
//
// Toda invocação de git passa pelo helper `git()`, que usa execFileSync com array
// de argv — mais seguro que escaping de shell no Windows (paths, nomes de branch e
// mensagens de commit podem conter espaços).

import { execFileSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";

export interface GitRunOptions {
  readonly cwd: string;
  /** Quando true, captura e retorna o stdout. Default: false (silenciado). */
  readonly capture?: boolean;
}

export function git(args: readonly string[], opts: GitRunOptions): string {
  const result = execFileSync("git", [...args], {
    cwd: opts.cwd,
    stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "pipe",
    encoding: "utf8",
  });
  return opts.capture ? result : "";
}

/** Lança erro descritivo se `repoPath` não for um repositório git válido. */
export function assertGitRepo(repoPath: string): void {
  if (!fs.existsSync(repoPath)) {
    throw new Error(`Repositório não encontrado: ${repoPath}`);
  }
  if (!fs.existsSync(path.join(repoPath, ".git"))) {
    throw new Error(`Não é um repositório git: ${repoPath}`);
  }
}

/** Configura a identidade git sob a qual os commits do Claude serão autorados. */
export function configureIdentity(
  repoPath: string,
  identity: { name: string; email: string },
): void {
  git(["config", "user.name", identity.name], { cwd: repoPath });
  git(["config", "user.email", identity.email], { cwd: repoPath });
}

/** Checkout + pull da branch alvo para o Claude começar em estado fresco. */
export function syncBranch(repoPath: string, branch: string): void {
  git(["checkout", branch], { cwd: repoPath });
  git(["pull", "origin", branch], { cwd: repoPath });
}

/** SHA do HEAD atual. Usado para detectar se o Claude realmente commitou. */
export function headSha(repoPath: string): string {
  return git(["rev-parse", "HEAD"], { cwd: repoPath, capture: true }).trim();
}

/** Empurra a branch para origin. No-op se não há commits novos. */
export function pushBranch(repoPath: string, branch: string): void {
  git(["push", "origin", branch], { cwd: repoPath });
}

/** `git pull --rebase origin <branch>`. Rebasa commits locais em cima do que
 *  chegou no origin enquanto trabalhávamos. Lança em conflito — o caller deve
 *  abortar e reportar erro legível. Nunca usa force-push. */
export function pullRebase(repoPath: string, branch: string): void {
  git(["pull", "--rebase", "origin", branch], { cwd: repoPath });
}

/** Aborta um rebase em andamento. Best-effort; engole erros. */
export function abortRebase(repoPath: string): void {
  try {
    git(["rebase", "--abort"], { cwd: repoPath });
  } catch {
    // Já abortado, ou nenhum rebase em andamento. Nada a fazer.
  }
}
