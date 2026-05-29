// Hub de logs em memória para a página web. Cada "run" (processamento de um card)
// acumula linhas; assinantes (conexões SSE) recebem eventos ao vivo. Mantém um
// número limitado de runs recentes para não crescer sem limite.

import { EventEmitter } from "node:events";

export interface RunMeta {
  id: string;
  cardName: string;
  repo: string;
  branch: string;
  startedAt: string;
  status: "running" | "success" | "no-changes" | "error";
  finishedAt?: string;
  result?: string;
}

export interface Run extends RunMeta {
  lines: string[];
}

export type HubEvent =
  | { type: "run-start"; run: RunMeta }
  | { type: "run-line"; id: string; line: string }
  | { type: "run-end"; run: RunMeta };

const MAX_RUNS = 50;
const MAX_LINES_PER_RUN = 5000;

class LogHub {
  private readonly emitter = new EventEmitter();
  private readonly runs: Run[] = [];

  constructor() {
    // Muitas conexões SSE podem assinar ao mesmo tempo.
    this.emitter.setMaxListeners(0);
  }

  startRun(meta: Omit<RunMeta, "startedAt" | "status">): string {
    const run: Run = {
      ...meta,
      startedAt: new Date().toISOString(),
      status: "running",
      lines: [],
    };
    this.runs.unshift(run);
    while (this.runs.length > MAX_RUNS) this.runs.pop();
    this.emitter.emit("event", { type: "run-start", run: this.meta(run) } satisfies HubEvent);
    return run.id;
  }

  append(id: string, chunk: string): void {
    const run = this.runs.find((r) => r.id === id);
    if (!run) return;
    for (const line of chunk.split(/\r?\n/)) {
      if (!line) continue;
      run.lines.push(line);
      if (run.lines.length > MAX_LINES_PER_RUN) run.lines.shift();
      this.emitter.emit("event", { type: "run-line", id, line } satisfies HubEvent);
    }
  }

  endRun(id: string, status: RunMeta["status"], result?: string): void {
    const run = this.runs.find((r) => r.id === id);
    if (!run) return;
    run.status = status;
    run.result = result;
    run.finishedAt = new Date().toISOString();
    this.emitter.emit("event", { type: "run-end", run: this.meta(run) } satisfies HubEvent);
  }

  subscribe(listener: (e: HubEvent) => void): () => void {
    this.emitter.on("event", listener);
    return () => this.emitter.off("event", listener);
  }

  listRuns(): RunMeta[] {
    return this.runs.map((r) => this.meta(r));
  }

  getRun(id: string): Run | undefined {
    return this.runs.find((r) => r.id === id);
  }

  private meta(run: Run): RunMeta {
    const { lines, ...meta } = run;
    return meta;
  }
}

export const logHub = new LogHub();
