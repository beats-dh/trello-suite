#!/usr/bin/env node
// CLI do agent: `trello-agent run [--custom-prompt=<text>] <cardUrl|id> [<card2> ...]`
// Processa os cards em paralelo e imprime um relatório no final.

import { loadAgentConfig } from "../../core/config.js";
import { TrelloClient } from "../../core/trello/client.js";
import { runCard, type CardResult } from "./card-runner.js";

interface RunArgs {
  cards: string[];
  customPrompt?: string;
}

function printUsage(): void {
  console.error("Usage: trello-agent run [--custom-prompt=<text>] <cardUrl|id> [<card2> ...]");
}

function parseRunArgs(args: string[]): RunArgs | undefined {
  if (args[0] !== "run") return undefined;

  const cards: string[] = [];
  let customPrompt: string | undefined;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--custom-prompt=")) {
      customPrompt = arg.slice("--custom-prompt=".length);
      continue;
    }
    if (arg === "--custom-prompt") {
      i++;
      if (i >= args.length) throw new Error("Missing value for --custom-prompt");
      customPrompt = args[i];
      continue;
    }
    if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}`);
    cards.push(arg);
  }

  if (cards.length === 0) return undefined;
  return { cards, customPrompt };
}

async function main() {
  const args = process.argv.slice(2);
  let parsed: RunArgs | undefined;
  try {
    parsed = parseRunArgs(args);
  } catch (err: any) {
    console.error(err.message);
    printUsage();
    process.exit(2);
  }

  if (!parsed) {
    printUsage();
    process.exit(2);
  }

  const cfg = loadAgentConfig();
  const trello = new TrelloClient({ key: cfg.trello.apiKey, token: cfg.trello.token });

  console.log(`Processing ${parsed.cards.length} card(s) in parallel...`);
  const results: CardResult[] = await Promise.all(
    parsed.cards.map((c) => runCard(cfg, trello, c, { customPrompt: parsed.customPrompt })),
  );

  console.log("\n=== Report ===");
  for (const r of results) {
    if (r.status === "success") {
      console.log(`✅ ${r.cardName} → ${r.branch} → ${r.prUrl}`);
    } else if (r.status === "no-changes") {
      console.log(`⚠️  ${r.cardName} → ${r.branch} → no changes (worktree: ${r.worktreePath})`);
    } else {
      console.log(`❌ ${r.cardName} → ${r.branch} → ERROR: ${r.error}`);
      if (r.worktreePath) console.log(`   worktree preserved: ${r.worktreePath}`);
    }
  }
  const failed = results.filter((r) => r.status === "error").length;
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
