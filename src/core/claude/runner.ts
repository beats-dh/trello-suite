// Runner do Claude Code CLI. Dois modos de invocação, genuinamente diferentes:
//
//   • runClaude / runClaudePrint  — modo do agent: passa o prompt via argv (-p),
//     usa stream-json, parseia os eventos e escreve um log legível por card.
//
//   • runClaudeSession            — modo do webhook: prompt via stdin (shell:true),
//     sessão fixa (--session-id na 1ª vez, --resume depois), saída crua tee'da
//     para stdout + callback. O próprio Claude faz o commit.
//
// As helpers de formatação de stream-json são compartilhadas.

import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import os from "node:os";
import { CLAUDE_TIMEOUT_MS } from "../constants.js";
import type { ClaudeEffort } from "./types.js";

export interface ClaudeResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  output: string;
}

type PermissionMode = "acceptEdits" | "plan";

export interface ClaudeRunOptions {
  model?: string;
  effort?: ClaudeEffort;
  fallbackModel?: string;
  maxBudgetUsd?: string;
  disableTools?: boolean;
  noSessionPersistence?: boolean;
  outputFormat?: "text" | "json" | "stream-json";
  verbose?: boolean;
  /** Usa --dangerously-skip-permissions (auto-aprova edits, bash e MCP). Necessário
   *  quando o próprio Claude faz git/gh/Trello headless. Ignora permissionMode. */
  dangerouslySkipPermissions?: boolean;
  /** Chamado para cada trecho de saída (já formatado) — usado para stream ao vivo (ex: página de logs). */
  onOutput?: (text: string) => void;
}

// Args SEM o prompt — o prompt vai por stdin (`-p` sem valor faz o Claude lê-lo
// do stdin). Isso evita que prompts multi-linha com chars especiais sejam
// corrompidos pelo shell, e nos deixa usar shell:true (necessário no Windows,
// onde `claude` é um .cmd que o spawn direto não resolve → ENOENT).
function buildClaudeArgs(permissionMode: PermissionMode, options: ClaudeRunOptions): string[] {
  const args = ["-p"];
  if (options.dangerouslySkipPermissions) {
    args.push("--dangerously-skip-permissions");
  } else {
    args.push("--permission-mode", permissionMode);
  }
  if (options.model) args.push("--model", options.model);
  if (options.effort) args.push("--effort", options.effort);
  if (options.fallbackModel && options.fallbackModel !== options.model) {
    args.push("--fallback-model", options.fallbackModel);
  }
  if (options.maxBudgetUsd) args.push("--max-budget-usd", options.maxBudgetUsd);
  if (options.disableTools) args.push("--tools", "");
  if (options.noSessionPersistence) args.push("--no-session-persistence");
  if (options.outputFormat) args.push("--output-format", options.outputFormat);
  if (options.verbose) args.push("--verbose");
  return args;
}

// Quoting seguro para montar a linha de comando passada ao shell. Preserva args
// vazios (ex: `--tools ""`) e args com chars especiais (ex: model "...[1m]").
function quoteArg(a: string): string {
  if (a === "") return '""';
  if (/[^A-Za-z0-9_\-./=:,]/.test(a)) return '"' + a.replace(/"/g, '\\"') + '"';
  return a;
}

function runHeader(label: string, cwd: string, options: ClaudeRunOptions): string {
  const lines = [
    `# ${label} @ ${new Date().toISOString()}`,
    `# cwd: ${cwd}`,
    `# model: ${options.model ?? "(claude default)"}`,
    `# effort: ${options.effort ?? "(claude default)"}`,
  ];
  if (options.fallbackModel) lines.push(`# fallback model: ${options.fallbackModel}`);
  if (options.maxBudgetUsd) lines.push(`# max budget usd: ${options.maxBudgetUsd}`);
  if (options.disableTools) lines.push("# tools: disabled");
  if (options.outputFormat) lines.push(`# output format: ${options.outputFormat}`);
  if (options.verbose) lines.push("# verbose: true");
  return `${lines.join("\n")}\n\n`;
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength).trimEnd()}... [truncated ${text.length - maxLength} chars]`;
}

function compactValue(value: unknown, maxLength = 1000): string {
  if (value === undefined || value === null) return "";
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return truncate(text.replace(/\s+/g, " ").trim(), maxLength);
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "text" in item) return String((item as { text?: unknown }).text ?? "");
        return compactValue(item);
      })
      .filter(Boolean)
      .join("\n");
  }
  return compactValue(content);
}

function formatBlock(label: string, text: unknown, maxLength = 4000): string | undefined {
  const body = truncate(contentText(text).trim(), maxLength);
  if (!body) return undefined;
  return `[${label}]\n${body}`;
}

function summarizeToolInput(name: string, input: any): string {
  if (!input || typeof input !== "object") return compactValue(input);

  if (typeof input.description === "string" && input.description.trim()) {
    return compactValue(input.description, 500);
  }

  if (typeof input.command === "string") return compactValue(input.command, 1000);

  const path = input.file_path ?? input.path ?? input.notebook_path;
  if (path) return String(path);

  if (typeof input.pattern === "string") {
    return compactValue(`${input.pattern}${input.output_mode ? ` (${input.output_mode})` : ""}`, 500);
  }

  return compactValue(input, 1000);
}

function formatClaudeContentItem(item: any): string | undefined {
  if (!item || typeof item !== "object") return undefined;

  if (item.type === "text") return formatBlock("assistant", item.text);
  if (item.type === "thinking") return formatBlock("thinking", item.thinking);

  if (item.type === "tool_use") {
    const name = String(item.name ?? "tool");
    const summary = summarizeToolInput(name, item.input);
    return `[tool] ${name}${summary ? `: ${summary}` : ""}`;
  }

  if (item.type === "tool_result") {
    const result = formatBlock("tool result", item.content, 2500);
    return result ?? `[tool result] ${item.tool_use_id ?? ""}`.trim();
  }

  return undefined;
}

function formatClaudeMessageContent(message: any): string | undefined {
  const content = message?.content;
  if (!Array.isArray(content)) return undefined;

  const formatted = content
    .map(formatClaudeContentItem)
    .filter((line): line is string => Boolean(line));
  return formatted.length > 0 ? formatted.join("\n") : undefined;
}

function formatClaudeResultEvent(event: any): string {
  const parts = [
    "[result]",
    event.subtype ? String(event.subtype) : undefined,
    event.is_error ? "error" : "ok",
    typeof event.duration_ms === "number" ? `${event.duration_ms}ms` : undefined,
    typeof event.total_cost_usd === "number" ? `$${event.total_cost_usd.toFixed(4)}` : undefined,
  ].filter(Boolean);

  const errors = Array.isArray(event.errors) && event.errors.length > 0
    ? `\n${event.errors.map((err: unknown) => `- ${compactValue(err, 1000)}`).join("\n")}`
    : "";
  return `${parts.join(" ")}${errors}`;
}

export function formatClaudeStreamLine(rawLine: string): string | undefined {
  const trimmed = rawLine.trim();
  if (!trimmed) return undefined;

  let event: any;
  try {
    event = JSON.parse(trimmed);
  } catch {
    return trimmed;
  }

  if (event.type === "assistant" || event.type === "user") {
    return formatClaudeMessageContent(event.message);
  }

  if (event.type === "result") return formatClaudeResultEvent(event);

  if (event.type === "system") {
    if (event.subtype === "hook_started") return undefined;
    if (event.subtype === "hook_response" && (!event.outcome || event.outcome === "success")) return undefined;
    if (event.subtype === "init") {
      return `[system] session ${event.session_id ?? "unknown"} initialized (${event.model ?? "unknown model"})`;
    }
    return `[system] ${event.subtype ?? "event"} ${compactValue(event, 1000)}`.trim();
  }

  return `[${event.type ?? "event"}] ${compactValue(event, 1000)}`.trim();
}

async function runClaudePrint(
  cwd: string,
  prompt: string,
  permissionMode: PermissionMode,
  options: ClaudeRunOptions = {},
  logFile?: string,
  headerLabel = "claude run",
): Promise<ClaudeResult> {
  if (logFile) await mkdir(dirname(logFile), { recursive: true });
  const out = logFile ? createWriteStream(logFile, { flags: "w" }) : undefined;
  if (logFile) {
    out?.write(runHeader(headerLabel, cwd, options));
  }

  return new Promise<ClaudeResult>((resolve) => {
    const command = ["claude", ...buildClaudeArgs(permissionMode, options).map(quoteArg)].join(" ");
    const child = spawn(command, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: true,
      // Remove ANTHROPIC_/CLAUDE_ herdadas: valores stale/vazios causam 401.
      // Sem elas, o Claude Code cai no login OAuth salvo. TRELLO_BOT_RUN sinaliza
      // hooks interativos do usuário (ex: enforce-plan-completion) a se ignorarem.
      env: { ...scrubAuthEnv({ ...process.env }), TRELLO_BOT_RUN: "1" },
    });
    let stdout = "";
    let stderr = "";
    let output = "";
    let streamJsonBuffer = "";
    let settled = false;
    const useStreamLog = options.outputFormat === "stream-json";

    const writeOutput = (text: string) => {
      output += text;
      out?.write(text);
      options.onOutput?.(text);
    };

    const writeStreamLine = (rawLine: string) => {
      const formatted = formatClaudeStreamLine(rawLine);
      if (formatted) writeOutput(`${formatted}\n\n`);
    };

    const flushStreamJsonBuffer = () => {
      if (streamJsonBuffer.trim()) writeStreamLine(streamJsonBuffer);
      streamJsonBuffer = "";
    };

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      if (useStreamLog) flushStreamJsonBuffer();
      out?.end(`\n# exit code: ${exitCode}\n`);
      resolve({ exitCode, stdout, stderr, output });
    };

    child.stdout?.on("data", (d: Buffer) => {
      const s = d.toString();
      stdout += s;
      if (!useStreamLog) {
        writeOutput(s);
        return;
      }

      streamJsonBuffer += s;
      let newlineIndex: number;
      while ((newlineIndex = streamJsonBuffer.indexOf("\n")) >= 0) {
        const rawLine = streamJsonBuffer.slice(0, newlineIndex);
        streamJsonBuffer = streamJsonBuffer.slice(newlineIndex + 1);
        writeStreamLine(rawLine);
      }
    });
    child.stderr?.on("data", (d: Buffer) => {
      const s = d.toString();
      stderr += s;
      writeOutput(s);
    });
    child.on("error", (err) => {
      const s = `\n[spawn error] ${err.message}\n`;
      stderr += s;
      writeOutput(s);
      finish(1);
    });
    child.on("close", (code) => {
      finish(code ?? 0);
    });

    // Prompt via stdin (ver buildClaudeArgs): evita corrupção de prompts
    // multi-linha pelo shell e permite shell:true no Windows.
    child.stdin?.write(prompt);
    child.stdin?.end();
  });
}

export { runClaudePrint };

// Roda claude -p (modo agent), transmitindo stdout/stderr ao vivo para `logFile`
// (para poder ser tail'ado) enquanto também captura tudo em memória para o resultado.
export async function runClaude(
  worktreePath: string,
  prompt: string,
  logFile: string,
  options: ClaudeRunOptions = {},
): Promise<ClaudeResult> {
  return runClaudePrint(
    worktreePath,
    prompt,
    "acceptEdits",
    { outputFormat: "stream-json", verbose: true, ...options },
    logFile,
    "claude run",
  );
}

export function summarizeClaudeFailure(result: ClaudeResult, maxLength = 500): string {
  const combined = (result.output || [result.stderr, result.stdout].filter(Boolean).join("\n")).trim();
  if (!combined) return "(no output)";

  const lines = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const withoutStdinWarning = lines.filter((line) => !line.startsWith("Warning: no stdin data received"));
  const usefulLines = withoutStdinWarning.length > 0 ? withoutStdinWarning : lines;
  return usefulLines.join("\n").slice(0, maxLength);
}

// ── Modo webhook: sessão fixa + prompt via stdin ─────────────────────────────

export interface SessionRunOptions {
  repoPath: string;
  prompt: string;
  model: string;
  sessionId: string;
  /** Callback por chunk de saída (stdout/stderr) — usado para tee em arquivo de log. */
  onChunk?: (chunk: string) => void;
  timeoutMs?: number;
}

/** Caminho em disco onde o Claude Code guarda o transcript JSONL de uma sessão
 *  dentro deste repo. Sondamos sua existência para escolher entre `--session-id`
 *  (criar) e `--resume` (continuar). */
function sessionFilePath(repoPath: string, sessionId: string): string {
  const slug = repoPath.replace(/[:\\/]/g, "-");
  return join(os.homedir(), ".claude", "projects", slug, `${sessionId}.jsonl`);
}

/** Remove vars ANTHROPIC_ e CLAUDE_ do env para o Claude Code cair no login oauth
 *  armazenado. Valores vazios/obsoletos herdados causavam 401. */
function scrubAuthEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  for (const key of Object.keys(env)) {
    if (/^(ANTHROPIC_|CLAUDE_)/.test(key)) {
      delete env[key];
    }
  }
  return env;
}

/**
 * Spawn do Claude Code preso a um `--session-id` fixo, para que todo card contribua
 * para a mesma conversa de longa duração. A saída é transmitida ao vivo para o
 * stdout/stderr deste processo E repassada via `onChunk` (tee para log por card).
 *
 * `shell: true` é necessário no Windows porque `claude` resolve para um .cmd que o
 * spawn direto não acha sem processamento de PATHEXT. O prompt é piped via stdin —
 * NÃO via `-p <prompt>` no argv — porque `shell: true` concatena args sem escaping,
 * então prompts multi-linha com chars especiais seriam mangados pelo cmd.exe.
 */
export async function runClaudeSession(opts: SessionRunOptions): Promise<boolean> {
  const { repoPath, prompt, model, sessionId, onChunk } = opts;
  const timeoutMs = opts.timeoutMs ?? CLAUDE_TIMEOUT_MS;
  const childEnv = scrubAuthEnv({ ...process.env });

  // 1ª invocação cria a sessão com nosso UUID fixo via `--session-id`; runs
  // subsequentes a retomam com `--resume`. Misturar os dois retorna
  // "Session ID is already in use" ou "session not found".
  const sessionFlag = existsSync(sessionFilePath(repoPath, sessionId))
    ? ["--resume", sessionId]
    : ["--session-id", sessionId];

  return await new Promise<boolean>((resolve) => {
    const child = spawn(
      "claude",
      ["--dangerously-skip-permissions", ...sessionFlag, "--model", model, "-p"],
      {
        cwd: repoPath,
        shell: true,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    const timer = setTimeout(() => {
      onChunk?.(`\n[timeout ${timeoutMs / 1000}s — matando Claude]\n`);
      child.kill();
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      process.stdout.write(chunk);
      onChunk?.(chunk.toString());
    });
    child.stderr.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      onChunk?.(chunk.toString());
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      onChunk?.(`\n=== ERROR ===\n${err.message}\n`);
      resolve(false);
    });

    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      onChunk?.(`\n=== EXIT code=${code} signal=${signal ?? "none"} ===\n`);
      resolve(code === 0);
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}
