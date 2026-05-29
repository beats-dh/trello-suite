// Logger estruturado mínimo, sem dependências externas. Prefixa cada linha com um
// marcador de nível (emoji) para os logs continuarem escaneáveis no terminal.

type Level = "info" | "warn" | "error" | "success" | "step";

const MARKERS: Record<Level, string> = {
  info: "ℹ️ ",
  warn: "⚠️ ",
  error: "❌",
  success: "✅",
  step: "▶️ ",
};

function write(level: Level, message: string, ...rest: unknown[]): void {
  const marker = MARKERS[level];
  const stream = level === "error" || level === "warn" ? console.error : console.log;
  if (rest.length > 0) {
    stream(`${marker} ${message}`, ...rest);
  } else {
    stream(`${marker} ${message}`);
  }
}

export const log = {
  info: (msg: string, ...rest: unknown[]): void => write("info", msg, ...rest),
  warn: (msg: string, ...rest: unknown[]): void => write("warn", msg, ...rest),
  error: (msg: string, ...rest: unknown[]): void => write("error", msg, ...rest),
  success: (msg: string, ...rest: unknown[]): void => write("success", msg, ...rest),
  step: (msg: string, ...rest: unknown[]): void => write("step", msg, ...rest),
} as const;
