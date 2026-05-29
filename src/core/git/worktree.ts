// Estratégia de git baseada em worktree, usada pelo agent (CLI): cada card roda
// num worktree isolado a partir de uma branch nova, permitindo processar vários
// cards em paralelo sem que pisem uns nos outros.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

async function git(repoPath: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["-C", repoPath, ...args], { maxBuffer: 10 * 1024 * 1024 });
  return stdout.trim();
}

async function gitSafe(repoPath: string, args: string[]): Promise<void> {
  try {
    await git(repoPath, args);
  } catch {
    // ignore — limpeza best-effort
  }
}

export async function addWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  base: string,
): Promise<void> {
  // Torna re-runs idempotentes: descarta worktree/branch obsoletos de tentativa anterior.
  await gitSafe(repoPath, ["worktree", "remove", "--force", worktreePath]);
  await gitSafe(repoPath, ["worktree", "prune"]);
  await gitSafe(repoPath, ["branch", "-D", branch]);
  await git(repoPath, ["worktree", "add", "-b", branch, worktreePath, base]);
}

export async function removeWorktree(repoPath: string, worktreePath: string): Promise<void> {
  await git(repoPath, ["worktree", "remove", "--force", worktreePath]);
}

export async function hasChanges(worktreePath: string): Promise<boolean> {
  const out = await git(worktreePath, ["status", "--porcelain"]);
  return out.length > 0;
}

export async function commitAll(worktreePath: string, message: string): Promise<void> {
  await git(worktreePath, ["add", "-A"]);
  await git(worktreePath, ["commit", "-m", message]);
}

export async function pushBranch(worktreePath: string, branch: string): Promise<void> {
  // force-with-lease: branches são geradas pelo agent por card, então um re-run que
  // recriou a branch deve conseguir atualizar a contraparte remota.
  await git(worktreePath, ["push", "-u", "--force-with-lease", "origin", branch]);
}
