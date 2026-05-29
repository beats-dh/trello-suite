// Abertura de pull request via GitHub CLI (`gh`). Usado pelo agent após push.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function createPR(
  worktreePath: string,
  base: string,
  branch: string,
  title: string,
  body: string,
): Promise<string> {
  const { stdout } = await exec(
    "gh",
    ["pr", "create", "--base", base, "--head", branch, "--title", title, "--body", body],
    { cwd: worktreePath, maxBuffer: 10 * 1024 * 1024 },
  );
  return stdout.trim();
}
